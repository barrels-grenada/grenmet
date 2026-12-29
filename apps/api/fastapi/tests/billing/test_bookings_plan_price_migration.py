"""The stored Bookings plan price follows the price list (#2898).

Rehearsed in a rolled-back transaction: the data migration moves the old seeded
XCD 30 row to the new XCD 20 base, leaves any other amount alone, and goes back.
It writes no subscription and no Stripe id.
"""

import os
from collections.abc import AsyncGenerator
from typing import Any

import pytest
from alembic.config import Config
from alembic.migration import MigrationContext
from alembic.operations import Operations
from alembic.script import ScriptDirectory
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from src.billing import bookings_pricing
from src.config import settings
from src.database import engine
from tests.database_target import require_owned_database
from tests.migration_rehearsal import history_turn

REVISION = "bookingsplanprice20261212"


@pytest.fixture
async def before_migration(db_async: AsyncSession) -> AsyncGenerator[Any]:
    await db_async.rollback()
    require_owned_database(settings.POSTGRES_DB, os.environ)
    scripts = ScriptDirectory.from_config(Config("alembic.ini"))
    target = scripts.get_revision(REVISION)
    assert target is not None
    with history_turn(), engine.connect() as connection:
        transaction = connection.begin()
        try:
            connection.execute(text("SET LOCAL lock_timeout = '5s'"))
            connection.execute(text("SET LOCAL statement_timeout = '30s'"))
            context = MigrationContext.configure(connection)
            with Operations.context(context):
                down = target.down_revision
                assert isinstance(down, str)
                for revision in scripts.iterate_revisions(
                    context.get_current_heads(), down
                ):
                    revision.module.downgrade()
                yield connection, target.module
        finally:
            transaction.rollback()


def _seed(connection: Any, amount: int) -> None:
    connection.execute(
        text(
            "INSERT INTO billing.plan (key, app_key, interval, active, name, created_at) "
            "VALUES ('bookings-monthly', 'bookings', 'month', true, "
            "'Bookings monthly', now()) ON CONFLICT (key) DO NOTHING"
        )
    )
    connection.execute(
        text(
            "INSERT INTO billing.plan_price (plan_key, currency, amount_minor) "
            "VALUES ('bookings-monthly', 'XCD', :a) ON CONFLICT (plan_key, currency) "
            "DO UPDATE SET amount_minor = :a"
        ),
        {"a": amount},
    )


def _amount(connection: Any) -> int | None:
    amount: int | None = connection.execute(
        text(
            "SELECT amount_minor FROM billing.plan_price "
            "WHERE plan_key = 'bookings-monthly' AND currency = 'XCD'"
        )
    ).scalar()
    return amount


def test_old_flat_price_moves_to_the_new_base_and_back(before_migration: Any) -> None:
    connection, migration = before_migration
    _seed(connection, 3000)

    migration.upgrade()
    assert _amount(connection) == bookings_pricing.BASE_MONTHLY_MINOR == 2000

    migration.downgrade()
    assert _amount(connection) == 3000


def test_a_price_someone_already_changed_is_left_alone(before_migration: Any) -> None:
    connection, migration = before_migration
    _seed(connection, 2500)

    migration.upgrade()
    assert _amount(connection) == 2500
    migration.downgrade()
    assert _amount(connection) == 2500


def test_no_row_is_created_when_the_plan_is_absent(before_migration: Any) -> None:
    connection, migration = before_migration
    connection.execute(
        text("DELETE FROM billing.plan_price WHERE plan_key = 'bookings-monthly'")
    )

    migration.upgrade()
    assert _amount(connection) is None
