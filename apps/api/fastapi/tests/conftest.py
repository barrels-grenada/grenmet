# Imports below the DB-isolation bootstrap are intentionally not at the top of
# the file (env must be set before any `src` import), so E402 is disabled here.
# ruff: noqa: E402
import functools
import os
import smtplib
import sys
from collections.abc import (
    AsyncGenerator,
    AsyncIterator,
    Awaitable,
    Callable,
    Generator,
    Iterator,
)
from datetime import timedelta
from pathlib import Path
from typing import TYPE_CHECKING, NotRequired, Protocol, TypedDict
from uuid import uuid4

if TYPE_CHECKING:
    from tests.bookings.memory_code_store import MemoryCodeStore

# Without it a release switch counts as off (src/feature_flags/service.py).
os.environ.setdefault("ENVIRONMENT", "local")

# --- Test database isolation -------------------------------------------------
# Every test truncates all application tables between runs, so the suite MUST
# NOT point at the development database. Force a dedicated database per run and worker
# BEFORE any `src` module is imported (settings are read at import time), then
# create and migrate it on demand. This makes it impossible for a stray
# `POSTGRES_SERVER=localhost` run to wipe dev data.
os.environ.setdefault("POSTGRES_SERVER", "localhost")

# --- Password hashing cost ---------------------------------------------------
# Fixtures create and authenticate users on almost every test, so the suite runs
# several bcrypt hash/verify pairs per test. At the production cost factor (12)
# each pair costs ~440ms, which was ~90% of total suite runtime. Cost 4 is
# ~1.8ms and exercises identical code paths. AuthConfig refuses a cost below 12
# outside ENVIRONMENT=local, so this can never weaken a deployed environment.
os.environ.setdefault("BCRYPT_ROUNDS", "4")

# Set the run ID before xdist launches workers; workers inherit it and the base.
from tests.database_target import (
    configure_database,
    require_owned_database,
    template_target,
)

configure_database(os.environ)

from src.feature_flags import service as feature_flag_service
from tests.broad_run import (
    names_few_tests,
    refusal,
    repeats_failures,
    seconds_beyond_one_domain,
)
from tests.endpoint_ledger import register_if_requested as register_endpoint_ledger
from tests.isolation import (
    is_ignored_sql,
    load_allowlist,
    offends,
    sql_without_reset,
)
from tests.network_guard import block_network, build_allowed_hosts
from tests.quarantine import load_quarantine, quarantine_key
from tests.sharding import load_durations, parse_shard, shard_of
from tests.shuffle import (
    env_seed,
    resolve_seed,
    reversal_ignored_note,
    reverse_items,
    reverse_requested,
    shuffle_items,
)


def _bootstrap_test_database() -> None:
    import psycopg
    from psycopg.conninfo import make_conninfo

    from src.config import settings

    target = settings.POSTGRES_DB
    template = template_target(
        os.environ["VERIFY_DB_BASE"], os.environ["VERIFY_RUN_ID"]
    )
    require_owned_database(target, os.environ)
    admin_dsn = make_conninfo(
        host=settings.POSTGRES_SERVER,
        port=settings.POSTGRES_PORT,
        user=settings.POSTGRES_USER,
        password=settings.POSTGRES_PASSWORD,
        dbname="postgres",
    )
    with psycopg.connect(admin_dsn, autocommit=True) as conn:
        conn.execute("SELECT pg_advisory_lock(hashtext(%s))", (template,))
        try:
            template_exists = conn.execute(
                "SELECT 1 FROM pg_database WHERE datname = %s", (template,)
            ).fetchone()
            if not template_exists:
                target_exists = conn.execute(
                    "SELECT 1 FROM pg_database WHERE datname = %s", (target,)
                ).fetchone()
                if not target_exists:
                    conn.execute(
                        psycopg.sql.SQL("CREATE DATABASE {}").format(
                            psycopg.sql.Identifier(target)
                        )
                    )

                from alembic.config import Config

                from alembic import command

                command.upgrade(Config("alembic.ini"), "head")

                from sqlalchemy.orm import Session

                from src.database import engine, init_db

                with Session(engine) as session:
                    init_db(session)
                engine.dispose()
                conn.execute(
                    psycopg.sql.SQL("CREATE DATABASE {} TEMPLATE {}").format(
                        psycopg.sql.Identifier(template),
                        psycopg.sql.Identifier(target),
                    )
                )

            target_exists = conn.execute(
                "SELECT 1 FROM pg_database WHERE datname = %s", (target,)
            ).fetchone()
            if not target_exists:
                conn.execute(
                    psycopg.sql.SQL("CREATE DATABASE {} TEMPLATE {}").format(
                        psycopg.sql.Identifier(target),
                        psycopg.sql.Identifier(template),
                    )
                )
        finally:
            conn.execute("SELECT pg_advisory_unlock(hashtext(%s))", (template,))


_test_database_bootstrapped = False

import httpx
import pytest
import pytest_asyncio
import resend
from sqlalchemy import text
from sqlalchemy.dialects import postgresql
from sqlalchemy.engine import URL, Engine
from sqlalchemy.ext.asyncio import AsyncSession

