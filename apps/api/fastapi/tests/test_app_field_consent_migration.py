"""Rehearse the app field consent migration (appfieldconsent20270106, #2541).

Adds ``app_connection.consent_fields`` and ``consented_at`` (nullable, no default)
and the ``app_field_grant`` table. Like ``tests/test_auth_session_step_up_migration.py``
it uses an autocommit connection, runs each step as ``alembic/env.py`` does, and
restores the test database to head afterwards.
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

from src.config import settings
from src.database import engine
from tests.database_target import require_owned_database

REVISION = "appfieldconsent20270106"
PARENT = "auditappendonly20270105"
COLUMNS = {"consent_fields", "consented_at"}
TABLE = "app_field_grant"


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


def _connection_columns(connection: Connection) -> set[str]:
    rows = connection.execute(
        text(
            "SELECT column_name FROM information_schema.columns "
            "WHERE table_schema = 'public' AND table_name = 'app_connection'"
        )
    )
    return {row[0] for row in rows}


def _has_table(connection: Connection) -> bool:
    return bool(
        connection.execute(
            text("SELECT to_regclass('public.app_field_grant')")
        ).scalar()
    )


def _drop_added(connection: Connection) -> None:
    connection.commit()
    connection.execute(text(f"DROP TABLE IF EXISTS {TABLE}"))
    for column in sorted(COLUMNS):
        connection.execute(
            text(f"ALTER TABLE app_connection DROP COLUMN IF EXISTS {column}")
        )
    connection.commit()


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
        # The test database sits at head, so the additions exist before the test.
        was_applied = _has_table(connection)
        _drop_added(connection)
        try:
            yield connection, target.module
        finally:
            _drop_added(connection)
            if was_applied:
                _run(connection, target.module.upgrade)
            connection.commit()


def test_the_revision_is_in_the_chain() -> None:
    script = ScriptDirectory.from_config(Config("alembic.ini"))
    chain = {
        rev.revision for rev in script.iterate_revisions(script.get_heads(), "base")
    }
    assert REVISION in chain
    assert _target().down_revision == PARENT


def test_upgrade_adds_nullable_columns_and_the_grant_table(
    before_migration: tuple[Connection, ModuleType],
) -> None:
    connection, migration = before_migration
    assert not COLUMNS & _connection_columns(connection)
    _run(connection, migration.upgrade)
    assert _connection_columns(connection) >= COLUMNS
    assert _has_table(connection)
    nullable = connection.execute(
        text(
            "SELECT column_name, is_nullable, column_default "
            "FROM information_schema.columns "
            "WHERE table_schema = 'public' AND table_name = 'app_connection' "
            "AND column_name IN ('consent_fields', 'consented_at')"
        )
    ).all()
    expected = {
        ("consent_fields", "YES", None),
        ("consented_at", "YES", None),
    }
    assert {(row[0], row[1], row[2]) for row in nullable} == expected
    unset = connection.execute(
        text("SELECT count(*) FROM app_connection WHERE consent_fields IS NOT NULL")
    ).scalar()
    assert unset == 0


def test_downgrade_drops_only_what_it_added(
    before_migration: tuple[Connection, ModuleType],
) -> None:
    connection, migration = before_migration
    _run(connection, migration.upgrade)
    before = _connection_columns(connection)
    _run(connection, migration.downgrade)
    after = _connection_columns(connection)
    assert before - after == COLUMNS
    assert {"user_id", "app_key", "connected_at", "removed_at", "source"} <= after
    assert not _has_table(connection)
