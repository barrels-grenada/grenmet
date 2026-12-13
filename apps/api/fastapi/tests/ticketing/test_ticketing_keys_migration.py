"""Rehearse data migration D1 (issue #2851) in a rolled-back transaction.

The upgrade and downgrade SQL is run as written in the migration. A holder keeps
the ticketing access through the renamed role, the renamed key is granted, and
the printix session ends once. The downgrade restores the names.
"""

import importlib.util
from pathlib import Path
from types import ModuleType

import pytest
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import service as auth_service
from src.auth.models import Role
from src.utils.datetime import utc_now
from tests.factories import assign_role, make_role_with_permission, make_user

pytestmark = pytest.mark.usefixtures("db_async")

VERSIONS = Path(__file__).resolve().parents[2] / "alembic" / "versions"


def _load(name: str) -> ModuleType:
    spec = importlib.util.spec_from_file_location(name, VERSIONS / name)
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


D1 = _load("2026-12-06_ticketing_keys_data.py")


async def _run(db: AsyncSession, statements: list[str]) -> None:
    for statement in statements:
        await db.execute(text(statement))


async def _ticketing_member(db: AsyncSession) -> Role:
    """The ticketing-member role, created when the test database was not seeded."""
    role = await db.scalar(select(Role).where(Role.name == "ticketing-member"))
    if role is None:
        role, _ = await make_role_with_permission(
            db, "app.ticketing.access", role_name="ticketing-member"
        )
    return role


async def _keys(db: AsyncSession, user_id: object) -> set[str]:
    rows = await db.scalars(
        text(
            "SELECT p.key FROM user_role AS ur "
            "JOIN role_permission AS rp ON rp.role_id = ur.role_id "
            "JOIN permission AS p ON p.id = rp.permission_id "
            "WHERE ur.user_id = :user_id"
        ),
        {"user_id": user_id},
    )
    return set(rows)


async def test_d1_keeps_a_holders_access_and_ends_printix_sessions_once(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async)
    role = await _ticketing_member(db_async)
    await assign_role(db_async, user=user, role=role)
    stored, _ = await auth_service.create_session(
        session=db_async,
        user=user,
        app_name="printix",
        enforce_approval=False,
        mfa_verified_at=utc_now(),
    )

    # The state before this release: every name is the old one.
    await _run(db_async, D1.DOWNGRADE_SQL)
    assert "app.printix.access" in await _keys(db_async, user.id)

    await _run(db_async, D1.UPGRADE_SQL)
    keys = await _keys(db_async, user.id)
    assert "app.ticketing.access" in keys
    assert "app.printix.access" not in keys
    revoked = await db_async.scalar(
        text("SELECT revoked_at FROM session WHERE id = :id"), {"id": stored.id}
    )
    assert revoked is not None

    # Downgrade restores the names; the holder keeps the access under the old key.
    await _run(db_async, D1.DOWNGRADE_SQL)
    assert "app.printix.access" in await _keys(db_async, user.id)
    await db_async.rollback()


async def test_d1_leaves_rows_alone_when_the_new_name_already_exists(
    db_async: AsyncSession,
) -> None:
    await _ticketing_member(db_async)
    before = await db_async.scalar(
        text("SELECT count(*) FROM role WHERE name = 'ticketing-member'")
    )
    await _run(db_async, D1.UPGRADE_SQL)
    await _run(db_async, D1.UPGRADE_SQL)
    after = await db_async.scalar(
        text("SELECT count(*) FROM role WHERE name = 'ticketing-member'")
    )
    assert before == after == 1
    await db_async.rollback()
