"""Barrels app subscriptions (ADR-0065): checkout, Stripe reports, migration.

Test mode only. Checkout goes through a fake gateway or a recording Stripe client;
no test reaches Stripe. Webhooks use the real gateway so the signature is checked.
"""

import hashlib
import hmac
import json
import os
import time
import uuid
from collections.abc import AsyncGenerator, Generator
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
import stripe
from alembic.config import Config
from alembic.migration import MigrationContext
from alembic.operations import Operations
from alembic.script import ScriptDirectory
from pydantic import SecretStr
from sqlalchemy import event, select, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from src.billing import app_subscription_transitions as transitions
from src.billing.config import BillingConfig, billing_settings
from src.billing.dependencies import get_stripe_gateway
from src.billing.exceptions import BillingLiveModeRefusedError
from src.billing.gateway import (
    CheckoutSessionResult,
    CheckoutSessionState,
    StripeSdkGateway,
    WebhookEventResult,
)
from src.billing.models import (
    AppSubscription,
    AppSubscriptionStatus,
    Customer,
    Plan,
    PlanPrice,
    StripeEvent,
)
from src.config import settings
from src.database import async_engine, engine
from src.main import app
from src.organisations.models import MembershipRole
from tests.database_target import require_owned_database
from tests.factories import make_user
from tests.migration_rehearsal import history_turn
from tests.organisations.support import headers_for, make_org

API = "/api/v1/billing/org/subscriptions"
WEBHOOK = "/api/v1/billing/webhooks/stripe"
PLAN = "bookings-monthly"
PRICE_ID = "price_test_bookings_monthly_xcd"
WEBHOOK_SECRET = "whsec_test_app_subscriptions"
TEST_KEY = "sk_test_app_subscriptions"
LIVE_KEY = "sk_live_must_never_be_used"


class FakeAppGateway:
    """Records checkout calls; never reaches Stripe. Each created session gets a new
    id; a session is ``open`` unless a test sets its status in ``session_status``."""

    def __init__(self) -> None:
        self.calls: list[dict[str, Any]] = []
        self.retrieved: list[str] = []
        self.session_status: dict[str, str] = {}
        self.portal_calls: list[dict[str, Any]] = []
        self.portal_error: Exception | None = None
        self.expired: list[str] = []
        self.expire_error: Exception | None = None

    def create_billing_portal_session(self, **kwargs: Any) -> str:
        self.portal_calls.append(kwargs)
        if self.portal_error is not None:
            raise self.portal_error
        return "https://billing.stripe.com/p/session/test_fake_portal"

    def create_app_subscription_checkout(self, **kwargs: Any) -> CheckoutSessionResult:
        self.calls.append(kwargs)
        session_id = f"cs_test_app_fake_{len(self.calls)}"
        return CheckoutSessionResult(
            id=session_id,
            url=f"https://checkout.stripe.com/c/pay/{session_id}",
        )

    def get_app_subscription_checkout(self, *, session_id: str) -> CheckoutSessionState:
        self.retrieved.append(session_id)
        status = self.session_status.get(session_id, "open")
        url = (
            f"https://checkout.stripe.com/c/pay/{session_id}"
            if status == "open"
            else None
        )
        # Options come from the call that made the session, as Stripe's metadata would.
        index = int(session_id.rsplit("_", 1)[1]) - 1
        made = self.calls[index] if 0 <= index < len(self.calls) else {}
        return CheckoutSessionState(
            id=session_id,
            status=status,
            url=url,
            extra_logins=made.get("extra_login_quantity", 0),
            premium=bool(made.get("premium_price_id")),
        )

    def expire_app_subscription_checkout(self, *, session_id: str) -> None:
        if self.expire_error is not None:
            raise self.expire_error
        self.expired.append(session_id)
        self.session_status[session_id] = "expired"

    def create_subscription_checkout(self, **_kwargs: Any) -> CheckoutSessionResult:
        raise AssertionError("the invoicing-era checkout is not used here")

    def construct_webhook_event(self, **_kwargs: Any) -> WebhookEventResult:
        raise AssertionError("webhooks use the real gateway in these tests")


@pytest.fixture
def fake_gateway() -> Generator[FakeAppGateway]:
    gateway = FakeAppGateway()
    app.dependency_overrides[get_stripe_gateway] = lambda: gateway
    yield gateway
    app.dependency_overrides.pop(get_stripe_gateway, None)


def _real_gateway(**overrides: Any) -> StripeSdkGateway:
    values: dict[str, Any] = {
        "_env_file": None,
        "STRIPE_SECRET_KEY": TEST_KEY,
        "STRIPE_WEBHOOK_SECRET": WEBHOOK_SECRET,
    }
    values.update(overrides)
    gateway = StripeSdkGateway(BillingConfig(**values))
    app.dependency_overrides[get_stripe_gateway] = lambda: gateway
    return gateway


@pytest.fixture
def real_gateway() -> Generator[StripeSdkGateway]:
    gateway = _real_gateway()
    yield gateway
    app.dependency_overrides.pop(get_stripe_gateway, None)