from src import email as email_module
from src import operational_metrics, recipients
from src.auth import service as auth_service
from src.auth.config import auth_settings
from src.auth.models import User
from src.auth.schemas import UserCreate
from src.auth.utils import create_access_token
from src.config import settings
from src.database import (
    async_engine,
    async_session_factory,
    init_db_async,
)
from src.email_config import email_settings
from src.feature_flags.models import FeatureFlag
from src.feature_flags.releases import ACCOUNT_RESTORE
from src.main import app
from src.orm import Base
from src.rate_limit import limiter
from tests.utils.utils import random_lower_string


@pytest.fixture(scope="session")
def weather_template() -> Generator[URL]:
    """Migrate one wxproducts template for per-test database clones."""
    import psycopg
    from sqlalchemy import create_engine
    from sqlalchemy.engine import make_url

    from tests.wxproducts.test_migrations import migrate

    base_url = make_url(str(settings.SQLALCHEMY_DATABASE_URI))
    admin_url = base_url.set(database="postgres", drivername="postgresql")
    worker = os.environ.get("PYTEST_XDIST_WORKER", "master")
    name = f"weather_template_{os.environ['VERIFY_RUN_ID']}_{worker}"
    with psycopg.connect(
        admin_url.render_as_string(hide_password=False), autocommit=True
    ) as admin:
        admin.execute(
            psycopg.sql.SQL("CREATE DATABASE {} ").format(psycopg.sql.Identifier(name))
        )
    engine = create_engine(base_url.set(database=name))
    try:
        migrate(engine)
        engine.dispose()
        yield base_url.set(database=name)
    finally:
        engine.dispose()
        with psycopg.connect(
            admin_url.render_as_string(hide_password=False), autocommit=True
        ) as admin:
            admin.execute(
                psycopg.sql.SQL("DROP DATABASE {} WITH (FORCE)").format(
                    psycopg.sql.Identifier(name)
                )
            )


@pytest.fixture
def fresh_weather_engine() -> Generator[Engine]:
    """Provide an empty wxproducts database for migration bootstrap tests."""
    import psycopg
    from sqlalchemy import create_engine
    from sqlalchemy.engine import make_url

    base_url = make_url(str(settings.SQLALCHEMY_DATABASE_URI))
    admin_url = base_url.set(database="postgres", drivername="postgresql")
    name = f"weather_test_{uuid4().hex}"
    with psycopg.connect(
        admin_url.render_as_string(hide_password=False), autocommit=True
    ) as admin:
        admin.execute(
            psycopg.sql.SQL("CREATE DATABASE {} ").format(psycopg.sql.Identifier(name))
        )
    engine = create_engine(base_url.set(database=name))
    try:
        yield engine
    finally:
        engine.dispose()
        with psycopg.connect(
            admin_url.render_as_string(hide_password=False), autocommit=True
        ) as admin:
            admin.execute(
                psycopg.sql.SQL("DROP DATABASE {} WITH (FORCE)").format(
                    psycopg.sql.Identifier(name)
                )
            )


@pytest.fixture
def weather_engine(request: pytest.FixtureRequest) -> Generator[Engine]:
    """Provide an isolated weather database with the schema each domain needs."""
    import psycopg
    from sqlalchemy import create_engine
    from sqlalchemy.engine import make_url

    base_url = make_url(str(settings.SQLALCHEMY_DATABASE_URI))
    admin_url = base_url.set(database="postgres", drivername="postgresql")
    name = f"weather_test_{uuid4().hex}"
    template: str | None = None
    if "wxproducts" in str(request.path):
        template = request.getfixturevalue("weather_template").database
    with psycopg.connect(
        admin_url.render_as_string(hide_password=False), autocommit=True
    ) as admin:
        if template:
            admin.execute(
                psycopg.sql.SQL("CREATE DATABASE {} TEMPLATE {}").format(
                    psycopg.sql.Identifier(name), psycopg.sql.Identifier(template)
                )
            )
        else:
            admin.execute(
                psycopg.sql.SQL("CREATE DATABASE {}").format(
                    psycopg.sql.Identifier(name)
                )
            )
    engine = create_engine(base_url.set(database=name))
    try:
        yield engine
    finally:
        engine.dispose()
        with psycopg.connect(
            admin_url.render_as_string(hide_password=False), autocommit=True
        ) as admin:
            admin.execute(
                psycopg.sql.SQL("DROP DATABASE {} WITH (FORCE)").format(
                    psycopg.sql.Identifier(name)
                )
            )


#: Migration-seeded reference data that cleanup must keep (tests never edit it).
REFERENCE_TABLES = {"events.categories"}

