"""Connection pool and Postgres session limits.

Alembic limits lock waits during migrations. The async engines bound checkout
waits and ask Postgres to end sessions left idle in a transaction.
"""

import re
from typing import Any

from sqlalchemy import text
from sqlalchemy.engine import Connection

# A Postgres interval for lock_timeout: "0" disables, otherwise digits and a unit.
_LOCK_TIMEOUT = re.compile(r"0|[1-9][0-9]{0,5}(ms|s|min)")


def parse_lock_timeout(value: str) -> str:
    """Return a validated lock_timeout interval, or raise before anything reaches SQL."""
    cleaned = value.strip()
    if not _LOCK_TIMEOUT.fullmatch(cleaned):
        raise ValueError(
            f"MIGRATION_LOCK_TIMEOUT must be a Postgres interval such as 10s, 500ms or 1min, or 0: {value!r}"
        )
    return cleaned


def set_migration_lock_timeout(connection: Connection, interval: str) -> None:
    """Set lock_timeout on the migration connection's session.

    Session-level, not transaction-local: Alembic's autocommit_block commits mid-run,
    and a transaction-local value would be lost there. The migration connection comes
    from a NullPool and is closed afterwards, so the value cannot reach app sessions.
    Run it inside the migration transaction so a failed upgrade rolls it back too.
    """
    value = parse_lock_timeout(interval)
    connection.execute(
        text("SELECT set_config('lock_timeout', :value, false)"), {"value": value}
    )


def async_pool_options() -> dict[str, int | bool]:
    """Shared checkout and recycling settings. Each pool keeps its own capacity."""
    from src.config import settings

    return {
        "pool_pre_ping": True,
        "pool_timeout": settings.DB_POOL_TIMEOUT,
        "pool_recycle": settings.DB_POOL_RECYCLE,
    }


def idle_in_transaction_connect_args(seconds: int) -> dict[str, Any]:
    """asyncpg startup settings that end a connection idle in a transaction; 0 leaves Postgres' default."""
    if seconds <= 0:
        return {}
    return {
        "server_settings": {
            "idle_in_transaction_session_timeout": str(seconds * 1000),
        }
    }


# Process role, named in pg_stat_activity as ``<environment>.<role>``. The API is the
# default; the ARQ worker calls ``set_process_role("worker")`` in its startup hook,
# before it opens a connection. Read when each connection opens, not when the engine
# is built, because the API and the worker import the same engines.
_ROLES = ("api", "worker", "migrations", "script")
_process_role = "api"


def set_process_role(role: str) -> None:
    global _process_role
    if role not in _ROLES:
        raise ValueError(f"unknown database process role: {role!r}")
    _process_role = role


def process_role() -> str:
    return _process_role


def application_name(environment: str, role: str) -> str:
    return f"{environment}.{role}"


def statement_timeout_ms(role: str, api_seconds: int, worker_seconds: int) -> int:
    """Statement limit for a role in milliseconds; 0 means no limit.

    Migrations and scripts get none: a data backfill legitimately runs long and
    migrations already fail fast on lock waits (``MIGRATION_LOCK_TIMEOUT``).
    """
    if role == "api":
        return max(api_seconds, 0) * 1000
    if role == "worker":
        return max(worker_seconds, 0) * 1000
    return 0


def server_settings(
    *,
    environment: str,
    role: str,
    statement_timeout: int,
    idle_in_transaction_seconds: int | None = None,
) -> dict[str, str]:
    """Postgres startup parameters: who holds the connection and how long a query may run."""
    values = {"application_name": application_name(environment, role)}
    if statement_timeout > 0:
        values["statement_timeout"] = str(statement_timeout)
    if idle_in_transaction_seconds and idle_in_transaction_seconds > 0:
        values["idle_in_transaction_session_timeout"] = str(
            idle_in_transaction_seconds * 1000
        )
    return values


def psycopg_connect_args(
    *, environment: str, role: str, statement_timeout: int = 0
) -> dict[str, Any]:
    """``connect_args`` for a sync (psycopg) engine."""
    args: dict[str, Any] = {"application_name": application_name(environment, role)}
    if statement_timeout > 0:
        args["options"] = f"-c statement_timeout={statement_timeout}"
    return args


def install_asyncpg_settings(
    engine: Any, *, include_idle_in_transaction: bool = False
) -> None:
    """Add the role's server settings to every asyncpg connection ``engine`` opens.

    Settings already in ``connect_args["server_settings"]`` win. A later
    ``SET LOCAL statement_timeout`` in a transaction (the Printix export) overrides
    the session value for that transaction, as Postgres intends.
    """
    from sqlalchemy import event

    from src.config import settings

    @event.listens_for(engine.sync_engine, "do_connect")
    def _apply(
        _dialect: Any, _record: Any, _cargs: Any, cparams: dict[str, Any]
    ) -> None:
        role = process_role()
        wanted = server_settings(
            environment=settings.ENVIRONMENT,
            role=role,
            statement_timeout=statement_timeout_ms(
                role,
                settings.DB_STATEMENT_TIMEOUT_SECONDS,
                settings.DB_WORKER_STATEMENT_TIMEOUT_SECONDS,
            ),
            idle_in_transaction_seconds=(
                settings.DB_IDLE_IN_TRANSACTION_TIMEOUT
                if include_idle_in_transaction
                else None
            ),
        )
        merged = dict(wanted)
        merged.update(cparams.get("server_settings") or {})
        cparams["server_settings"] = merged


def install_psycopg_settings(engine: Any) -> None:
    """Name and bound every psycopg connection ``engine`` opens, by the current role."""
    from sqlalchemy import event

    @event.listens_for(engine, "do_connect")
    def _apply(
        _dialect: Any, _record: Any, _cargs: Any, cparams: dict[str, Any]
    ) -> None:
        for key, value in sync_connect_args(process_role()).items():
            cparams.setdefault(key, value)


def sync_connect_args(role: str) -> dict[str, Any]:
    """``connect_args`` for a sync engine owned by ``role`` (settings-aware)."""
    from src.config import settings

    return psycopg_connect_args(
        environment=settings.ENVIRONMENT,
        role=role,
        statement_timeout=statement_timeout_ms(
            role,
            settings.DB_STATEMENT_TIMEOUT_SECONDS,
            settings.DB_WORKER_STATEMENT_TIMEOUT_SECONDS,
        ),
    )


# Report and export paths that legitimately outrun the default API limit.
LONG_STATEMENT_TIMEOUT_MS = 120_000


async def extend_statement_timeout(
    session: Any, milliseconds: int | None = None
) -> None:
    """Raise ``statement_timeout`` for the current transaction (``SET LOCAL``).

    Call it at the start of a long export or report, as the Printix export does.
    A no-op when the limit is disabled (0), so the rollback switch stays complete.
    """
    from src.config import settings

    limit = statement_timeout_ms(
        process_role(),
        settings.DB_STATEMENT_TIMEOUT_SECONDS,
        settings.DB_WORKER_STATEMENT_TIMEOUT_SECONDS,
    )
    if limit == 0:
        return
    value = int(milliseconds or LONG_STATEMENT_TIMEOUT_MS)
    await session.execute(text(f"SET LOCAL statement_timeout = {value}"))
