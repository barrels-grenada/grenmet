"""Rehearse the CAP audit-event alert index migration (capauditalertindex20270110).

The index is built CONCURRENTLY, which cannot run inside a transaction, so the
rehearsal uses an autocommit connection and runs each step as ``alembic/env.py`` does,
then restores the test database to head.
"""

import os
from collections.abc import AsyncIterator, Callable
from types import ModuleType

import pytest
from alembic.config import Config
from alembic.migration import MigrationContext
from alembic.operations import Operations
from alembic.script import ScriptDirectory
from sqlalchemy import Connection, text
from sqlalchemy.ext.asyncio import AsyncSession

from src.cap.models import CapAuditEvent
from src.config import settings
from src.database import engine
from tests.database_target import require_owned_database

REVISION = "capauditalertindex20270110"
PARENT = "capselfapproval20270109"
INDEX = "cap_audit_event_alert_id_action_idx"


def _target():
    target = ScriptDirectory.from_config(Config("alembic.ini")).get_revision(REVISION)
    assert target is not None
    return target


def _run(connection: Connection, step: Callable[[], None]) -> None:
    """Run one migration step as alembic's env.py runs it: inside begin_transaction."""
    connection.commit()
    context = MigrationContext.configure(connection)
    with Operations.context(context), context.begin_transaction():
        step()
    connection.commit()


def _definition(connection: Connection) -> str | None:
    return connection.execute(
        text(
            "SELECT indexdef FROM pg_indexes "
            "WHERE schemaname = 'cap' AND indexname = :name"
        ),
        {"name": INDEX},
    ).scalar()


@pytest.fixture
async def before_migration(
    db_async: AsyncSession,
) -> AsyncIterator[tuple[Connection, ModuleType]]:
    await db_async.rollback()
    require_owned_database(settings.POSTGRES_DB, os.environ)
    target = _target()
    assert target.down_revision == PARENT
    with engine.connect() as raw:
        connection = raw.execution_options(isolation_level="AUTOCOMMIT")
        # The test database sits at head, so the index exists before the test.
        _run(connection, target.module.downgrade)
        try:
            yield connection, target.module
        finally:
            _run(connection, target.module.upgrade)
            connection.commit()


def test_the_revision_is_in_the_chain() -> None:
    script = ScriptDirectory.from_config(Config("alembic.ini"))
    chain = {
        rev.revision for rev in script.iterate_revisions(script.get_heads(), "base")
    }
    assert REVISION in chain
    assert _target().down_revision == PARENT


def test_the_model_declares_the_same_index() -> None:
    declared = [
        index for index in CapAuditEvent.__table__.indexes if index.name == INDEX
    ]
    assert len(declared) == 1
    assert [column.name for column in declared[0].columns] == ["alert_id", "action"]


def test_upgrade_builds_the_index_on_alert_then_action(
    before_migration: tuple[Connection, ModuleType],
) -> None:
    connection, migration = before_migration
    assert _definition(connection) is None
    _run(connection, migration.upgrade)
    definition = _definition(connection)
    assert definition is not None
    assert definition.endswith("(alert_id, action)")
    # Running it once more is harmless.
    _run(connection, migration.upgrade)
    assert _definition(connection) is not None


def test_downgrade_drops_only_the_index(
    before_migration: tuple[Connection, ModuleType],
) -> None:
    connection, migration = before_migration
    _run(connection, migration.upgrade)
    _run(connection, migration.downgrade)
    assert _definition(connection) is None