# Ledgers that refuse DELETE by a row trigger; cleanup lifts it inside the same
# transaction (DDL is transactional) and restores it before commit.
_APPEND_ONLY = (
    ("rewards.entry", "entry_append_only"),
    ("payments.ledger_entry", "ledger_entry_append_only"),
    ("events.activity", "activity_append_only"),
    ("hr.pay_line", "pay_line_locked"),
    ("hr.pay_deduction_line", "pay_deduction_line_locked"),
    ("hr.payslip", "payslip_append_only"),
    ("commerce.price", "price_append_only"),
    ("commerce.sale", "sale_append_only"),
    ("commerce.sale_line", "sale_line_append_only"),
    ("aviationmet.transmission", "transmission_append_only"),
    ("aviationmet.briefing", "briefing_retained"),
    ("aviationmet.sigmet_coordination", "sigmet_coordination_retained"),
    ("aviationmet.shift_handover_correction", "shift_handover_correction_kept"),
    ("aviationmet.shift_handover_removal", "shift_handover_removal_kept"),
    ("aviationmet.shift_handover_acceptance", "shift_handover_acceptance_kept"),
    ("aviationmet.shift_handover", "shift_handover_kept"),
    ("aviationmet.sent_report", "sent_report_kept"),
    ("aviationmet.found_report", "found_report_append_only"),
    ("audit_entry", "audit_entry_append_only"),
    ("baseline_audit", "baseline_audit_read_only"),
)
#: Tables emptied per transaction. A DELETE holds a lock on the table and on each of
#: its indexes until commit: all tables at once held about 2,050 locks per worker.
_CLEAR_CHUNK = 60


@functools.cache
def _clear_statement() -> str:
    """One server-side block that empties every table in dependency order.

    Sending it as a single statement replaces 175 separate DELETE round trips. It
    commits after every ``_CLEAR_CHUNK`` tables, so a worker never locks all of them
    at once. Row deletes are kept on purpose: TRUNCATE recreates each table's files,
    and with several workers the resulting checkpoint backlog stalled DROP DATABASE
    for minutes.
    """
    dialect = postgresql.dialect()
    triggers = dict(_APPEND_ONLY)
    tables = [
        table
        for table in reversed(Base.metadata.sorted_tables)
        if table.fullname not in REFERENCE_TABLES
    ]
    lines: list[str] = []
    for position, table in enumerate(tables, start=1):
        name = table.fullname
        delete = f"{table.delete().compile(dialect=dialect)};"
        # A ledger's trigger is lifted and restored within one transaction.
        if trigger := triggers.get(name):
            delete = (
                f"ALTER TABLE {name} DISABLE TRIGGER {trigger}; {delete}"
                f" ALTER TABLE {name} ENABLE TRIGGER {trigger};"
            )
        lines.append(delete)
        if position % _CLEAR_CHUNK == 0:
            lines.append("COMMIT;")
    return "DO $$ BEGIN\n" + "\n".join(lines) + "\nEND $$;"


async def _clear_database_async(session: AsyncSession) -> None:
    """Clear app tables in dependency order so FK constraints are respected."""
    await session.rollback()
    # The block commits by itself, which needs a connection outside a transaction.
    async with async_engine.connect() as connection:
        await connection.execution_options(isolation_level="AUTOCOMMIT")
        await connection.exec_driver_sql(_clear_statement())
    await _assert_categories_are_the_seed(session)
    await session.commit()


@functools.cache
def _expected_category_rows() -> set[tuple[object, ...]]:
    """The migration's seed, as (slug, parent slug, name, applies_to, sort, active, legacy)."""
    import importlib.util
    from pathlib import Path

    path = (
        Path(__file__).resolve().parents[1]
        / "alembic"
        / "versions"
        / "2026-10-22_events_taxonomy.py"
    )
    spec = importlib.util.spec_from_file_location("events_taxonomy_seed", path)
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    rows: set[tuple[object, ...]] = set()
    for order, (slug, name, applies, legacy, active, subs) in enumerate(
        module.TAXONOMY, start=1
    ):
        rows.add((slug, None, name, tuple(applies), order * 10, active, legacy))
        for sub_order, (sub_slug, sub_name) in enumerate(subs, start=1):
            rows.add(
                (
                    sub_slug,
                    slug,
                    sub_name,
                    tuple(applies),
                    sub_order * 10,
                    active,
                    legacy,
                )
            )
    return rows


async def _assert_categories_are_the_seed(session: AsyncSession) -> None:
    """Cleanup keeps ``events.categories``; fail closed if a test changed it."""
    found = {
        (r[0], r[1], r[2], tuple(r[3]), r[4], r[5], r[6])
        for r in (
            await session.execute(
                text(
                    "SELECT c.slug, p.slug, c.name, c.applies_to, c.sort_order,"
                    " c.active, c.legacy_category FROM events.categories c"
                    " LEFT JOIN events.categories p ON p.id = c.parent_id"
                )
            )
        ).all()
    }
    assert found == _expected_category_rows(), (
        "events.categories no longer equals the migration seed; tests must not edit it"
    )


