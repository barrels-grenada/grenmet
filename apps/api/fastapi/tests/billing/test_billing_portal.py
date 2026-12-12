"""Manage billing (ADR-0065): the Stripe Customer Portal session and the webhook
fields the portal changes (cancel at period end, cancelled).

The route tests use a fake gateway; the gateway tests replace the Stripe client. No
test reaches Stripe.
"""

# ruff: noqa: F401, F811  (sibling-module pytest fixtures: registered by import, requested by name)

from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
import stripe
from sqlalchemy.ext.asyncio import AsyncSession

from src.billing import gateway as gateway_module
from src.billing.config import BillingConfig
from src.billing.exceptions import (
    BillingLiveModeRefusedError,
    BillingProviderError,
)
from src.billing.gateway import StripeSdkGateway
from src.billing.models import Customer
from src.bookings.config import bookings_settings
from src.organisations.models import MembershipRole
from tests.billing.test_app_subscriptions import (
    API,
    TEST_KEY,
    WEBHOOK,
    FakeAppGateway,
    _event,
    _fresh,
    _org,
    _post_event,
    _price_config,
    _row,
    _subscription,
    fake_gateway,
    plan_seed,
    real_gateway,
)
from tests.factories import make_user
from tests.organisations.support import headers_for, make_org

PORTAL = "/api/v1/billing/org/portal-session"
BOOKINGS_BASE = "https://studio.example.test"
PORTAL_URL = "https://billing.stripe.com/p/session/test_fake_portal"


