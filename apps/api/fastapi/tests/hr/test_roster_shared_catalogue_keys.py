"""Shift types and public holidays have their own keys (#3424).

Every organisation shares both lists, so a change in one place changes rosters, overtime
and holiday pay for all. ``roster.manage`` guarded them together with making rosters.
Now ``roster.shift_types.manage``, ``roster.holidays.manage`` and
``roster.holidays.remove`` guard them instead, each only through a role held without a
scope, as before. Migration ``rostersharedkeys20270113`` copies them to existing roles
(``tests/test_roster_shared_keys_migration.py``).
"""

import uuid
from collections.abc import Awaitable, Callable
from datetime import date

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from src.auth.delegation import DEPARTMENT_AUTHORITY_ROLES
from src.auth.models import Role, RoleAssignmentScope, User, UserRoleLink
from src.auth.permissions import (
    DEFAULT_ROLES,
    LATE_BUNDLE_KEYS,
    ROSTER_SHARED_SPLIT_KEYS,
    SCOPE_BOUNDED_KEYS,
)
from src.exceptions import AuthorizationError
from src.hr.roster import service
from src.hr.roster.models import PublicHoliday, ShiftCatalog, ShiftCategory
from tests.auth.test_sign_in_setup import ISSUE, mfa_headers
from tests.auth.test_sign_in_setup import encryption_keys as encryption_keys
from tests.factories import (
    assign_role,
    make_department,
    make_permission,
    make_role_with_permission,
    make_supervised_pair,
    make_user,
)
from tests.organisations.support import headers_for

URL = "/api/v1/hr/rosters"
BROAD = "roster.manage"
SHIFT_TYPES = "roster.shift_types.manage"
HOLIDAYS = "roster.holidays.manage"
HOLIDAYS_REMOVE = "roster.holidays.remove"
DAY = date(2031, 1, 1)
YEAR = 2032

Call = Callable[[httpx.AsyncClient, dict[str, str], uuid.UUID], Awaitable[int]]


async def _add_shift(client: httpx.AsyncClient, headers: dict, _h: uuid.UUID) -> int:
    body = {"code": "NEW", "label": "New", "category": "OFF"}
    return (await client.post(f"{URL}/shifts", headers=headers, json=body)).status_code


async def _edit_shift(client: httpx.AsyncClient, headers: dict, _h: uuid.UUID) -> int:
    return (
        await client.patch(
            f"{URL}/shifts/SHARED", headers=headers, json={"label": "Renamed"}
        )
    ).status_code


async def _retire_shift(client: httpx.AsyncClient, headers: dict, _h: uuid.UUID) -> int:
    return (
        await client.patch(
            f"{URL}/shifts/SHARED", headers=headers, json={"is_active": False}
        )
    ).status_code


async def _add_holiday(client: httpx.AsyncClient, headers: dict, _h: uuid.UUID) -> int:
    body = {"name": "Added", "holiday_date": "2031-02-01"}
    return (
        await client.post(f"{URL}/public-holidays", headers=headers, json=body)
    ).status_code


async def _load_holidays(
    client: httpx.AsyncClient, headers: dict, _h: uuid.UUID
) -> int:
    return (
        await client.post(
            f"{URL}/public-holidays/provisional", headers=headers, json={"year": YEAR}
        )
    ).status_code


async def _edit_holiday(client: httpx.AsyncClient, headers: dict, h: uuid.UUID) -> int:
    body = {"name": "Renamed", "holiday_date": "2031-01-02"}
    return (
        await client.put(f"{URL}/public-holidays/{h}", headers=headers, json=body)
    ).status_code


async def _remove_holiday(
    client: httpx.AsyncClient, headers: dict, h: uuid.UUID
) -> int:
    return (
        await client.delete(f"{URL}/public-holidays/{h}", headers=headers)
    ).status_code


ACTIONS: dict[str, tuple[str, Call, int]] = {
    "add a shift type": (SHIFT_TYPES, _add_shift, 201),
    "edit a shift type": (SHIFT_TYPES, _edit_shift, 200),
    "retire a shift type": (SHIFT_TYPES, _retire_shift, 200),
    "add a holiday": (HOLIDAYS, _add_holiday, 201),
    "load a year of holidays": (HOLIDAYS, _load_holidays, 201),
    "edit a holiday": (HOLIDAYS, _edit_holiday, 200),
    "remove a holiday": (HOLIDAYS_REMOVE, _remove_holiday, 204),
}


