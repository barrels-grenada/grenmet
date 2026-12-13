"""Offboard, approve registration and catalogue import have their own keys (#3424).

Nobody who could do the action before may lose it: every default role holding
``hr.setup.manage`` also holds the three keys (the migration copies existing roles,
``tests/test_hr_setup_splits_migration.py``). The routes check their own key, so a
role holding only the broad key no longer reaches them.
"""

import uuid
from datetime import timedelta

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import RoleAssignmentScope, User
from src.auth.permissions import DEFAULT_ROLES, LATE_BUNDLE_KEYS
from src.auth.utils import create_access_token
from tests.factories import (
    assign_role,
    make_department,
    make_role_with_permission,
    make_user,
)

BROAD = "hr.setup.manage"
SPLIT = {
    "offboard": "hr.staff.offboard",
    "approve": "hr.staff.approve_registration",
    "catalogue": "hr.catalogue.apply",
}
DEPARTMENT = "dept_hr_action_keys"


def _bundle_keys() -> dict[str, set[str]]:
    keys = {name: set(bundle) for name, (_d, bundle) in DEFAULT_ROLES.items()}
    for role_name, key in LATE_BUNDLE_KEYS:
        keys[role_name].add(key)
    return keys


def test_every_default_role_holding_the_broad_key_holds_each_split_key() -> None:
    holders = {n: k for n, k in _bundle_keys().items() if BROAD in k}
    assert "hr-admin" in holders
    for name, keys in holders.items():
        assert set(SPLIT.values()) <= keys, name


def test_no_default_role_holds_a_split_key_without_the_broad_key() -> None:
    for name, keys in _bundle_keys().items():
        if keys & set(SPLIT.values()):
            assert BROAD in keys, name


async def _admin(db: AsyncSession, *keys: str) -> User:
    admin = await make_user(db)
    role, _ = await make_role_with_permission(db, *keys)
    await assign_role(
        db, user=admin, role=role, scope=RoleAssignmentScope.ALL, organisation_id="gaa"
    )
    return admin


def _headers(user: User) -> dict[str, str]:
    token = create_access_token(user.id, expires_delta=timedelta(minutes=5))
    return {"Authorization": f"Bearer {token}"}


async def _call(client: AsyncClient, action: str, user: User) -> int:
    headers = _headers(user)
    missing = str(uuid.uuid4())
    if action == "offboard":
        response = await client.post(
            f"/api/v1/hr/setup/staff/{missing}/offboard", headers=headers
        )
    elif action == "approve":
        response = await client.post(
            f"/api/v1/hr/setup/staff/{missing}/approve-registration", headers=headers
        )
    else:
        response = await client.post(
            "/api/v1/hr/setup/catalogue",
            json={"department_id": DEPARTMENT},
            headers=headers,
        )
    return response.status_code


@pytest.mark.parametrize("action", sorted(SPLIT))
async def test_the_route_admits_the_split_key_with_the_broad_key(
    async_client: AsyncClient, db_async: AsyncSession, action: str
) -> None:
    await make_department(db_async, DEPARTMENT, organisation_id="gaa")
    admin = await _admin(db_async, BROAD, SPLIT[action])
    assert await _call(async_client, action, admin) != 403


@pytest.mark.parametrize("action", sorted(SPLIT))
async def test_the_split_key_alone_reaches_the_route(
    async_client: AsyncClient, db_async: AsyncSession, action: str
) -> None:
    await make_department(db_async, DEPARTMENT, organisation_id="gaa")
    admin = await _admin(db_async, SPLIT[action])
    assert await _call(async_client, action, admin) != 403


@pytest.mark.parametrize("action", sorted(SPLIT))
async def test_the_broad_key_alone_no_longer_reaches_the_route(
    async_client: AsyncClient, db_async: AsyncSession, action: str
) -> None:
    await make_department(db_async, DEPARTMENT, organisation_id="gaa")
    admin = await _admin(db_async, BROAD)
    assert await _call(async_client, action, admin) == 403


@pytest.mark.parametrize("action", sorted(SPLIT))
async def test_another_actions_key_does_not_open_the_route(
    async_client: AsyncClient, db_async: AsyncSession, action: str
) -> None:
    await make_department(db_async, DEPARTMENT, organisation_id="gaa")
    others = [key for name, key in SPLIT.items() if name != action]
    admin = await _admin(db_async, BROAD, *others)
    assert await _call(async_client, action, admin) == 403


@pytest.mark.parametrize("action", sorted(SPLIT))
async def test_the_other_split_keys_alone_do_not_open_the_route(
    async_client: AsyncClient, db_async: AsyncSession, action: str
) -> None:
    """Without the broad key, every split key is the only key for its own action:
    the other two split keys open nothing."""
    await make_department(db_async, DEPARTMENT, organisation_id="gaa")
    others = [key for name, key in SPLIT.items() if name != action]
    admin = await _admin(db_async, *others)
    assert await _call(async_client, action, admin) == 403
