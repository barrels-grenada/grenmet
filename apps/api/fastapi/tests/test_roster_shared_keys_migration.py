"""Rehearse the shared roster catalogue key migration (rostersharedkeys20270113, #3424).

Every role that holds ``roster.manage`` gets the three keys, except the two department
authority roles, which never could change a list all organisations share. No other role
gains anything. Each test works inside one transaction that is rolled back, so the
shared test database is left as it was; the fixture checks that.
"""

import os
import uuid
from collections.abc import AsyncIterator, Callable
from dataclasses import dataclass
from types import ModuleType

import pytest
from alembic.config import Config
from alembic.migration import MigrationContext
from alembic.operations import Operations
from alembic.script import ScriptDirectory
from sqlalchemy import Connection, text
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.delegation import DEPARTMENT_AUTHORITY_ROLES
from src.auth.permissions import (
    DECLARED_PERMISSIONS,
    ROSTER_SHARED_SPLIT_KEYS,
    _derive_columns,
)
from src.config import settings
from src.database import engine
from tests.database_target import require_owned_database

REVISION = "rostersharedkeys20270113"
SOURCE = "roster.manage"
BYSTANDER_KEYS = {"roster.view", "roster.import"}
NEW_KEYS = sorted(ROSTER_SHARED_SPLIT_KEYS)

Grants = set[tuple[uuid.UUID, str]]


@dataclass(frozen=True)
class Rehearsal:
    connection: Connection
    migration: ModuleType
    holder: uuid.UUID
    bystander: uuid.UUID
    authority: frozenset[uuid.UUID]

    def run(self, step: Callable[[], None]) -> None:
        with Operations.context(MigrationContext.configure(self.connection)):
            step()


def _grants(connection: Connection, keys: list[str]) -> Grants:
    rows = connection.execute(
        text(
            "SELECT role_permission.role_id, permission.key FROM role_permission "
            "JOIN permission ON permission.id = role_permission.permission_id "
            "WHERE permission.key = ANY(:keys)"
        ),
        {"keys": keys},
    )
    return {(row[0], row[1]) for row in rows}


def _all_grants(connection: Connection) -> Grants:
    rows = connection.execute(
        text(
            "SELECT role_permission.role_id, permission.key FROM role_permission "
            "JOIN permission ON permission.id = role_permission.permission_id"
        )
    )
    return {(row[0], row[1]) for row in rows}


def _audited(connection: Connection) -> list[tuple[str, str, str, list]]:
    rows = connection.execute(
        text(
            "SELECT entity_id, record_type, record_id, changes FROM audit_entry "
            "WHERE action = 'MIGRATION_GRANT' AND entity_type = 'role' "
            "AND record_id = ANY(:keys) ORDER BY entity_id, record_id"
        ),
        {"keys": NEW_KEYS},
    )
    return [tuple(row) for row in rows]


def _role(connection: Connection, name: str, keys: set[str]) -> uuid.UUID:
    role_id = connection.execute(
        text("SELECT id FROM role WHERE name = :name"), {"name": name}
    ).scalar()
    if role_id is None:
        role_id = uuid.uuid4()
        connection.execute(
            text(
                "INSERT INTO role (id, name, description, created_at, updated_at) "
                "VALUES (:id, :name, '', NOW(), NOW())"
            ),
            {"id": role_id, "name": name},
        )
    for key in keys:
        connection.execute(
            text(
                "INSERT INTO permission (id, key, action, entity, access, "
                "description, created_at, updated_at) "
                "VALUES (gen_random_uuid(), :key, 'x', 'roster', 'any', 'old', "
                "NOW(), NOW()) ON CONFLICT (key) DO NOTHING"
            ),
            {"key": key},
        )
        connection.execute(
            text(
                "INSERT INTO role_permission (role_id, permission_id) "
                "SELECT :role_id, id FROM permission WHERE key = :key "
                "ON CONFLICT DO NOTHING"
            ),
            {"role_id": role_id, "key": key},
        )
    return role_id


