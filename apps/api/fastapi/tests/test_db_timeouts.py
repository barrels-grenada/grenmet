"""Migration lock timeout and idle-in-transaction limit (release runbook, "Migration lock timeouts")."""

import ast
import time
import uuid
from pathlib import Path
from unittest.mock import Mock

import pytest
from alembic.config import Config
from alembic.operations import Operations
from alembic.runtime.migration import MigrationContext
from pydantic import ValidationError
from sqlalchemy import Column, Integer, MetaData, Table, func, select, text
from sqlalchemy.engine import Connection, Engine
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from alembic import command
from src import database, db_timeouts
from src.config import Settings, settings
from src.eregister.config import eregister_settings
from src.janitorial.config import janitorial_settings
from src.transport.config import transport_settings
from src.wxproducts.config import wxproducts_settings
from src.wxwatch.config import wxwatch_settings

API_ROOT = Path(__file__).resolve().parents[1]
ALEMBIC_ENV = API_ROOT / "alembic" / "env.py"
OTHER_HISTORIES = {
    "eregister": eregister_settings,
    "janitorial": janitorial_settings,
    "transport": transport_settings,
    "wxproducts": wxproducts_settings,
    "wxwatch": wxwatch_settings,
}


def test_lock_timeout_default_is_ten_seconds() -> None:
    assert Settings.model_fields["MIGRATION_LOCK_TIMEOUT"].default == "10s"


@pytest.mark.parametrize("value", ["10s", "500ms", "1min", "0", " 30s "])
def test_lock_timeout_accepts_postgres_intervals(value: str) -> None:
    assert db_timeouts.parse_lock_timeout(value) == value.strip()


@pytest.mark.parametrize("value", ["", "10", "10 seconds", "10s; DROP TABLE x", "1h"])
def test_lock_timeout_rejects_anything_else(value: str) -> None:
    with pytest.raises(ValueError, match="MIGRATION_LOCK_TIMEOUT"):
        db_timeouts.parse_lock_timeout(value)


def test_idle_in_transaction_args_follow_seconds() -> None:
    assert db_timeouts.idle_in_transaction_connect_args(300) == {
        "server_settings": {"idle_in_transaction_session_timeout": "300000"}
    }
    assert db_timeouts.idle_in_transaction_connect_args(0) == {}


