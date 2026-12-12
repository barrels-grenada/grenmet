"""Rehearse the CAP cancel and expire grant (capcancelexpire20261210, #3424).

Every role that held ``cap.alert.publish`` must hold ``cap.alert.cancel`` and
``cap.alert.expire`` after the migration, so the split removes no ability. Uses an
autocommit connection like ``tests/test_auth_session_step_up_migration.py``.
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

REVISION = "capcancelexpire20261210"
NEW_KEYS = ("cap.alert.cancel", "cap.alert.expire")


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
async def roles(
    db_async: AsyncSession,
) -> AsyncIterator[tuple[Connection, ModuleType, uuid.UUID, uuid.UUID]]:
    await db_async.rollback()
    require_owned_database(settings.POSTGRES_DB, os.environ)
    target = ScriptDirectory.from_config(Config("alembic.ini")).get_revision(REVISION)
    assert target is not None
    publisher, bystander = uuid.uuid4(), uuid.uuid4()
    with engine.connect() as raw:
        connection = raw.execution_options(isolation_level="AUTOCOMMIT")
        for role_id in (publisher, bystander):
            connection.execute(
                text(
                    "INSERT INTO role (id, name, description, created_at, updated_at) "
                    "VALUES (:id, :name, '', NOW(), NOW())"
                ),
                {"id": role_id, "name": f"MIGTEST_{role_id.hex[:8]}"},
            )
        connection.execute(
            text(
                "INSERT INTO permission (id, key, action, entity, access, "
                "description, created_at, updated_at) "
                "VALUES (gen_random_uuid(), 'cap.alert.publish', 'publish', "
                "'cap.alert', 'any', 'Publish CAP alerts', NOW(), NOW()) "
                "ON CONFLICT (key) DO NOTHING"
            )
        )
        connection.execute(
            text(
                "INSERT INTO role_permission (role_id, permission_id) "
                "SELECT :role_id, id FROM permission WHERE key = 'cap.alert.publish'"
            ),
            {"role_id": publisher},
        )
        # Put the database back to its state before the migration for these roles.
        connection.execute(
            text(
                "DELETE FROM role_permission WHERE role_id = :role_id AND "
                "permission_id IN (SELECT id FROM permission WHERE key = ANY(:keys))"
            ),
            {"role_id": publisher, "keys": list(NEW_KEYS)},
        )
        try:
            yield connection, target.module, publisher, bystander
        finally:
            for role_id in (publisher, bystander):
                connection.execute(
                    text("DELETE FROM role_permission WHERE role_id = :id"),
                    {"id": role_id},
                )
                connection.execute(
                    text("DELETE FROM role WHERE id = :id"), {"id": role_id}
                )


def test_the_revision_follows_the_user_dob_head() -> None:
    script = ScriptDirectory.from_config(Config("alembic.ini"))
    target = script.get_revision(REVISION)
    assert target is not None
    assert target.down_revision == "userdob20261212"


def test_every_publish_holder_gains_cancel_and_expire(
    roles: tuple[Connection, ModuleType, uuid.UUID, uuid.UUID],
) -> None:
    connection, migration, publisher, bystander = roles
    assert _held(connection, publisher) == {"cap.alert.publish"}
    _run(connection, migration.upgrade)
    assert _held(connection, publisher) == {"cap.alert.publish", *NEW_KEYS}
    # A role that never held publish gains nothing.
    assert _held(connection, bystander) == set()


def test_a_rerun_changes_nothing(
    roles: tuple[Connection, ModuleType, uuid.UUID, uuid.UUID],
) -> None:
    connection, migration, publisher, _bystander = roles
    _run(connection, migration.upgrade)
    _run(connection, migration.upgrade)
    assert _held(connection, publisher) == {"cap.alert.publish", *NEW_KEYS}


def test_a_custom_emergency_only_role_gains_cancel_but_not_expire(
    roles: tuple[Connection, ModuleType, uuid.UUID, uuid.UUID],
) -> None:
    connection, migration, _publisher, _bystander = roles
    emergency = uuid.uuid4()
    connection.execute(
        text(
            "INSERT INTO role (id, name, description, created_at, updated_at) "
            "VALUES (:id, :name, '', NOW(), NOW())"
        ),
        {"id": emergency, "name": f"MIGTEST_{emergency.hex[:8]}"},
    )
    try:
        connection.execute(
            text(
                "INSERT INTO permission (id, key, action, entity, access, "
                "description, created_at, updated_at) "
                "VALUES (gen_random_uuid(), 'cap.alert.publish_emergency', "
                "'publish_emergency', 'cap.alert', 'any', 'Emergency publish', "
                "NOW(), NOW()) ON CONFLICT (key) DO NOTHING"
            )
        )
        connection.execute(
            text(
                "INSERT INTO role_permission (role_id, permission_id) "
                "SELECT :role_id, id FROM permission "
                "WHERE key = 'cap.alert.publish_emergency'"
            ),
            {"role_id": emergency},
        )
        _run(connection, migration.upgrade)
        _run(connection, migration.upgrade)
        assert _held(connection, emergency) == {
            "cap.alert.publish_emergency",
            "cap.alert.cancel",
        }
    finally:
        connection.execute(
            text("DELETE FROM role_permission WHERE role_id = :id"), {"id": emergency}
        )
        connection.execute(text("DELETE FROM role WHERE id = :id"), {"id": emergency})
