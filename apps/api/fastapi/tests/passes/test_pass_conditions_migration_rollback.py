"""Rehearse the pass conditions downgrade in a transaction that rolls back."""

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
async def pass_conditions_migration(db_async):
    await db_async.rollback()
    require_owned_database(settings.POSTGRES_DB, os.environ)
    scripts = ScriptDirectory.from_config(Config("alembic.ini"))
    revision = scripts.get_revision("passconditions20270115")
    assert revision is not None
    with engine.connect() as connection:
        transaction = connection.begin()
        try:
            connection.execute(text("SET LOCAL lock_timeout = '5s'"))
            connection.execute(
                text(
                    "INSERT INTO org.organisation "
                    "(id, slug, name, kind, status, created_at, updated_at) VALUES "
                    "('org_passroll', 'passroll', 'Pass Roll', 'business', 'active', now(), now())"
                )
            )
            connection.execute(
                text(
                    "INSERT INTO passes.access_pass "
                    "(id, organisation_id, action, level_code, level, agreed_at, created_at, "
                    "status, version, number, second_allowed, reminded_30, reminded_7) "
                    "SELECT gen_random_uuid(), 'org_passroll', 'new', 'landside', 'Landside', "
                    "now(), now(), 'revoked', 1, number, false, false, false "
                    "FROM (VALUES ('A'), ('B')) AS cards(number)"
                )
            )
            with Operations.context(MigrationContext.configure(connection)):
                yield connection, revision.module
        finally:
            transaction.rollback()


@pytest.mark.parametrize(
    ("publish", "collect", "found"),
    [
        (True, False, "published conditions 2"),
        (False, True, "card return times 1"),
        (True, True, "published conditions 2, card return times 1"),
    ],
)
def test_downgrade_refuses_before_drops(
    pass_conditions_migration, publish, collect, found
):
    connection, migration = pass_conditions_migration
    if publish:
        connection.execute(
            text(
                "INSERT INTO passes.conditions (id, organisation_id, version, text, published_at) "
                "SELECT gen_random_uuid(), 'org_passroll', version, 'Conditions', now() "
                "FROM generate_series(1, 2) AS versions(version)"
            )
        )
    if collect:
        connection.execute(
            text(
                "UPDATE passes.access_pass SET collected_at = now() WHERE number = 'A'"
            )
        )

    with pytest.raises(RuntimeError) as error:
        migration.downgrade()

    assert str(error.value) == f"Downgrade refused. Found {found}."
    assert connection.scalar(text("SELECT count(*) FROM passes.conditions")) == (
        2 if publish else 0
    )
    assert connection.scalar(
        text("SELECT count(*) FROM passes.access_pass WHERE collected_at IS NOT NULL")
    ) == int(collect)


def test_downgrade_keeps_passes_without_return_times(pass_conditions_migration):
    connection, migration = pass_conditions_migration

    migration.downgrade()

    schema = inspect(connection)
    assert not schema.has_table("conditions", schema="passes")
    columns = {
        column["name"] for column in schema.get_columns("access_pass", schema="passes")
    }
    assert columns.isdisjoint({"collected_at", "previous_valid_to"})
    assert connection.scalar(text("SELECT count(*) FROM passes.access_pass")) == 2


def test_downgrade_keeps_saved_last_days(pass_conditions_migration):
    connection, migration = pass_conditions_migration
    connection.execute(
        text(
            "UPDATE passes.access_pass SET previous_valid_to = DATE '2027-01-31' "
            "WHERE number = 'A'"
        )
    )

    with pytest.raises(RuntimeError, match="saved last days 1"):
        migration.downgrade()
