"""Rehearse the profile photo key migration (hrprofilephotoremove20270112, #3424).

Every role that held hr.employment.manage must hold hr.profile_photo.remove after the
migration, and no other role gains anything, so nobody gains or loses access.
Every test runs its roles, the upgrade, the downgrade and its assertions inside one
transaction that is rolled back, so the shared test database is left as it was (the
downgrade deletes the new key's grants from every role, the upgrade adds them to every
holder of the old key, and audit rows cannot be deleted). The fixture proves it: the
set of grants of the new key is compared before and after.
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
from tests.database_target import require_owned_database

REVISION = "hrprofilephotoremove20270112"
SPLITS = {"hr.employment.manage": {"hr.profile_photo.remove"}}
BYSTANDER_KEY = "calendar.view"  # unrelated to the split
NEW_KEYS = sorted({key for keys in SPLITS.values() for key in keys})


def _run(connection: Connection, step: Callable[[], None]) -> None:
    context = MigrationContext.configure(connection)
    with Operations.context(context):
        step()


def _new_key_grants(connection: Connection) -> set[tuple[uuid.UUID, str]]:
    rows = connection.execute(
        text(
            "SELECT role_permission.role_id, permission.key FROM role_permission "
            "JOIN permission ON permission.id = role_permission.permission_id "
            "WHERE permission.key = ANY(:keys)"
        ),
        {"keys": NEW_KEYS},
    )
    return {(row[0], row[1]) for row in rows}


def _grants_audited(connection: Connection, role_id: uuid.UUID) -> list[tuple]:
    rows = connection.execute(
        text(
            "SELECT record_type, record_id, changes FROM audit_entry "
            "WHERE action = 'MIGRATION_GRANT' AND entity_type = 'role' "
            "AND entity_id = :id"
        ),
        {"id": str(role_id)},
    )
    return [tuple(row) for row in rows]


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
async def holders(
    db_async: AsyncSession,
) -> AsyncIterator[tuple[Connection, ModuleType, dict[str, uuid.UUID], uuid.UUID]]:
    await db_async.rollback()
    require_owned_database(settings.POSTGRES_DB, os.environ)
    target = ScriptDirectory.from_config(Config("alembic.ini")).get_revision(REVISION)
    assert target is not None
    by_old = {old: uuid.uuid4() for old in SPLITS}
    bystander = uuid.uuid4()
    with engine.connect() as probe:
        before = _new_key_grants(probe)
    with engine.connect() as connection:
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
                    "VALUES (gen_random_uuid(), :key, 'x', 'hr', 'any', 'old', "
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
                "INSERT INTO permission (id, key, action, entity, access, "
                "description, created_at, updated_at) "
                "VALUES (gen_random_uuid(), :key, 'x', 'calendar', 'any', 'other', "
                "NOW(), NOW()) ON CONFLICT (key) DO NOTHING"
            ),
            {"key": BYSTANDER_KEY},
        )
        connection.execute(
            text(
                "INSERT INTO role_permission (role_id, permission_id) "
                "SELECT :role_id, id FROM permission WHERE key = :key"
            ),
            {"role_id": bystander, "key": BYSTANDER_KEY},
        )
        # Put the database back to its state before the migration for these roles.
        connection.execute(
            text(
                "DELETE FROM role_permission WHERE role_id = ANY(:ids) AND "
                "permission_id IN (SELECT id FROM permission WHERE key = ANY(:keys))"
            ),
            {"ids": list(by_old.values()), "keys": NEW_KEYS},
        )
        try:
            yield connection, target.module, by_old, bystander
        finally:
            connection.rollback()
    with engine.connect() as probe:
        assert _new_key_grants(probe) == before
        left = probe.execute(
            text("SELECT count(*) FROM role WHERE id = ANY(:ids)"),
            {"ids": [*by_old.values(), bystander]},
        ).scalar_one()
        assert left == 0


def test_the_revision_follows_the_foreign_key_index_head() -> None:
    script = ScriptDirectory.from_config(Config("alembic.ini"))
    target = script.get_revision(REVISION)
    assert target is not None
    assert target.down_revision == "fkindexescapaviationmet20270112"


def test_every_old_key_holder_gains_exactly_the_split_keys(
    holders: tuple[Connection, ModuleType, dict[str, uuid.UUID], uuid.UUID],
) -> None:
    connection, migration, by_old, bystander = holders
    _run(connection, migration.upgrade)
    for old, role_id in by_old.items():
        assert _held(connection, role_id) == {old, *SPLITS[old]}, old
    assert _held(connection, bystander) == {BYSTANDER_KEY}
    assert _grants_audited(connection, bystander) == []


def test_a_rerun_changes_nothing(
    holders: tuple[Connection, ModuleType, dict[str, uuid.UUID], uuid.UUID],
) -> None:
    connection, migration, by_old, _bystander = holders
    _run(connection, migration.upgrade)
    _run(connection, migration.upgrade)
    for old, role_id in by_old.items():
        assert _held(connection, role_id) == {old, *SPLITS[old]}, old


def test_the_downgrade_takes_the_new_key_back_and_leaves_the_old_one(
    holders: tuple[Connection, ModuleType, dict[str, uuid.UUID], uuid.UUID],
) -> None:
    connection, migration, by_old, bystander = holders
    _run(connection, migration.upgrade)
    _run(connection, migration.downgrade)
    for old, role_id in by_old.items():
        assert _held(connection, role_id) == {old}, old
    assert _held(connection, bystander) == {BYSTANDER_KEY}


def test_one_audit_row_per_role_granted_and_none_for_a_bystander(
    holders: tuple[Connection, ModuleType, dict[str, uuid.UUID], uuid.UUID],
) -> None:
    connection, migration, by_old, bystander = holders
    _run(connection, migration.upgrade)
    for role_id in by_old.values():
        rows = _grants_audited(connection, role_id)
        assert len(rows) == 1
        record_type, record_id, changes = rows[0]
        assert (record_type, record_id) == ("role_permission", NEW_KEYS[0])
        assert changes == [
            {
                "field": "permission",
                "old": None,
                "new": NEW_KEYS[0],
                "sensitive": False,
            }
        ]
    assert _grants_audited(connection, bystander) == []


def test_a_second_run_adds_no_duplicate_audit_rows(
    holders: tuple[Connection, ModuleType, dict[str, uuid.UUID], uuid.UUID],
) -> None:
    connection, migration, by_old, _bystander = holders
    _run(connection, migration.upgrade)
    _run(connection, migration.upgrade)
    for role_id in by_old.values():
        assert len(_grants_audited(connection, role_id)) == 1


def test_the_downgrade_keeps_the_audit_rows(
    holders: tuple[Connection, ModuleType, dict[str, uuid.UUID], uuid.UUID],
) -> None:
    connection, migration, by_old, _bystander = holders
    _run(connection, migration.upgrade)
    _run(connection, migration.downgrade)
    for role_id in by_old.values():
        assert len(_grants_audited(connection, role_id)) == 1
