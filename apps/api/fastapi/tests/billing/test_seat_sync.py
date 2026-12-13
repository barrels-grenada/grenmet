"""Extra-login seat sync for running Bookings subscriptions (#2898).

No test reaches Stripe: a fake gateway holds the quantities, and a recording client
checks what the SDK adapter sends.
"""

import uuid
from typing import Any

import pytest
import stripe
from pydantic import SecretStr
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from src.billing import seat_sync
from src.billing.config import BillingConfig, billing_settings
from src.billing.exceptions import BillingProviderError
from src.billing.gateway import StripeSdkGateway
from src.billing.models import AppSubscription, Plan, PlanPrice
from src.organisations.models import MembershipRole, MembershipStatus
from src.organisations.service import add_member
from src.request_context import RequestIdFilter
from tests.factories import make_user
from tests.organisations.support import make_org

PLAN = "bookings-monthly"
EXTRA_PRICE = "price_test_bookings_extra_login_xcd"
BASE_PRICE = "price_test_bookings_base_xcd"


class FakeSeatGateway:
    """Holds each subscription's extra-login quantity, as Stripe would."""

    def __init__(self) -> None:
        self.quantity: dict[str, int] = {}
        self.writes: list[tuple[str, int]] = []
        self.fail_next = 0
        self.order: list[str] = []

    def sync_extra_login_quantity(
        self,
        *,
        stripe_subscription_id: str,
        price_id: str,
        quantity: int,
        base_price_id: str,
        base_amount_minor: int,
    ) -> bool:
        self.order.append(stripe_subscription_id)
        assert price_id == EXTRA_PRICE
        assert (base_price_id, base_amount_minor) == (BASE_PRICE, 2000)
        if self.fail_next:
            self.fail_next -= 1
            raise BillingProviderError("Stripe subscription request failed")
        if self.quantity.get(stripe_subscription_id, 0) == quantity:
            return False
        self.quantity[stripe_subscription_id] = quantity
        self.writes.append((stripe_subscription_id, quantity))
        return True


@pytest.fixture(autouse=True)
def _prices(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        billing_settings,
        "STRIPE_PRICES",
        {f"{PLAN}-extra-login:XCD": EXTRA_PRICE, f"{PLAN}:XCD": BASE_PRICE},
    )
    seat_sync._failures.clear()
    seat_sync._skip_runs.clear()
    seat_sync._run_count["runs"] = 0


async def _business(
    db: AsyncSession,
    *,
    logins: int,
    sub_id: str | None = "sub_test_seats",
    status: str = "active",
    removed: int = 0,
) -> str:
    org = await make_org(db, "Seat Co")
    for n in range(logins + removed):
        user = await make_user(db)
        await add_member(
            db,
            organisation_id=org.id,
            user_id=user.id,
            role=MembershipRole.ADMIN if n == 0 else MembershipRole.MEMBER,
            status=(
                MembershipStatus.ACTIVE if n < logins else MembershipStatus.REMOVED
            ),
        )
    if await db.get(Plan, PLAN) is None:
        db.add(
            Plan(
                key=PLAN,
                app_key="bookings",
                interval="month",
                active=True,
                name="Bookings monthly",
            )
        )
        db.add(PlanPrice(plan_key=PLAN, currency="XCD", amount_minor=2000))
        await db.flush()
    if sub_id is not None:
        db.add(
            AppSubscription(
                id=uuid.uuid4(),
                organisation_id=org.id,
                plan_key=PLAN,
                app_key="bookings",
                channel="stripe",
                currency="XCD",
                status=status,
                stripe_subscription_id=sub_id,
            )
        )
    await db.commit()
    return str(org.id)


@pytest.mark.parametrize(
    ("logins", "seats"), [(0, 0), (1, 0), (2, 1), (3, 2), (11, 10)]
)
def test_the_first_login_is_free_and_seats_never_go_below_zero(
    logins: int, seats: int
) -> None:
    assert seat_sync.extra_seats(logins) == seats


async def test_quantity_is_active_logins_minus_one(db_async: AsyncSession) -> None:
    await _business(db_async, logins=3, removed=2)
    gateway = FakeSeatGateway()

    result = await seat_sync.reconcile_bookings_seats(db_async, gateway)

    assert (result.checked, result.changed, result.failed) == (1, 1, 0)
    assert gateway.quantity == {"sub_test_seats": 2}
    stored = await db_async.scalar(
        select(AppSubscription.bought_logins).where(
            AppSubscription.stripe_subscription_id == "sub_test_seats"
        )
    )
    assert stored == 3


