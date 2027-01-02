"""Rehearse the migration down and up on a private clone for concurrent index creation."""

from alembic.config import Config
from alembic.migration import MigrationContext
from alembic.operations import Operations
from alembic.script import ScriptDirectory
from sqlalchemy import Connection, text
from sqlalchemy.engine import Engine

from tests.organisations.test_migration import rehearsal_engine as rehearsal_engine

#: The migrations of this schema, oldest first.
REVISIONS = (
    "workorders20270114",
    "wocheckchanged20270115",
    "wosourcechange20270115",
    "woannounced20270115",
    "woschedule20270123",
    "woschedulestate20270123",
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


def test_down_removes_the_schema_and_up_restores_it(rehearsal_engine: Engine) -> None:
    scripts = ScriptDirectory.from_config(Config("alembic.ini"))
    steps = [scripts.get_revision(revision).module for revision in REVISIONS]
    with rehearsal_engine.connect() as connection:
        context = MigrationContext.configure(connection)
        with context.begin_transaction(), Operations.context(context):
            before = _shape(connection)
            assert {row[0] for row in before} >= {"asset", "work_order", "schedule"}
            for step in reversed(steps):
                step.downgrade()
            assert _shape(connection) == []
            for step in steps:
                step.upgrade()
            assert _shape(connection) == before