def _cleanup_test_database() -> None:
    if not _test_database_bootstrapped:
        return

    import psycopg
    from psycopg.conninfo import make_conninfo

    target = settings.POSTGRES_DB
    require_owned_database(target, os.environ)
    dsn = make_conninfo(
        host=settings.POSTGRES_SERVER,
        port=settings.POSTGRES_PORT,
        user=settings.POSTGRES_USER,
        password=settings.POSTGRES_PASSWORD,
        dbname="postgres",
    )
    template = template_target(
        os.environ["VERIFY_DB_BASE"], os.environ["VERIFY_RUN_ID"]
    )
    with psycopg.connect(dsn, autocommit=True) as connection:
        # Same lock as the bootstrap and the migration rehearsal clones. A worker
        # drops its own database, then the shared template only when no other worker
        # database of this run is left, so the last worker out removes it and a
        # worker still running never loses it.
        connection.execute("SELECT pg_advisory_lock(hashtext(%s))", (template,))
        try:
            connection.execute(
                psycopg.sql.SQL("DROP DATABASE IF EXISTS {} WITH (FORCE)").format(
                    psycopg.sql.Identifier(target)
                )
            )
            others = connection.execute(
                "SELECT 1 FROM pg_database WHERE datname LIKE %s AND datname <> %s",
                (
                    f"{os.environ['VERIFY_DB_BASE']}_test_{os.environ['VERIFY_RUN_ID']}_gw%",
                    target,
                ),
            ).fetchone()
            if others is None:
                connection.execute(
                    psycopg.sql.SQL("DROP DATABASE IF EXISTS {} WITH (FORCE)").format(
                        psycopg.sql.Identifier(template)
                    )
                )
        finally:
            connection.execute("SELECT pg_advisory_unlock(hashtext(%s))", (template,))


@pytest.fixture(scope="session")
def test_database() -> Generator[None]:
    """Lazily create the application test database for integration tests."""
    global _test_database_bootstrapped
    _bootstrap_test_database()
    _test_database_bootstrapped = True
    try:
        yield
    finally:
        _cleanup_test_database()


@pytest.fixture(scope="session", autouse=True)
def disable_rate_limiting() -> Generator[None]:
    """Disable rate limiting during tests to prevent 429 errors from rapid login calls."""
    limiter.enabled = False
    # One key prefix per test process: RedisStorage.reset() deletes every key under its
    # prefix, so under pytest-xdist with one shared Redis a test that calls
    # ``limiter.reset()`` wiped the counters of other workers mid-test (the eleventh
    # upload answered 200). The in-memory fallback is per process already, and the
    # sign-in lockout counters live in their own store, so neither is affected.
    storage = getattr(limiter, "_storage", None)
    if storage is not None and hasattr(storage, "key_prefix"):
        storage.key_prefix = f"LIMITS_{os.getpid()}"
    yield
    limiter.enabled = True


@pytest.fixture
def patch_limiter_hit(monkeypatch: pytest.MonkeyPatch) -> Callable[..., None]:
    """Replace ``limiter.limiter.hit`` on the Redis-backed and the in-memory fallback
    limiter. slowapi's ``limiter`` property returns one or the other depending on
    ``_storage_dead``, which other tests and the default-limit middleware can flip, so
    patching only the current one is order dependent."""

    def patch(hit: Callable[..., object]) -> None:
        for name in ("_limiter", "_fallback_limiter"):
            target = getattr(limiter, name, None)
            if target is not None:
                monkeypatch.setattr(target, "hit", hit)

    return patch


@pytest.fixture
async def db_async(test_database: None) -> AsyncGenerator[AsyncSession]:
    """Async database session on a freshly cleared and seeded database.

    The database is cleared before each test, not after: the next test clears it
    anyway, so a second clear only cost time (about 90 ms a test).
    """
    assert test_database is None
    async with async_session_factory() as session:
        await _clear_database_async(session)
        await init_db_async(session)
        # The flag definitions are cached in process for 30 s; a flag an earlier
        # test switched on would otherwise outlive the rows it was read from (#2602).
        feature_flag_service.clear_cache()
        yield session
        await session.rollback()