async def test_a_second_run_changes_nothing(db_async: AsyncSession) -> None:
    await _business(db_async, logins=3)
    gateway = FakeSeatGateway()

    first = await seat_sync.reconcile_bookings_seats(db_async, gateway)
    second = await seat_sync.reconcile_bookings_seats(db_async, gateway)

    assert (first.changed, second.changed, second.failed) == (1, 0, 0)
    assert gateway.writes == [("sub_test_seats", 2)]


async def test_a_login_added_or_removed_moves_the_quantity(
    db_async: AsyncSession,
) -> None:
    org_id = await _business(db_async, logins=2)
    gateway = FakeSeatGateway()
    await seat_sync.reconcile_bookings_seats(db_async, gateway)
    assert gateway.quantity["sub_test_seats"] == 1

    user = await make_user(db_async)
    await add_member(
        db_async, organisation_id=org_id, user_id=user.id, role=MembershipRole.MEMBER
    )
    await db_async.commit()
    await seat_sync.reconcile_bookings_seats(db_async, gateway)
    assert gateway.quantity["sub_test_seats"] == 2

    await db_async.execute(
        text(
            "update org.membership set status = 'removed' "
            "where organisation_id = :o and role = 'member'"
        ),
        {"o": org_id},
    )
    await db_async.commit()
    await seat_sync.reconcile_bookings_seats(db_async, gateway)
    assert gateway.quantity["sub_test_seats"] == 0


@pytest.mark.parametrize("status", ["incomplete", "canceled", "unpaid"])
async def test_no_paying_subscription_means_no_stripe_call(
    db_async: AsyncSession, status: str
) -> None:
    await _business(db_async, logins=4, status=status)
    gateway = FakeSeatGateway()

    result = await seat_sync.reconcile_bookings_seats(db_async, gateway)

    assert result.checked == 0
    assert gateway.writes == []


async def test_no_subscription_at_all_or_no_stripe_id(db_async: AsyncSession) -> None:
    await _business(db_async, logins=3, sub_id=None)
    await _business(db_async, logins=3)  # has a row
    gateway = FakeSeatGateway()
    result = await seat_sync.reconcile_bookings_seats(db_async, gateway)
    assert result.checked == 1


