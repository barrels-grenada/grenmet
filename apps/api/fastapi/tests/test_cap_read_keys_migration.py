"""Rehearse the CAP read key split (capreadkeys20261217, #3424).

Every role holding ``cap.settings.manage`` or ``cap.feed.manage`` must hold the
matching read key after the migration, each copy is audited in the same statement,
and no other role gains anything. Autocommit connection like
``tests/test_cap_action_splits_migration.py``.
"""

import os
import uuid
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
from tests.audit_triggers import audit_trigger_lifted
from tests.database_target import require_owned_database

REVISION = "capreadkeys20261217"
SPLITS = {
    "cap.settings.manage": {"cap.settings.read"},
    "cap.feed.manage": {"cap.feed.read"},
}
NEW_KEYS = sorted({key for keys in SPLITS.values() for key in keys})
Holders = tuple[Connection, ModuleType, dict[str, uuid.UUID], uuid.UUID]


def _run(connection: Connection, step: Callable[[], None]) -> None:
    connection.commit()
    context = MigrationContext.configure(connection)
    with Operations.context(context), context.begin_transaction():
        step()
    connection.commit()


def _held(connection: Connection, role_id: uuid.UUID) -> set[str]:
    rows = connection.execute(
        text(
            "SELECT permission.key FROM role_permission "
            "JOIN permission ON permission.id = role_permission.permission_id "
            "WHERE role_permission.role_id = :role_id"
        ),
        {"role_id": role_id},
    )
    return {row[0] for row in rows}


@pytest.fixture
async def holders(db_async: AsyncSession) -> AsyncIterator[Holders]:
    await db_async.rollback()
    require_owned_database(settings.POSTGRES_DB, os.environ)
    target = ScriptDirectory.from_config(Config("alembic.ini")).get_revision(REVISION)
    assert target is not None
    by_old = {old: uuid.uuid4() for old in SPLITS}
    bystander = uuid.uuid4()
    with engine.connect() as raw:
        connection = raw.execution_options(isolation_level="AUTOCOMMIT")
        for role_id in (*by_old.values(), bystander):
            connection.execute(
                text(
                    "INSERT INTO role (id, name, description, created_at, updated_at) "
                    "VALUES (:id, :name, '', NOW(), NOW())"
                ),
                {"id": role_id, "name": f"MIGTEST_{role_id.hex[:8]}"},
            )
        for old, role_id in by_old.items():
            connection.execute(
                text(
                    "INSERT INTO permission (id, key, action, entity, access, "
                    "description, created_at, updated_at) "
                    "VALUES (gen_random_uuid(), :key, 'x', 'cap', 'any', 'old', "
                    "NOW(), NOW()) ON CONFLICT (key) DO NOTHING"
                ),
                {"key": old},
            )
            connection.execute(
                text(
                    "INSERT INTO role_permission (role_id, permission_id) "
                    "SELECT :role_id, id FROM permission WHERE key = :key"
                ),
                {"role_id": role_id, "key": old},
            )
        connection.execute(
            text(
                "DELETE FROM role_permission WHERE role_id = ANY(:ids) AND "
                "permission_id IN (SELECT id FROM permission WHERE key = ANY(:keys))"
            ),
            {"ids": list(by_old.values()), "keys": NEW_KEYS},
        )
        with audit_trigger_lifted(connection):
            connection.execute(
                text(
                    "DELETE FROM audit_entry WHERE record_type = 'role_permission' "
                    "AND entity_id = ANY(:ids)"
                ),
                {"ids": [str(v) for v in by_old.values()]},
            )
        try:
            yield connection, target.module, by_old, bystander
        finally:
            ids = [str(v) for v in (*by_old.values(), bystander)]
            with audit_trigger_lifted(connection):
                connection.execute(
                    text("DELETE FROM audit_entry WHERE entity_id = ANY(:ids)"),
                    {"ids": ids},
                )
            for role_id in (*by_old.values(), bystander):
                connection.execute(
                    text("DELETE FROM role_permission WHERE role_id = :id"),
                    {"id": role_id},
                )
                connection.execute(
                    text("DELETE FROM role WHERE id = :id"), {"id": role_id}
                )


def test_the_revision_follows_the_org_push_agents_head() -> None:
    script = ScriptDirectory.from_config(Config("alembic.ini"))
    target = script.get_revision(REVISION)
    assert target is not None
    assert target.down_revision == "eregisterstationssending20261217"


def test_every_old_key_holder_gains_exactly_the_read_key(holders: Holders) -> None:
    connection, migration, by_old, bystander = holders
    _run(connection, migration.upgrade)
    for old, role_id in by_old.items():
        assert _held(connection, role_id) == {old, *SPLITS[old]}, old
    assert _held(connection, bystander) == set()


def test_each_grant_is_audited_once_and_a_rerun_adds_nothing(
    holders: Holders,
) -> None:
    connection, migration, by_old, _bystander = holders
    _run(connection, migration.upgrade)
    _run(connection, migration.upgrade)
    for old, role_id in by_old.items():
        rows = connection.execute(
            text(
                "SELECT action, changes::text FROM audit_entry "
                "WHERE record_type = 'role_permission' AND entity_id = :id"
            ),
            {"id": str(role_id)},
        ).all()
        assert len(rows) == 1, old
        assert rows[0][0] == "MIGRATION_GRANT"
        for new in SPLITS[old]:
            assert new in rows[0][1]
