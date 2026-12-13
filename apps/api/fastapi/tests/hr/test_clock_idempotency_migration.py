"""The clock idempotency migration (clockidem20261210, #3309): reversible and re-runnable.

The unique index is built CONCURRENTLY in an ``autocommit_block``, so like
``tests/auth/test_passkeys_migration.py`` this uses an autocommit connection and
restores the test database to head afterwards."""

import os

from alembic.config import Config
from alembic.migration import MigrationContext
from alembic.operations import Operations
from alembic.script import ScriptDirectory
from sqlalchemy import Connection, text

from src.config import settings
from src.database import engine
from tests.database_target import require_owned_database

REVISION = "clockidem20261210"
INDEX = "uq_hr_clock_punch_user_idempotency_key"
COLUMNS = {"idempotency_key", "device_time", "location_accuracy_m"}


def _columns(connection: Connection) -> set[str]:
    rows = connection.execute(
        text(
            "SELECT column_name FROM information_schema.columns "
            "WHERE table_schema = 'hr' AND table_name = 'clock_punch'"
        )
    )
    return {row[0] for row in rows}


def _validity(connection: Connection) -> bool | None:
    return connection.execute(
        text(
            "SELECT i.indisvalid FROM pg_index i "
            "JOIN pg_class c ON c.oid = i.indexrelid WHERE c.relname = :name"
        ),
        {"name": INDEX},
    ).scalar()


def _run(connection: Connection, step) -> None:
    connection.commit()
    context = MigrationContext.configure(connection)
    with Operations.context(context), context.begin_transaction():
        step()
    connection.commit()


def _migration():
    scripts = ScriptDirectory.from_config(Config("alembic.ini"))
    assert REVISION in {
        rev.revision for rev in scripts.walk_revisions(base="base", head="heads")
    }
    return scripts.get_revision(REVISION).module


async def test_reverses_and_reapplies(db_async) -> None:
    await db_async.rollback()
    require_owned_database(settings.POSTGRES_DB, os.environ)
    migration = _migration()
    with engine.connect() as raw:
        connection = raw.execution_options(isolation_level="AUTOCOMMIT")
        try:
            _run(connection, migration.downgrade)
            assert not COLUMNS & _columns(connection)
            assert _validity(connection) is None
            _run(connection, migration.upgrade)
            assert _columns(connection) >= COLUMNS
            assert _validity(connection) is True
        finally:
            if not _columns(connection) >= COLUMNS:
                _run(connection, migration.upgrade)


async def test_a_rerun_after_a_failed_index_build_completes(db_async) -> None:
    # A failed concurrent build leaves the columns and an invalid index in place and
    # the revision unstamped; the rerun must rebuild instead of skipping or failing.
    await db_async.rollback()
    require_owned_database(settings.POSTGRES_DB, os.environ)
    migration = _migration()
    with engine.connect() as raw:
        connection = raw.execution_options(isolation_level="AUTOCOMMIT")
        try:
            _run(connection, migration.upgrade)  # already applied: a no-op
            assert _validity(connection) is True
            connection.execute(
                text(
                    "UPDATE pg_index SET indisvalid = false "
                    "WHERE indexrelid = CAST('hr.uq_hr_clock_punch_user_idempotency_key' AS regclass)"
                )
            )
            assert _validity(connection) is False
            _run(connection, migration.upgrade)
            assert _validity(connection) is True
        finally:
            connection.execute(
                text(
                    "UPDATE pg_index SET indisvalid = true "
                    "WHERE indexrelid = CAST('hr.uq_hr_clock_punch_user_idempotency_key' AS regclass)"
                )
            )
