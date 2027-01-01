"""Rehearse the Guarding downgrade in a transaction that rolls back."""

import os

import pytest
from alembic.config import Config
from alembic.migration import MigrationContext
from alembic.operations import Operations
from alembic.script import ScriptDirectory
from sqlalchemy import inspect, text

from src.config import settings
from src.database import engine
from tests.database_target import require_owned_database


@pytest.fixture
async def guarding_migration(db_async):
    await db_async.rollback()
    require_owned_database(settings.POSTGRES_DB, os.environ)
    scripts = ScriptDirectory.from_config(Config("alembic.ini"))
    revision = scripts.get_revision("guarding20270115")
    assert revision is not None
    with engine.connect() as connection, connection.begin() as transaction:
        connection.execute(text("SET LOCAL lock_timeout = '5s'"))
        with Operations.context(MigrationContext.configure(connection)):
            yield connection, revision.module
        transaction.rollback()


def test_guarding_downgrade_keeps_records(guarding_migration):
    connection, migration = guarding_migration
    connection.execute(
        text(
            "INSERT INTO org.organisation "
            "(id, slug, name, kind, status, created_at, updated_at) VALUES "
            "('org_guardroll', 'guardroll', 'Guarding Roll', 'business', 'active', now(), now())"
        )
    )
    connection.execute(
        text(
            "INSERT INTO guarding.report_counter (organisation_id, year, last_number) "
            "VALUES ('org_guardroll', 2027, 1)"
        )
    )
    with pytest.raises(RuntimeError, match="Guarding records exist in report_counter"):
        migration.downgrade()
    counter = text(
        "SELECT last_number FROM guarding.report_counter "
        "WHERE organisation_id = 'org_guardroll'"
    )
    assert connection.scalar(counter) == 1


def test_guarding_downgrade_removes_empty_schema(guarding_migration):
    connection, migration = guarding_migration
    migration.downgrade()
    assert not inspect(connection).has_schema("guarding")
