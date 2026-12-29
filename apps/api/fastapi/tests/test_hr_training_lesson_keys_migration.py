"""Rehearse the lesson key migration (hrtraininglessonkeys20270115, #1890).

Each new key goes to the roles that hold the key beside it and to no other role.
Each test rehearses the upgrade or downgrade in a transaction that rolls back.
The fixture checks that seeded grants are restored.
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

REVISION = "hrtraininglessonkeys20270115"
SPLITS = {
    "hr.training.manage": {
        "hr.training_course.set",
        "hr.training_course.remove",
        "hr.training_levels.record",
        "hr.training_levels.withdraw",
    },
    # Whoever only reads training gains nothing.
    "hr.training.read.department": set[str](),
}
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
        # Remove seeded lesson grants to rehearse the upgrade from before the split.
        connection.execute(
            text(
                "DELETE FROM role_permission "
                "WHERE permission_id IN (SELECT id FROM permission WHERE key = ANY(:keys))"
            ),
            {"keys": NEW_KEYS},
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


@pytest.mark.parametrize("change", ["grant", "revoke"])
def test_downgrade_refuses_lesson_grants_changed_after_upgrade(
    holders: tuple[Connection, ModuleType, dict[str, uuid.UUID], uuid.UUID],
    change: str,
) -> None:
    connection, migration, by_old, bystander = holders
    _run(connection, migration.upgrade)
    if change == "grant":
        connection.execute(
            text(
                "INSERT INTO role_permission (role_id, permission_id) "
                "SELECT :role_id, id FROM permission WHERE key = :key"
            ),
            {"role_id": bystander, "key": NEW_KEYS[0]},
        )
    else:
        connection.execute(
            text(
                "DELETE FROM role_permission WHERE role_id = :role_id "
                "AND permission_id = (SELECT id FROM permission WHERE key = :key)"
            ),
            {"role_id": by_old["hr.training.manage"], "key": NEW_KEYS[0]},
        )
    before = _new_key_grants(connection)
    with pytest.raises(
        RuntimeError, match=r"Downgrade refused\. Lesson permission grants"
    ):
        _run(connection, migration.downgrade)
    assert _new_key_grants(connection) == before


def test_one_audit_row_per_role_and_key_and_none_for_a_bystander(
    holders: tuple[Connection, ModuleType, dict[str, uuid.UUID], uuid.UUID],
) -> None:
    connection, migration, by_old, bystander = holders
    _run(connection, migration.upgrade)
    for old, role_id in by_old.items():
        rows = _grants_audited(connection, role_id)
        assert {record_id for _type, record_id, _changes in rows} == SPLITS[old]
        assert len(rows) == len(SPLITS[old])
        for record_type, record_id, changes in rows:
            assert record_type == "role_permission"
            assert changes == [
                {
                    "field": "permission",
                    "old": None,
                    "new": record_id,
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
    for old, role_id in by_old.items():
        assert len(_grants_audited(connection, role_id)) == len(SPLITS[old])


def test_the_downgrade_keeps_the_audit_rows(
    holders: tuple[Connection, ModuleType, dict[str, uuid.UUID], uuid.UUID],
) -> None:
    connection, migration, by_old, _bystander = holders
    _run(connection, migration.upgrade)
    _run(connection, migration.downgrade)
    for old, role_id in by_old.items():
        assert len(_grants_audited(connection, role_id)) == len(SPLITS[old])
