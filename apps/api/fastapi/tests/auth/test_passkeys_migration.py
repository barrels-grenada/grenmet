"""The passkeys migration (passkeys20261208, #3092): one head, reverses and reapplies.

The session indexes are built CONCURRENTLY in an ``autocommit_block``, outside the
transaction that adds the columns, so the rehearsal cannot sit in one rolled-back
transaction: like ``tests/test_auth_session_reuse_migration.py`` it uses an autocommit
connection, runs each step as ``alembic/env.py`` does, and restores the test database
to head afterwards."""

import os

from alembic.config import Config
from alembic.migration import MigrationContext
from alembic.operations import Operations
from alembic.script import ScriptDirectory
from sqlalchemy import Connection, text

from src.config import settings
from src.database import engine
from tests.database_target import require_owned_database

REVISION = "passkeys20261208"
SESSION_COLUMNS = {
    "mfa_method",
    "mfa_credential_id",
    "step_up_credential_id",
    "sign_in_credential_id",
}
INDEXES = {
    "session_sign_in_credential_id_idx",
    "session_mfa_credential_id_idx",
    "session_step_up_credential_id_idx",
}


def _columns(connection: Connection, table: str) -> set[str]:
    rows = connection.execute(
        text(
            "SELECT column_name FROM information_schema.columns "
            "WHERE table_name = :table"
        ),
        {"table": table},
    )
    return {row[0] for row in rows}


def _indexes(connection: Connection) -> set[str]:
    rows = connection.execute(
        text("SELECT indexname FROM pg_indexes WHERE tablename = 'session'")
    )
    return {row[0] for row in rows} & INDEXES


def _run(connection: Connection, step) -> None:
    connection.commit()
    context = MigrationContext.configure(connection)
    with Operations.context(context), context.begin_transaction():
        step()
    connection.commit()


async def test_one_head_and_the_migration_reverses_and_reapplies(db_async) -> None:
    await db_async.rollback()
    require_owned_database(settings.POSTGRES_DB, os.environ)
    scripts = ScriptDirectory.from_config(Config("alembic.ini"))
    heads = scripts.get_heads()
    assert len(heads) == 1
    # Later migrations stack on top; this one must stay in the single line of history.
    assert REVISION in {
        rev.revision for rev in scripts.walk_revisions(base="base", head=heads[0])
    }
    migration = scripts.get_revision(REVISION).module
    with engine.connect() as raw:
        connection = raw.execution_options(isolation_level="AUTOCOMMIT")
        try:
            _run(connection, migration.downgrade)
            assert not _columns(connection, "passkey_credential")
            assert not SESSION_COLUMNS & _columns(connection, "session")
            assert not _indexes(connection)
            _run(connection, migration.upgrade)
            assert "credential_id" in _columns(connection, "passkey_credential")
            assert _columns(connection, "session") >= SESSION_COLUMNS
            assert _indexes(connection) == INDEXES
        finally:
            if not _columns(connection, "session") >= SESSION_COLUMNS:
                _run(connection, migration.upgrade)


async def test_a_rerun_after_a_failed_index_build_completes(db_async) -> None:
    # The table, its index and the columns commit before the concurrent builds; a build
    # that fails leaves them in place, an invalid index, and the revision unstamped.
    await db_async.rollback()
    require_owned_database(settings.POSTGRES_DB, os.environ)
    migration = (
        ScriptDirectory.from_config(Config("alembic.ini")).get_revision(REVISION).module
    )
    broken = "session_mfa_credential_id_idx"
    with engine.connect() as raw:
        connection = raw.execution_options(isolation_level="AUTOCOMMIT")
        try:
            _run(connection, lambda: migration.upgrade())  # already applied: a no-op
            assert _indexes(connection) == INDEXES
            connection.execute(
                text(
                    "UPDATE pg_index SET indisvalid = false WHERE indexrelid = CAST(:name AS regclass)"
                ),
                {"name": broken},
            )
            _run(connection, migration.upgrade)
            valid = connection.execute(
                text(
                    "SELECT indisvalid FROM pg_index WHERE indexrelid = CAST(:name AS regclass)"
                ),
                {"name": broken},
            ).scalar()
            assert valid is True
            assert _indexes(connection) == INDEXES
        finally:
            connection.execute(
                text(
                    "UPDATE pg_index SET indisvalid = true WHERE indexrelid = CAST(:name AS regclass)"
                ),
                {"name": broken},
            )
