"""Issue #2596: Stripe is never called while a database transaction is open.

The fake gateway asserts, from inside each provider call, that the session the
service used has no open transaction (so no row lock and no pooled connection is held
while Stripe answers). The service functions are called directly with their own
session so the assertion looks at the very session that did the reads.
"""

# ruff: noqa: F401  (sibling-module pytest fixtures: registered by import, requested by name)

import asyncio
import contextlib
from typing import Any

import pytest
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from src.billing import app_subscriptions
from src.billing.models import AppSubscription, Customer
from src.billing.schemas import AppSubscriptionCheckoutCreate
from src.bookings.config import bookings_settings
from src.database import async_session_factory
from src.db_io import assert_no_open_transaction, end_transaction
from src.exceptions import AppException
from src.organisations.models import MembershipRole
from tests.billing.test_app_subscriptions import (
    PLAN,
    FakeAppGateway,
    _org,
    _price_config,
    plan_seed,
)


class TxnCheckingGateway(FakeAppGateway):
    """A fake gateway that fails the test if its session has a transaction open."""

    def __init__(self, session: AsyncSession) -> None:
        super().__init__()
        self._session = session

    def create_app_subscription_checkout(self, **kwargs: Any) -> Any:
        assert_no_open_transaction(self._session)
        return super().create_app_subscription_checkout(**kwargs)

    def get_app_subscription_checkout(self, *, session_id: str) -> Any:
        assert_no_open_transaction(self._session)
        return super().get_app_subscription_checkout(session_id=session_id)

    def create_billing_portal_session(self, **kwargs: Any) -> str:
        assert_no_open_transaction(self._session)
        return super().create_billing_portal_session(**kwargs)