@pytest.fixture
def studio_address(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(bookings_settings, "APP_URL", BOOKINGS_BASE)


async def _customer(
    db: AsyncSession, organisation_id: str, stripe_customer_id: str | None
) -> None:
    db.add(
        Customer(
            organisation_id=organisation_id,
            billing_email="billing@example.test",
            stripe_customer_id=stripe_customer_id,
        )
    )
    await db.commit()


# --- The route ----------------------------------------------------------------------


@pytest.mark.usefixtures("studio_address")
@pytest.mark.parametrize("role", [MembershipRole.ADMIN, MembershipRole.OWNER])
async def test_admin_and_owner_get_the_portal_for_their_own_customer(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    fake_gateway: FakeAppGateway,
    role: MembershipRole,
) -> None:
    user, org = await _org(db_async, role)
    await _customer(db_async, org.id, "cus_own_org")

    response = await async_client.post(PORTAL, headers=headers_for(user, org.id))

    assert response.status_code == 201
    assert response.json() == {"url": PORTAL_URL}
    assert fake_gateway.portal_calls == [
        {
            "customer_id": "cus_own_org",
            "return_url": f"{BOOKINGS_BASE}/studio/{org.slug}/plan",
        }
    ]


@pytest.mark.usefixtures("studio_address")
async def test_return_url_and_customer_cannot_come_from_the_request(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    fake_gateway: FakeAppGateway,
) -> None:
    user, org = await _org(db_async, MembershipRole.ADMIN)
    await _customer(db_async, org.id, "cus_own_org")

    response = await async_client.post(
        PORTAL,
        json={"return_url": "https://evil.example", "customer_id": "cus_other"},
        headers=headers_for(user, org.id),
    )

    assert response.status_code == 201
    assert fake_gateway.portal_calls[0]["customer_id"] == "cus_own_org"
    assert fake_gateway.portal_calls[0]["return_url"].startswith(BOOKINGS_BASE)


@pytest.mark.usefixtures("studio_address")
async def test_member_is_refused_with_403_and_no_portal_is_made(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    fake_gateway: FakeAppGateway,
) -> None:
    user, org = await _org(db_async, MembershipRole.MEMBER)
    await _customer(db_async, org.id, "cus_own_org")

    response = await async_client.post(PORTAL, headers=headers_for(user, org.id))

    assert response.status_code == 403
    assert fake_gateway.portal_calls == []


@pytest.mark.usefixtures("studio_address")
async def test_outsider_superuser_gets_404_with_no_bypass(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    fake_gateway: FakeAppGateway,
) -> None:
    _, org = await _org(db_async, MembershipRole.OWNER)
    await _customer(db_async, org.id, "cus_own_org")
    outsider = await make_user(db_async, superuser=True)

    response = await async_client.post(PORTAL, headers=headers_for(outsider, org.id))

    assert response.status_code == 404
    assert fake_gateway.portal_calls == []


@pytest.mark.usefixtures("studio_address")
async def test_another_organisations_id_never_opens_its_portal(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    fake_gateway: FakeAppGateway,
) -> None:
    user, own_org = await _org(db_async, MembershipRole.ADMIN)
    await _customer(db_async, own_org.id, "cus_own_org")
    other_org = await make_org(db_async, "Someone Else Co", members=())
    await _customer(db_async, other_org.id, "cus_other_org")

    response = await async_client.post(PORTAL, headers=headers_for(user, other_org.id))

    assert response.status_code == 404
    assert fake_gateway.portal_calls == []


@pytest.mark.usefixtures("studio_address")
async def test_no_billing_account_yet_is_409(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    fake_gateway: FakeAppGateway,
) -> None:
    user, org = await _org(db_async, MembershipRole.ADMIN)

    response = await async_client.post(PORTAL, headers=headers_for(user, org.id))

    assert response.status_code == 409
    assert "Start the plan first" in response.json()["detail"]
    assert fake_gateway.portal_calls == []


@pytest.mark.usefixtures("studio_address")
async def test_customer_without_a_stripe_id_is_409(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    fake_gateway: FakeAppGateway,
) -> None:
    user, org = await _org(db_async, MembershipRole.ADMIN)
    await _customer(db_async, org.id, None)

    response = await async_client.post(PORTAL, headers=headers_for(user, org.id))

    assert response.status_code == 409
    assert fake_gateway.portal_calls == []


@pytest.mark.usefixtures("studio_address")
async def test_stripe_error_is_a_502_with_a_plain_message(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    fake_gateway: FakeAppGateway,
) -> None:
    user, org = await _org(db_async, MembershipRole.ADMIN)
    await _customer(db_async, org.id, "cus_own_org")
    fake_gateway.portal_error = BillingProviderError(
        "Stripe billing portal request failed"
    )

    response = await async_client.post(PORTAL, headers=headers_for(user, org.id))

    assert response.status_code == 502
    assert response.json()["detail"] == "Stripe billing portal request failed"


async def test_no_studio_address_is_a_503_and_no_portal_is_made(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    fake_gateway: FakeAppGateway,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(bookings_settings, "APP_URL", "")
    user, org = await _org(db_async, MembershipRole.ADMIN)
    await _customer(db_async, org.id, "cus_own_org")

    response = await async_client.post(PORTAL, headers=headers_for(user, org.id))

    assert response.status_code == 503
    assert fake_gateway.portal_calls == []


# --- The Stripe adapter (the real gateway, Stripe client replaced) ----------------


@pytest.fixture(autouse=True)
def _reset_portal_config_cache() -> None:
    gateway_module._portal_config_ids.clear()


def _portal_client(
    monkeypatch: pytest.MonkeyPatch,
    *,
    error: Exception | None = None,
    existing: list[SimpleNamespace] | None = None,
    config_error: Exception | None = None,
    session_errors: list[Exception] | None = None,
    pages: list[list[SimpleNamespace]] | None = None,
) -> SimpleNamespace:
    """A fake Stripe client. ``calls`` are session requests, ``created`` the
    configurations created, ``lists`` the number of list calls."""
    state = SimpleNamespace(calls=[], created=[], lists=0, list_params=[])
    queued = list(session_errors or [])

    class Sessions:
        def create(
            self, params: dict[str, Any], _options: dict[str, Any] | None = None
        ) -> SimpleNamespace:
            state.calls.append(params)
            if queued:
                raise queued.pop(0)
            if error is not None:
                raise error
            return SimpleNamespace(url=PORTAL_URL)

    class Configurations:
        def list(self, params: dict[str, Any]) -> SimpleNamespace:
            state.lists += 1
            state.list_params.append(params)
            if config_error is not None:
                raise config_error

            def every_item() -> Any:
                # Like Stripe's auto-paging iterator: every page, in order, and only
                # the configurations the ``active`` filter allows.
                for page in pages if pages is not None else [existing or []]:
                    for item in page:
                        if params.get("active") and not getattr(item, "active", True):
                            continue
                        yield item

            return SimpleNamespace(auto_paging_iter=every_item)

        def create(self, params: dict[str, Any]) -> SimpleNamespace:
            state.created.append(params)
            return SimpleNamespace(id="bpc_new")

    def client(*_args: object, **_kwargs: object) -> SimpleNamespace:
        return SimpleNamespace(
            v1=SimpleNamespace(
                billing_portal=SimpleNamespace(
                    sessions=Sessions(), configurations=Configurations()
                )
            )
        )

    monkeypatch.setattr(stripe, "StripeClient", client)
    return state


def _gateway() -> StripeSdkGateway:
    return StripeSdkGateway(BillingConfig(_env_file=None, STRIPE_SECRET_KEY=TEST_KEY))


def _open_portal(gateway: StripeSdkGateway) -> str:
    return gateway.create_billing_portal_session(
        customer_id="cus_x", return_url=f"{BOOKINGS_BASE}/studio/a/plan"
    )


def test_adapter_sends_the_pinned_configuration_with_the_session(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    state = _portal_client(monkeypatch)

    assert _open_portal(_gateway()) == PORTAL_URL
    assert state.calls == [
        {
            "configuration": "bpc_new",
            "customer": "cus_x",
            "return_url": f"{BOOKINGS_BASE}/studio/a/plan",
        }
    ]


def test_configuration_cancels_at_period_end_without_proration(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    state = _portal_client(monkeypatch)

    _open_portal(_gateway())

    (params,) = state.created
    assert params["features"]["subscription_cancel"] == {
        "enabled": True,
        "mode": "at_period_end",
        "proration_behavior": "none",
    }
    assert params["features"]["payment_method_update"] == {"enabled": True}
    assert params["features"]["invoice_history"] == {"enabled": True}
    assert params["metadata"] == {"barrels_portal": "v1"}


def test_configuration_is_created_once_and_reused(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    state = _portal_client(monkeypatch)
    gateway = _gateway()

    _open_portal(gateway)
    _open_portal(StripeSdkGateway(gateway._config))

    assert len(state.created) == 1
    assert state.lists == 1
    assert [c["configuration"] for c in state.calls] == ["bpc_new", "bpc_new"]


def test_an_existing_marked_configuration_is_found_not_created(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    existing = [
        SimpleNamespace(id="bpc_other", metadata={}, created=1),
        SimpleNamespace(id="bpc_newer", metadata={"barrels_portal": "v1"}, created=9),
        SimpleNamespace(id="bpc_marked", metadata={"barrels_portal": "v1"}, created=5),
    ]
    state = _portal_client(monkeypatch, existing=existing)

    _open_portal(_gateway())

    assert state.created == []
    assert state.calls[0]["configuration"] == "bpc_marked"


def test_a_configuration_lookup_error_is_a_502(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _portal_client(monkeypatch, config_error=stripe.APIConnectionError("down"))

    with pytest.raises(BillingProviderError) as caught:
        _open_portal(_gateway())
    assert caught.value.status_code == 502


def test_adapter_refuses_a_live_key_before_any_request(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def must_not_build_a_client(*_args: object, **_kwargs: object) -> None:
        raise AssertionError("a live key with live mode off must not reach Stripe")

    monkeypatch.setattr(stripe, "StripeClient", must_not_build_a_client)
    gateway = StripeSdkGateway(
        BillingConfig(_env_file=None, STRIPE_SECRET_KEY="sk_live_portal_refused")
    )

    with pytest.raises(BillingLiveModeRefusedError):
        gateway.create_billing_portal_session(
            customer_id="cus_x", return_url=f"{BOOKINGS_BASE}/studio/a/plan"
        )


def _marked(config_id: str, created: int, *, active: bool = True) -> SimpleNamespace:
    return SimpleNamespace(
        id=config_id,
        metadata={"barrels_portal": "v1"},
        created=created,
        active=active,
    )


def _gone() -> stripe.InvalidRequestError:
    return stripe.InvalidRequestError(
        "No such configuration: 'bpc_old'", param="configuration"
    )


def test_a_deleted_configuration_is_re_resolved_and_retried_once(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    state = _portal_client(
        monkeypatch, existing=[_marked("bpc_old", 1)], session_errors=[]
    )
    gateway = _gateway()
    assert _open_portal(gateway) == PORTAL_URL

    # The dashboard now has no such configuration: the next session is refused once,
    # the cache entry is dropped, a new one is created and the retry succeeds.
    state2 = _portal_client(monkeypatch, session_errors=[_gone()])
    assert _open_portal(gateway) == PORTAL_URL
    assert [c["configuration"] for c in state2.calls] == ["bpc_old", "bpc_new"]
    assert state2.lists == 1
    assert len(state2.created) == 1
    assert state.calls[0]["configuration"] == "bpc_old"


def test_a_configuration_that_stays_gone_is_a_502_after_one_retry(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    state = _portal_client(monkeypatch, error=_gone())

    with pytest.raises(BillingProviderError) as caught:
        _open_portal(_gateway())
    assert caught.value.status_code == 502
    assert len(state.calls) == 2


def test_another_invalid_request_does_not_drop_the_cache_or_retry(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    state = _portal_client(
        monkeypatch,
        error=stripe.InvalidRequestError("No such customer: 'cus_x'", param="customer"),
    )

    with pytest.raises(BillingProviderError):
        _open_portal(_gateway())
    assert len(state.calls) == 1
    assert gateway_module._portal_config_ids == {"test": "bpc_new"}


def test_a_marked_configuration_on_a_later_page_is_found(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    first = [SimpleNamespace(id=f"bpc_{n}", metadata={}, created=n) for n in range(100)]
    state = _portal_client(monkeypatch, pages=[first, [_marked("bpc_page2", 500)]])

    _open_portal(_gateway())

    assert state.created == []
    assert state.calls[0]["configuration"] == "bpc_page2"
    assert state.list_params == [{"active": True, "limit": 100}]


def test_an_inactive_marked_configuration_is_skipped(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    state = _portal_client(
        monkeypatch,
        existing=[_marked("bpc_off", 1, active=False), _marked("bpc_on", 9)],
    )

    _open_portal(_gateway())

    assert state.calls[0]["configuration"] == "bpc_on"


def test_only_inactive_marked_configurations_make_a_new_one(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    state = _portal_client(monkeypatch, existing=[_marked("bpc_off", 1, active=False)])

    _open_portal(_gateway())

    assert len(state.created) == 1
    assert state.calls[0]["configuration"] == "bpc_new"


def test_adapter_maps_other_stripe_refusals_to_502(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _portal_client(
        monkeypatch,
        error=stripe.InvalidRequestError("No such customer", param="customer"),
    )
    gateway = StripeSdkGateway(
        BillingConfig(_env_file=None, STRIPE_SECRET_KEY=TEST_KEY)
    )

    with pytest.raises(BillingProviderError) as caught:
        gateway.create_billing_portal_session(
            customer_id="cus_x", return_url=f"{BOOKINGS_BASE}/studio/a/plan"
        )
    assert caught.value.status_code == 502


# --- Webhook fields the portal changes ----------------------------------------------


def _period_end(days: int) -> int:
    return int(datetime.now(UTC).timestamp()) + days * 86400


@pytest.mark.usefixtures("plan_seed")
async def test_cancel_at_period_end_update_stores_the_end_date(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    real_gateway: StripeSdkGateway,
) -> None:
    _ = real_gateway
    _, org = await _org(db_async, MembershipRole.ADMIN)
    row_id = await _row(
        db_async, org.id, status="active", stripe_subscription_id="sub_portal_1"
    )
    period_end = _period_end(20)
    created = _period_end(0)
    event = _event(
        "evt_portal_cancel_1",
        "customer.subscription.updated",
        _subscription(
            row_id,
            sub_id="sub_portal_1",
            status="active",
            cancel_at_period_end=True,
            current_period_end=period_end,
        ),
        created=created,
    )

    response = await _post_event(async_client, event)

    assert response.status_code == 200
    row = await _fresh(db_async, row_id)
    assert row.status == "active"
    assert row.cancel_at_period_end is True
    assert row.current_period_end == datetime.fromtimestamp(period_end, UTC).replace(
        tzinfo=None
    )


@pytest.mark.usefixtures("plan_seed")
async def test_period_end_is_read_from_items_on_newer_api_versions(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    real_gateway: StripeSdkGateway,
) -> None:
    _ = real_gateway
    _, org = await _org(db_async, MembershipRole.ADMIN)
    row_id = await _row(
        db_async, org.id, status="active", stripe_subscription_id="sub_portal_items"
    )
    period_end = _period_end(15)
    obj = _subscription(row_id, sub_id="sub_portal_items", status="active")
    obj.pop("current_period_end")
    obj["items"] = {"data": [{"current_period_end": period_end}]}
    obj["cancel_at_period_end"] = True
    event = _event(
        "evt_portal_items_1",
        "customer.subscription.updated",
        obj,
        created=_period_end(0),
    )

    response = await _post_event(async_client, event)

    assert response.status_code == 200
    row = await _fresh(db_async, row_id)
    assert row.current_period_end == datetime.fromtimestamp(period_end, UTC).replace(
        tzinfo=None
    )
    assert row.cancel_at_period_end is True


@pytest.mark.usefixtures("plan_seed")
async def test_reversing_the_cancellation_clears_the_flag(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    real_gateway: StripeSdkGateway,
) -> None:
    _ = real_gateway
    _, org = await _org(db_async, MembershipRole.ADMIN)
    row_id = await _row(
        db_async, org.id, status="active", stripe_subscription_id="sub_portal_undo"
    )
    first = _event(
        "evt_portal_undo_1",
        "customer.subscription.updated",
        _subscription(
            row_id,
            sub_id="sub_portal_undo",
            status="active",
            cancel_at_period_end=True,
            current_period_end=_period_end(20),
        ),
        created=_period_end(0),
    )
    undo = _event(
        "evt_portal_undo_2",
        "customer.subscription.updated",
        _subscription(
            row_id,
            sub_id="sub_portal_undo",
            status="active",
            cancel_at_period_end=False,
            current_period_end=_period_end(20),
        ),
        created=_period_end(1),
    )

    assert (await _post_event(async_client, first)).status_code == 200
    assert (await _post_event(async_client, undo)).status_code == 200

    row = await _fresh(db_async, row_id)
    assert row.status == "active"
    assert row.cancel_at_period_end is False


@pytest.mark.usefixtures("plan_seed")
async def test_deleted_after_a_cancel_at_period_end_is_canceled(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    real_gateway: StripeSdkGateway,
) -> None:
    _ = real_gateway
    _, org = await _org(db_async, MembershipRole.ADMIN)
    row_id = await _row(
        db_async, org.id, status="active", stripe_subscription_id="sub_portal_end"
    )
    updated = _event(
        "evt_portal_end_1",
        "customer.subscription.updated",
        _subscription(
            row_id,
            sub_id="sub_portal_end",
            status="active",
            cancel_at_period_end=True,
            current_period_end=_period_end(5),
        ),
        created=_period_end(0),
    )
    deleted = _event(
        "evt_portal_end_2",
        "customer.subscription.deleted",
        _subscription(row_id, sub_id="sub_portal_end", status="canceled"),
        created=_period_end(5),
    )

    assert (await _post_event(async_client, updated)).status_code == 200
    assert (await _post_event(async_client, deleted)).status_code == 200

    row = await _fresh(db_async, row_id)
    assert row.status == "canceled"
