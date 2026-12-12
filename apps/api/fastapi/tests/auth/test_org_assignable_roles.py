"""``GET /auth/org/roles``: the roles an organisation administrator may assign (#3424).

The only new access in the split: organisation scoped, behind ``auth.roles.read``,
and capped by the caller's own delegation ceiling.
"""

from datetime import timedelta

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import RoleAssignmentScope, User
from src.auth.permissions import DEFAULT_ROLES, seed_permissions_and_roles_async
from src.auth.utils import create_access_token
from tests.factories import (
    assign_role,
    make_department,
    make_employee,
    make_role_with_permission,
    make_user,
)

URL = "/api/v1/auth/org/roles"
STAFF_KEYS = tuple(DEFAULT_ROLES["staff"][1])
DEPARTMENT = "dept_org_roles"


def _headers(user: User) -> dict[str, str]:
    token = create_access_token(user.id, expires_delta=timedelta(minutes=5))
    return {"Authorization": f"Bearer {token}"}


async def _administrator(db: AsyncSession, *keys: str) -> User:
    await seed_permissions_and_roles_async(db)
    department = await make_department(db, DEPARTMENT, organisation_id="gaa")
    admin = await make_user(db)
    await make_employee(db, user=admin, department_id=department.id)
    role, _ = await make_role_with_permission(db, *keys)
    await assign_role(
        db, user=admin, role=role, scope=RoleAssignmentScope.ALL, organisation_id="gaa"
    )
    return admin


async def _names(
    client: AsyncClient, user: User, organisation: str = "gaa"
) -> list[str]:
    response = await client.get(
        URL, params={"organisation_id": organisation}, headers=_headers(user)
    )
    assert response.status_code == 200, response.text
    return [row["name"] for row in response.json()["data"]]


async def test_an_administrator_with_the_ceiling_lists_the_staff_role(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    admin = await _administrator(
        db_async, "auth.roles.read", "user.roles.assign", *STAFF_KEYS
    )
    assert await _names(async_client, admin) == ["staff"]


async def test_roles_above_the_callers_own_access_are_not_listed(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    admin = await _administrator(db_async, "auth.roles.read", "user.roles.assign")
    assert await _names(async_client, admin) == []


async def test_a_holder_without_user_manage_lists_nothing(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    admin = await _administrator(db_async, "auth.roles.read", *STAFF_KEYS)
    assert await _names(async_client, admin) == []


async def test_the_read_key_is_required(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    admin = await _administrator(db_async, "user.roles.assign", *STAFF_KEYS)
    response = await async_client.get(
        URL, params={"organisation_id": "gaa"}, headers=_headers(admin)
    )
    assert response.status_code == 403


async def test_another_organisation_is_refused(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    admin = await _administrator(
        db_async, "auth.roles.read", "user.roles.assign", *STAFF_KEYS
    )
    response = await async_client.get(
        URL, params={"organisation_id": "somewhere-else"}, headers=_headers(admin)
    )
    assert response.status_code == 403


async def test_a_superuser_lists_every_ordinary_role(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await seed_permissions_and_roles_async(db_async)
    root = await make_user(db_async, superuser=True)
    assert await _names(async_client, root) == ["staff"]


@pytest.mark.parametrize("key", ["auth.roles.read"])
def test_the_hr_admin_default_role_holds_the_read_key(key: str) -> None:
    assert key in DEFAULT_ROLES["hr-admin"][1]


async def test_a_caller_without_live_employment_lists_nothing(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await seed_permissions_and_roles_async(db_async)
    admin = await make_user(db_async)
    role, _ = await make_role_with_permission(
        db_async, "auth.roles.read", "user.roles.assign", *STAFF_KEYS
    )
    await assign_role(
        db_async,
        user=admin,
        role=role,
        scope=RoleAssignmentScope.ALL,
        organisation_id="gaa",
    )
    assert await _names(async_client, admin) == []


async def test_keys_spread_over_two_sources_do_not_make_a_role_listable(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    admin = await _administrator(db_async, "auth.roles.read", "user.roles.assign")
    half = len(STAFF_KEYS) // 2
    for keys in (STAFF_KEYS[:half], STAFF_KEYS[half:]):
        role, _ = await make_role_with_permission(db_async, "user.roles.assign", *keys)
        await assign_role(
            db_async,
            user=admin,
            role=role,
            scope=RoleAssignmentScope.ALL,
            organisation_id="gaa",
        )
    # No single source covers every key of `staff`, so a grant would be refused.
    assert await _names(async_client, admin) == []


def test_every_default_role_holding_user_manage_holds_the_read_key() -> None:
    """Fresh databases match migrated ones: the migration copies the key to every
    role that holds `user.roles.assign`."""
    holders = {
        n for n, (_d, keys) in DEFAULT_ROLES.items() if "user.roles.assign" in keys
    }
    assert {"hr-admin", "department-manager"} <= holders
    for name in holders:
        assert "auth.roles.read" in DEFAULT_ROLES[name][1], name