@pytest.fixture(autouse=True)
def _open_payment_confirmation(
    request: pytest.FixtureRequest, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Let tests that save a studio's payment fields (#3618) or the business's WiPay
    account (#3672) reach the route's own logic: each would otherwise need a session
    that confirmed it's you. A test of the check carries
    ``@pytest.mark.real_payment_confirmation``
    (``tests/bookings/test_profile_payment_confirmation.py``,
    ``tests/payments/test_merchant_account_confirmation.py``)."""
    if request.node.get_closest_marker("real_payment_confirmation"):
        return

    async def confirmed(*_args: object, **_kwargs: object) -> None:
        return None

    monkeypatch.setattr(
        "src.bookings.confirmation.require_payment_settings_confirmation", confirmed
    )
    monkeypatch.setattr(
        "src.payments.confirmation.require_merchant_account_confirmation", confirmed
    )


@pytest.fixture(autouse=True)
def _open_handoff_terms_gate(
    request: pytest.FixtureRequest, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Most handoff tests build accounts with no terms row; open the terms gate
    (#3661) for them. A test of the gate carries ``@pytest.mark.real_terms_gate``
    (``tests/auth/test_handoff_terms_gate.py``)."""
    if request.node.get_closest_marker("real_terms_gate"):
        return
    from src.auth import app_service

    async def _open(*_: object, **__: object) -> None:
        return None

    monkeypatch.setattr(app_service, "_require_current_terms", _open)


@pytest.fixture(autouse=True)
def _open_step_up_gate(
    request: pytest.FixtureRequest, monkeypatch: pytest.MonkeyPatch
) -> Iterator[None]:
    """Let tests of step-up-protected routes (ADR-0070) reach the route's own logic.

    Those routes also need a ``barrels-admin`` session that stepped up, which each
    test would otherwise have to build. Here the gate only checks for a superuser. A
    test that exercises the gate itself carries ``@pytest.mark.real_step_up`` (see
    ``tests/auth/test_step_up.py``)."""
    if request.node.get_closest_marker("real_step_up"):
        yield
        return
    from src.auth import step_up
    from src.dependencies import (
        CurrentUser,
        SessionDep,
        TokenDep,
        get_current_active_superuser,
        get_current_mfa_superuser,
        get_step_up_superuser,
        require_assignment_step_up,
        require_console_step_up,
        require_holder_step_up,
        require_portal_holder_step_up,
    )
    from src.janitorial.dependencies import (
        require_access_step_up,
        require_contractor_step_up,
    )

    async def no_step_up(*_args: object, **_kwargs: object) -> None:
        return None

    async def open_console_gate() -> None:
        return None

    monkeypatch.setattr(step_up, "require_step_up", no_step_up)
    # Inline gates on routes a delegated manager also uses (``/auth/users``).
    monkeypatch.setattr(step_up, "require_step_up_on_console", no_step_up)
    monkeypatch.setattr(step_up, "require_step_up_on_portal", no_step_up)
    # ``mfa_step_up_gate`` keeps the MFA-session check and skips only the step-up stamp.
    app.dependency_overrides[get_step_up_superuser] = (
        get_current_mfa_superuser
        if request.node.get_closest_marker("mfa_step_up_gate")
        else get_current_active_superuser
    )
    app.dependency_overrides[require_console_step_up] = open_console_gate
    app.dependency_overrides[require_assignment_step_up] = open_console_gate
    app.dependency_overrides[require_access_step_up] = open_console_gate
    app.dependency_overrides[require_contractor_step_up] = open_console_gate
    # The keyed variant for routes that hold a global key (#3424): its key check stays.
    # Under ``mfa_step_up_gate`` a superuser keeps the authenticator and MFA-session
    # checks and only the step-up stamp is skipped.
    if request.node.get_closest_marker("mfa_step_up_gate"):

        async def mfa_holder_gate(
            current_user: CurrentUser, session: SessionDep, token: TokenDep
        ) -> None:
            from src.auth import privileged_mfa, superuser_mfa

            if current_user.is_superuser:
                superuser_mfa.require_superuser_mfa(current_user)
                await privileged_mfa.require_mfa_session(
                    session, current_user, token=token
                )

        app.dependency_overrides[require_holder_step_up] = mfa_holder_gate
        app.dependency_overrides[require_portal_holder_step_up] = mfa_holder_gate
    else:
        app.dependency_overrides[require_holder_step_up] = open_console_gate
        app.dependency_overrides[require_portal_holder_step_up] = open_console_gate
    try:
        yield
    finally:
        app.dependency_overrides.pop(get_step_up_superuser, None)
        app.dependency_overrides.pop(require_console_step_up, None)
        app.dependency_overrides.pop(require_assignment_step_up, None)
        app.dependency_overrides.pop(require_access_step_up, None)
        app.dependency_overrides.pop(require_contractor_step_up, None)
        app.dependency_overrides.pop(require_holder_step_up, None)
        app.dependency_overrides.pop(require_portal_holder_step_up, None)


@pytest.fixture
def mfa_admin(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> Callable[[], Awaitable[tuple[User, dict[str, str]]]]:
    """Factory for a superuser with an enrolled authenticator and an MFA-verified
    session: ``user, headers = await mfa_admin()``."""
    from cryptography.fernet import Fernet

    from src.auth import totp
    from src.utils.datetime import utc_now
    from tests.factories import make_user

    monkeypatch.setattr(
        auth_settings, "AUTH_TOTP_ENCRYPTION_KEYS", [Fernet.generate_key().decode()]
    )

    async def make() -> tuple[User, dict[str, str]]:
        admin = await make_user(db_async, superuser=True)
        admin.totp_secret = totp.encrypt_secret(totp.generate_secret())
        admin.totp_enabled = True
        await db_async.commit()
        stored, _ = await auth_service.create_session(
            session=db_async,
            user=admin,
            app_name=None,
            enforce_approval=False,
            mfa_verified_at=utc_now(),
        )
        token, _ = auth_service.issue_access_token_for_user(
            user=admin, db_session=stored
        )
        return admin, {"Authorization": f"Bearer {token}"}

    return make


@pytest.fixture
async def async_client(test_database: None) -> AsyncGenerator[httpx.AsyncClient]:
    """Preferred client for new tests: async HTTP client with ASGI transport (avoids event loop issues).

    Only ``db_async`` clears and seeds the database, and it does so before its test.
    A test that uses this client without ``db_async`` sees what the previous test on
    the worker left behind, so add ``db_async`` (or
    ``@pytest.mark.usefixtures("db_async")``) when the test reads or counts shared rows.
    """
    assert test_database is None
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://test",
    ) as client:
        yield client


def pytest_addoption(parser: pytest.Parser) -> None:
    parser.addoption(
        "--shard",
        default=None,
        metavar="INDEX/TOTAL",
        help="Run one of TOTAL balanced, file-aligned slices of the selected tests (1-based).",
    )
    parser.addoption(
        "--shuffle-seed",
        default=None,
        metavar="SEED|random",
        help="Shuffle test order with this seed ('random' picks and prints one); "
        "env TEST_SHUFFLE_SEED does the same. Off by default (#2602).",
    )


class _Shuffler:
    """Shuffles the tests (#2602). Shard selection is by whole file, so it gives the
    same result whether it runs before or after this hook."""

    def __init__(self, seed: int) -> None:
        self.seed = seed

    def pytest_report_header(self) -> str:
        return (
            f"shuffled test order: seed={self.seed} "
            f"(replay: TEST_SHUFFLE_SEED={self.seed})"
            f"{reversal_ignored_note(self.seed)}"
        )

    @pytest.hookimpl(trylast=True)
    def pytest_collection_modifyitems(self, items: list[pytest.Item]) -> None:
        shuffle_items(items, self.seed)


class _Reverser:
    """Runs the selected tests in reverse order (#2602), a fixed, replayable order."""

    def pytest_report_header(self) -> str:
        return "reversed test order (TEST_REVERSE_ORDER)"

    @pytest.hookimpl(trylast=True)
    def pytest_collection_modifyitems(self, items: list[pytest.Item]) -> None:
        reverse_items(items)


class _ShardSelector:
    """Deselects tests outside this shard, after ``-m`` and other filters ran."""

    def __init__(self, index: int, total: int) -> None:
        self.index = index
        self.total = total

    @pytest.hookimpl(trylast=True)
    def pytest_collection_modifyitems(
        self, config: pytest.Config, items: list[pytest.Item]
    ) -> None:
        mine = shard_of(
            [item.path.as_posix() for item in items],
            self.index,
            self.total,
            load_durations(),
        )
        kept = [item for item in items if item.path.as_posix() in mine]
        dropped = [item for item in items if item.path.as_posix() not in mine]
        if dropped:
            config.hook.pytest_deselected(items=dropped)
        items[:] = kept


def _stop_broad_run(config: pytest.Config) -> None:
    """GitHub CI runs the broad suites, not a developer machine (tests/broad_run.py)."""
    option = config.option
    no_tests = (
        option.help
        or option.collectonly
        or option.markers
        or option.showfixtures
        or option.show_fixtures_per_test
        or option.setupplan
        # Missing with "-p no:cacheprovider", as is "lf" below.
        or getattr(option, "cacheshow", None)
    )
    if no_tests or names_few_tests(option.keyword, option.markexpr):
        return
    where = (config.args, config.invocation_params.dir, Path(__file__).parents[1])
    if getattr(option, "lf", False):
        recorded = config.cache.get("cache/lastfailed", {})
        nothing_to_repeat = not recorded and option.last_failed_no_failures == "none"
        if nothing_to_repeat or repeats_failures(recorded, *where):
            return
    seconds = seconds_beyond_one_domain(*where, load_durations())
    if reason := refusal(seconds, os.environ):
        raise pytest.UsageError(reason)


def pytest_configure(config: pytest.Config) -> None:
    _stop_broad_run(config)
    register_endpoint_ledger(config)
    shard = config.getoption("--shard")
    if shard:
        index, total = parse_shard(shard)
        config.pluginmanager.register(_ShardSelector(index, total), "shard-selector")
    # An xdist worker re-reads the original command line ("random"), so it takes the
    # number its controller pinned in the environment instead.
    is_worker = hasattr(config, "workerinput")
    seed = resolve_seed(
        None if is_worker else config.getoption("--shuffle-seed"), env_seed()
    )
    if seed is not None:
        # One seed for the controller and every xdist worker: workers read the option
        # and the environment, so pin the resolved number in both (a worker that
        # drew its own "random" seed would collect a different order and xdist stops).
        config.option.shuffle_seed = str(seed)
        os.environ["TEST_SHUFFLE_SEED"] = str(seed)
        config.pluginmanager.register(_Shuffler(seed), "shuffler")
    elif reverse_requested():
        config.pluginmanager.register(_Reverser(), "reverser")


_DB_RESET_ALLOWLIST = load_allowlist()


@pytest.fixture(autouse=True)
def _early_daily_register(
    request: pytest.FixtureRequest, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Most register tests save made-up hours of March 2026 in one step, from before the
    daily register starts. A test of that start carries ``@pytest.mark.real_daily_start``
    (``tests/test_eregister_old_hours.py``)."""
    if request.node.get_closest_marker("real_daily_start"):
        return
    from src.eregister import observation_date

    monkeypatch.setattr(observation_date, "DAILY_FROM", observation_date.EARLIEST_ENTRY)


@pytest.fixture(autouse=True)
def _require_db_reset(request: pytest.FixtureRequest) -> None:
    """Fail a test that uses ``async_client`` without ``db_async`` (#2602).

    Without ``db_async`` the test sees rows an earlier test left behind. Add
    ``db_async``, or ``@pytest.mark.no_db_reset`` when it reads no shared rows.
    ``tests/db_reset_allowlist.txt`` is empty and closed.
    Rules: ``tests/isolation.py``.
    """
    node = quarantine_key(request.node.nodeid)
    bad = offends(
        request.fixturenames,
        has_marker=request.node.get_closest_marker("no_db_reset") is not None,
    )
    listed = node in _DB_RESET_ALLOWLIST
    if bad and not listed:
        pytest.fail(
            f"{node} uses async_client without db_async: add db_async (or "
            "@pytest.mark.no_db_reset if it reads no shared rows); see tests/isolation.py",
            pytrace=False,
        )
    if listed and not bad:
        pytest.fail(
            f"{node} no longer needs its line in tests/db_reset_allowlist.txt: delete it",
            pytrace=False,
        )


_APP_SQL_IN_CALL: list[str] | None = None


def _record_app_sql(*args: object) -> None:
    """Remember the first statement of the running test that reads or writes app rows.

    SQLAlchemy calls ``before_cursor_execute`` with (conn, cursor, statement, ...).
    """
    statement = str(args[2])
    if (
        _APP_SQL_IN_CALL is not None
        and not _APP_SQL_IN_CALL
        and not is_ignored_sql(statement)
    ):
        _APP_SQL_IN_CALL.append(" ".join(statement.split()))


def _install_sql_probe() -> None:
    from sqlalchemy import event

    from src.database import async_engine, engine

    for target in (async_engine.sync_engine, engine):
        event.listen(target, "before_cursor_execute", _record_app_sql)


_install_sql_probe()


@pytest.hookimpl(wrapper=True)
def pytest_runtest_call(item: pytest.Item) -> Generator[None]:
    """Fail a test that ran app-database SQL without ``db_async`` (#2602).

    Covers what the ``async_client`` check cannot see: a test with its own client
    or one that calls a service directly. Only the test call is watched, not the
    fixtures that seed or reset. Rules: ``tests/isolation.py``.
    """
    global _APP_SQL_IN_CALL
    seen: list[str] = []
    _APP_SQL_IN_CALL = seen
    try:
        result = yield
    finally:
        _APP_SQL_IN_CALL = None
    if seen:
        node = quarantine_key(item.nodeid)
        statement = sql_without_reset(
            getattr(item, "fixturenames", ()),
            node,
            seen[0],
        )
        if statement is not None:
            marked = item.get_closest_marker("no_db_reset") is not None
            pytest.fail(
                f"{node} ran SQL on the app database without db_async"
                f"{' (it is marked no_db_reset, which promises no shared reads)' if marked else ''}"
                f": {statement[:200]}. Add db_async (and create the rows it needs)"
                " or, if it reads nothing shared, make it touch no app-database"
                " table; see tests/isolation.py",
                pytrace=False,
            )
    return result


def pytest_collection_modifyitems(items: list[pytest.Item]) -> None:
    """Classify tests by whether they request the real application database."""
    integration_fixtures = {
        "async_client",
        "db_async",
        "test_database",
        "weather_engine",
        "fresh_weather_engine",
        "image_database",
        "profile_session",
    }
    for item in items:
        marker = (
            "integration"
            if integration_fixtures.intersection(item.fixturenames)
            else "unit"
        )
        item.add_marker(marker)
    # Tests that fail at random (tests/quarantine.txt): still run and reported,
    # but a failure does not fail the run until the linked issue is fixed.
    quarantined = load_quarantine()
    for item in items:
        issue = quarantined.get(quarantine_key(item.nodeid))
        if issue is not None:
            item.add_marker(
                pytest.mark.xfail(strict=False, reason=f"quarantined, issue #{issue}")
            )


@pytest.fixture(autouse=True)
def code_store() -> Generator[MemoryCodeStore]:
    """Booking email-code store in memory so tests need no Redis (and stay isolated)."""
    from src.bookings import email_code
    from tests.bookings.memory_code_store import MemoryCodeStore

    store = MemoryCodeStore()
    previous = email_code.set_store(store)
    yield store
    email_code.set_store(previous)


class EmailSendCall(TypedDict):
    email_to: str
    subject: str
    html_content: str
    # Present only for mail that carries extra headers (List-Unsubscribe).
    headers: NotRequired[dict[str, str]]
    # Present only for mail that carries a plain-text part.
    text_content: NotRequired[str]
    # Present only for business mail (sender display name and Reply-To).
    from_name: NotRequired[str]
    reply_to: NotRequired[str]


class EmailSender(Protocol):
    def __call__(
        self,
        *,
        email_to: str,
        subject: str = "",
        html_content: str = "",
        headers: dict[str, str] | None = None,
    ) -> None: ...


@pytest.fixture(autouse=True)
def _block_real_network(request: pytest.FixtureRequest) -> Iterator[None]:
    """Fail any test that reaches a host other than the test database, Redis or
    loopback (#2603). Opt out with @pytest.mark.allow_network."""
    if request.node.get_closest_marker("allow_network"):
        yield
        return
    from src.config import settings
    from src.operational_metrics import settings as metrics_settings
    from src.redis_config import redis_config

    allowed = build_allowed_hosts(
        settings.POSTGRES_SERVER,
        tuple(u for u in (redis_config.REDIS_URL, metrics_settings.REDIS_URL) if u),
    )
    with block_network(allowed):
        yield


@pytest.fixture(autouse=True)
async def _close_weather_engine() -> AsyncGenerator[None]:
    """Account deletion reaches the weather database (#3423); its cached engine
    is bound to one test's event loop, so drop it after every test."""
    yield
    from src.wxproducts import database as weather_database

    await weather_database.close_engine()


@pytest.fixture(autouse=True)
def outbound_email_calls() -> list[EmailSendCall]:
    return []


@pytest.fixture(autouse=True)
def _no_email_refusal_burst() -> None:
    """The refused-mail burst count is process state: a test that refuses mail
    must not push a later test over the threshold (one stray error line)."""
    operational_metrics.reset_email_refusals()


@pytest.fixture(autouse=True)
def stub_email_sender(
    monkeypatch: pytest.MonkeyPatch,
    outbound_email_calls: list[EmailSendCall],
) -> EmailSender:
    """Record provider sends so test runs never contact a real email service."""
    original_sender = email_module.send_email

    def record_send(
        *,
        email_to: str,
        subject: str = "",
        html_content: str = "",
        headers: dict[str, str] | None = None,
        text_content: str | None = None,
        from_name: str | None = None,
        reply_to: str | None = None,
        idempotency_key: str | None = None,
        kind: str | None = None,
    ) -> None:
        # Not recorded: tests that check the key capture the sender themselves.
        del idempotency_key, kind
        call: EmailSendCall = {
            "email_to": email_to,
            "subject": subject,
            "html_content": html_content,
        }
        if headers:
            call["headers"] = headers
        if text_content:
            call["text_content"] = text_content
        if from_name:
            call["from_name"] = from_name
        if reply_to:
            call["reply_to"] = reply_to
        outbound_email_calls.append(call)

    def block_provider(*_args: object, **_kwargs: object) -> None:
        raise AssertionError(
            "Real email transport called in tests; mock the provider explicitly."
        )

    # Patch the canonical sender first so any module imported later gets the stub.
    monkeypatch.setattr(email_module, "send_email", record_send)
    # Patch modules already holding ``from src.email import send_email`` aliases.
    for module in tuple(sys.modules.values()):
        if (
            module is not None
            and getattr(module, "__name__", "").startswith("src.")
            and getattr(module, "send_email", None) is original_sender
        ):
            monkeypatch.setattr(module, "send_email", record_send)

    # Guard transport entry points too, so an unpatched alias fails closed.
    monkeypatch.setattr(resend.Emails, "send", block_provider)
    monkeypatch.setattr(smtplib, "SMTP", block_provider)
    monkeypatch.setattr(smtplib, "SMTP_SSL", block_provider)
    return record_send


@pytest.fixture(autouse=True)
def production_delivery(monkeypatch: pytest.MonkeyPatch) -> None:
    """Every test delivers as production does, whatever else the environment is.

    A test about a test environment sets ``recipients.settings.ENVIRONMENT``: this is a
    copy of the settings, so sign-in and hashing keep theirs."""
    production = settings.model_copy(update={"ENVIRONMENT": "production"})
    monkeypatch.setattr(recipients, "settings", production)


@pytest.fixture
async def superuser_token_headers_async(
    db_async: AsyncSession,
) -> dict[str, str]:
    """Mint a superuser JWT without exercising the login endpoint per test."""
    user = await auth_service.get_user_by_email(
        session=db_async, email=str(settings.FIRST_SUPERUSER)
    )
    if user is None or user.id is None:
        raise RuntimeError("Test template did not contain the superuser")
    token = create_access_token(
        user.id,
        expires_delta=timedelta(minutes=auth_settings.ACCESS_TOKEN_EXPIRE_MINUTES),
    )
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture
async def second_superuser_headers_async(
    db_async: AsyncSession,
) -> dict[str, str]:
    """A different superuser, for flows that need a second person (CAP approval)."""
    from tests.factories import make_user

    user = await make_user(db_async, superuser=True)
    token = create_access_token(
        user.id,
        expires_delta=timedelta(minutes=auth_settings.ACCESS_TOKEN_EXPIRE_MINUTES),
    )
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture
async def normal_user_token_headers_async(
    db_async: AsyncSession,
) -> dict[str, str]:
    """Create the test user if needed, then mint a JWT without HTTP/bcrypt."""
    user = await auth_service.get_user_by_email(
        session=db_async, email=email_settings.EMAIL_TEST_USER
    )
    if user is None:
        user = await auth_service.create_user(
            session=db_async,
            user_create=UserCreate(
                email=email_settings.EMAIL_TEST_USER,
                username=email_settings.EMAIL_TEST_USER.split("@")[0],
                password=random_lower_string(),
                first_name="Test",
                last_name="User",
            ),
        )
    if user.id is None:
        raise RuntimeError("Test user has no ID")
    token = create_access_token(
        user.id,
        expires_delta=timedelta(minutes=auth_settings.ACCESS_TOKEN_EXPIRE_MINUTES),
    )
    return {"Authorization": f"Bearer {token}"}


@pytest_asyncio.fixture
async def deletes_at_once(db_async: AsyncSession) -> AsyncIterator[None]:
    """Turn `account-restore` off: "Delete my account" wipes at once, as on live now."""
    db_async.add(FeatureFlag(key=ACCOUNT_RESTORE.key, enabled=False))
    await db_async.flush()
    feature_flag_service.clear_cache()
    yield
    feature_flag_service.clear_cache()
