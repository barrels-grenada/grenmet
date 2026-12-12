"""The clock punch keys migration (clockkeys20261211, #3351): reversible, re-runnable."""

import os

from alembic.config import Config
from alembic.migration import MigrationContext
from alembic.operations import Operations
from alembic.script import ScriptDirectory
from sqlalchemy import Connection, text

from src.config import settings
from src.database import engine
from tests.database_target import require_owned_database

REVISION = "clockkeys20261211"


def _has_table(connection: Connection) -> bool:
    return bool(
        connection.execute(
            text("SELECT to_regclass('hr.clock_punch_key') IS NOT NULL")
        ).scalar()
    )


def _run(connection: Connection, step) -> None:
    connection.commit()
    context = MigrationContext.configure(connection)
    with Operations.context(context), context.begin_transaction():
        step()
    connection.commit()


async def test_reverses_reapplies_and_reruns(db_async) -> None:
    await db_async.rollback()
    require_owned_database(settings.POSTGRES_DB, os.environ)
    scripts = ScriptDirectory.from_config(Config("alembic.ini"))
    migration = scripts.get_revision(REVISION).module
    assert scripts.get_heads() == [
        rev.revision
        for rev in scripts.walk_revisions(base="base", head="heads")
        if not rev.nextrev
    ]
    with engine.connect() as raw:
        connection = raw.execution_options(isolation_level="AUTOCOMMIT")
        try:
            _run(connection, migration.downgrade)
            assert not _has_table(connection)
            _run(connection, migration.upgrade)
            assert _has_table(connection)
            _run(connection, migration.upgrade)  # a rerun is a no-op
            assert _has_table(connection)
        finally:
            if not _has_table(connection):
                _run(connection, migration.upgrade)
