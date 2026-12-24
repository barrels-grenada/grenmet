"""Rehearse the migration down and up inside one transaction that is rolled back."""

import os

from alembic.config import Config
from alembic.migration import MigrationContext
from alembic.operations import Operations
from alembic.script import ScriptDirectory
from sqlalchemy import Connection, text
from sqlalchemy.ext.asyncio import AsyncSession

from src.config import settings
from src.database import engine
from tests.database_target import require_owned_database

#: The migrations of this schema, oldest first.
REVISIONS = (
    "workorders20270114",
    "wocheckchanged20270115",
    "wosourcechange20270115",
    "wocheckcleared20270115",
)

SHAPE = text(
    "SELECT table_name::text, column_name::text, data_type::text, is_nullable::text "
    "FROM information_schema.columns WHERE table_schema = 'workorders' "
    "UNION ALL SELECT tablename::text, indexname::text, indexdef, '' "
    "FROM pg_indexes WHERE schemaname = 'workorders' "
    "UNION ALL SELECT conrelid::regclass::text, conname::text, "
    "pg_get_constraintdef(oid), '' FROM pg_constraint "
    "WHERE connamespace = to_regnamespace('workorders') ORDER BY 1, 2, 3"
)


def _shape(connection: Connection) -> list[tuple[str, ...]]:
    return [tuple(row) for row in connection.execute(SHAPE)]


async def test_down_removes_the_schema_and_up_restores_it(
    db_async: AsyncSession,
) -> None:
    await db_async.rollback()
    require_owned_database(settings.POSTGRES_DB, os.environ)
    scripts = ScriptDirectory.from_config(Config("alembic.ini"))
    steps = [scripts.get_revision(revision).module for revision in REVISIONS]
    with engine.connect() as connection:
        try:
            before = _shape(connection)
            assert {row[0] for row in before} >= {"asset", "work_order", "schedule"}
            with Operations.context(MigrationContext.configure(connection)):
                for step in reversed(steps):
                    step.downgrade()
                assert _shape(connection) == []
                for step in steps:
                    step.upgrade()
            assert _shape(connection) == before
        finally:
            connection.rollback()