async def _shared_rows(db: AsyncSession) -> uuid.UUID:
    keeper = await make_user(db, superuser=True)
    db.add(
        ShiftCatalog(
            code="SHARED",
            label="Shared",
            category=ShiftCategory.OFF,
            counts_as_work_hours=False,
            needs_reason=False,
            needs_approval=False,
        )
    )
    holiday = PublicHoliday(
        name="Shared", holiday_date=DAY, created_by_user_id=keeper.id
    )
    db.add(holiday)
    await db.commit()
    return holiday.id


async def _catalogue(db: AsyncSession) -> tuple[set, set]:
    shifts = await db.execute(
        select(ShiftCatalog.code, ShiftCatalog.label, ShiftCatalog.is_active)
    )
    holidays = await db.execute(select(PublicHoliday.name, PublicHoliday.holiday_date))
    return {tuple(r) for r in shifts}, {tuple(r) for r in holidays}


async def _holding(
    db: AsyncSession, role: Role, scope: RoleAssignmentScope | None
) -> User:
    """Someone with ``role``: as a plain role link (``None``) or an assignment."""
    user = await make_user(db)
    if scope is None:
        db.add(UserRoleLink(user_id=user.id, role_id=role.id))
        await db.commit()
        await db.refresh(user, attribute_names=["roles"])
        await db.refresh(role, attribute_names=["permissions"])
        return user
    department = await make_department(db, "roster_shared_keys")
    await assign_role(
        db,
        user=user,
        role=role,
        scope=scope,
        department_id=department.id
        if scope == RoleAssignmentScope.DEPARTMENT
        else None,
    )
    return user


def _bundle_keys() -> dict[str, set[str]]:
    keys = {name: set(bundle) for name, (_d, bundle) in DEFAULT_ROLES.items()}
    for role_name, key in LATE_BUNDLE_KEYS:
        keys[role_name].add(key)
    return keys


def test_the_three_keys_are_the_split() -> None:
    assert set(ROSTER_SHARED_SPLIT_KEYS) == {SHIFT_TYPES, HOLIDAYS, HOLIDAYS_REMOVE}


def test_default_roles_that_could_change_the_shared_lists_hold_the_new_keys() -> None:
    holders = {n for n, k in _bundle_keys().items() if BROAD in k}
    assert "hr-admin" in holders
    for name, keys in _bundle_keys().items():
        # A department authority role needs a department appointment, so it never could.
        expected = (
            set(ROSTER_SHARED_SPLIT_KEYS)
            if name in holders - DEPARTMENT_AUTHORITY_ROLES
            else set()
        )
        assert keys & set(ROSTER_SHARED_SPLIT_KEYS) == expected, name


def test_the_new_keys_never_count_through_a_department_or_self_assignment() -> None:
    assert not SCOPE_BOUNDED_KEYS & set(ROSTER_SHARED_SPLIT_KEYS)


@pytest.mark.parametrize("action", ACTIONS)
async def test_each_action_needs_its_own_key_and_no_other(
    async_client: httpx.AsyncClient, db_async: AsyncSession, action: str
) -> None:
    key, call, done = ACTIONS[action]
    holiday_id = await _shared_rows(db_async)
    others = {BROAD, "roster.view", *ROSTER_SHARED_SPLIT_KEYS} - {key}
    without, _ = await make_role_with_permission(db_async, *sorted(others))
    alone, _ = await make_role_with_permission(db_async, key)
    before = await _catalogue(db_async)

    refused = await _holding(db_async, without, None)
    assert await call(async_client, headers_for(refused), holiday_id) == 403
    assert await _catalogue(db_async) == before

    allowed = await _holding(db_async, alone, None)
    assert await call(async_client, headers_for(allowed), holiday_id) == done
    assert await _catalogue(db_async) != before


@pytest.mark.parametrize("scope", list(RoleAssignmentScope))
async def test_an_assignment_with_a_scope_never_changes_the_shared_lists(
    async_client: httpx.AsyncClient, db_async: AsyncSession, scope: RoleAssignmentScope
) -> None:
    holiday_id = await _shared_rows(db_async)
    role, _ = await make_role_with_permission(
        db_async, BROAD, "roster.view", *ROSTER_SHARED_SPLIT_KEYS
    )
    headers = headers_for(await _holding(db_async, role, scope))
    before = await _catalogue(db_async)
    for action, (_key, call, _done) in ACTIONS.items():
        assert await call(async_client, headers, holiday_id) == 403, action
    assert await _catalogue(db_async) == before