@pytest.fixture(autouse=True)
def _price_config(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(billing_settings, "STRIPE_PRICES", {f"{PLAN}:XCD": PRICE_ID})


@pytest.fixture
async def plan_seed(db_async: AsyncSession) -> AsyncGenerator[None]:
    """The migration seeds the plan; the test database is cleared per test, so seed here."""
    db_async.add(
        Plan(
            key=PLAN,
            app_key="bookings",
            interval="month",
            active=True,
            name="Bookings monthly",
        )
    )
    db_async.add(PlanPrice(plan_key=PLAN, currency="XCD", amount_minor=3000))
    await db_async.commit()
    return


async def _org(
    db: AsyncSession, role: MembershipRole, *, superuser: bool = True
) -> tuple[Any, Any]:
    """A caller and an organisation. The routes are gated by the organisation role
    (``OrgAdmin``), so ``superuser`` does not change a member's access; it shows that
    a superuser gets no bypass."""
    user = await make_user(db, superuser=superuser)
    org = await make_org(db, "Subscriber Co", members=((user, role),))
    return user, org


async def _row(
    db: AsyncSession,
    organisation_id: str,
    *,
    row_id: uuid.UUID | None = None,
    status: str = "incomplete",
    stripe_subscription_id: str | None = None,
    checkout_session_id: str | None = None,
    last_event_at: Any = None,
) -> uuid.UUID:
    row = AppSubscription(
        id=row_id or uuid.uuid4(),
        organisation_id=organisation_id,
        plan_key=PLAN,
        app_key="bookings",
        channel="stripe",
        currency="XCD",
        status=status,
        stripe_subscription_id=stripe_subscription_id,
        checkout_session_id=checkout_session_id,
        cancel_at_period_end=False,
        last_event_at=last_event_at,
    )
    db.add(row)
    await db.commit()
    return row.id


async def _fresh(db: AsyncSession, row_id: uuid.UUID) -> AppSubscription:
    row = await db.scalar(
        select(AppSubscription)
        .where(AppSubscription.id == row_id)
        .execution_options(populate_existing=True)
    )
    assert row is not None
    return row


def _signed(payload: str) -> str:
    timestamp = int(time.time())
    signed = f"{timestamp}.{payload}".encode()
    signature = hmac.new(WEBHOOK_SECRET.encode(), signed, hashlib.sha256).hexdigest()
    return f"t={timestamp},v1={signature}"


async def _post_event(
    client: httpx.AsyncClient, event: dict[str, Any]
) -> httpx.Response:
    payload = json.dumps(event, separators=(",", ":"))
    return await client.post(
        WEBHOOK,
        content=payload,
        headers={
            "content-type": "application/json",
            "stripe-signature": _signed(payload),
        },
    )


def _event(
    event_id: str,
    event_type: str,
    obj: dict[str, Any],
    *,
    created: int | None = None,
    livemode: bool = False,
) -> dict[str, Any]:
    return {
        "id": event_id,
        "object": "event",
        "type": event_type,
        "created": created if created is not None else int(time.time()),
        "livemode": livemode,
        "data": {"object": obj},
    }


async def _recorded(db: AsyncSession, event_id: str) -> list[StripeEvent]:
    rows = await db.scalars(
        select(StripeEvent)
        .where(StripeEvent.event_id == event_id)
        .execution_options(populate_existing=True)
    )
    return list(rows.all())


def _subscription(
    row_id: uuid.UUID, *, sub_id: str, status: str, **extra: Any
) -> dict[str, Any]:
    obj: dict[str, Any] = {
        "id": sub_id,
        "object": "subscription",
        "status": status,
        "metadata": {"app_subscription_id": str(row_id)},
        "cancel_at_period_end": False,
        "current_period_end": int(time.time()) + 30 * 86400,
    }
    obj.update(extra)
    return obj


@pytest.fixture
def recorded_stripe(monkeypatch: pytest.MonkeyPatch) -> list[dict[str, Any]]:
    """Replace the Stripe client; every checkout create is recorded, none is sent."""
    calls: list[dict[str, Any]] = []

    class Sessions:
        # Same shape as the SDK: create(params, options).
        def create(
            self, params: dict[str, Any], options: dict[str, Any] | None = None
        ) -> SimpleNamespace:
            calls.append({**params, "_options": options})
            return SimpleNamespace(
                id="cs_test_app_recorded",
                url="https://checkout.stripe.com/c/pay/cs_test_app_recorded",
            )

    def client(*_args: object, **_kwargs: object) -> SimpleNamespace:
        return SimpleNamespace(
            v1=SimpleNamespace(checkout=SimpleNamespace(sessions=Sessions()))
        )

    monkeypatch.setattr(stripe, "StripeClient", client)
    return calls


# --- Listing and checkout ----------------------------------------------------------


@pytest.mark.usefixtures("plan_seed")
async def test_org_admin_checkout_sends_price_and_metadata_to_stripe(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    recorded_stripe: list[dict[str, Any]],
    real_gateway: StripeSdkGateway,
) -> None:
    _ = real_gateway
    user, org = await _org(db_async, MembershipRole.ADMIN)

    response = await async_client.post(
        f"{API}/checkout",
        json={"plan_key": PLAN, "currency": "XCD"},
        headers=headers_for(user, org.id),
    )

    assert response.status_code == 201
    body = response.json()
    assert body["url"] == "https://checkout.stripe.com/c/pay/cs_test_app_recorded"
    params = recorded_stripe[0]
    assert params["mode"] == "subscription"
    assert params["line_items"] == [{"price": PRICE_ID, "quantity": 1}]
    assert params["client_reference_id"] == body["id"]
    assert params["customer_email"] == str(user.email).lower()
    assert params["_options"] == {
        "idempotency_key": f"app-subscription-checkout-{body['id']}"
    }
    expected_metadata = {
        "organisation_id": org.id,
        "app_subscription_id": body["id"],
        "plan_key": PLAN,
        "app_key": "bookings",
    }
    assert params["metadata"] == expected_metadata
    assert params["subscription_data"] == {"metadata": expected_metadata}
    assert "trial_period_days" not in params["subscription_data"]

    row = await _fresh(db_async, uuid.UUID(body["id"]))
    assert row.status == "incomplete"
    assert row.channel == "stripe"
    assert row.stripe_subscription_id is None


@pytest.mark.usefixtures("plan_seed")
async def test_checkout_passes_plan_and_organisation_to_the_gateway(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    fake_gateway: FakeAppGateway,
) -> None:
    user, org = await _org(db_async, MembershipRole.OWNER)

    response = await async_client.post(
        f"{API}/checkout",
        json={"plan_key": PLAN},
        headers=headers_for(user, org.id),
    )

    assert response.status_code == 201
    call = fake_gateway.calls[0]
    assert call["price_id"] == PRICE_ID
    assert call["plan_key"] == PLAN
    assert call["app_key"] == "bookings"
    assert call["organisation_id"] == org.id
    assert call["subscription_id"] == response.json()["id"]
    assert call["trial_period_days"] is None


@pytest.mark.usefixtures("plan_seed")
async def test_checkout_without_a_trial_grant_sends_no_trial(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    fake_gateway: FakeAppGateway,
) -> None:
    """ADR-0065 amendment: no trial unless the organisation has a grant (see
    ``test_app_subscriptions_studio.py`` for the granted cases)."""
    user, org = await _org(db_async, MembershipRole.ADMIN)

    await async_client.post(
        f"{API}/checkout", json={"plan_key": PLAN}, headers=headers_for(user, org.id)
    )

    assert fake_gateway.calls[0]["trial_period_days"] is None


@pytest.mark.usefixtures("plan_seed")
async def test_member_is_refused_with_403(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    fake_gateway: FakeAppGateway,
) -> None:
    user, org = await _org(db_async, MembershipRole.MEMBER)

    listing = await async_client.get(API, headers=headers_for(user, org.id))
    checkout = await async_client.post(
        f"{API}/checkout", json={"plan_key": PLAN}, headers=headers_for(user, org.id)
    )

    assert listing.status_code == 403
    assert checkout.status_code == 403
    assert fake_gateway.calls == []


@pytest.mark.usefixtures("plan_seed")
@pytest.mark.parametrize("role", [MembershipRole.ADMIN, MembershipRole.OWNER])
async def test_business_admin_and_owner_without_superuser_can_list_and_checkout(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    fake_gateway: FakeAppGateway,
    role: MembershipRole,
) -> None:
    """Issue #1723 item 1: the organisation role is the gate, not a global key."""
    user, org = await _org(db_async, role, superuser=False)

    listing = await async_client.get(API, headers=headers_for(user, org.id))
    checkout = await async_client.post(
        f"{API}/checkout", json={"plan_key": PLAN}, headers=headers_for(user, org.id)
    )

    assert listing.status_code == 200
    assert listing.json()["data"] == []
    assert checkout.status_code == 201
    assert len(fake_gateway.calls) == 1


@pytest.mark.usefixtures("plan_seed")
async def test_superuser_who_is_not_a_member_gets_404_not_a_bypass(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    fake_gateway: FakeAppGateway,
) -> None:
    """No superuser bypass: a superuser outside the organisation sees nothing."""
    _, org = await _org(db_async, MembershipRole.OWNER)
    outsider = await make_user(db_async, superuser=True)

    response = await async_client.post(
        f"{API}/checkout",
        json={"plan_key": PLAN},
        headers=headers_for(outsider, org.id),
    )

    assert response.status_code == 404
    assert fake_gateway.calls == []


@pytest.mark.usefixtures("plan_seed")
async def test_other_organisation_is_404_for_an_outsider(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    fake_gateway: FakeAppGateway,
) -> None:
    owner, org = await _org(db_async, MembershipRole.OWNER)
    outsider = await make_user(db_async, superuser=True)

    listing = await async_client.get(API, headers=headers_for(outsider, org.id))
    checkout = await async_client.post(
        f"{API}/checkout",
        json={"plan_key": PLAN},
        headers=headers_for(outsider, org.id),
    )

    assert listing.status_code == 404
    assert checkout.status_code == 404
    assert fake_gateway.calls == []
    _ = owner


@pytest.mark.usefixtures("plan_seed")
async def test_live_key_is_refused_before_anything_is_sent(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    user, org = await _org(db_async, MembershipRole.ADMIN)
    _real_gateway(STRIPE_SECRET_KEY=LIVE_KEY)
    constructed: list[object] = []

    def must_not_be_called(*args: object, **kwargs: object) -> None:
        constructed.append((args, kwargs))
        raise AssertionError("a live key reached the Stripe client")

    monkeypatch.setattr(stripe, "StripeClient", must_not_be_called)

    response = await async_client.post(
        f"{API}/checkout", json={"plan_key": PLAN}, headers=headers_for(user, org.id)
    )

    assert response.status_code == 503
    assert response.json() == {"detail": "Only Stripe test mode is permitted"}
    assert constructed == []
    rows = await db_async.scalars(
        select(AppSubscription).where(AppSubscription.organisation_id == org.id)
    )
    assert rows.all() == []
    app.dependency_overrides.pop(get_stripe_gateway, None)


@pytest.mark.usefixtures("plan_seed")
async def test_repeat_checkout_while_the_session_is_open_resumes_it(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    fake_gateway: FakeAppGateway,
) -> None:
    """Issue #1723 item 2: an abandoned Checkout must not block a new one for 24 hours."""
    user, org = await _org(db_async, MembershipRole.ADMIN)
    headers = headers_for(user, org.id)
    first = await async_client.post(
        f"{API}/checkout", json={"plan_key": PLAN}, headers=headers
    )
    second = await async_client.post(
        f"{API}/checkout", json={"plan_key": PLAN}, headers=headers
    )

    assert first.status_code == 201
    assert second.status_code == 201
    assert second.json() == first.json()
    assert len(fake_gateway.calls) == 1
    assert fake_gateway.retrieved == ["cs_test_app_fake_1"]
    rows = await db_async.scalars(
        select(AppSubscription).where(AppSubscription.organisation_id == org.id)
    )
    assert len(rows.all()) == 1


@pytest.mark.usefixtures("plan_seed")
async def test_repeat_checkout_after_the_session_expired_replaces_the_pending_row(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    fake_gateway: FakeAppGateway,
) -> None:
    user, org = await _org(db_async, MembershipRole.ADMIN)
    headers = headers_for(user, org.id)
    first = await async_client.post(
        f"{API}/checkout", json={"plan_key": PLAN}, headers=headers
    )
    fake_gateway.session_status["cs_test_app_fake_1"] = "expired"

    second = await async_client.post(
        f"{API}/checkout", json={"plan_key": PLAN}, headers=headers
    )

    assert second.status_code == 201
    assert second.json()["id"] != first.json()["id"]
    assert second.json()["url"].endswith("cs_test_app_fake_2")
    old = await _fresh(db_async, uuid.UUID(first.json()["id"]))
    new = await _fresh(db_async, uuid.UUID(second.json()["id"]))
    assert old.status == "canceled"
    assert new.status == "incomplete"
    assert new.checkout_session_id == "cs_test_app_fake_2"


@pytest.mark.usefixtures("plan_seed")
async def test_repeat_checkout_after_payment_is_refused_until_stripe_reports_it(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    fake_gateway: FakeAppGateway,
) -> None:
    """A paid session whose webhook has not arrived yet is not replaced."""
    user, org = await _org(db_async, MembershipRole.ADMIN)
    headers = headers_for(user, org.id)
    await async_client.post(f"{API}/checkout", json={"plan_key": PLAN}, headers=headers)
    fake_gateway.session_status["cs_test_app_fake_1"] = "complete"

    response = await async_client.post(
        f"{API}/checkout", json={"plan_key": PLAN}, headers=headers
    )

    assert response.status_code == 409
    assert len(fake_gateway.calls) == 1


@pytest.mark.usefixtures("plan_seed")
async def test_an_active_subscription_still_blocks_a_new_checkout(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    fake_gateway: FakeAppGateway,
) -> None:
    user, org = await _org(db_async, MembershipRole.ADMIN)
    await _row(
        db_async, org.id, status="active", stripe_subscription_id="sub_already_live"
    )

    response = await async_client.post(
        f"{API}/checkout", json={"plan_key": PLAN}, headers=headers_for(user, org.id)
    )

    assert response.status_code == 409
    assert fake_gateway.calls == []
    assert fake_gateway.retrieved == []


@pytest.mark.usefixtures("plan_seed")
async def test_a_pending_row_without_a_session_id_is_not_resumed(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    fake_gateway: FakeAppGateway,
) -> None:
    """Rows written before the session id was stored cannot be resumed; Stripe's
    expiry event cancels them."""
    user, org = await _org(db_async, MembershipRole.ADMIN)
    await _row(db_async, org.id)

    response = await async_client.post(
        f"{API}/checkout", json={"plan_key": PLAN}, headers=headers_for(user, org.id)
    )

    assert response.status_code == 409
    assert fake_gateway.calls == []
    assert fake_gateway.retrieved == []


@pytest.mark.usefixtures("plan_seed")
async def test_checkout_without_a_configured_stripe_price_is_503(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    fake_gateway: FakeAppGateway,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(billing_settings, "STRIPE_PRICES", {})
    user, org = await _org(db_async, MembershipRole.ADMIN)

    response = await async_client.post(
        f"{API}/checkout", json={"plan_key": PLAN}, headers=headers_for(user, org.id)
    )

    assert response.status_code == 503
    assert fake_gateway.calls == []


@pytest.mark.usefixtures("plan_seed")
async def test_unknown_plan_and_other_currency_are_refused(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    fake_gateway: FakeAppGateway,
) -> None:
    user, org = await _org(db_async, MembershipRole.ADMIN)
    headers = headers_for(user, org.id)

    unknown = await async_client.post(
        f"{API}/checkout", json={"plan_key": "no-such-plan"}, headers=headers
    )
    usd = await async_client.post(
        f"{API}/checkout", json={"plan_key": PLAN, "currency": "USD"}, headers=headers
    )

    assert unknown.status_code == 404
    assert usd.status_code == 422
    assert fake_gateway.calls == []


@pytest.mark.usefixtures("plan_seed")
async def test_listing_shows_the_plan_amount_and_status(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
) -> None:
    user, org = await _org(db_async, MembershipRole.ADMIN)
    await _row(db_async, org.id, status="active", stripe_subscription_id="sub_list")

    response = await async_client.get(API, headers=headers_for(user, org.id))

    assert response.status_code == 200
    (item,) = response.json()["data"]
    assert item["app_key"] == "bookings"
    assert item["plan_key"] == PLAN
    assert item["status"] == "active"
    assert item["channel"] == "stripe"
    assert item["currency"] == "XCD"
    assert item["amount_minor"] == 3000


@pytest.mark.usefixtures("plan_seed")
async def test_listing_says_which_plans_can_be_bought_now(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    user, org = await _org(db_async, MembershipRole.ADMIN)
    headers = headers_for(user, org.id)

    monkeypatch.setattr(billing_settings, "STRIPE_SECRET_KEY", SecretStr(TEST_KEY))
    monkeypatch.setattr(billing_settings, "STRIPE_PRICES", {f"{PLAN}:XCD": PRICE_ID})
    ready = (await async_client.get(API, headers=headers)).json()
    assert ready["purchasable"] == [f"{PLAN}:XCD"]

    monkeypatch.setattr(billing_settings, "STRIPE_PRICES", {})
    no_price = (await async_client.get(API, headers=headers)).json()
    assert no_price["purchasable"] == []

    monkeypatch.setattr(billing_settings, "STRIPE_PRICES", {f"{PLAN}:XCD": PRICE_ID})
    monkeypatch.setattr(billing_settings, "STRIPE_SECRET_KEY", None)
    no_key = (await async_client.get(API, headers=headers)).json()
    assert no_key["purchasable"] == []

    # A key that does not match the live switch is not purchasable either.
    monkeypatch.setattr(billing_settings, "STRIPE_SECRET_KEY", SecretStr(TEST_KEY))
    monkeypatch.setattr(billing_settings, "STRIPE_LIVE_ENABLED", True)
    wrong_mode = (await async_client.get(API, headers=headers)).json()
    assert wrong_mode["purchasable"] == []


# --- Stripe reports ----------------------------------------------------------------


@pytest.mark.usefixtures("plan_seed")
async def test_subscription_created_active_activates_the_row(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    real_gateway: StripeSdkGateway,
) -> None:
    _ = real_gateway
    _, org = await _org(db_async, MembershipRole.ADMIN)
    row_id = await _row(db_async, org.id)
    period_end = int(time.time()) + 30 * 86400
    event = _event(
        "evt_active_1",
        "customer.subscription.created",
        _subscription(
            row_id,
            sub_id="sub_active_1",
            status="active",
            current_period_end=period_end,
        ),
    )

    response = await _post_event(async_client, event)

    assert response.status_code == 200
    assert response.json() == {"received": True}
    row = await _fresh(db_async, row_id)
    assert row.status == "active"
    assert row.stripe_subscription_id == "sub_active_1"
    assert row.current_period_end is not None
    assert row.last_event_at is not None


@pytest.mark.usefixtures("plan_seed")
async def test_checkout_completed_links_the_stripe_customer_and_subscription(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    real_gateway: StripeSdkGateway,
) -> None:
    _ = real_gateway
    _, org = await _org(db_async, MembershipRole.ADMIN)
    db_async.add(Customer(organisation_id=org.id, billing_email="billing@example.com"))
    await db_async.commit()
    row_id = await _row(db_async, org.id)
    event = _event(
        "evt_checkout_link",
        "checkout.session.completed",
        {
            "id": "cs_test_link",
            "object": "checkout.session",
            "client_reference_id": str(row_id),
            "metadata": {"app_subscription_id": str(row_id)},
            "customer": "cus_test_link",
            "subscription": "sub_link_1",
        },
    )

    response = await _post_event(async_client, event)

    assert response.status_code == 200
    row = await _fresh(db_async, row_id)
    assert row.stripe_subscription_id == "sub_link_1"
    assert row.status == "incomplete"
    customer = await db_async.scalar(
        select(Customer)
        .where(Customer.organisation_id == org.id)
        .execution_options(populate_existing=True)
    )
    assert customer is not None
    assert customer.stripe_customer_id == "cus_test_link"


@pytest.mark.usefixtures("plan_seed")
async def test_repeat_delivery_of_an_event_changes_nothing(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    real_gateway: StripeSdkGateway,
) -> None:
    _ = real_gateway
    _, org = await _org(db_async, MembershipRole.ADMIN)
    row_id = await _row(db_async, org.id)
    now = int(time.time())
    first = _event(
        "evt_repeat_1",
        "customer.subscription.created",
        _subscription(row_id, sub_id="sub_repeat_1", status="active"),
        created=now,
    )
    assert (await _post_event(async_client, first)).status_code == 200

    # Same event id again, now claiming past_due: a replay must not apply it.
    replay = _event(
        "evt_repeat_1",
        "customer.subscription.updated",
        _subscription(row_id, sub_id="sub_repeat_1", status="past_due"),
        created=now + 10,
    )
    response = await _post_event(async_client, replay)

    assert response.status_code == 200
    assert (await _fresh(db_async, row_id)).status == "active"
    recorded = await db_async.scalars(
        select(StripeEvent).where(StripeEvent.event_id == "evt_repeat_1")
    )
    assert len(recorded.all()) == 1


@pytest.mark.usefixtures("plan_seed")
async def test_older_event_than_the_last_applied_one_is_ignored(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    real_gateway: StripeSdkGateway,
) -> None:
    _ = real_gateway
    _, org = await _org(db_async, MembershipRole.ADMIN)
    row_id = await _row(db_async, org.id)
    newer = int(time.time())
    older = newer - 120

    newest_first = _event(
        "evt_newer",
        "customer.subscription.updated",
        _subscription(row_id, sub_id="sub_order_1", status="active"),
        created=newer,
    )
    stale = _event(
        "evt_older",
        "customer.subscription.updated",
        _subscription(row_id, sub_id="sub_order_1", status="past_due"),
        created=older,
    )
    assert (await _post_event(async_client, newest_first)).status_code == 200
    response = await _post_event(async_client, stale)

    assert response.status_code == 200
    row = await _fresh(db_async, row_id)
    assert row.status == "active"
    assert row.last_event_at == datetime.fromtimestamp(newer, UTC).replace(tzinfo=None)


@pytest.mark.usefixtures("plan_seed")
async def test_deleted_subscription_is_canceled(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    real_gateway: StripeSdkGateway,
) -> None:
    _ = real_gateway
    _, org = await _org(db_async, MembershipRole.ADMIN)
    row_id = await _row(
        db_async, org.id, status="active", stripe_subscription_id="sub_del_1"
    )
    event = _event(
        "evt_deleted_1",
        "customer.subscription.deleted",
        _subscription(row_id, sub_id="sub_del_1", status="canceled"),
    )

    response = await _post_event(async_client, event)

    assert response.status_code == 200
    assert (await _fresh(db_async, row_id)).status == "canceled"


@pytest.mark.usefixtures("plan_seed")
async def test_canceled_subscription_does_not_come_back(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    real_gateway: StripeSdkGateway,
) -> None:
    _ = real_gateway
    _, org = await _org(db_async, MembershipRole.ADMIN)
    row_id = await _row(
        db_async, org.id, status="canceled", stripe_subscription_id="sub_back_1"
    )
    event = _event(
        "evt_back_1",
        "customer.subscription.updated",
        _subscription(row_id, sub_id="sub_back_1", status="active"),
    )

    response = await _post_event(async_client, event)

    assert response.status_code == 200
    assert (await _fresh(db_async, row_id)).status == "canceled"


@pytest.mark.usefixtures("plan_seed")
async def test_failed_invoice_marks_an_active_subscription_past_due(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    real_gateway: StripeSdkGateway,
) -> None:
    _ = real_gateway
    _, org = await _org(db_async, MembershipRole.ADMIN)
    row_id = await _row(
        db_async, org.id, status="active", stripe_subscription_id="sub_fail_1"
    )
    event = _event(
        "evt_invoice_failed",
        "invoice.payment_failed",
        {"id": "in_test_1", "object": "invoice", "subscription": "sub_fail_1"},
    )

    response = await _post_event(async_client, event)

    assert response.status_code == 200
    assert (await _fresh(db_async, row_id)).status == "past_due"


@pytest.mark.usefixtures("plan_seed")
async def test_expired_checkout_cancels_an_unpaid_row(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    real_gateway: StripeSdkGateway,
) -> None:
    _ = real_gateway
    _, org = await _org(db_async, MembershipRole.ADMIN)
    row_id = await _row(db_async, org.id)
    event = _event(
        "evt_expired_1",
        "checkout.session.expired",
        {
            "id": "cs_test_expired",
            "object": "checkout.session",
            "client_reference_id": str(row_id),
            "metadata": {"app_subscription_id": str(row_id)},
        },
    )

    response = await _post_event(async_client, event)

    assert response.status_code == 200
    assert (await _fresh(db_async, row_id)).status == "canceled"


@pytest.mark.usefixtures("plan_seed")
async def test_unrelated_event_is_recorded_and_ignored(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    real_gateway: StripeSdkGateway,
) -> None:
    _ = real_gateway
    event = _event(
        "evt_unrelated_1", "charge.succeeded", {"id": "ch_1", "object": "charge"}
    )

    response = await _post_event(async_client, event)

    assert response.status_code == 200
    recorded = await db_async.scalars(
        select(StripeEvent).where(StripeEvent.event_id == "evt_unrelated_1")
    )
    assert len(recorded.all()) == 1


def test_legacy_checkout_refuses_a_live_key_before_any_call(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The invoicing-era checkout route had no test-key guard; it now has one."""
    from src.billing.exceptions import BillingLiveModeRefusedError

    def must_not_be_called(*_args: object, **_kwargs: object) -> None:
        raise AssertionError("a live key reached the Stripe client")

    monkeypatch.setattr(stripe, "StripeClient", must_not_be_called)
    gateway = StripeSdkGateway(
        BillingConfig(
            _env_file=None,
            STRIPE_SECRET_KEY=LIVE_KEY,
            STRIPE_PRICE_ID="price_legacy",
        )
    )

    with pytest.raises(BillingLiveModeRefusedError):
        gateway.create_subscription_checkout(
            customer_email="x@example.com", client_reference_id="u1"
        )


@pytest.mark.usefixtures("plan_seed")
async def test_same_second_created_then_active_applies_the_active_status(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    real_gateway: StripeSdkGateway,
) -> None:
    """Issue #1723 review: a subscription's created (incomplete) and updated (active)
    events often share one Stripe second. The later one must still apply, or a paid
    subscription stays incomplete."""
    _ = real_gateway
    _, org = await _org(db_async, MembershipRole.ADMIN)
    row_id = await _row(db_async, org.id)
    now = int(time.time())
    created = _event(
        "evt_tie_incomplete",
        "customer.subscription.created",
        _subscription(row_id, sub_id="sub_tie_1", status="incomplete"),
        created=now,
    )
    updated = _event(
        "evt_tie_active",
        "customer.subscription.updated",
        _subscription(row_id, sub_id="sub_tie_1", status="active"),
        created=now,
    )
    assert (await _post_event(async_client, created)).status_code == 200

    response = await _post_event(async_client, updated)

    assert response.status_code == 200
    assert (await _fresh(db_async, row_id)).status == "active"
    assert len(await _recorded(db_async, "evt_tie_active")) == 1


@pytest.mark.usefixtures("plan_seed")
async def test_same_second_active_after_canceled_is_refused_by_the_state_machine(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    real_gateway: StripeSdkGateway,
) -> None:
    """A canceled row has no way out, so a same-second active event cannot revive it."""
    _ = real_gateway
    _, org = await _org(db_async, MembershipRole.ADMIN)
    row_id = await _row(
        db_async, org.id, status="active", stripe_subscription_id="sub_tie_2"
    )
    now = int(time.time())
    deleted = _event(
        "evt_tie_deleted",
        "customer.subscription.deleted",
        _subscription(row_id, sub_id="sub_tie_2", status="canceled"),
        created=now,
    )
    revived = _event(
        "evt_tie_revive",
        "customer.subscription.updated",
        _subscription(row_id, sub_id="sub_tie_2", status="active"),
        created=now,
    )
    assert (await _post_event(async_client, deleted)).status_code == 200

    response = await _post_event(async_client, revived)

    assert response.status_code == 200
    assert (await _fresh(db_async, row_id)).status == "canceled"


@pytest.mark.usefixtures("plan_seed")
async def test_event_older_than_the_retry_window_is_recorded_and_ignored(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    real_gateway: StripeSdkGateway,
) -> None:
    """Issue #1723 review: an event that names a row which does not exist and is more
    than two hours old (for example, another environment's row) is not retried for
    days. It is recorded and answered 200."""
    _ = real_gateway
    _, org = await _org(db_async, MembershipRole.ADMIN)
    row_id = uuid.uuid4()
    old = int(time.time()) - 3 * 3600
    event = _event(
        "evt_too_old_1",
        "customer.subscription.created",
        _subscription(row_id, sub_id="sub_too_old_1", status="active"),
        created=old,
    )

    response = await _post_event(async_client, event)

    assert response.status_code == 200
    assert len(await _recorded(db_async, "evt_too_old_1")) == 1
    assert await db_async.get(AppSubscription, row_id) is None
    _ = org


@pytest.mark.usefixtures("plan_seed")
async def test_live_mode_event_is_refused_and_not_recorded(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    real_gateway: StripeSdkGateway,
) -> None:
    """Issue #1723 item 4: while the product is test-only, a livemode event changes
    nothing and its id is not recorded, so a later retry can still be applied."""
    _ = real_gateway
    _, org = await _org(db_async, MembershipRole.ADMIN)
    row_id = await _row(db_async, org.id)
    event = _event(
        "evt_live_refused",
        "customer.subscription.created",
        _subscription(row_id, sub_id="sub_live_refused", status="active"),
        livemode=True,
    )

    response = await _post_event(async_client, event)

    assert response.status_code == 503
    assert response.json() == {"detail": "Only Stripe test mode is permitted"}
    row = await _fresh(db_async, row_id)
    assert row.status == "incomplete"
    assert row.stripe_subscription_id is None
    assert await _recorded(db_async, "evt_live_refused") == []


@pytest.mark.usefixtures("plan_seed")
async def test_event_for_a_row_not_written_yet_is_retried_and_not_recorded(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    real_gateway: StripeSdkGateway,
) -> None:
    """Issue #1723 item 5: when the row is not there yet, the id is not recorded and
    Stripe gets a non-2xx answer, so the same event is applied on the retry."""
    _ = real_gateway
    _, org = await _org(db_async, MembershipRole.ADMIN)
    row_id = uuid.uuid4()
    event = _event(
        "evt_not_yet",
        "customer.subscription.created",
        _subscription(row_id, sub_id="sub_not_yet", status="active"),
    )

    first = await _post_event(async_client, event)

    assert first.status_code == 503
    assert await _recorded(db_async, "evt_not_yet") == []

    await _row(db_async, org.id, row_id=row_id)
    retry = await _post_event(async_client, event)

    assert retry.status_code == 200
    assert (await _fresh(db_async, row_id)).status == "active"
    assert len(await _recorded(db_async, "evt_not_yet")) == 1


@pytest.mark.usefixtures("plan_seed")
async def test_checkout_completed_for_a_row_not_written_yet_is_retried(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    real_gateway: StripeSdkGateway,
) -> None:
    _ = real_gateway
    row_id = uuid.uuid4()
    event = _event(
        "evt_checkout_not_yet",
        "checkout.session.completed",
        {
            "id": "cs_test_not_yet",
            "object": "checkout.session",
            "client_reference_id": str(row_id),
            "metadata": {"app_subscription_id": str(row_id)},
            "subscription": "sub_not_yet_2",
        },
    )

    response = await _post_event(async_client, event)

    assert response.status_code == 503
    assert await _recorded(db_async, "evt_checkout_not_yet") == []


@pytest.mark.usefixtures("plan_seed")
async def test_event_for_an_unknown_subscription_without_our_metadata_is_recorded(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    real_gateway: StripeSdkGateway,
) -> None:
    """Another product's subscription on the same Stripe account is not ours to retry."""
    _ = real_gateway
    event = _event(
        "evt_foreign_sub",
        "customer.subscription.created",
        {"id": "sub_foreign_1", "object": "subscription", "status": "active"},
    )

    response = await _post_event(async_client, event)

    assert response.status_code == 200
    assert len(await _recorded(db_async, "evt_foreign_sub")) == 1


@pytest.mark.usefixtures("plan_seed")
async def test_webhook_locks_the_subscription_row_it_applies(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    real_gateway: StripeSdkGateway,
) -> None:
    """Issue #1723 item 3: every subscription lookup in the webhook takes a row lock,
    so a concurrent pair for one subscription waits instead of hitting a unique
    violation."""
    _ = real_gateway
    _, org = await _org(db_async, MembershipRole.ADMIN)
    row_id = await _row(db_async, org.id, stripe_subscription_id="sub_lock_1")
    statements: list[str] = []

    def record(
        _conn: object,
        _cursor: object,
        statement: str,
        _parameters: object,
        _context: object,
        _executemany: bool,
    ) -> None:
        if "billing.app_subscription" in statement:
            statements.append(statement)

    event.listen(async_engine.sync_engine, "before_cursor_execute", record)
    try:
        response = await _post_event(
            async_client,
            _event(
                "evt_lock_1",
                "customer.subscription.updated",
                _subscription(row_id, sub_id="sub_lock_1", status="active"),
            ),
        )
    finally:
        event.remove(async_engine.sync_engine, "before_cursor_execute", record)

    assert response.status_code == 200
    selects = [s for s in statements if s.lstrip().upper().startswith("SELECT")]
    assert selects
    assert all("FOR UPDATE" in s.upper() for s in selects)


def _retrieving_client(
    monkeypatch: pytest.MonkeyPatch, status: str, seen: list[str]
) -> None:
    class Sessions:
        # Same shape as the SDK: retrieve(session, params, options).
        def retrieve(
            self,
            session_id: str,
            _params: object = None,
            _options: object = None,
        ) -> SimpleNamespace:
            seen.append(session_id)
            return SimpleNamespace(
                id=session_id,
                status=status,
                url=f"https://checkout.stripe.com/c/pay/{session_id}",
                metadata={"extra_logins": "2", "premium": "true"},
            )

    def client(*_args: object, **_kwargs: object) -> SimpleNamespace:
        return SimpleNamespace(
            v1=SimpleNamespace(checkout=SimpleNamespace(sessions=Sessions()))
        )

    monkeypatch.setattr(stripe, "StripeClient", client)


def test_retrieve_returns_the_url_of_an_open_session(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    seen: list[str] = []
    _retrieving_client(monkeypatch, "open", seen)
    gateway = StripeSdkGateway(
        BillingConfig(_env_file=None, STRIPE_SECRET_KEY=TEST_KEY)
    )

    state = gateway.get_app_subscription_checkout(session_id="cs_open_1")

    assert state == CheckoutSessionState(
        id="cs_open_1",
        status="open",
        url="https://checkout.stripe.com/c/pay/cs_open_1",
        extra_logins=2,
        premium=True,
    )
    assert seen == ["cs_open_1"]


@pytest.mark.parametrize("status", ["expired", "complete"])
def test_retrieve_hides_the_url_once_the_session_is_not_open(
    monkeypatch: pytest.MonkeyPatch, status: str
) -> None:
    _retrieving_client(monkeypatch, status, [])
    gateway = StripeSdkGateway(
        BillingConfig(_env_file=None, STRIPE_SECRET_KEY=TEST_KEY)
    )

    state = gateway.get_app_subscription_checkout(session_id="cs_done_1")

    assert state.status == status
    assert state.url is None


def test_retrieve_refuses_a_live_key_before_any_call(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src.billing.exceptions import BillingLiveModeRefusedError

    def must_not_be_called(*_args: object, **_kwargs: object) -> None:
        raise AssertionError("a live key reached the Stripe client")

    monkeypatch.setattr(stripe, "StripeClient", must_not_be_called)
    gateway = StripeSdkGateway(
        BillingConfig(_env_file=None, STRIPE_SECRET_KEY=LIVE_KEY)
    )

    with pytest.raises(BillingLiveModeRefusedError):
        gateway.get_app_subscription_checkout(session_id="cs_live_1")


def _expiring_client(
    monkeypatch: pytest.MonkeyPatch, seen: list[str], error: Exception | None
) -> None:
    class Sessions:
        def expire(self, session_id: str) -> None:
            if error is not None:
                raise error
            seen.append(session_id)

    def client(*_args: object, **_kwargs: object) -> SimpleNamespace:
        return SimpleNamespace(
            v1=SimpleNamespace(checkout=SimpleNamespace(sessions=Sessions()))
        )

    monkeypatch.setattr(stripe, "StripeClient", client)


def test_expire_calls_stripe_with_the_session_id(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    seen: list[str] = []
    _expiring_client(monkeypatch, seen, None)
    gateway = StripeSdkGateway(
        BillingConfig(_env_file=None, STRIPE_SECRET_KEY=TEST_KEY)
    )

    gateway.expire_app_subscription_checkout(session_id="cs_open_1")

    assert seen == ["cs_open_1"]


def test_expire_turns_a_stripe_error_into_a_provider_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src.billing.exceptions import BillingProviderError

    _expiring_client(monkeypatch, [], stripe.APIConnectionError("network down"))
    gateway = StripeSdkGateway(
        BillingConfig(_env_file=None, STRIPE_SECRET_KEY=TEST_KEY)
    )

    with pytest.raises(BillingProviderError):
        gateway.expire_app_subscription_checkout(session_id="cs_open_1")


def test_expire_refuses_a_live_key_before_any_call(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def must_not_be_called(*_args: object, **_kwargs: object) -> None:
        raise AssertionError("a live key reached the Stripe client")

    monkeypatch.setattr(stripe, "StripeClient", must_not_be_called)
    gateway = StripeSdkGateway(
        BillingConfig(_env_file=None, STRIPE_SECRET_KEY=LIVE_KEY)
    )

    with pytest.raises(BillingLiveModeRefusedError):
        gateway.expire_app_subscription_checkout(session_id="cs_live_1")


# --- Transition table (no database) ------------------------------------------------


#: Every move the table declares (state, target), with state != target.
_DECLARED_MOVES = {
    (AppSubscriptionStatus.INCOMPLETE, AppSubscriptionStatus.ACTIVE),
    (AppSubscriptionStatus.PAST_DUE, AppSubscriptionStatus.ACTIVE),
    (AppSubscriptionStatus.UNPAID, AppSubscriptionStatus.ACTIVE),
    (AppSubscriptionStatus.ACTIVE, AppSubscriptionStatus.PAST_DUE),
    (AppSubscriptionStatus.UNPAID, AppSubscriptionStatus.PAST_DUE),
    (AppSubscriptionStatus.ACTIVE, AppSubscriptionStatus.UNPAID),
    (AppSubscriptionStatus.PAST_DUE, AppSubscriptionStatus.UNPAID),
    (AppSubscriptionStatus.INCOMPLETE, AppSubscriptionStatus.CANCELED),
    (AppSubscriptionStatus.ACTIVE, AppSubscriptionStatus.CANCELED),
    (AppSubscriptionStatus.PAST_DUE, AppSubscriptionStatus.CANCELED),
    (AppSubscriptionStatus.UNPAID, AppSubscriptionStatus.CANCELED),
}


@pytest.mark.parametrize("state", list(AppSubscriptionStatus))
@pytest.mark.parametrize("target", list(AppSubscriptionStatus))
def test_transition_table_allows_only_the_declared_moves(
    state: AppSubscriptionStatus, target: AppSubscriptionStatus
) -> None:
    if state is target:
        # Staying put is a no-op for the writer, never a refused move.
        assert transitions.can_move(state, target)
    else:
        assert transitions.can_move(state, target) is (
            (state, target) in _DECLARED_MOVES
        )


def test_a_canceled_subscription_has_no_way_out() -> None:
    for target in AppSubscriptionStatus:
        if target is AppSubscriptionStatus.CANCELED:
            continue
        assert not transitions.can_move(AppSubscriptionStatus.CANCELED, target)


# --- Migration rehearsal (inside a rolled-back transaction) -------------------------

REVISION = "billingappsubs20261122"


@pytest.fixture
async def before_migration(db_async: AsyncSession) -> AsyncGenerator[Any]:
    await db_async.rollback()
    require_owned_database(settings.POSTGRES_DB, os.environ)
    scripts = ScriptDirectory.from_config(Config("alembic.ini"))
    target = scripts.get_revision(REVISION)
    assert target is not None
    with history_turn(), engine.connect() as connection:
        transaction = connection.begin()
        try:
            connection.execute(text("SET LOCAL lock_timeout = '5s'"))
            connection.execute(text("SET LOCAL statement_timeout = '30s'"))
            context = MigrationContext.configure(connection)
            with Operations.context(context):
                for revision in scripts.iterate_revisions(
                    context.get_current_heads(), target.down_revision
                ):
                    revision.module.downgrade()
                yield connection, target.module
        finally:
            transaction.rollback()


def _exists(connection: Any, name: str) -> bool:
    return bool(
        connection.execute(text("SELECT to_regclass(:n)"), {"n": name}).scalar()
    )


def test_upgrade_creates_the_tables_and_seeds_the_bookings_price(
    before_migration: Any,
) -> None:
    connection, migration = before_migration
    assert not _exists(connection, "billing.app_subscription")

    migration.upgrade()

    for table in ("plan", "plan_price", "app_subscription", "stripe_event"):
        assert _exists(connection, f"billing.{table}")
    amount = connection.execute(
        text(
            "SELECT amount_minor FROM billing.plan_price "
            "WHERE plan_key = 'bookings-monthly' AND currency = 'XCD'"
        )
    ).scalar()
    assert amount == 3000
    column = connection.execute(
        text(
            "SELECT 1 FROM information_schema.columns WHERE table_schema = 'billing' "
            "AND table_name = 'customer' AND column_name = 'stripe_customer_id'"
        )
    ).scalar()
    assert column == 1


def test_partial_unique_index_allows_one_live_row_per_organisation_and_app(
    before_migration: Any,
) -> None:
    connection, migration = before_migration
    migration.upgrade()
    connection.execute(
        text(
            "INSERT INTO org.organisation (id, slug, name, kind, status, created_at, "
            "updated_at) VALUES ('org_appsub', 'appsub', 'App Sub', 'business', "
            "'active', now(), now())"
        )
    )

    def insert(status: str) -> None:
        connection.execute(
            text(
                "INSERT INTO billing.app_subscription (id, organisation_id, plan_key, "
                "app_key, channel, currency, status, cancel_at_period_end, created_at, "
                "updated_at) VALUES (gen_random_uuid(), 'org_appsub', 'bookings-monthly', "
                "'bookings', 'stripe', 'XCD', :status, false, now(), now())"
            ),
            {"status": status},
        )

    insert("active")
    savepoint = connection.begin_nested()
    with pytest.raises(DBAPIError):
        insert("incomplete")
    savepoint.rollback()
    insert("canceled")  # a canceled row does not count as live


def test_downgrade_drops_what_the_revision_added(before_migration: Any) -> None:
    connection, migration = before_migration
    migration.upgrade()
    migration.downgrade()

    assert not _exists(connection, "billing.app_subscription")
    assert not _exists(connection, "billing.plan")
    assert _exists(connection, "billing.customer")
    column = connection.execute(
        text(
            "SELECT 1 FROM information_schema.columns WHERE table_schema = 'billing' "
            "AND table_name = 'customer' AND column_name = 'stripe_customer_id'"
        )
    ).scalar()
    assert column is None


CHECKOUT_REVISION = "billingappcheckout20261122"


def test_checkout_session_column_is_added_and_removed(
    before_migration: Any,
) -> None:
    """Issue #1723 item 2: the pending row remembers its Checkout Session (additive)."""
    connection, migration = before_migration
    migration.upgrade()
    scripts = ScriptDirectory.from_config(Config("alembic.ini"))
    checkout = scripts.get_revision(CHECKOUT_REVISION)
    assert checkout is not None
    assert checkout.down_revision == REVISION

    def has_column() -> bool:
        return bool(
            connection.execute(
                text(
                    "SELECT 1 FROM information_schema.columns WHERE table_schema = "
                    "'billing' AND table_name = 'app_subscription' AND column_name = "
                    "'checkout_session_id'"
                )
            ).scalar()
        )

    checkout.module.upgrade()
    assert has_column()
    checkout.module.downgrade()
    assert not has_column()


BOUGHT_LOGINS_REVISION = "billingboughtlogins20261215"
BOUGHT_LOGINS_CHECK = "app_subscription_bought_logins_min_check"


def test_bought_logins_revision_round_trips(before_migration: Any) -> None:
    """#3460: upgrade, downgrade, upgrade again; the check keeps its model name."""
    connection, base = before_migration
    base.upgrade()
    scripts = ScriptDirectory.from_config(Config("alembic.ini"))
    mine = scripts.get_revision(BOUGHT_LOGINS_REVISION)
    assert mine is not None
    # Only the revisions that touch the table; the others in between do not matter here.
    checkout = scripts.get_revision(CHECKOUT_REVISION)
    assert checkout is not None
    checkout.module.upgrade()
    mine.module.upgrade()

    def check_exists() -> bool:
        return bool(
            connection.execute(
                text(
                    "SELECT 1 FROM pg_constraint WHERE conname = :n AND conrelid = "
                    "'billing.app_subscription'::regclass"
                ),
                {"n": BOUGHT_LOGINS_CHECK},
            ).scalar()
        )

    assert check_exists()
    mine.module.downgrade()
    assert not check_exists()
    mine.module.upgrade()
    assert check_exists()


# --- Live-mode switch (ADR-0065 "Going live") ---------------------------------------
# BILLING_STRIPE_LIVE_ENABLED is OFF by default. Off: test keys only and live events
# refused (today's behaviour). On: live keys only and live events only. A mixed state
# (for example a test key with the switch on) fails closed, and nothing reaches Stripe.

LIVE_KEY_OK = "sk_live_app_subscriptions"
TEST_MODE_REFUSAL = "Only Stripe test mode is permitted"
LIVE_KEY_REFUSAL = "Live mode is on: only a live Stripe key is accepted"
LIVE_EVENT_REFUSAL = "Live mode is on: only live-mode Stripe events are accepted"


class _StripeSpy:
    """Stands in for the Stripe SDK client: records each client constructed (with its
    API key) and each Checkout Session create. Nothing is sent."""

    def __init__(self) -> None:
        self.api_keys: list[str] = []
        self.creates: list[dict[str, Any]] = []


@pytest.fixture
def stripe_spy(monkeypatch: pytest.MonkeyPatch) -> _StripeSpy:
    spy = _StripeSpy()

    class Sessions:
        def create(
            self, params: dict[str, Any], _options: dict[str, Any] | None = None
        ) -> SimpleNamespace:
            spy.creates.append(params)
            return SimpleNamespace(
                id="cs_test_mode_switch",
                url="https://checkout.stripe.com/c/pay/cs_test_mode_switch",
            )

    def client(*args: object, **_kwargs: object) -> SimpleNamespace:
        spy.api_keys.append(str(args[0]))
        return SimpleNamespace(
            v1=SimpleNamespace(checkout=SimpleNamespace(sessions=Sessions()))
        )

    monkeypatch.setattr(stripe, "StripeClient", client)
    return spy


def _legacy_gateway(*, live_enabled: bool, key: str) -> StripeSdkGateway:
    return StripeSdkGateway(
        BillingConfig(
            _env_file=None,
            STRIPE_SECRET_KEY=key,
            STRIPE_PRICE_ID="price_legacy",
            STRIPE_LIVE_ENABLED=live_enabled,
        )
    )


def _app_checkout(gateway: StripeSdkGateway) -> None:
    gateway.create_app_subscription_checkout(
        subscription_id=str(uuid.uuid4()),
        organisation_id=str(uuid.uuid4()),
        plan_key=PLAN,
        app_key="bookings",
        price_id=PRICE_ID,
        customer_id=None,
        customer_email="owner@example.com",
        trial_period_days=None,
        success_url="https://example.com/ok",
        cancel_url="https://example.com/cancel",
    )


@pytest.mark.parametrize(
    ("live_enabled", "key", "sends"),
    [
        (False, TEST_KEY, True),
        (False, LIVE_KEY_OK, False),
        (True, TEST_KEY, False),
        (True, LIVE_KEY_OK, True),
        (True, "rk_live_xyz", False),
    ],
)
def test_app_checkout_key_matrix(
    stripe_spy: _StripeSpy, live_enabled: bool, key: str, sends: bool
) -> None:
    """Switch x key: only the key that matches the switch reaches the SDK."""
    gateway = _real_gateway_for_matrix(live_enabled=live_enabled, key=key)
    if sends:
        _app_checkout(gateway)
        assert stripe_spy.api_keys == [key]
        assert len(stripe_spy.creates) == 1
    else:
        with pytest.raises(BillingLiveModeRefusedError):
            _app_checkout(gateway)
        assert stripe_spy.api_keys == []
        assert stripe_spy.creates == []


def _real_gateway_for_matrix(*, live_enabled: bool, key: str) -> StripeSdkGateway:
    return StripeSdkGateway(
        BillingConfig(
            _env_file=None,
            STRIPE_SECRET_KEY=key,
            STRIPE_WEBHOOK_SECRET=WEBHOOK_SECRET,
            STRIPE_LIVE_ENABLED=live_enabled,
        )
    )


@pytest.mark.parametrize(
    ("live_enabled", "key", "sends"),
    [
        (False, TEST_KEY, True),
        (False, LIVE_KEY_OK, False),
        (True, TEST_KEY, False),
        (True, LIVE_KEY_OK, False),
    ],
)
def test_legacy_checkout_is_test_only_in_every_mode(
    stripe_spy: _StripeSpy, live_enabled: bool, key: str, sends: bool
) -> None:
    """The invoicing-era route creates no app subscription row, so it never runs with
    live mode on (ADR-0065: removed or moved before live mode)."""
    gateway = _legacy_gateway(live_enabled=live_enabled, key=key)
    if sends:
        gateway.create_subscription_checkout(
            customer_email="x@example.com", client_reference_id="u1"
        )
        assert stripe_spy.api_keys == [key]
    else:
        with pytest.raises(BillingLiveModeRefusedError):
            gateway.create_subscription_checkout(
                customer_email="x@example.com", client_reference_id="u1"
            )
        assert stripe_spy.api_keys == []
        assert stripe_spy.creates == []


@pytest.mark.usefixtures("plan_seed")
@pytest.mark.parametrize(
    ("live_enabled", "key", "status", "detail"),
    [
        (False, TEST_KEY, 201, None),
        (False, LIVE_KEY_OK, 503, TEST_MODE_REFUSAL),
        (True, TEST_KEY, 503, LIVE_KEY_REFUSAL),
        (True, LIVE_KEY_OK, 201, None),
    ],
)
async def test_checkout_route_key_matrix(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    stripe_spy: _StripeSpy,
    live_enabled: bool,
    key: str,
    status: int,
    detail: str | None,
) -> None:
    user, org = await _org(db_async, MembershipRole.ADMIN)
    _real_gateway(STRIPE_SECRET_KEY=key, STRIPE_LIVE_ENABLED=live_enabled)

    response = await async_client.post(
        f"{API}/checkout", json={"plan_key": PLAN}, headers=headers_for(user, org.id)
    )

    assert response.status_code == status
    if detail is None:
        assert stripe_spy.api_keys == [key]
        assert len(stripe_spy.creates) == 1
    else:
        assert response.json() == {"detail": detail}
        assert stripe_spy.api_keys == []
        rows = await db_async.scalars(
            select(AppSubscription).where(AppSubscription.organisation_id == org.id)
        )
        assert rows.all() == []
    app.dependency_overrides.pop(get_stripe_gateway, None)


@pytest.mark.usefixtures("plan_seed")
@pytest.mark.parametrize(
    ("live_enabled", "livemode", "applied", "detail"),
    [
        (False, False, True, None),
        (False, True, False, TEST_MODE_REFUSAL),
        (False, None, True, None),
        (True, True, True, None),
        (True, False, False, LIVE_EVENT_REFUSAL),
        (True, None, False, LIVE_EVENT_REFUSAL),
    ],
)
async def test_webhook_livemode_matrix(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    live_enabled: bool,
    livemode: bool | None,
    applied: bool,
    detail: str | None,
) -> None:
    """Switch x event mode: a refused event is answered 503 and nothing is written,
    not even the event id, so a later delivery can still be applied."""
    _real_gateway(STRIPE_LIVE_ENABLED=live_enabled)
    _, org = await _org(db_async, MembershipRole.ADMIN)
    row_id = await _row(db_async, org.id)
    event_id = f"evt_matrix_{live_enabled}_{livemode}"
    event = _event(
        event_id,
        "customer.subscription.created",
        _subscription(row_id, sub_id=f"sub_{event_id}", status="active"),
        livemode=bool(livemode),
    )
    if livemode is None:
        del event["livemode"]

    response = await _post_event(async_client, event)

    row = await _fresh(db_async, row_id)
    recorded = await _recorded(db_async, event_id)
    if applied:
        assert response.status_code == 200
        assert row.status == "active"
        assert len(recorded) == 1
    else:
        assert response.status_code == 503
        assert response.json() == {"detail": detail}
        assert row.status == "incomplete"
        assert row.stripe_subscription_id is None
        assert recorded == []
    app.dependency_overrides.pop(get_stripe_gateway, None)


# --- Bookings seats and Premium (#2898) ---------------------------------------------

EXTRA_ID = "price_test_bookings_extra_login_xcd"
PREMIUM_ID = "price_test_bookings_premium_xcd"


@pytest.fixture
def seat_prices(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        billing_settings,
        "STRIPE_PRICES",
        {
            f"{PLAN}:XCD": PRICE_ID,
            "bookings-monthly-extra-login:XCD": EXTRA_ID,
            "bookings-monthly-premium:XCD": PREMIUM_ID,
        },
    )


@pytest.mark.usefixtures("plan_seed", "seat_prices")
@pytest.mark.parametrize(
    ("logins", "premium", "items"),
    [
        (1, False, [(PRICE_ID, 1)]),
        (2, False, [(PRICE_ID, 1), (EXTRA_ID, 1)]),
        (5, True, [(PRICE_ID, 1), (EXTRA_ID, 4), (PREMIUM_ID, 1)]),
        (1, True, [(PRICE_ID, 1), (PREMIUM_ID, 1)]),
    ],
)
async def test_checkout_bills_extra_logins_as_quantity_and_premium_flat(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    recorded_stripe: list[dict[str, Any]],
    real_gateway: StripeSdkGateway,
    logins: int,
    premium: bool,
    items: list[tuple[str, int]],
) -> None:
    _ = real_gateway
    user, org = await _org(db_async, MembershipRole.OWNER)

    response = await async_client.post(
        f"{API}/checkout",
        json={"plan_key": PLAN, "staff_logins": logins, "premium": premium},
        headers=headers_for(user, org.id),
    )

    assert response.status_code == 201
    params = recorded_stripe[0]
    assert params["line_items"] == [
        {"price": price, "quantity": quantity} for price, quantity in items
    ]
    assert ("premium" in params["metadata"]) is premium
    stored = await db_async.scalar(
        select(AppSubscription.bought_logins).where(
            AppSubscription.organisation_id == org.id
        )
    )
    assert stored == logins
    if logins > 1:
        assert params["metadata"]["extra_logins"] == str(logins - 1)
    else:
        assert "extra_logins" not in params["metadata"]


@pytest.mark.usefixtures("plan_seed")
@pytest.mark.parametrize(
    "body",
    [{"staff_logins": 3}, {"premium": True}],
)
async def test_seats_without_a_configured_price_are_503_before_stripe(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    fake_gateway: FakeAppGateway,
    body: dict[str, Any],
) -> None:
    # Only the base price is configured: asking for seats or Premium must not
    # silently charge the base alone.
    user, org = await _org(db_async, MembershipRole.OWNER)

    response = await async_client.post(
        f"{API}/checkout",
        json={"plan_key": PLAN, **body},
        headers=headers_for(user, org.id),
    )

    assert response.status_code == 503
    assert fake_gateway.calls == []


@pytest.mark.usefixtures("plan_seed", "seat_prices")
@pytest.mark.parametrize("logins", [0, 101])
async def test_staff_login_count_is_bounded(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    fake_gateway: FakeAppGateway,
    logins: int,
) -> None:
    user, org = await _org(db_async, MembershipRole.OWNER)

    response = await async_client.post(
        f"{API}/checkout",
        json={"plan_key": PLAN, "staff_logins": logins},
        headers=headers_for(user, org.id),
    )

    assert response.status_code == 422
    assert fake_gateway.calls == []


@pytest.mark.usefixtures("plan_seed", "seat_prices")
async def test_repeat_checkout_with_the_same_options_resumes_the_session(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    fake_gateway: FakeAppGateway,
) -> None:
    user, org = await _org(db_async, MembershipRole.OWNER)
    headers = headers_for(user, org.id)
    body = {"plan_key": PLAN, "staff_logins": 3, "premium": True}
    first = await async_client.post(f"{API}/checkout", json=body, headers=headers)
    second = await async_client.post(f"{API}/checkout", json=body, headers=headers)

    assert second.json() == first.json()
    assert len(fake_gateway.calls) == 1
    assert fake_gateway.expired == []


@pytest.mark.usefixtures("plan_seed", "seat_prices")
async def test_repeat_checkout_with_other_options_replaces_the_session(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    fake_gateway: FakeAppGateway,
) -> None:
    # Quoted 1 login, then 5 logins and Premium: the old session must not be resumed.
    user, org = await _org(db_async, MembershipRole.OWNER)
    headers = headers_for(user, org.id)
    first = await async_client.post(
        f"{API}/checkout", json={"plan_key": PLAN}, headers=headers
    )
    second = await async_client.post(
        f"{API}/checkout",
        json={"plan_key": PLAN, "staff_logins": 5, "premium": True},
        headers=headers,
    )

    assert second.status_code == 201
    assert second.json()["id"] != first.json()["id"]
    assert fake_gateway.expired == ["cs_test_app_fake_1"]
    assert fake_gateway.calls[1]["extra_login_quantity"] == 4
    assert fake_gateway.calls[1]["premium_price_id"] == PREMIUM_ID
    old = await _fresh(db_async, uuid.UUID(first.json()["id"]))
    new = await _fresh(db_async, uuid.UUID(second.json()["id"]))
    assert old.status == "canceled"
    assert new.status == "incomplete"
    assert new.checkout_session_id == "cs_test_app_fake_2"


@pytest.mark.usefixtures("plan_seed", "seat_prices")
async def test_options_on_another_plan_are_refused_with_422(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    fake_gateway: FakeAppGateway,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    other = "other-monthly"
    db_async.add(
        Plan(
            key=other,
            app_key="other",
            interval="month",
            active=True,
            name="Other monthly",
        )
    )
    await db_async.flush()
    db_async.add(PlanPrice(plan_key=other, currency="XCD", amount_minor=1000))
    await db_async.commit()
    monkeypatch.setitem(
        billing_settings.STRIPE_PRICES, f"{other}:XCD", "price_test_other_xcd"
    )
    user, org = await _org(db_async, MembershipRole.OWNER)

    response = await async_client.post(
        f"{API}/checkout",
        json={"plan_key": other, "staff_logins": 2},
        headers=headers_for(user, org.id),
    )

    assert response.status_code == 422
    assert fake_gateway.calls == []


PREMIUM_PRICE_ID = "price_test_bookings_premium_xcd"


def _items(*price_ids: str) -> dict[str, Any]:
    return {
        "data": [
            {"id": f"si_test_{n}", "price": {"id": price_id}}
            for n, price_id in enumerate(price_ids)
        ]
    }


@pytest.fixture
def premium_prices(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        billing_settings,
        "STRIPE_PRICES",
        {f"{PLAN}:XCD": PRICE_ID, f"{PLAN}-premium:XCD": PREMIUM_PRICE_ID},
    )


async def _send(
    client: httpx.AsyncClient,
    db: AsyncSession,
    row_id: uuid.UUID,
    event_id: str,
    created: int,
    *,
    price_ids: tuple[str, ...] | None,
    status: str = "active",
    event_type: str = "customer.subscription.updated",
    metadata_premium: bool = False,
) -> bool:
    obj = _subscription(row_id, sub_id="sub_premium_1", status=status)
    if price_ids is not None:
        obj["items"] = _items(*price_ids)
    if metadata_premium:
        obj["metadata"]["premium"] = "true"
    response = await _post_event(
        client, _event(event_id, event_type, obj, created=created)
    )
    assert response.status_code == 200
    return (await _fresh(db, row_id)).premium


@pytest.mark.usefixtures("plan_seed", "premium_prices")
async def test_items_decide_premium_and_dropping_the_item_clears_it(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    real_gateway: StripeSdkGateway,
) -> None:
    _ = real_gateway
    _, org = await _org(db_async, MembershipRole.ADMIN)
    row_id = await _row(db_async, org.id)
    now = int(time.time())
    both = (PRICE_ID, PREMIUM_PRICE_ID)
    sent = await _send(async_client, db_async, row_id, "evt_p_1", now, price_ids=both)
    assert sent is True
    # Checkout metadata still says premium, but the item is gone: cleared.
    sent = await _send(
        async_client,
        db_async,
        row_id,
        "evt_p_2",
        now + 10,
        price_ids=(PRICE_ID,),
        metadata_premium=True,
    )
    assert sent is False


@pytest.mark.usefixtures("plan_seed", "premium_prices")
async def test_metadata_alone_never_grants_premium(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    real_gateway: StripeSdkGateway,
) -> None:
    _ = real_gateway
    _, org = await _org(db_async, MembershipRole.ADMIN)
    row_id = await _row(db_async, org.id)
    assert (
        await _send(
            async_client,
            db_async,
            row_id,
            "evt_p_3",
            int(time.time()),
            price_ids=None,
            metadata_premium=True,
        )
        is False
    )


@pytest.mark.usefixtures("plan_seed", "premium_prices")
async def test_an_event_without_items_keeps_the_stored_flag(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    real_gateway: StripeSdkGateway,
) -> None:
    _ = real_gateway
    _, org = await _org(db_async, MembershipRole.ADMIN)
    row_id = await _row(db_async, org.id)
    now = int(time.time())
    both = (PRICE_ID, PREMIUM_PRICE_ID)
    await _send(async_client, db_async, row_id, "evt_p_4", now, price_ids=both)
    assert (
        await _send(async_client, db_async, row_id, "evt_p_5", now + 10, price_ids=None)
        is True
    )


@pytest.mark.usefixtures("plan_seed", "premium_prices")
async def test_a_trial_has_the_base_plan_but_not_premium(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    real_gateway: StripeSdkGateway,
) -> None:
    _ = real_gateway
    _, org = await _org(db_async, MembershipRole.ADMIN)
    row_id = await _row(db_async, org.id)
    now = int(time.time())
    both = (PRICE_ID, PREMIUM_PRICE_ID)
    trial = await _send(
        async_client,
        db_async,
        row_id,
        "evt_p_6",
        now,
        price_ids=both,
        status="trialing",
    )
    assert trial is False
    assert (await _fresh(db_async, row_id)).status == "active"
    paid = await _send(
        async_client, db_async, row_id, "evt_p_7", now + 10, price_ids=both
    )
    assert paid is True


@pytest.mark.usefixtures("plan_seed", "premium_prices")
async def test_premium_is_granted_only_by_active_never_by_past_due(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    real_gateway: StripeSdkGateway,
) -> None:
    _ = real_gateway
    both = (PRICE_ID, PREMIUM_PRICE_ID)
    now = int(time.time())

    # Trial, then the first charge fails: past_due never paid, so no Premium (#3536).
    _, org = await _org(db_async, MembershipRole.ADMIN)
    row_id = await _row(db_async, org.id)
    trial = await _send(
        async_client,
        db_async,
        row_id,
        "evt_pd_1",
        now,
        price_ids=both,
        status="trialing",
    )
    unpaid = await _send(
        async_client,
        db_async,
        row_id,
        "evt_pd_2",
        now + 10,
        price_ids=both,
        status="past_due",
    )
    assert (trial, unpaid) == (False, False)
    # Dunning ends with a payment: active grants it.
    granted = await _send(
        async_client, db_async, row_id, "evt_pd_3", now + 20, price_ids=both
    )
    assert granted is True

    # A paying business that falls into past_due keeps what it had.
    kept = await _send(
        async_client,
        db_async,
        row_id,
        "evt_pd_4",
        now + 30,
        price_ids=both,
        status="past_due",
    )
    assert kept is True
    # But dropping the item while past_due still clears it.
    dropped = await _send(
        async_client,
        db_async,
        row_id,
        "evt_pd_5",
        now + 40,
        price_ids=(PRICE_ID,),
        status="past_due",
    )
    assert dropped is False


@pytest.mark.usefixtures("plan_seed", "premium_prices")
async def test_a_same_second_tie_keeps_the_stored_flag(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    real_gateway: StripeSdkGateway,
) -> None:
    _ = real_gateway
    _, org = await _org(db_async, MembershipRole.ADMIN)
    row_id = await _row(db_async, org.id)
    now = int(time.time())
    both = (PRICE_ID, PREMIUM_PRICE_ID)
    await _send(async_client, db_async, row_id, "evt_p_8", now, price_ids=both)
    tied = await _send(
        async_client, db_async, row_id, "evt_p_9", now, price_ids=(PRICE_ID,)
    )
    assert tied is True
    # The next event, a second later, settles it.
    later = await _send(
        async_client, db_async, row_id, "evt_p_10", now + 1, price_ids=(PRICE_ID,)
    )
    assert later is False


@pytest.mark.usefixtures("plan_seed", "premium_prices")
async def test_an_older_event_cannot_change_the_flag(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    real_gateway: StripeSdkGateway,
) -> None:
    _ = real_gateway
    _, org = await _org(db_async, MembershipRole.ADMIN)
    row_id = await _row(db_async, org.id)
    now = int(time.time())
    await _send(
        async_client,
        db_async,
        row_id,
        "evt_p_11",
        now,
        price_ids=(PRICE_ID, PREMIUM_PRICE_ID),
    )
    older = await _send(
        async_client, db_async, row_id, "evt_p_12", now - 60, price_ids=(PRICE_ID,)
    )
    assert older is True


@pytest.mark.usefixtures("plan_seed", "premium_prices")
async def test_invoice_events_never_change_the_flag(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    real_gateway: StripeSdkGateway,
) -> None:
    _ = real_gateway
    _, org = await _org(db_async, MembershipRole.ADMIN)
    row_id = await _row(db_async, org.id)
    now = int(time.time())
    await _send(
        async_client,
        db_async,
        row_id,
        "evt_p_13",
        now,
        price_ids=(PRICE_ID, PREMIUM_PRICE_ID),
    )
    response = await _post_event(
        async_client,
        _event(
            "evt_p_14",
            "invoice.payment_failed",
            {"subscription": "sub_premium_1", "metadata": {}},
            created=now + 10,
        ),
    )
    assert response.status_code == 200
    assert (await _fresh(db_async, row_id)).premium is True


@pytest.mark.usefixtures("plan_seed", "premium_prices")
@pytest.mark.parametrize(
    "stripe_status",
    ["canceled", "unpaid", "paused", "incomplete", "trialing"],
)
async def test_only_active_keeps_premium_through_a_status_that_is_not_paying(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    real_gateway: StripeSdkGateway,
    stripe_status: str,
) -> None:
    """Every status except ``active`` and a dunning ``past_due`` clears Premium, even
    while the Premium item is still on the subscription (#2898, #3536)."""
    _ = real_gateway
    both = (PRICE_ID, PREMIUM_PRICE_ID)
    now = int(time.time())
    _, org = await _org(db_async, MembershipRole.ADMIN)
    row_id = await _row(db_async, org.id)
    assert await _send(async_client, db_async, row_id, "evt_st_1", now, price_ids=both)
    cleared = await _send(
        async_client,
        db_async,
        row_id,
        "evt_st_2",
        now + 10,
        price_ids=both,
        status=stripe_status,
    )
    assert cleared is False


@pytest.mark.usefixtures("plan_seed", "premium_prices")
async def test_deleting_a_subscription_clears_premium_even_with_the_item(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    real_gateway: StripeSdkGateway,
) -> None:
    _ = real_gateway
    both = (PRICE_ID, PREMIUM_PRICE_ID)
    now = int(time.time())
    _, org = await _org(db_async, MembershipRole.ADMIN)
    row_id = await _row(db_async, org.id)
    assert await _send(
        async_client, db_async, row_id, "evt_del_p1", now, price_ids=both
    )
    obj = _subscription(row_id, sub_id="sub_premium_1", status="canceled")
    obj["items"] = _items(*both)
    response = await _post_event(
        async_client,
        _event(
            "evt_del_p2",
            "customer.subscription.deleted",
            obj,
            created=now + 10,
        ),
    )
    assert response.status_code == 200
    fresh = await _fresh(db_async, row_id)
    assert (fresh.status, fresh.premium) == ("canceled", False)


@pytest.mark.usefixtures("plan_seed", "premium_prices")
async def test_a_refused_active_event_on_a_canceled_row_does_not_grant_premium(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    real_gateway: StripeSdkGateway,
) -> None:
    """A canceled row is terminal: the transition table refuses a later ``active``
    event, and the stored Premium flag must not be turned on by that refused event."""
    _ = real_gateway
    both = (PRICE_ID, PREMIUM_PRICE_ID)
    now = int(time.time())
    _, org = await _org(db_async, MembershipRole.ADMIN)
    row_id = await _row(db_async, org.id)
    await _send(async_client, db_async, row_id, "evt_term_1", now, price_ids=both)
    await _send(
        async_client,
        db_async,
        row_id,
        "evt_term_2",
        now + 10,
        price_ids=both,
        status="canceled",
    )
    refused = await _send(
        async_client, db_async, row_id, "evt_term_3", now + 20, price_ids=both
    )
    fresh = await _fresh(db_async, row_id)
    assert (fresh.status, refused) == ("canceled", False)


@pytest.mark.usefixtures("plan_seed", "seat_prices")
async def test_repeat_checkout_when_expiring_fails_keeps_the_pending_row(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    fake_gateway: FakeAppGateway,
) -> None:
    from src.billing.exceptions import BillingProviderError

    user, org = await _org(db_async, MembershipRole.OWNER)
    headers = headers_for(user, org.id)
    first = await async_client.post(
        f"{API}/checkout", json={"plan_key": PLAN}, headers=headers
    )
    fake_gateway.expire_error = BillingProviderError()
    second = await async_client.post(
        f"{API}/checkout",
        json={"plan_key": PLAN, "staff_logins": 5},
        headers=headers,
    )

    assert second.status_code == 502
    assert len(fake_gateway.calls) == 1
    old = await _fresh(db_async, uuid.UUID(first.json()["id"]))
    assert old.status == "incomplete"
