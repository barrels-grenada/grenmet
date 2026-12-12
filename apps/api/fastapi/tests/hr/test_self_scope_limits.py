"""A SELF grant widens to the department only for view keys; management keys do not.

Also: a scoped ``stores.manage`` grant is never organisation-wide, and roster
drafts show only to callers whose ``roster.manage`` covers that department.
"""

from datetime import date

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import RoleAssignmentScope, User
from src.auth.organisation_scope import permitted_departments
from src.exceptions import AppException
from src.hr.roster.rule_service import check_period_rules
from src.hr.roster.service import (
    list_roster_periods,
    list_roster_revisions,
    read_roster_calendar,
    read_roster_period_details,
)
from src.stores import access
from tests.factories import (
    assign_role,
    make_department,
    make_employee,
    make_role_with_permission,
    make_user,
)
from tests.hr.test_roster_calendar import _rostered_department


async def _holder(
    db: AsyncSession, department_id: str, key: str, scope: RoleAssignmentScope
) -> User:
    user = await make_user(db)
    await make_employee(db, user=user, department_id=department_id)
    role, _ = await make_role_with_permission(db, key)
    await assign_role(
        db,
        user=user,
        role=role,
        scope=scope,
        department_id=department_id
        if scope == RoleAssignmentScope.DEPARTMENT
        else None,
    )
    return user


@pytest.mark.parametrize(
    "key",
    [
        "roster.view",
        "workflow.instance.view",
        "calendar.view",
        "calendar.event.create",
        "status.report.create",
    ],
)
async def test_self_view_key_still_sees_own_department(
    db_async: AsyncSession, key: str
) -> None:
    department = await make_department(db_async, "self_scope_view")
    user = await _holder(db_async, department.id, key, RoleAssignmentScope.SELF)

    assert await permitted_departments(
        db_async, user, department.organisation_id, key
    ) == {department.id}


@pytest.mark.parametrize(
    "key", ["status.report.read", "calendar.manage", "stores.approve", "roster.manage"]
)
async def test_self_management_key_does_not_widen(
    db_async: AsyncSession, key: str
) -> None:
    department = await make_department(db_async, "self_scope_manage")
    user = await _holder(db_async, department.id, key, RoleAssignmentScope.SELF)

    assert (
        await permitted_departments(db_async, user, department.organisation_id, key)
        == set()
    )


async def test_department_grant_still_covers_its_department(
    db_async: AsyncSession,
) -> None:
    department = await make_department(db_async, "self_scope_dept")
    key = "status.report.read"
    user = await _holder(db_async, department.id, key, RoleAssignmentScope.DEPARTMENT)

    assert await permitted_departments(
        db_async, user, department.organisation_id, key
    ) == {department.id}


async def test_department_stores_manage_is_not_organisation_wide_in_one_department_org(
    db_async: AsyncSession,
) -> None:
    department = await make_department(db_async, "self_scope_stores")
    scoped = await _holder(
        db_async, department.id, "stores.manage", RoleAssignmentScope.DEPARTMENT
    )
    wide = await _holder(
        db_async, department.id, "stores.manage", RoleAssignmentScope.ALL
    )

    scoped_ctx = await access.context_for(db_async, scoped)
    wide_ctx = await access.context_for(db_async, wide)

    assert await access.has_organisation_wide_manage(db_async, scoped_ctx) is False
    assert await access.has_organisation_wide_manage(db_async, wide_ctx) is True


async def test_roster_drafts_need_roster_manage_over_that_department(
    db_async: AsyncSession,
) -> None:
    department, _, colleague = await _rostered_department(
        db_async, "self_scope_roster", publish=False
    )
    other = await make_department(db_async, "self_scope_roster_other")
    reader_role, _ = await make_role_with_permission(db_async, "roster.view")
    await assign_role(db_async, user=colleague, role=reader_role)
    manager_role, _ = await make_role_with_permission(
        db_async, "roster.view", "roster.manage"
    )
    elsewhere = await make_user(db_async)
    await make_employee(db_async, user=elsewhere, department_id=department.id)
    await assign_role(
        db_async,
        user=elsewhere,
        role=manager_role,
        scope=RoleAssignmentScope.DEPARTMENT,
        department_id=other.id,
    )
    await assign_role(db_async, user=elsewhere, role=reader_role)
    local = await make_user(db_async)
    await make_employee(db_async, user=local, department_id=department.id)
    await assign_role(
        db_async,
        user=local,
        role=manager_role,
        scope=RoleAssignmentScope.DEPARTMENT,
        department_id=department.id,
    )

    window = {
        "start": date(2026, 7, 1),
        "end": date(2026, 7, 31),
        "department_id": department.id,
        "department_scope": True,
    }
    foreign_rows = await read_roster_calendar(
        session=db_async, current_user=elsewhere, **window
    )
    local_rows = await read_roster_calendar(
        session=db_async, current_user=local, **window
    )

    assert foreign_rows == []
    assert local_rows


async def test_draft_periods_are_listed_and_read_only_for_a_roster_manager(
    db_async: AsyncSession,
) -> None:
    department, _, colleague = await _rostered_department(
        db_async, "self_scope_draft_list", publish=False
    )
    reader_role, _ = await make_role_with_permission(db_async, "roster.view")
    await assign_role(db_async, user=colleague, role=reader_role)
    manager_role, _ = await make_role_with_permission(
        db_async, "roster.view", "roster.manage"
    )
    manager = await make_user(db_async)
    await make_employee(db_async, user=manager, department_id=department.id)
    await assign_role(
        db_async,
        user=manager,
        role=manager_role,
        scope=RoleAssignmentScope.DEPARTMENT,
        department_id=department.id,
    )

    seen_by_reader = await list_roster_periods(
        session=db_async, current_user=colleague, department_id=department.id
    )
    seen_by_manager = await list_roster_periods(
        session=db_async, current_user=manager, department_id=department.id
    )
    assert seen_by_reader == []
    assert len(seen_by_manager) == 1
    draft = seen_by_manager[0]
    assert (
        await list_roster_periods(
            session=db_async,
            current_user=colleague,
            department_id=department.id,
            period_status=draft.status,
        )
        == []
    )
    with pytest.raises(AppException) as refused:
        await read_roster_period_details(
            session=db_async, current_user=colleague, period_id=draft.id
        )
    assert refused.value.status_code == 403
    period, assignments = await read_roster_period_details(
        session=db_async, current_user=manager, period_id=draft.id
    )
    assert period.id == draft.id
    assert assignments

    for read in (list_roster_revisions, check_period_rules):
        with pytest.raises(AppException) as refused_read:
            await read(session=db_async, current_user=colleague, period_id=draft.id)
        assert refused_read.value.status_code == 403
        assert await read(session=db_async, current_user=manager, period_id=draft.id)
