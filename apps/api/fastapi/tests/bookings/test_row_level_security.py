"""Row-level security pilot on customers and client notes (ADR-0071, #2194).

The policies from migration ``bookingsrls20261202`` are not switched on in any
environment. These tests switch them on in the test database and act as a role like
the production runtime login (``NOSUPERUSER NOBYPASSRLS``, not the table owner): the
suite's own login is a superuser, which skips every policy. They prove that one
business cannot read or write another's customers or notes even with the
application filter gone (raw SQL), that no tenant means no rows, that the tenant
never outlives its transaction, and that the organisation routes, the public
create and manage-link flows and the reminder job still work.
"""

import asyncio
import uuid
from collections.abc import AsyncIterator, Iterator
from contextlib import asynccontextmanager
from datetime import timedelta
from pathlib import Path

import httpx
import pytest
from sqlalchemy import event, text
from sqlalchemy.engine import Connection
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Session, SessionTransaction

from src import rls
from src.audit import rls_bypass
from src.bookings import reminders
from src.bookings.models import Booking, Customer
from src.config import settings
from src.database import async_engine, async_session_factory
from src.dependencies import get_db
from src.main import app
from tests.bookings.test_customer_notes import _customer, _url
from tests.bookings.test_public_bookings import API, Studio, _book, _slots, _studio
from tests.dependency_policy import missing_dependency

#: A role like the production runtime login. Roles are cluster-wide, so every test
#: database shares it; its grants are per database.
ROLE = "grenmet_rls_pilot"
TABLES = ("bookings.customer", "bookings.customer_note_version")
SRC = Path(__file__).resolve().parents[2] / "src"

_CREATE_ROLE = f"""
DO $$ BEGIN
  CREATE ROLE {ROLE} NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
END $$
"""
# The same grants as infra/postgres/grant-api-runtime.sh, on this database.
_GRANT = """
DO $$ DECLARE s text; BEGIN
  FOR s IN SELECT nspname FROM pg_namespace
           WHERE nspname NOT LIKE 'pg\\_%' AND nspname <> 'information_schema' LOOP
    EXECUTE format('GRANT USAGE ON SCHEMA %I TO grenmet_rls_pilot', s);
    EXECUTE format(
      'GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA %I TO grenmet_rls_pilot',
      s);
    EXECUTE format(
      'GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA %I TO grenmet_rls_pilot', s);
  END LOOP;
END $$
"""


def _as_runtime_role(
    _session: Session, _transaction: SessionTransaction, connection: Connection
) -> None:
    connection.execute(text(f"SET LOCAL ROLE {ROLE}"))


@asynccontextmanager
async def _runtime_session() -> AsyncIterator[AsyncSession]:
    """A session whose every transaction runs as the runtime-like role."""
    async with async_session_factory() as session:
        event.listen(session.sync_session, "after_begin", _as_runtime_role)
        yield session


async def _set_rls(enabled: bool) -> None:
    switch = "ENABLE" if enabled else "DISABLE"
    async with async_engine.begin() as conn:
        await conn.execute(text("SET LOCAL lock_timeout = '5s'"))
        for table in TABLES:
            await conn.execute(text(f"ALTER TABLE {table} {switch} ROW LEVEL SECURITY"))


