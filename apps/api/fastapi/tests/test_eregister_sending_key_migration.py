"""Rehearse eregisterstationssending20261217: only station managers gain the key."""

import os
import uuid
from collections.abc import AsyncIterator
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

REVISION = "eregisterstationssending20261217"
KEY = "eregister.stations.sending"
OTHERS = ("eregister.observe", "eregister.send", "eregister.qc")


def _run(connection: Connection, module: ModuleType) -> None:
    connection.commit()
    context = MigrationContext.configure(connection)
    with Operations.context(context), context.begin_transaction():
        module.upgrade()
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
) -> AsyncIterator[tuple[Connection, ModuleType, dict[str, uuid.UUID]]]:
    await db_async.rollback()
    require_owned_database(settings.POSTGRES_DB, os.environ)
    target = ScriptDirectory.from_config(Config("alembic.ini")).get_revision(REVISION)
    assert target is not None
    by_key = {key: uuid.uuid4() for key in ("eregister.stations.manage", *OTHERS)}
    with engine.connect() as raw:
        connection = raw.execution_options(isolation_level="AUTOCOMMIT")
        for key, role_id in by_key.items():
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
                    "VALUES (gen_random_uuid(), :key, 'x', 'eregister', 'any', 'old', "
                    "NOW(), NOW()) ON CONFLICT (key) DO NOTHING"
                ),
                {"key": key},
            )
            connection.execute(
                text(
                    "INSERT INTO role_permission (role_id, permission_id) "
                    "SELECT :role_id, id FROM permission WHERE key = :key"
                ),
                {"role_id": role_id, "key": key},
            )
        connection.execute(
            text(
                "DELETE FROM role_permission WHERE role_id = ANY(:ids) AND "
                "permission_id IN (SELECT id FROM permission WHERE key = :key)"
            ),
            {"ids": list(by_key.values()), "key": KEY},
        )
        try:
            yield connection, target.module, by_key
        finally:
            for role_id in by_key.values():
                connection.execute(
                    text("DELETE FROM role_permission WHERE role_id = :id"),
                    {"id": role_id},
                )
                connection.execute(
                    text("DELETE FROM role WHERE id = :id"), {"id": role_id}
                )


def test_only_station_managers_gain_the_sending_key(
    roles: tuple[Connection, ModuleType, dict[str, uuid.UUID]],
) -> None:
    connection, migration, by_key = roles
    _run(connection, migration)
    _run(connection, migration)  # idempotent
    assert _held(connection, by_key["eregister.stations.manage"]) == {
        "eregister.stations.manage",
        KEY,
    }
    for key in OTHERS:
        assert _held(connection, by_key[key]) == {key}, key