async def _default_role(db: AsyncSession, name: str) -> Role:
    role = await db.scalar(
        select(Role).where(Role.name == name).options(selectinload(Role.permissions))
    )
    if role is None:
        role, _ = await make_role_with_permission(
            db, *sorted(_bundle_keys()[name]), role_name=name
        )
    return role


async def _may(db: AsyncSession, user: User, key: str) -> bool:
    try:
        await service.require_shared_catalogue(db, user, key)
    except AuthorizationError:
        return False
    return True


@pytest.mark.parametrize("scope", [None, *RoleAssignmentScope])
@pytest.mark.parametrize("role_name", sorted(DEFAULT_ROLES))
async def test_every_default_role_may_do_exactly_what_it_could_before_the_split(
    db_async: AsyncSession, role_name: str, scope: RoleAssignmentScope | None
) -> None:
    """The check itself did not change, only the key it asks for, so asking it for the
    old key gives the answer from before the split."""
    user = await _holding(db_async, await _default_role(db_async, role_name), scope)

    before = await _may(db_async, user, BROAD)
    assert before is (role_name == "hr-admin" and scope is None)
    for key in ROSTER_SHARED_SPLIT_KEYS:
        assert await _may(db_async, user, key) is before, key


@pytest.mark.usefixtures("encryption_keys")
@pytest.mark.parametrize("manager_role", sorted(DEPARTMENT_AUTHORITY_ROLES))
async def test_setting_up_sign_in_for_a_roster_administrator_now_needs_a_superuser(
    async_client: httpx.AsyncClient, db_async: AsyncSession, manager_role: str
) -> None:
    """The one action the split narrows. A custom role with ``roster.manage`` gets the
    three keys, a department manager does not, and nobody sets up sign-in for someone
    who holds a key they lack (``sign_in_setup._privilege_ceiling``)."""
    manager, colleague, department, _ = await make_supervised_pair(db_async)
    await assign_role(
        db_async,
        user=manager,
        role=await _default_role(db_async, manager_role),
        scope=RoleAssignmentScope.DEPARTMENT,
        department_id=department.id,
    )
    custom, _ = await make_role_with_permission(db_async, BROAD)
    await assign_role(
        db_async,
        user=colleague,
        role=custom,
        scope=RoleAssignmentScope.DEPARTMENT,
        department_id=department.id,
    )
    superuser = await make_user(db_async, superuser=True)
    url = f"/api/v1/auth/onboarding/{colleague.id}/sign-in-setup"
    as_manager = await mfa_headers(db_async, manager)
    as_superuser = await mfa_headers(db_async, superuser)

    before = await async_client.post(url, headers=as_manager, json=ISSUE)
    assert before.status_code == 201, before.text

    # What the migration does to the custom role.
    await db_async.refresh(custom, attribute_names=["permissions"])
    for key in ROSTER_SHARED_SPLIT_KEYS:
        custom.permissions.append(await make_permission(db_async, key))
    await db_async.commit()

    after = await async_client.post(url, headers=as_manager, json=ISSUE)
    assert after.status_code == 403, after.text
    assert "Only a superuser" in after.text
    allowed = await async_client.post(url, headers=as_superuser, json=ISSUE)
    assert allowed.status_code == 201, allowed.text


async def test_retired_shift_types_show_to_roster_makers_and_shift_type_keepers(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    await _shared_rows(db_async)
    db_async.add(
        ShiftCatalog(
            code="RETIRED",
            label="Retired",
            category=ShiftCategory.OFF,
            counts_as_work_hours=False,
            needs_reason=False,
            needs_approval=False,
            is_active=False,
        )
    )
    await db_async.commit()
    for keys, status in (
        ((BROAD,), 200),
        ((SHIFT_TYPES,), 200),
        (("roster.view", HOLIDAYS, HOLIDAYS_REMOVE), 403),
    ):
        role, _ = await make_role_with_permission(db_async, *keys)
        reader = await _holding(db_async, role, None)
        response = await async_client.get(
            f"{URL}/shifts",
            headers=headers_for(reader),
            params={"include_inactive": True},
        )
        assert response.status_code == status, keys
        if status == 200:
            codes = {shift["code"] for shift in response.json()["data"]}
            assert {"SHARED", "RETIRED"} <= codes, keys