@pytest.fixture(autouse=True)
def _studio(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(bookings_settings, "APP_URL", "https://studio.example.test")


async def _checkout(session: AsyncSession, gateway: Any, user: Any, org: Any) -> Any:
    result = await app_subscriptions.start_checkout(
        session,
        gateway=gateway,
        organisation_id=org.id,
        organisation_slug=org.slug,
        user=user,
        payload=AppSubscriptionCheckoutCreate(plan_key=PLAN),
    )
    await session.commit()
    return result


async def test_guard_sees_an_open_transaction(db_async: AsyncSession) -> None:
    await db_async.execute(select(1))
    with pytest.raises(AssertionError):
        assert_no_open_transaction(db_async)
    await end_transaction(db_async)
    assert_no_open_transaction(db_async)


@pytest.mark.usefixtures("plan_seed")
async def test_new_checkout_calls_stripe_with_no_transaction_open(
    db_async: AsyncSession,
) -> None:
    user, org = await _org(db_async, MembershipRole.ADMIN)
    async with async_session_factory() as session:
        gateway = TxnCheckingGateway(session)
        result = await _checkout(session, gateway, user, org)

    assert len(gateway.calls) == 1
    assert str(result.url).endswith("cs_test_app_fake_1")
    rows = (
        await db_async.scalars(
            select(AppSubscription).where(AppSubscription.organisation_id == org.id)
        )
    ).all()
    assert [row.checkout_session_id for row in rows] == ["cs_test_app_fake_1"]
    customers = (
        await db_async.scalars(
            select(Customer).where(Customer.organisation_id == org.id)
        )
    ).all()
    assert len(customers) == 1


@pytest.mark.usefixtures("plan_seed")
async def test_resumed_and_replaced_checkouts_call_stripe_with_no_transaction_open(
    db_async: AsyncSession,
) -> None:
    user, org = await _org(db_async, MembershipRole.ADMIN)
    async with async_session_factory() as session:
        gateway = TxnCheckingGateway(session)
        first = await _checkout(session, gateway, user, org)
        resumed = await _checkout(session, gateway, user, org)
        assert resumed.id == first.id
        assert gateway.retrieved == ["cs_test_app_fake_1"]

        gateway.session_status["cs_test_app_fake_1"] = "expired"
        replaced = await _checkout(session, gateway, user, org)

    assert replaced.id != first.id
    assert len(gateway.calls) == 2
    old = await db_async.scalar(
        select(AppSubscription)
        .where(AppSubscription.id == first.id)
        .execution_options(populate_existing=True)
    )
    assert old is not None
    assert old.status == "canceled"


async def test_portal_session_is_created_with_no_transaction_open(
    db_async: AsyncSession,
) -> None:
    _user, org = await _org(db_async, MembershipRole.ADMIN)
    db_async.add(
        Customer(
            organisation_id=org.id,
            billing_email="billing@example.test",
            stripe_customer_id="cus_test_1",
        )
    )
    await db_async.commit()
    async with async_session_factory() as session:
        gateway = TxnCheckingGateway(session)
        url = await app_subscriptions.create_billing_portal_session(
            session,
            gateway=gateway,
            organisation_id=org.id,
            organisation_slug=org.slug,
        )

    assert url.startswith("https://billing.stripe.com/")
    assert gateway.portal_calls[0]["customer_id"] == "cus_test_1"


async def test_connected_account_is_created_with_no_transaction_open(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    from src.payments.connect import accounts
    from src.payments.connect.config import connect_settings
    from src.payments.connect.models import ConnectedAccount

    _, org = await _org(db_async, MembershipRole.ADMIN)
    monkeypatch.setattr(
        connect_settings, "CONNECT_RETURN_URL", "https://studio.example.test/back"
    )

    class FakeProvider:
        def __init__(self, session: AsyncSession) -> None:
            self.session = session

        async def create_connected_account(self, **_kwargs: Any) -> str:
            assert_no_open_transaction(self.session)
            return "acct_test_no_txn"

    async with async_session_factory() as session:
        monkeypatch.setattr(accounts, "_provider", lambda: FakeProvider(session))
        account_id = await accounts.ensure_account(session, organisation_id=org.id)
        await session.commit()

    assert account_id == "acct_test_no_txn"
    row = await db_async.scalar(
        select(ConnectedAccount).where(ConnectedAccount.organisation_id == org.id)
    )
    assert row is not None
    assert row.stripe_account_id == "acct_test_no_txn"


async def _wait_for_a_blocked_statement(
    task: asyncio.Task[Any], *, blocker_pid: int
) -> None:
    """Return once our customer insert waits on the winner's uncommitted key (a
    backend blocked by ``blocker_pid``, running that insert), or fail after five
    seconds. Lock waits of parallel tests never match."""
    loop = asyncio.get_running_loop()
    deadline = loop.time() + 5
    async with async_session_factory() as probe:
        while not task.done():
            waiting = await probe.scalar(
                text(
                    "SELECT count(*) FROM pg_stat_activity "
                    "WHERE :blocker = ANY(pg_blocking_pids(pid)) "
                    "AND query ILIKE '%INSERT INTO billing.customer%'"
                ),
                {"blocker": blocker_pid},
            )
            await probe.rollback()
            if waiting:
                return
            if loop.time() > deadline:
                break
            await asyncio.sleep(0.02)  # sleep-ok: poll interval
    raise AssertionError("the checkout never waited on the winner's customer row")


@pytest.mark.usefixtures("plan_seed")
async def test_losing_a_first_customer_insert_race_reuses_the_winners_row(
    db_async: AsyncSession,
) -> None:
    """#2848: the customer lookup finds nothing, a concurrent checkout commits the
    row, then our insert hits the unique key. It must reuse their row, not 500.

    The race is staged in the database, not by patching the lookup: a second session
    inserts the winner's row and keeps it uncommitted, so our lookup cannot see it
    and our insert waits on the unique key. Once Postgres shows that wait, the winner
    commits and our insert fails on the key."""
    user, org = await _org(db_async, MembershipRole.ADMIN)
    async with async_session_factory() as winner:
        winner.add(
            Customer(organisation_id=org.id, billing_email="winner@example.test")
        )
        await winner.flush()
        winner_pid = await winner.scalar(text("SELECT pg_backend_pid()"))
        assert winner_pid is not None
        try:
            async with async_session_factory() as session:
                gateway = TxnCheckingGateway(session)
                checkout = asyncio.create_task(_checkout(session, gateway, user, org))
                try:
                    await _wait_for_a_blocked_statement(
                        checkout, blocker_pid=winner_pid
                    )
                except BaseException:
                    # Cancel before the session closes, so a failed observation
                    # leaves no task running on it (#2866).
                    checkout.cancel()
                    with contextlib.suppress(BaseException):
                        await checkout
                    raise
                await winner.commit()
                await checkout
        finally:
            await winner.rollback()

    customers = (
        await db_async.scalars(
            select(Customer).where(Customer.organisation_id == org.id)
        )
    ).all()
    assert [c.billing_email for c in customers] == ["winner@example.test"]
    assert len(gateway.calls) == 1


@pytest.mark.usefixtures("plan_seed")
async def test_two_simultaneous_first_checkouts_never_return_a_server_error(
    db_async: AsyncSession,
) -> None:
    user, org = await _org(db_async, MembershipRole.ADMIN)

    async def attempt() -> Any:
        async with async_session_factory() as session:
            try:
                return await _checkout(session, TxnCheckingGateway(session), user, org)
            except AppException as exc:
                return exc

    results = await asyncio.gather(attempt(), attempt())
    for result in results:
        assert not isinstance(result, AppException) or result.status_code == 409
    assert any(not isinstance(r, AppException) for r in results)
    customers = (
        await db_async.scalars(
            select(Customer).where(Customer.organisation_id == org.id)
        )
    ).all()
    assert len(customers) == 1
