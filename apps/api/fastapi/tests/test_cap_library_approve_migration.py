"""Rehearse the cap.library.approve split (caplibraryapprove20270107, #3424).

Only roles holding both cap.library.manage and cap.alert.approve (the old approval
rule) gain the new key; a role with one of the two gains nothing.
Uses an autocommit connection like ``tests/test_timesheet_review_split_migration.py``.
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

REVISION = "caplibraryapprove20270107"
NEW_KEY = "cap.library.approve"
OLD_KEYS = ("cap.library.manage", "cap.alert.approve")
ROLES = {
    "both": set(OLD_KEYS),
    "manage_only": {"cap.library.manage"},
    "approve_only": {"cap.alert.approve"},
    "none": set(),
}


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


def _audit_count(connection: Connection, role_id: uuid.UUID) -> int:
    return connection.execute(
        text(
            "SELECT count(*) FROM audit_entry WHERE entity_type = 'role' "
            "AND entity_id = :id AND action = 'MIGRATION_GRANT' "
            "AND record_id = :key"
        ),
        {"id": str(role_id), "key": NEW_KEY},
    ).scalar_one()


@pytest.fixture
async def roles(
    db_async: AsyncSession,
) -> AsyncIterator[tuple[Connection, ModuleType, dict[str, uuid.UUID]]]:
    await db_async.rollback()
    require_owned_database(settings.POSTGRES_DB, os.environ)
    target = ScriptDirectory.from_config(Config("alembic.ini")).get_revision(REVISION)
    assert target is not None
    ids = {name: uuid.uuid4() for name in ROLES}
    with engine.connect() as raw:
        connection = raw.execution_options(isolation_level="AUTOCOMMIT")
        for key in (*OLD_KEYS, NEW_KEY):
            connection.execute(
                text(
                    "INSERT INTO permission (id, key, action, entity, access, "
                    "description, created_at, updated_at) "
                    "VALUES (gen_random_uuid(), :key, 'x', 'cap', 'any', 'old', "
                    "NOW(), NOW()) ON CONFLICT (key) DO NOTHING"
                ),
                {"key": key},
            )
        for name, role_id in ids.items():
            connection.execute(
                text(
                    "INSERT INTO role (id, name, description, created_at, updated_at) "
                    "VALUES (:id, :name, '', NOW(), NOW())"
                ),
                {"id": role_id, "name": f"MIGTEST_{role_id.hex[:8]}"},
            )
            for key in ROLES[name]:
                connection.execute(
                    text(
                        "INSERT INTO role_permission (role_id, permission_id) "
                        "SELECT :role_id, id FROM permission WHERE key = :key"
                    ),
                    {"role_id": role_id, "key": key},
                )
        try:
            yield connection, target.module, ids
        finally:
            for role_id in ids.values():
                connection.execute(
                    text("DELETE FROM role_permission WHERE role_id = :id"),
                    {"id": role_id},
                )
                connection.execute(
                    text("DELETE FROM role WHERE id = :id"), {"id": role_id}
                )


def test_the_revision_follows_the_previous_head() -> None:
    script = ScriptDirectory.from_config(Config("alembic.ini"))
    target = script.get_revision(REVISION)
    assert target is not None
    assert target.down_revision == "opspictureincdetails20270107"


def test_only_roles_that_could_approve_gain_the_key(
    roles: tuple[Connection, ModuleType, dict[str, uuid.UUID]],
) -> None:
    connection, migration, ids = roles
    _run(connection, migration.upgrade)
    for name, role_id in ids.items():
        expected = ROLES[name] | ({NEW_KEY} if name == "both" else set())
        assert _held(connection, role_id) == expected, name


def test_a_rerun_changes_nothing(
    roles: tuple[Connection, ModuleType, dict[str, uuid.UUID]],
) -> None:
    connection, migration, ids = roles
    _run(connection, migration.upgrade)
    _run(connection, migration.upgrade)
    assert _held(connection, ids["both"]) == {*OLD_KEYS, NEW_KEY}
    assert _audit_count(connection, ids["both"]) == 1


def test_one_audit_row_per_granted_role_and_none_for_the_rest(
    roles: tuple[Connection, ModuleType, dict[str, uuid.UUID]],
) -> None:
    connection, migration, ids = roles
    _run(connection, migration.upgrade)
    for name, role_id in ids.items():
        assert _audit_count(connection, role_id) == (1 if name == "both" else 0), name