async def test_an_unconfigured_price_leaves_stripe_alone(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(billing_settings, "STRIPE_PRICES", {})
    await _business(db_async, logins=4)
    gateway = FakeSeatGateway()

    result = await seat_sync.reconcile_bookings_seats(db_async, gateway)

    assert (result.checked, result.changed, result.failed) == (1, 0, 0)
    assert gateway.writes == []


async def test_a_failure_is_counted_logged_without_personal_data_and_retried(
    db_async: AsyncSession, caplog: pytest.LogCaptureFixture
) -> None:
    org_id = await _business(db_async, logins=3)
    gateway = FakeSeatGateway()
    gateway.fail_next = 1

    # The app's logging filter stamps every record with the bound organisation (or
    # "-"); install it so the test sees what production logs carry.
    caplog.handler.addFilter(RequestIdFilter())
    with caplog.at_level("ERROR"):
        failed = await seat_sync.reconcile_bookings_seats(db_async, gateway)

    assert (failed.changed, failed.failed) == (0, 1)
    record = next(r for r in caplog.records if "seat sync failed" in r.getMessage())
    assert record.__dict__["organisation_id"] == org_id
    assert "@" not in caplog.text
    assert gateway.quantity == {}

    # The failed subscription is paused for two runs, then retried.
    for _ in range(2):
        paused = await seat_sync.reconcile_bookings_seats(db_async, gateway)
        assert (paused.backed_off, paused.changed) == (1, 0)
    retried = await seat_sync.reconcile_bookings_seats(db_async, gateway)
    assert (retried.changed, retried.failed) == (1, 0)
    assert gateway.quantity == {"sub_test_seats": 2}


async def test_one_failing_subscription_does_not_stop_the_others(
    db_async: AsyncSession,
) -> None:
    await _business(db_async, logins=3, sub_id="sub_test_a")
    await _business(db_async, logins=2, sub_id="sub_test_b")
    gateway = FakeSeatGateway()
    gateway.fail_next = 1

    result = await seat_sync.reconcile_bookings_seats(db_async, gateway)

    assert (result.checked, result.changed, result.failed) == (2, 1, 1)


# --- The Stripe adapter ------------------------------------------------------------


class _Items:
    def __init__(self, calls: list[tuple[str, Any]], held: list[dict[str, Any]]):
        self.calls = calls
        self.held = held

    def create(self, params: dict[str, Any], options: dict[str, Any]) -> None:
        self.calls.append(("create", params, options))

    def update(
        self, item_id: str, params: dict[str, Any], options: dict[str, Any]
    ) -> None:
        self.calls.append(("update", item_id, params, options))

    def delete(
        self, item_id: str, params: dict[str, Any], options: dict[str, Any]
    ) -> None:
        self.calls.append(("delete", item_id, params, options))


def _adapter(
    monkeypatch: pytest.MonkeyPatch, items: list[dict[str, Any]]
) -> tuple[StripeSdkGateway, list[Any]]:
    calls: list[Any] = []

    class Subscriptions:
        def retrieve(self, subscription_id: str) -> dict[str, Any]:
            calls.append(("retrieve", subscription_id))
            # A real StripeObject, as the SDK returns (no dict .get).
            return stripe.Subscription.construct_from(
                {
                    "id": subscription_id,
                    "object": "subscription",
                    "items": {"object": "list", "data": items},
                },
                "sk_test_seat_sync",
            )

    def client(*_a: object, **_k: object) -> Any:
        return type(
            "C",
            (),
            {
                "v1": type(
                    "V1",
                    (),
                    {
                        "subscriptions": Subscriptions(),
                        "subscription_items": _Items(calls, items),
                    },
                )()
            },
        )()

    monkeypatch.setattr(stripe, "StripeClient", client)
    gateway = StripeSdkGateway(
        BillingConfig(_env_file=None, STRIPE_SECRET_KEY=SecretStr("sk_test_seat_sync"))
    )
    return gateway, calls


def _item(quantity: int) -> dict[str, Any]:
    return {"id": "si_test_extra", "quantity": quantity, "price": {"id": EXTRA_PRICE}}


NEW_BASE = {
    "id": "si_test_base",
    "quantity": 1,
    "price": {"id": BASE_PRICE, "unit_amount": 2000},
}
OLD_FLAT = {
    "id": "si_test_old",
    "quantity": 1,
    "price": {"id": "price_test_old_flat_xcd", "unit_amount": 3000},
}
NO_AMOUNT = {
    "id": "si_test_tiered",
    "quantity": 1,
    "price": {"id": BASE_PRICE},
}


def _sync(gateway: StripeSdkGateway, quantity: int) -> bool:
    return gateway.sync_extra_login_quantity(
        stripe_subscription_id="sub_test_1",
        price_id=EXTRA_PRICE,
        quantity=quantity,
        base_price_id=BASE_PRICE,
        base_amount_minor=2000,
    )


def _write(calls: list[Any]) -> Any:
    return next(c for c in calls if c[0] != "retrieve")


def test_adapter_creates_the_item_when_missing(monkeypatch: pytest.MonkeyPatch) -> None:
    gateway, calls = _adapter(monkeypatch, [NEW_BASE])
    changed = _sync(gateway, 2)
    assert changed is True
    kind, params, options = _write(calls)
    assert kind == "create"
    assert params == {
        "subscription": "sub_test_1",
        "price": EXTRA_PRICE,
        "quantity": 2,
        "proration_behavior": "create_prorations",
    }
    assert options["idempotency_key"].startswith("app-seats-sub_test_1-0-2-")


def test_adapter_updates_and_deletes(monkeypatch: pytest.MonkeyPatch) -> None:
    gateway, calls = _adapter(monkeypatch, [NEW_BASE, _item(1)])
    assert _sync(gateway, 3)
    kind, item_id, params, options = _write(calls)
    assert (kind, item_id, params) == (
        "update",
        "si_test_extra",
        {"quantity": 3, "proration_behavior": "create_prorations"},
    )
    assert options["idempotency_key"].startswith("app-seats-sub_test_1-1-3-")

    gateway, calls = _adapter(monkeypatch, [NEW_BASE, _item(1)])
    assert _sync(gateway, 0)
    assert _write(calls)[0] == "delete"


def test_adapter_writes_nothing_when_the_quantity_is_right(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    for held, quantity in (([NEW_BASE, _item(2)], 2), ([NEW_BASE], 0)):
        gateway, calls = _adapter(monkeypatch, held)
        assert not _sync(gateway, quantity)
        assert [c[0] for c in calls] == ["retrieve"]


def test_adapter_turns_a_stripe_error_into_a_provider_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    gateway, _ = _adapter(monkeypatch, [NEW_BASE])

    def boom(*_a: object, **_k: object) -> None:
        raise stripe.APIConnectionError("down")

    monkeypatch.setattr(stripe, "StripeClient", boom)
    with pytest.raises(BillingProviderError):
        _sync(gateway, 1)


@pytest.mark.parametrize(
    "held",
    [
        [OLD_FLAT],
        [OLD_FLAT, _item(0)],
        [NO_AMOUNT],
        # The new base price id with the wrong amount is not the new pricing either.
        [{**NEW_BASE, "price": {"id": BASE_PRICE, "unit_amount": 3000}}],
        [],
    ],
)
def test_adapter_never_writes_to_a_subscription_on_old_pricing(
    monkeypatch: pytest.MonkeyPatch, held: list[dict[str, Any]]
) -> None:
    gateway, calls = _adapter(monkeypatch, held)
    assert _sync(gateway, 3) is False
    assert [c[0] for c in calls] == ["retrieve"]


# --- Switch, active users, backoff -------------------------------------------------


async def test_a_deactivated_user_with_an_active_membership_is_not_a_login(
    db_async: AsyncSession,
) -> None:
    org_id = await _business(db_async, logins=3)
    await db_async.execute(
        text(
            'update "user" set is_active = false where id = ('
            "select user_id from org.membership where organisation_id = :o "
            "and role = 'member' limit 1)"
        ),
        {"o": org_id},
    )
    await db_async.commit()
    gateway = FakeSeatGateway()

    await seat_sync.reconcile_bookings_seats(db_async, gateway)

    assert gateway.quantity == {"sub_test_seats": 1}


async def test_a_failing_subscription_backs_off_then_is_retried(
    db_async: AsyncSession,
) -> None:
    await _business(db_async, logins=3)
    gateway = FakeSeatGateway()
    gateway.fail_next = 100

    first = await seat_sync.reconcile_bookings_seats(db_async, gateway)
    second = await seat_sync.reconcile_bookings_seats(db_async, gateway)
    third = await seat_sync.reconcile_bookings_seats(db_async, gateway)
    fourth = await seat_sync.reconcile_bookings_seats(db_async, gateway)

    assert (first.failed, second.backed_off, third.backed_off) == (1, 1, 1)
    assert (fourth.failed, fourth.backed_off) == (1, 0)
    assert gateway.fail_next == 98  # tried on runs 1 and 4 only

    gateway.fail_next = 0
    for _ in range(5):
        await seat_sync.reconcile_bookings_seats(db_async, gateway)
    assert gateway.quantity == {"sub_test_seats": 2}


async def test_the_job_does_nothing_while_switched_off_or_unconfigured(
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    from src.bookings import jobs

    await _business(db_async, logins=3)
    calls: list[object] = []

    async def spy(*_a: object, **_k: object) -> seat_sync.SeatSyncResult:
        calls.append(1)
        return seat_sync.SeatSyncResult()

    monkeypatch.setattr(seat_sync, "reconcile_bookings_seats", spy)
    monkeypatch.setattr(billing_settings, "SEAT_SYNC_ENABLED", False)
    monkeypatch.setattr(billing_settings, "STRIPE_SECRET_KEY", SecretStr("sk_test_x"))
    with caplog.at_level("INFO"):
        assert await jobs.sync_bookings_seats({"job_id": "j1"}) == 0
    assert "switched off" in caplog.text
    assert not calls

    monkeypatch.setattr(billing_settings, "SEAT_SYNC_ENABLED", True)
    monkeypatch.setattr(billing_settings, "STRIPE_SECRET_KEY", None)
    caplog.clear()
    with caplog.at_level("INFO"):
        assert await jobs.sync_bookings_seats({"job_id": "j2"}) == 0
    assert "not configured" in caplog.text
    assert not calls


async def test_each_run_starts_one_subscription_further_along(
    db_async: AsyncSession,
) -> None:
    for name in ("sub_test_a", "sub_test_b", "sub_test_c"):
        await _business(db_async, logins=2, sub_id=name)
    gateway = FakeSeatGateway()

    for _ in range(3):
        await seat_sync.reconcile_bookings_seats(db_async, gateway)

    firsts = [gateway.order[0], gateway.order[3], gateway.order[6]]
    assert len(set(firsts)) == 3


def test_adapter_states_proration_on_create_update_and_delete(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    gateway, calls = _adapter(monkeypatch, [NEW_BASE])
    assert _sync(gateway, 2)
    assert _write(calls)[1]["proration_behavior"] == "create_prorations"
    gateway, calls = _adapter(monkeypatch, [NEW_BASE, _item(1)])
    assert _sync(gateway, 3)
    assert _write(calls)[2]["proration_behavior"] == "create_prorations"
    gateway, calls = _adapter(monkeypatch, [NEW_BASE, _item(1)])
    assert _sync(gateway, 0)
    assert _write(calls)[2] == {"proration_behavior": "create_prorations"}


@pytest.mark.parametrize(
    "prices",
    [
        {f"{PLAN}-extra-login:XCD": BASE_PRICE, f"{PLAN}:XCD": BASE_PRICE},
        {
            f"{PLAN}-extra-login:XCD": "price_test_same_xcd",
            f"{PLAN}:XCD": BASE_PRICE,
            f"{PLAN}-premium:XCD": "price_test_same_xcd",
        },
    ],
)
async def test_an_extra_login_price_equal_to_any_other_price_is_refused(
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    prices: dict[str, str],
) -> None:
    monkeypatch.setattr(billing_settings, "STRIPE_PRICES", prices)
    await _business(db_async, logins=3)
    gateway = FakeSeatGateway()

    with caplog.at_level("ERROR"):
        result = await seat_sync.reconcile_bookings_seats(db_async, gateway)

    assert (result.unconfigured, result.changed) == (1, 0)
    assert gateway.order == []
    assert "misconfigured" in caplog.text


async def test_no_organisation_tag_is_left_on_the_sentry_scope(
    db_async: AsyncSession,
) -> None:
    """The org_id tag is set on a throwaway scope: after the run (and so on the run's
    final error) no organisation tag from the per-subscription log lines remains."""
    import sentry_sdk

    await _business(db_async, logins=3, sub_id="sub_test_a")
    await _business(db_async, logins=2, sub_id="sub_test_b")
    gateway = FakeSeatGateway()
    gateway.fail_next = 1

    with sentry_sdk.isolation_scope() as outer:
        # The fork inherits tags left by earlier tests in this worker; start clean
        # so only what the sync itself leaves behind is asserted.
        outer.clear()
        result = await seat_sync.reconcile_bookings_seats(db_async, gateway)
        assert (result.changed, result.failed) == (1, 1)
        assert "org_id" not in outer._tags


async def _stored(db: AsyncSession, sub_id: str) -> int | None:
    db.expire_all()
    return await db.scalar(
        select(AppSubscription.bought_logins).where(
            AppSubscription.stripe_subscription_id == sub_id
        )
    )


async def test_bought_logins_is_recorded_when_stripe_already_matched(
    db_async: AsyncSession,
) -> None:
    await _business(db_async, logins=3)
    gateway = FakeSeatGateway()
    gateway.quantity["sub_test_seats"] = 2  # Stripe already right: no write

    result = await seat_sync.reconcile_bookings_seats(db_async, gateway)

    assert (result.changed, result.failed) == (0, 0)
    assert gateway.writes == []
    assert await _stored(db_async, "sub_test_seats") == 3


async def test_bought_logins_is_left_alone_when_the_price_is_unconfigured(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    await _business(db_async, logins=3)
    monkeypatch.setattr(billing_settings, "STRIPE_PRICES", {})

    result = await seat_sync.reconcile_bookings_seats(db_async, FakeSeatGateway())

    assert result.unconfigured == 1
    assert await _stored(db_async, "sub_test_seats") is None


async def test_a_database_error_on_one_subscription_does_not_stop_the_run(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    await _business(db_async, logins=2, sub_id="sub_test_first")
    await _business(db_async, logins=2, sub_id="sub_test_second")
    gateway = FakeSeatGateway()
    real_execute = db_async.execute
    calls = {"n": 0}

    async def flaky(statement: Any, *args: Any, **kwargs: Any) -> Any:
        if getattr(statement, "is_update", False):
            calls["n"] += 1
            if calls["n"] == 1:
                raise RuntimeError("database went away")
        return await real_execute(statement, *args, **kwargs)

    monkeypatch.setattr(db_async, "execute", flaky)

    result = await seat_sync.reconcile_bookings_seats(db_async, gateway)

    assert (result.checked, result.failed) == (2, 1)
    assert len(gateway.order) == 2  # the second subscription was still synced
