"""Rehearse the migration down and up on a private clone for concurrent index creation."""

from alembic.config import Config
from alembic.migration import MigrationContext
from alembic.operations import Operations
from alembic.script import ScriptDirectory
from sqlalchemy import Connection, text
from sqlalchemy.engine import Engine
from sqlalchemy.ext.asyncio import AsyncSession

from tests.factories import make_role_with_permission
from tests.organisations.test_migration import rehearsal_engine as rehearsal_engine

#: The migrations of this schema, oldest first.
REVISIONS = (
    "workorders20270114",
    "wocheckchanged20270115",
    "wosourcechange20270115",
    "woannounced20270115",
    "woschedule20270123",
    "woassetversion20270123",
    "woscheduleend20270123",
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


def _check_asset_boundary(connection: Connection, revision: str) -> None:
    if revision == "woassetversion20270123":
        assert not connection.scalar(
            text(
                "SELECT EXISTS (SELECT FROM pg_locks WHERE pid = pg_backend_pid() "
                "AND mode = 'AccessExclusiveLock' AND relation IN "
                "('workorders.schedule'::regclass, 'workorders.asset'::regclass))"
            )
        )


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
                _check_asset_boundary(connection, step.revision)
            assert _shape(connection) == []
            for step in steps:
                step.upgrade()
                _check_asset_boundary(connection, step.revision)
            assert _shape(connection) == before


async def test_end_permission_follows_only_existing_editors(
    db_async: AsyncSession,
) -> None:
    editor, _ = await make_role_with_permission(db_async, "workorders.schedules.update")
    reader, _ = await make_role_with_permission(db_async, "workorders.schedules.read")
    connection = await db_async.connection()
    await connection.run_sync(_check_end_permission, str(editor.id), str(reader.id))


def _check_end_permission(connection: Connection, editor: str, reader: str) -> None:
    scripts = ScriptDirectory.from_config(Config("alembic.ini"))
    revision = scripts.get_revision("woscheduleend20270123")
    assert revision is not None
    step = revision.module
    key = "workorders.schedules.end"

    def holders(permission: str) -> set[str]:
        return set(
            connection.scalars(
                text(
                    "SELECT CAST(role_id AS text) FROM role_permission "
                    "JOIN permission ON permission.id = permission_id WHERE key = :key"
                ),
                {"key": permission},
            )
        )

    def audit(action: str) -> list[str]:
        return list(
            connection.scalars(
                text(
                    "SELECT entity_id FROM audit_entry WHERE entity_type = 'role' "
                    "AND record_type = 'role_permission' AND record_id = :key "
                    "AND action = :action AND entity_id IN (:editor, :reader)"
                ),
                {"key": key, "action": action, "editor": editor, "reader": reader},
            )
        )

    with Operations.context(MigrationContext.configure(connection)):
        step.downgrade()
        editors = holders("workorders.schedules.update")
        assert editor in editors
        assert reader not in editors
        step.upgrade()
        step.upgrade()
        assert holders(key) == editors
        assert audit("MIGRATION_GRANT") == [editor]
        step.downgrade()
        assert not connection.scalar(
            text("SELECT 1 FROM permission WHERE key = :key"), {"key": key}
        )
        assert holders("workorders.schedules.update") == editors
        assert reader in holders("workorders.schedules.read")
        assert audit("MIGRATION_GRANT") == audit("MIGRATION_REVOKE") == [editor]
        step.upgrade()
        assert holders(key) == editors