@pytest.fixture
async def rls_on(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> AsyncIterator[None]:
    """Step 3 in this test database: the role, the policies on, the setting on."""
    if not await db_async.scalar(
        text("SELECT rolsuper FROM pg_roles WHERE rolname = current_user")
    ):
        # ci-api.yml starts Postgres with POSTGRES_USER=app, a superuser; a login
        # that cannot create roles and SET ROLE cannot run these tests.
        missing_dependency(
            "the test login is not a superuser: cannot create and SET ROLE (#4341)"
        )
    async with async_engine.begin() as conn:
        await conn.execute(text(_CREATE_ROLE))
        await conn.execute(text(_GRANT))
    await _set_rls(True)
    monkeypatch.setattr(settings, "DB_RLS_TENANT_CONTEXT_ENABLED", True)
    yield
    await db_async.rollback()
    await _set_rls(False)


@pytest.fixture
def api_as_runtime_role() -> Iterator[None]:
    """Serve requests on a session that acts as the runtime-like role."""

    async def runtime_db() -> AsyncIterator[AsyncSession]:
        async with _runtime_session() as session:
            yield session

    app.dependency_overrides[get_db] = runtime_db
    yield
    app.dependency_overrides.pop(get_db, None)


_COUNTS = {
    "bookings.customer": text("SELECT count(*) FROM bookings.customer"),
    "bookings.customer_note_version": text(
        "SELECT count(*) FROM bookings.customer_note_version"
    ),
}


async def _count(session: AsyncSession, table: str) -> int:
    return int(await session.scalar(_COUNTS[table]) or 0)


async def _two_businesses(
    db: AsyncSession, client: httpx.AsyncClient
) -> tuple[Studio, str, Studio, str]:
    """Two businesses, each with one customer who has notes (and one version)."""
    found: list[tuple[Studio, str]] = []
    for name in ("A", "B"):
        studio = await _studio(db, client)
        customer_id = await _customer(client, studio)
        saved = await client.put(
            _url(customer_id),
            headers=studio.headers,
            json={"staff_notes": f"Business {name}: allergic to latex"},
        )
        assert saved.status_code == 200, saved.text
        found.append((studio, customer_id))
    (a, a_customer), (b, b_customer) = found
    return a, a_customer, b, b_customer


@pytest.mark.usefixtures("rls_on")
async def test_a_business_reads_only_its_own_rows_even_without_the_filter(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    a, a_customer, _b, b_customer = await _two_businesses(db_async, async_client)

    async with _runtime_session() as session:
        await rls.set_tenant(session, a.org_id)
        # No WHERE clause: the database alone decides what comes back.
        customers = (
            await session.execute(
                text("SELECT id::text, organisation_id FROM bookings.customer")
            )
        ).all()
        assert [(row.id, row.organisation_id) for row in customers] == [
            (a_customer, a.org_id)
        ]
        versions = (
            await session.scalars(
                text("SELECT organisation_id FROM bookings.customer_note_version")
            )
        ).all()
        assert versions == [a.org_id]
        other = await session.scalar(
            text("SELECT staff_notes FROM bookings.customer WHERE id = :id"),
            {"id": b_customer},
        )
        assert other is None

    # The superuser (the owner) still sees both businesses.
    assert await _count(db_async, "bookings.customer") == 2
    assert await _count(db_async, "bookings.customer_note_version") == 2


@pytest.mark.usefixtures("rls_on")
async def test_a_business_cannot_write_another_business_notes(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    a, a_customer, b, b_customer = await _two_businesses(db_async, async_client)

    async with _runtime_session() as session:
        await rls.set_tenant(session, a.org_id)
        updated = await session.execute(
            text(
                "UPDATE bookings.customer SET staff_notes = 'Overwritten' WHERE id = :id"
            ),
            {"id": b_customer},
        )
        deleted = await session.execute(
            text("DELETE FROM bookings.customer_note_version WHERE customer_id = :id"),
            {"id": b_customer},
        )
        assert (updated.rowcount, deleted.rowcount) == (0, 0)
        await session.commit()

    async with _runtime_session() as session:
        await rls.set_tenant(session, a.org_id)
        with pytest.raises(DBAPIError, match="row-level security"):
            await session.execute(
                text(
                    "INSERT INTO bookings.customer_note_version "
                    "(id, organisation_id, customer_id, staff_notes, source, changed_at) "
                    "VALUES (:id, :org, :customer, 'Planted', 'edit', now())"
                ),
                {"id": uuid.uuid4(), "org": b.org_id, "customer": b_customer},
            )

    async with _runtime_session() as session:
        await rls.set_tenant(session, a.org_id)
        # Moving its own customer into another business is refused too.
        with pytest.raises(DBAPIError, match="row-level security"):
            await session.execute(
                text(
                    "UPDATE bookings.customer SET organisation_id = :org WHERE id = :id"
                ),
                {"org": b.org_id, "id": a_customer},
            )

    db_async.expire_all()
    kept = await db_async.get(Customer, uuid.UUID(b_customer))
    assert kept is not None
    assert kept.staff_notes == "Business B: allergic to latex"
    assert await _count(db_async, "bookings.customer_note_version") == 2


@pytest.mark.usefixtures("rls_on")
async def test_no_tenant_means_no_rows_and_no_writes(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    a, _a_customer, _b, b_customer = await _two_businesses(db_async, async_client)

    async with _runtime_session() as session:
        assert await _count(session, "bookings.customer") == 0
        assert await _count(session, "bookings.customer_note_version") == 0
        with pytest.raises(DBAPIError, match="row-level security"):
            await session.execute(
                text(
                    "INSERT INTO bookings.customer_note_version "
                    "(id, organisation_id, customer_id, staff_notes, source, changed_at) "
                    "VALUES (:id, :org, :customer, 'Planted', 'edit', now())"
                ),
                {"id": uuid.uuid4(), "org": a.org_id, "customer": b_customer},
            )

    # With the setting off, set_tenant does nothing, so the policies stay closed.
    monkeypatch.setattr(settings, "DB_RLS_TENANT_CONTEXT_ENABLED", False)
    async with _runtime_session() as session:
        await rls.set_tenant(session, a.org_id)
        assert await _count(session, "bookings.customer") == 0


@pytest.mark.usefixtures("rls_on")
async def test_the_tenant_never_outlives_its_transaction(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    """One pooled connection serving two requests in turn: the second sees nothing
    of the first's tenant."""
    a, _a_customer, _b, _b_customer = await _two_businesses(db_async, async_client)
    async with async_engine.connect() as conn:
        await conn.execute(text(f"SET LOCAL ROLE {ROLE}"))
        await conn.execute(
            text("SELECT set_config('app.organisation_id', :id, true)"),
            {"id": a.org_id},
        )
        assert await conn.scalar(text("SELECT count(*) FROM bookings.customer")) == 1
        await conn.commit()

        # The next transaction on the same connection, as the next request would be.
        await conn.execute(text(f"SET LOCAL ROLE {ROLE}"))
        lapsed = await conn.scalar(
            text("SELECT current_setting('app.organisation_id', true)")
        )
        assert lapsed in {None, ""}
        assert await conn.scalar(text("SELECT count(*) FROM bookings.customer")) == 0
        await conn.rollback()


@pytest.mark.usefixtures("rls_on")
async def test_the_tenant_is_set_again_after_each_commit(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    a, _a_customer, _b, _b_customer = await _two_businesses(db_async, async_client)
    async with _runtime_session() as session:
        await rls.set_tenant(session, a.org_id)
        assert await _count(session, "bookings.customer") == 1
        await session.commit()
        # A router that commits and reads again keeps its tenant.
        assert await _count(session, "bookings.customer") == 1
        assert rls.tenant(session) == a.org_id


@pytest.mark.usefixtures("rls_on", "api_as_runtime_role")
async def test_organisation_routes_work_and_stay_inside_their_business(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    a, a_customer, _b, b_customer = await _two_businesses(db_async, async_client)

    own = await async_client.get(_url(a_customer), headers=a.headers)
    assert own.status_code == 200, own.text
    assert own.json()["staff_notes"] == "Business A: allergic to latex"
    history = await async_client.get(f"{_url(a_customer)}/history", headers=a.headers)
    assert history.status_code == 200, history.text
    saved = await async_client.put(
        _url(a_customer), headers=a.headers, json={"staff_notes": "Formula 6N"}
    )
    assert saved.status_code == 200, saved.text
    listed = await async_client.get(f"{API}/org/customers", headers=a.headers)
    assert listed.status_code == 200, listed.text
    assert [row["id"] for row in listed.json()["customers"]] == [a_customer]

    assert (
        await async_client.get(_url(b_customer), headers=a.headers)
    ).status_code == 404
    refused = await async_client.put(
        _url(b_customer), headers=a.headers, json={"staff_notes": "Overwritten"}
    )
    assert refused.status_code == 404

    # Without the tenant wiring the policies fail closed: even its own notes are gone.
    monkeypatch.setattr(settings, "DB_RLS_TENANT_CONTEXT_ENABLED", False)
    closed = await async_client.get(_url(a_customer), headers=a.headers)
    assert closed.status_code == 404


@pytest.mark.usefixtures("rls_on", "api_as_runtime_role")
async def test_public_create_and_manage_link_work(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    starts_at = (await _slots(async_client, studio))[0]

    made = await _book(async_client, studio, starts_at)
    assert made.status_code == 201, made.text
    receipt = made.json()
    token = receipt["manage_token"]

    opened = await async_client.get(f"{API}/public/bookings/{token}")
    assert opened.status_code == 200, opened.text
    assert opened.json()["id"] == receipt["booking"]["id"]
    cancelled = await async_client.post(f"{API}/public/bookings/{token}/cancel")
    assert cancelled.status_code == 200, cancelled.text

    customers = await db_async.scalars(
        text("SELECT organisation_id FROM bookings.customer")
    )
    assert customers.all() == [studio.org_id]


@pytest.mark.usefixtures("rls_on")
async def test_the_reminder_job_works_through_the_logged_bypass(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    caplog: pytest.LogCaptureFixture,
) -> None:
    studio = await _studio(db_async, async_client)
    starts_at = (await _slots(async_client, studio))[0]
    made = await _book(async_client, studio, starts_at)
    assert made.status_code == 201, made.text
    booking = await db_async.get(Booking, uuid.UUID(made.json()["booking"]["id"]))
    assert booking is not None
    inside = booking.starts_at - timedelta(hours=20)

    async with _runtime_session() as session:
        # The job's query without the bypass: the customer join finds nothing.
        hidden = await reminders._enqueue_due_reminders(
            session, now=inside, organisation_id=studio.org_id
        )
        assert hidden == 0
        with caplog.at_level("INFO", logger="src.rls"):
            queued = await reminders.enqueue_due_reminders(
                session, now=inside, organisation_id=studio.org_id
            )
        assert queued == 1
        assert "Row-level security bypass: worker" in caplog.text
        # Leaving the job ends the bypass in the same transaction.
        assert await _count(session, "bookings.customer") == 0
        await session.commit()


@pytest.mark.usefixtures("rls_on")
async def test_a_write_outside_the_tenant_fails_with_a_policy_violation(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    """The failure mode of a write (ADR-0071, decision 12): not an empty result but
    an error, SQLSTATE 42501, so a job without a tenant fails visibly."""
    a, _a_customer, b, b_customer = await _two_businesses(db_async, async_client)
    async with _runtime_session() as session:
        await rls.set_tenant(session, a.org_id)
        with pytest.raises(DBAPIError) as raised:
            await session.execute(
                text(
                    "INSERT INTO bookings.customer_note_version "
                    "(id, organisation_id, customer_id, staff_notes, source, changed_at) "
                    "VALUES (:id, :org, :customer, 'Planted', 'edit', now())"
                ),
                {"id": uuid.uuid4(), "org": b.org_id, "customer": b_customer},
            )
        assert getattr(raised.value.orig, "sqlstate", None) == "42501"


@pytest.mark.usefixtures("rls_on")
async def test_set_tenant_twice_replaces_the_tenant(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    a, a_customer, b, b_customer = await _two_businesses(db_async, async_client)
    async with _runtime_session() as session:
        await rls.set_tenant(session, a.org_id)
        await rls.set_tenant(session, b.org_id)
        rows = (
            await session.execute(text("SELECT id::text FROM bookings.customer"))
        ).all()
        assert [row.id for row in rows] == [b_customer]
        assert a_customer != b_customer
        assert rls.tenant(session) == b.org_id


@pytest.mark.usefixtures("rls_on")
async def test_the_bypass_ends_on_exit_and_when_the_block_raises(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    await _two_businesses(db_async, async_client)
    async with _runtime_session() as session:
        async with rls.bypass(session, rls.BypassReason.ADMIN):
            assert await _count(session, "bookings.customer") == 2
        assert await _count(session, "bookings.customer") == 0
        assert "rls_bypass_reason" not in session.info

        with pytest.raises(ValueError, match="boom"):
            async with rls.bypass(session, rls.BypassReason.ADMIN):
                raise ValueError("boom")
        assert "rls_bypass_reason" not in session.info
        assert await _count(session, "bookings.customer") == 0


async def _bypass_entries(db: AsyncSession) -> list[str]:
    db.expire_all()
    return list(
        (
            await db.scalars(
                text(
                    "SELECT entity_id FROM audit_entry "
                    "WHERE entity_type = 'rls_bypass' ORDER BY created_at"
                )
            )
        ).all()
    )


@pytest.mark.usefixtures("rls_on")
async def test_a_junk_token_writes_no_audit_row_and_a_found_one_writes_one(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    starts_at = (await _slots(async_client, studio))[0]
    made = await _book(async_client, studio, starts_at)
    assert made.status_code == 201, made.text
    token = made.json()["manage_token"]
    before = len(await _bypass_entries(db_async))

    for junk in ("j" * 40, "BK-JUNK-secret" * 3, token[:-3] + "xyz"):
        assert (
            await async_client.get(f"{API}/public/bookings/{junk}")
        ).status_code in {404, 422}
    assert len(await _bypass_entries(db_async)) == before

    found = await async_client.get(f"{API}/public/bookings/{token}")
    assert found.status_code == 200, found.text
    # A read-only request never commits, so it leaves only the log line (best effort).
    assert len(await _bypass_entries(db_async)) == before

    cancelled = await async_client.post(f"{API}/public/bookings/{token}/cancel")
    assert cancelled.status_code == 200, cancelled.text
    # A request that commits records exactly one entry for the booking found.
    assert len(await _bypass_entries(db_async)) == before + 1


@pytest.mark.usefixtures("rls_on")
async def test_a_worker_sweep_records_one_entry_per_job(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    before = len(await _bypass_entries(db_async))
    async with _runtime_session() as session:
        await reminders.enqueue_due_reminders(session, organisation_id=studio.org_id)
        await reminders.enqueue_due_rebook_reminders(
            session, organisation_id=studio.org_id
        )
        await session.commit()
    assert len(await _bypass_entries(db_async)) == before + 2


async def test_flag_off_writes_no_audit_row_and_issues_no_extra_statement(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "DB_RLS_TENANT_CONTEXT_ENABLED", False)
    statements: list[str] = []

    def count(_c: object, _cur: object, statement: str, *_a: object) -> None:
        statements.append(statement)

    event.listen(async_engine.sync_engine, "before_cursor_execute", count)
    try:
        async with async_session_factory() as session:
            await rls.set_tenant(session, "any")
            async with rls.bypass(session, rls.BypassReason.WORKER):
                await session.execute(text("SELECT 1"))
            await rls_bypass.record_bypass(session, rls.BypassReason.WORKER, job="x")
            await session.commit()
    finally:
        event.remove(async_engine.sync_engine, "before_cursor_execute", count)
    assert statements == ["SELECT 1"]
    assert await _bypass_entries(db_async) == []


@pytest.mark.usefixtures("rls_on")
async def test_a_database_error_inside_a_bypass_ends_it(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    await _two_businesses(db_async, async_client)
    async with _runtime_session() as session:
        with pytest.raises(DBAPIError):
            async with rls.bypass(session, rls.BypassReason.ADMIN):
                await session.execute(text("SELECT 1/0"))
        assert "rls_bypass_reason" not in session.info
        await session.rollback()
        assert await _count(session, "bookings.customer") == 0


@pytest.mark.usefixtures("rls_on")
@pytest.mark.parametrize(
    "failure", [DBAPIError("x", None, Exception("db")), asyncio.CancelledError()]
)
async def test_a_failed_apply_never_leaves_the_bypass_or_tenant_in_the_session(
    failure: BaseException, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Fail closed: if applying the setting fails on entry, session.info is put back
    and a later transaction of the same session is neither bypassed nor tenanted."""

    async def broken(_session: AsyncSession) -> None:
        raise failure

    working = rls._apply_now
    async with _runtime_session() as session:
        monkeypatch.setattr(rls, "_apply_now", broken)
        with pytest.raises(type(failure)):
            async with rls.bypass(session, rls.BypassReason.ADMIN):
                pytest.fail("the block must not run")
        assert "rls_bypass_reason" not in session.info
        with pytest.raises(type(failure)):
            await rls.set_tenant(session, "org-1")
        assert rls.tenant(session) is None
        monkeypatch.setattr(rls, "_apply_now", working)
        assert await _count(session, "bookings.customer") == 0
        await rls.set_tenant(session, "org-2")
        monkeypatch.setattr(rls, "_apply_now", broken)
        with pytest.raises(type(failure)):
            await rls.set_tenant(session, "org-3")
        assert rls.tenant(session) == "org-2"


@pytest.mark.usefixtures("rls_on")
async def test_a_bypass_cannot_start_inside_a_savepoint() -> None:
    async with _runtime_session() as session:
        await session.execute(text("SELECT 1"))
        async with session.begin_nested():
            with pytest.raises(RuntimeError, match="savepoint"):
                async with rls.bypass(session, rls.BypassReason.ADMIN):
                    pass


@pytest.mark.usefixtures("rls_on")
async def test_the_listener_covers_autobegin_commit_and_refresh(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    """Under async: the first statement autobegins a transaction, a commit ends the
    setting, and a refresh after the commit begins a new transaction that has it."""
    a, a_customer, _b, _b_customer = await _two_businesses(db_async, async_client)
    async with _runtime_session() as session:
        # Stored before any transaction exists: the autobegin picks it up.
        await rls.set_tenant(session, a.org_id)
        assert not session.in_transaction()
        assert await _count(session, "bookings.customer") == 1
        customer = await session.get(Customer, uuid.UUID(a_customer))
        assert customer is not None
        await session.commit()
        await session.refresh(customer)
        assert str(customer.id) == a_customer
        assert await _count(session, "bookings.customer_note_version") == 1


async def test_the_startup_check_names_a_login_that_skips_the_policies(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    # The suite's own login is a superuser (and the owner): it must be flagged.
    problems = await rls.check_connecting_role(db_async)
    assert "is a superuser" in problems
    monkeypatch.setattr(settings, "DB_RLS_TENANT_CONTEXT_ENABLED", True)

    monkeypatch.setattr(settings, "ENVIRONMENT", "local")
    await rls.verify_connecting_role(db_async)  # logs an error, starts anyway
    for environment in ("staging", "production"):
        monkeypatch.setattr(settings, "ENVIRONMENT", environment)
        with pytest.raises(rls.UnsafeConnectingRoleError, match="superuser"):
            await rls.verify_connecting_role(db_async)

    # Flag off: no check at all.
    monkeypatch.setattr(settings, "DB_RLS_TENANT_CONTEXT_ENABLED", False)
    await rls.verify_connecting_role(db_async)


@pytest.mark.usefixtures("rls_on")
async def test_the_startup_check_accepts_the_runtime_like_role() -> None:
    async with _runtime_session() as session:
        assert await rls.check_connecting_role(session) == []


def test_only_reviewed_modules_bypass_row_level_security() -> None:
    """Each bypass is a path the policies cannot protect: a new one is reviewed
    here and named by a ``BypassReason``."""
    callers = sorted(
        str(path.relative_to(SRC.parent))
        for path in SRC.rglob("*.py")
        if "rls.bypass(" in path.read_text(encoding="utf-8")
    )
    assert callers == ["src/bookings/public.py", "src/bookings/reminders.py"]