@pytest.fixture
async def rehearsal(db_async: AsyncSession) -> AsyncIterator[Rehearsal]:
    await db_async.rollback()
    require_owned_database(settings.POSTGRES_DB, os.environ)
    target = ScriptDirectory.from_config(Config("alembic.ini")).get_revision(REVISION)
    assert target is not None
    with engine.connect() as probe:
        before = _all_grants(probe)
    with engine.connect() as connection:
        try:
            tag = uuid.uuid4().hex[:8]
            holder = _role(connection, f"MIGTEST_{tag}_holder", {SOURCE})
            bystander = _role(connection, f"MIGTEST_{tag}_other", BYSTANDER_KEYS)
            authority = frozenset(
                _role(connection, name, {SOURCE})
                for name in sorted(DEPARTMENT_AUTHORITY_ROLES)
            )
            # Back to the state before the migration: the keys do not exist yet.
            connection.execute(
                text(
                    "DELETE FROM role_permission WHERE permission_id IN "
                    "(SELECT id FROM permission WHERE key = ANY(:keys))"
                ),
                {"keys": NEW_KEYS},
            )
            connection.execute(
                text("DELETE FROM permission WHERE key = ANY(:keys)"),
                {"keys": NEW_KEYS},
            )
            yield Rehearsal(connection, target.module, holder, bystander, authority)
        finally:
            connection.rollback()
    with engine.connect() as probe:
        assert _all_grants(probe) == before


def test_every_role_that_could_act_gets_the_three_keys_and_no_other_role_does(
    rehearsal: Rehearsal,
) -> None:
    connection = rehearsal.connection
    before = _all_grants(connection)
    could_act = {
        role_id for role_id, _key in _grants(connection, [SOURCE])
    } - rehearsal.authority
    assert rehearsal.holder in could_act
    assert rehearsal.bystander not in could_act

    rehearsal.run(rehearsal.migration.upgrade)

    gained = {(role_id, key) for role_id in could_act for key in NEW_KEYS}
    # Nothing else appears and nothing is taken away.
    assert _all_grants(connection) == before | gained


def test_one_audit_row_per_role_and_key_also_after_a_rerun(
    rehearsal: Rehearsal,
) -> None:
    rehearsal.run(rehearsal.migration.upgrade)
    granted = _grants(rehearsal.connection, NEW_KEYS)
    rehearsal.run(rehearsal.migration.upgrade)
    assert _grants(rehearsal.connection, NEW_KEYS) == granted

    assert _audited(rehearsal.connection) == [
        (
            role_id,
            "role_permission",
            key,
            [{"field": "permission", "old": None, "new": key, "sensitive": False}],
        )
        for role_id, key in sorted((str(role_id), key) for role_id, key in granted)
    ]


def test_the_keys_are_stored_as_the_catalogue_declares_them(
    rehearsal: Rehearsal,
) -> None:
    rehearsal.run(rehearsal.migration.upgrade)
    rows = rehearsal.connection.execute(
        text(
            "SELECT key, entity, action, access, description FROM permission "
            "WHERE key = ANY(:keys)"
        ),
        {"keys": NEW_KEYS},
    )
    declared = {p.key: p.description for p in DECLARED_PERMISSIONS}
    assert {tuple(row) for row in rows} == {
        (key, *_derive_columns(key), declared[key]) for key in NEW_KEYS
    }


def test_the_downgrade_takes_only_the_new_keys_back_and_keeps_the_audit_rows(
    rehearsal: Rehearsal,
) -> None:
    connection = rehearsal.connection
    before = _all_grants(connection)
    rehearsal.run(rehearsal.migration.upgrade)
    audited = _audited(connection)
    assert audited
    rehearsal.run(rehearsal.migration.downgrade)
    assert _all_grants(connection) == before
    assert _audited(connection) == audited