async def test_secondary_idle_limit_can_be_disabled(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src.wxproducts import database as weather

    monkeypatch.setattr(settings, "DB_IDLE_IN_TRANSACTION_TIMEOUT", 0)
    monkeypatch.setattr(settings, "DB_STATEMENT_TIMEOUT_SECONDS", 9)
    monkeypatch.setattr(weather, "_engine", None)
    monkeypatch.setattr(
        weather.wxproducts_settings, "DATABASE_URL", "postgresql:///pool_test"
    )
    engine = weather.get_engine()
    assert engine is not None
    connect = Mock(side_effect=RuntimeError("stop before connect"))
    monkeypatch.setattr(engine.dialect, "connect", connect)
    with pytest.raises(RuntimeError, match="stop before connect"):
        await engine.connect()
    startup = connect.call_args.kwargs["server_settings"]
    assert "idle_in_transaction_session_timeout" not in startup
    assert startup["statement_timeout"] == "9000"
    assert startup["application_name"] == f"{settings.ENVIRONMENT}.api"


@pytest.mark.usefixtures("db_async")
async def test_lock_timeout_is_set_on_the_session_and_survives_commit() -> None:
    """Session-level, so a commit mid-migration (Alembic autocommit_block) keeps it."""
    async with database.async_engine.connect() as conn:
        await conn.run_sync(db_timeouts.set_migration_lock_timeout, "10s")
        assert (await conn.exec_driver_sql("SHOW lock_timeout")).scalar_one() == "10s"
        await conn.commit()
        assert (await conn.exec_driver_sql("SHOW lock_timeout")).scalar_one() == "10s"


def _probe_table(name: str) -> Table:
    return Table(name, MetaData(), Column("id", Integer), schema="public")


def _commit_mid_run_then_ddl(
    connection: Connection, name: str, seen: list[str]
) -> None:
    """Shape of an Alembic upgrade with autocommit_block (three HR/CAP revisions use it)."""
    context = MigrationContext.configure(connection)
    operations = Operations(context)
    with context.begin_transaction():
        db_timeouts.set_migration_lock_timeout(connection, "200ms")
        with context.autocommit_block():
            connection.exec_driver_sql("SELECT 1")
        seen.append(connection.exec_driver_sql("SHOW lock_timeout").scalar_one())
        operations.add_column(name, Column("extra", Integer), schema="public")


@pytest.mark.usefixtures("db_async")
async def test_ddl_after_an_autocommit_block_still_fails_fast_behind_a_leaked_lock() -> (
    None
):
    name = f"lock_probe_{uuid.uuid4().hex[:8]}"
    async with database.async_engine.begin() as conn:
        await conn.run_sync(_probe_table(name).create)
    leaked = await database.async_engine.connect()
    try:
        await leaked.execute(select(func.count()).select_from(_probe_table(name)))
        async with database.async_engine.connect() as migration:
            # Backstop: if the lock timeout were lost, the ALTER would hit this instead of hanging.
            await migration.exec_driver_sql("SET statement_timeout = '5s'")
            await migration.commit()
            seen: list[str] = []
            started = time.monotonic()
            with pytest.raises(DBAPIError, match="lock timeout"):
                await migration.run_sync(_commit_mid_run_then_ddl, name, seen)
            assert seen == ["200ms"]
            assert time.monotonic() - started < 5
    finally:
        await leaked.rollback()
        await leaked.close()
        async with database.async_engine.begin() as conn:
            await conn.run_sync(_probe_table(name).drop, checkfirst=True)


def test_settings_reject_a_bad_lock_timeout_at_startup(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("MIGRATION_LOCK_TIMEOUT", "10 seconds")
    # Settings reads the environment; ** keeps mypy from demanding the required fields.
    with pytest.raises(ValidationError, match="MIGRATION_LOCK_TIMEOUT"):
        Settings(**{})


def test_settings_accept_the_default_lock_timeout(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("MIGRATION_LOCK_TIMEOUT", raising=False)
    assert Settings(**{}).MIGRATION_LOCK_TIMEOUT == "10s"


@pytest.mark.usefixtures("db_async")
async def test_migration_ddl_fails_fast_behind_a_leaked_read_lock() -> None:
    """Same shape as the v1.0.3 stall: a read that never ends its transaction holds ACCESS SHARE."""
    async with database.async_engine.begin() as conn:
        await conn.exec_driver_sql("DROP TABLE IF EXISTS public.lock_probe")
        await conn.exec_driver_sql("CREATE TABLE public.lock_probe (id integer)")
    leaked = await database.async_engine.connect()
    try:
        await leaked.exec_driver_sql("SELECT count(*) FROM public.lock_probe")
        async with database.async_engine.connect() as migration:
            await migration.run_sync(db_timeouts.set_migration_lock_timeout, "200ms")
            started = time.monotonic()
            with pytest.raises(DBAPIError, match="lock timeout"):
                await migration.exec_driver_sql(
                    "ALTER TABLE public.lock_probe ADD COLUMN extra integer"
                )
            assert time.monotonic() - started < 5
            await migration.rollback()
    finally:
        await leaked.rollback()
        await leaked.close()
        async with database.async_engine.begin() as conn:
            await conn.exec_driver_sql("DROP TABLE IF EXISTS public.lock_probe")


@pytest.mark.usefixtures("db_async")
async def test_main_engine_sets_the_idle_in_transaction_limit() -> None:
    async with database.async_engine.connect() as conn:
        result = await conn.exec_driver_sql(
            "SELECT setting FROM pg_settings WHERE name = 'idle_in_transaction_session_timeout'"
        )
        assert result.scalar_one() == str(
            settings.DB_IDLE_IN_TRANSACTION_TIMEOUT * 1000
        )


def test_alembic_env_sets_lock_timeout_before_the_migration_lock() -> None:
    """env.py cannot be imported outside Alembic, so check its wiring in the source."""
    tree = ast.parse(ALEMBIC_ENV.read_text(encoding="utf-8"))
    run = next(
        node
        for node in tree.body
        if isinstance(node, ast.FunctionDef) and node.name == "do_run_migrations"
    )
    timeout = [
        node
        for node in ast.walk(run)
        if isinstance(node, ast.Call)
        and ast.unparse(node.func) == "db_timeouts.set_migration_lock_timeout"
    ]
    advisory = [
        node
        for node in ast.walk(run)
        if isinstance(node, ast.Call) and "pg_advisory_xact_lock" in ast.unparse(node)
    ]
    assert len(timeout) == 1, "do_run_migrations must set the lock timeout once"
    assert [ast.unparse(arg) for arg in timeout[0].args] == [
        "connection",
        "settings.MIGRATION_LOCK_TIMEOUT",
    ]
    assert advisory, "the advisory migration lock is still taken"
    assert timeout[0].lineno < advisory[0].lineno


@pytest.mark.parametrize("domain", sorted(OTHER_HISTORIES))
def test_the_other_histories_fail_fast_behind_a_held_lock(
    domain: str, fresh_weather_engine: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The domain's own env.py, as prestart runs it, behind a session that holds a lock."""
    url = fresh_weather_engine.url
    monkeypatch.setattr(
        OTHER_HISTORIES[domain], "DATABASE_URL", url.render_as_string(False)
    )
    config = Config(str(API_ROOT / "src" / domain / "alembic.ini"))
    config.attributes["expected_database"] = url.database
    command.upgrade(config, "head")

    monkeypatch.setattr(settings, "MIGRATION_LOCK_TIMEOUT", "200ms")
    with fresh_weather_engine.connect() as leaked:
        # Backstop: without the lock limit the upgrade hits this instead of hanging.
        leaked.exec_driver_sql(
            f"ALTER DATABASE \"{url.database}\" SET statement_timeout = '5s'"
        )
        leaked.commit()
        leaked.exec_driver_sql(
            f"LOCK TABLE {domain}_alembic_version IN ACCESS EXCLUSIVE MODE"
        )
        with pytest.raises(DBAPIError, match="lock timeout"):
            command.upgrade(config, "head")
        leaked.rollback()
    # The held lock gone, the same run passes: the deploy's retry relies on that.
    command.upgrade(config, "head")


# --- statement_timeout and application_name (#2595) ---


def test_server_settings_name_the_process_and_bound_statements() -> None:
    assert db_timeouts.server_settings(
        environment="production",
        role="api",
        statement_timeout=30_000,
        idle_in_transaction_seconds=300,
    ) == {
        "application_name": "production.api",
        "statement_timeout": "30000",
        "idle_in_transaction_session_timeout": "300000",
    }
    assert "statement_timeout" not in db_timeouts.server_settings(
        environment="local", role="script", statement_timeout=0
    )


def test_statement_limit_by_role() -> None:
    assert db_timeouts.statement_timeout_ms("api", 30, 300) == 30_000
    assert db_timeouts.statement_timeout_ms("worker", 30, 300) == 300_000
    assert db_timeouts.statement_timeout_ms("migrations", 30, 300) == 0
    assert db_timeouts.statement_timeout_ms("script", 30, 300) == 0
    assert db_timeouts.statement_timeout_ms("api", 0, 300) == 0


def test_unknown_role_is_refused() -> None:
    with pytest.raises(ValueError, match="unknown database process role"):
        db_timeouts.set_process_role("cron")


def test_sync_connect_args_carry_name_and_limit() -> None:
    args = db_timeouts.psycopg_connect_args(
        environment="staging", role="worker", statement_timeout=300_000
    )
    assert args == {
        "application_name": "staging.worker",
        "options": "-c statement_timeout=300000",
    }
    assert db_timeouts.sync_connect_args("migrations") == {
        "application_name": f"{settings.ENVIRONMENT}.migrations"
    }


def test_defaults() -> None:
    assert Settings.model_fields["DB_STATEMENT_TIMEOUT_SECONDS"].default == 30
    assert Settings.model_fields["DB_WORKER_STATEMENT_TIMEOUT_SECONDS"].default == 300


@pytest.mark.usefixtures("db_async")
async def test_main_engine_sets_statement_timeout_and_application_name() -> None:
    async with database.async_engine.connect() as conn:
        timeout = (await conn.exec_driver_sql("SHOW statement_timeout")).scalar_one()
        name = (
            await conn.exec_driver_sql("SELECT current_setting('application_name')")
        ).scalar_one()
    assert timeout == f"{settings.DB_STATEMENT_TIMEOUT_SECONDS}s"
    assert name == f"{settings.ENVIRONMENT}.api"


@pytest.mark.usefixtures("db_async")
async def test_worker_role_gets_the_worker_limit_and_name() -> None:
    db_timeouts.set_process_role("worker")
    try:
        async with database.async_engine.connect() as conn:
            timeout = (
                await conn.exec_driver_sql("SHOW statement_timeout")
            ).scalar_one()
            name = (
                await conn.exec_driver_sql("SELECT current_setting('application_name')")
            ).scalar_one()
    finally:
        db_timeouts.set_process_role("api")
    assert timeout == "5min"
    assert name == f"{settings.ENVIRONMENT}.worker"


@pytest.mark.usefixtures("db_async")
async def test_query_past_the_limit_is_cancelled(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from sqlalchemy.ext.asyncio import create_async_engine
    from sqlalchemy.pool import NullPool

    monkeypatch.setattr(settings, "DB_STATEMENT_TIMEOUT_SECONDS", 1)
    engine = create_async_engine(database._async_url, poolclass=NullPool)
    db_timeouts.install_asyncpg_settings(engine)
    try:
        async with engine.connect() as conn:
            started = time.monotonic()
            with pytest.raises(DBAPIError, match="statement timeout") as caught:
                await conn.exec_driver_sql("SELECT pg_sleep(5)")
            assert time.monotonic() - started < 4
            assert getattr(caught.value.orig, "sqlstate", None) == "57014"
    finally:
        await engine.dispose()


@pytest.mark.usefixtures("db_async")
async def test_printix_export_limit_still_overrides_the_default() -> None:
    from src.ticketing import analytics

    assert analytics.EXPORT_TIMEOUT_MS > settings.DB_STATEMENT_TIMEOUT_SECONDS * 1000
    async with database.async_engine.connect() as conn:
        await conn.exec_driver_sql(
            f"SET LOCAL statement_timeout = {analytics.EXPORT_TIMEOUT_MS}"
        )
        inside = (await conn.exec_driver_sql("SHOW statement_timeout")).scalar_one()
        await conn.rollback()
        after = (await conn.exec_driver_sql("SHOW statement_timeout")).scalar_one()
    assert inside == "1min"
    assert after == f"{settings.DB_STATEMENT_TIMEOUT_SECONDS}s"


async def test_query_timeout_handler_answers_503_and_reraises_other_errors() -> None:
    from types import SimpleNamespace

    from starlette.requests import Request

    from src.exceptions import query_timeout_handler

    request = Request(
        {"type": "http", "path": "/x", "headers": [], "query_string": b""}
    )
    cancelled = DBAPIError("SELECT 1", None, SimpleNamespace(sqlstate="57014"))
    response = await query_timeout_handler(request, cancelled)
    assert response.status_code == 503
    other = DBAPIError("SELECT 1", None, SimpleNamespace(sqlstate="40001"))
    with pytest.raises(DBAPIError):
        await query_timeout_handler(request, other)


# --- long report and export paths raise their own limit ---


@pytest.mark.usefixtures("db_async")
async def test_extend_statement_timeout_wins_over_the_default_for_one_transaction() -> (
    None
):
    async with database.async_engine.connect() as conn:
        session = AsyncSession(bind=conn)
        await db_timeouts.extend_statement_timeout(session)
        inside = (await session.execute(text("SHOW statement_timeout"))).scalar_one()
        await session.rollback()
        after = (await session.execute(text("SHOW statement_timeout"))).scalar_one()
    assert inside == "2min"
    assert after == f"{settings.DB_STATEMENT_TIMEOUT_SECONDS}s"


async def test_extend_statement_timeout_is_a_no_op_when_the_limit_is_disabled(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "DB_STATEMENT_TIMEOUT_SECONDS", 0)

    class Boom:
        async def execute(self, *_args: object) -> None:
            raise AssertionError("must not run SQL")

    await db_timeouts.extend_statement_timeout(Boom())


LONG_PATHS = [
    ("src/hr/payroll/service.py", "export_csv"),
    ("src/hr/payroll/payslips.py", "gl_csv"),
    ("src/payments/service.py", "reconciliation"),
    ("src/events/service/settlement.py", "settlement_csv"),
    ("src/cap/warning_statistics.py", "read_statistics"),
]


@pytest.mark.parametrize(("path", "function"), LONG_PATHS)
def test_long_paths_raise_the_limit_before_their_queries(
    path: str, function: str
) -> None:
    """Each report or export calls the SET LOCAL helper before its first query."""
    source = (Path(__file__).resolve().parents[1] / path).read_text(encoding="utf-8")
    node = next(
        n
        for n in ast.walk(ast.parse(source))
        if isinstance(n, ast.AsyncFunctionDef) and n.name == function
    )
    calls = [
        n
        for n in ast.walk(node)
        if isinstance(n, ast.Call)
        and ast.unparse(n.func) == "db_timeouts.extend_statement_timeout"
    ]
    assert len(calls) == 1
    first_query = min(
        (
            n.lineno
            for n in ast.walk(node)
            if isinstance(n, ast.Await)
            and "extend_statement_timeout" not in ast.unparse(n)
        ),
        default=calls[0].lineno,
    )
    assert calls[0].lineno <= first_query
