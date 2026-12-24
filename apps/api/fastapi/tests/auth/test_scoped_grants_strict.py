"""Department- and self-scoped grants never satisfy an organisation-wide key (#4255)."""

from datetime import timedelta

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import access
from src.auth.config import auth_settings
from src.auth.models import RoleAssignmentScope, UserRoleAssignment
from src.auth.permissions import SCOPE_BOUNDED_KEYS, SCOPE_READING_KEYS
from src.auth.policy import can, has_permission, require_permission
from src.auth.utils import create_access_token
from src.exceptions import AuthorizationError
from src.utils.datetime import utc_now
from tests.factories import (
    assign_role,
    make_department,
    make_employee,
    make_role_with_permission,
    make_user,
)

KEY = "cap.alert.escalate"
CATALOGUE_URL = "/api/v1/cap/gms-catalogue"


async def _held(db: AsyncSession, scope: RoleAssignmentScope | None, superuser=False):
    department = await make_department(db, "strict-scope")
    user = await make_user(db, superuser=superuser)
    await make_employee(db, user=user, department_id=department.id)
    role, _ = await make_role_with_permission(db, KEY)
    if scope is not None:
        await assign_role(
            db,
            user=user,
            role=role,
            scope=scope,
            department_id=department.id
            if scope == RoleAssignmentScope.DEPARTMENT
            else None,
        )
    await access.load_effective_roles(db, user)
    return user


@pytest.mark.parametrize(
    "scope", [RoleAssignmentScope.DEPARTMENT, RoleAssignmentScope.SELF]
)
async def test_scoped_grant_does_not_pass_org_wide_key(db_async, scope):
    user = await _held(db_async, scope)
    assert not has_permission(current_user=user, permission_key=KEY)
    with pytest.raises(AuthorizationError):
        require_permission(current_user=user, permission_key=KEY)
    assert not await can(db_async, user, KEY)
    assert not await can(db_async, user, KEY, role_source="effective")
    # The role still shows on the account (scoped checks read it).
    assert [r.id for r in user.roles]


async def test_all_scope_grant_still_passes(db_async):
    user = await _held(db_async, RoleAssignmentScope.ALL)
    assert has_permission(current_user=user, permission_key=KEY)
    require_permission(current_user=user, permission_key=KEY)
    assert await can(db_async, user, KEY, role_source="effective")


async def test_superuser_unchanged(db_async):
    user = await _held(db_async, RoleAssignmentScope.SELF, superuser=True)
    assert has_permission(current_user=user, permission_key=KEY)


async def test_scope_bounded_key_still_passes_for_a_department_holder(db_async):
    """HR keys read the assignment scope themselves, so the gate stays open."""
    department = await make_department(db_async, "strict-bounded")
    user = await make_user(db_async)
    await make_employee(db_async, user=user, department_id=department.id)
    role, _ = await make_role_with_permission(db_async, "timesheet.approve")
    await assign_role(
        db_async,
        user=user,
        role=role,
        scope=RoleAssignmentScope.DEPARTMENT,
        department_id=department.id,
    )
    await access.load_effective_roles(db_async, user)
    assert "timesheet.approve" in SCOPE_BOUNDED_KEYS
    assert has_permission(current_user=user, permission_key="timesheet.approve")


PINNED_SCOPE_BOUNDED_KEYS = [
    "absentee.report.create",
    "absentee.report.read.department",
    "app.account.access",
    "attendance.punches.approve",
    "attendance.punches.reject",
    "attendance.sites.manage",
    "attendance.terminals.manage",
    "calendar.event.create",
    "calendar.manage",
    "calendar.view",
    "hr.approval_policy.weaken",
    "hr.catalogue.apply",
    "hr.departments.manage",
    "hr.document.create",
    "hr.document.manage",
    "hr.document.read.department",
    "hr.employment.end",
    "hr.employment.grade",
    "hr.employment.manage",
    "hr.employment.transfer",
    "hr.payroll.approve",
    "hr.payroll.export",
    "hr.payroll.prepare",
    "hr.payroll.rates.manage",
    "hr.payroll.read.amounts",
    "hr.payroll.read.department",
    "hr.payroll.read.self",
    "hr.payroll.tables.confirm",
    "hr.profile_photo.remove",
    "hr.read_sign.publish",
    "hr.read_sign.read",
    "hr.read_sign.remind",
    "hr.read_sign.withdraw",
    "hr.setup.manage",
    "hr.staff.approve_registration",
    "hr.staff.offboard",
    "hr.staff.read",
    "hr.training.manage",
    "hr.training.read.department",
    "hr.training_course.remove",
    "hr.training_course.set",
    "hr.training_levels.record",
    "hr.training_levels.withdraw",
    "hr.training_requirements.remove",
    "hr.training_requirements.set",
    "leave.request.action",
    "leave.request.create.self",
    "parking.permit.create",
    "parking.permit.issue",
    "parking.permit.read.department",
    "roster.import",
    "roster.manage",
    "roster.period.close",
    "roster.period.publish",
    "roster.rules.manage",
    "roster.view",
    "shift_swap.request.action",
    "shift_swap.request.create.self",
    "status.report.create",
    "status.report.read",
    "stores.approve",
    "stores.budget_request.approve_director",
    "stores.budget_request.approve_manager",
    "stores.budget_request.read",
    "stores.budget_request.read_as_deputy",
    "stores.budget_request.submit",
    "stores.budget_request.write",
    "stores.manage",
    "stores.request",
    "timesheet.approve",
    "timesheet.read.department",
    "timesheet.review.reject",
    "timesheet.review.return",
    "timesheet.submit.proxy",
    "timesheet.submit.self",
    "user.accounts.create",
    "user.accounts.deactivate",
    "user.manage",
    "user.roles.assign",
    "user.sign_in_setup.issue",
    "workflow.instance.action",
    "workflow.instance.view",
    "workflow.template.manage",
    "workflow.template.view",
]

PLATFORM_WIDE_KEYS = [
    "user.read.all",
    "user.username.change",
    "user.date_of_birth.read",
    "user.date_of_birth.override",
    "user.support.manage",
    "hr.organisations.create",
    "app.barrels-admin.access",
    "stores.view",
]


def test_scope_bounded_keys_are_pinned() -> None:
    """A new entry is a deliberate edit: its route must read the assignment scope."""
    assert sorted(SCOPE_BOUNDED_KEYS) == PINNED_SCOPE_BOUNDED_KEYS


@pytest.mark.parametrize("key", PLATFORM_WIDE_KEYS)
async def test_department_grant_never_opens_a_platform_wide_key(db_async, key):
    department = await make_department(db_async, "strict-platform")
    user = await make_user(db_async)
    await make_employee(db_async, user=user, department_id=department.id)
    role, _ = await make_role_with_permission(db_async, key)
    await assign_role(
        db_async,
        user=user,
        role=role,
        scope=RoleAssignmentScope.DEPARTMENT,
        department_id=department.id,
    )
    await access.load_effective_roles(db_async, user)
    assert key not in SCOPE_BOUNDED_KEYS
    assert not has_permission(current_user=user, permission_key=key)
    with pytest.raises(AuthorizationError):
        require_permission(current_user=user, permission_key=key)


async def test_expired_all_grant_beside_a_live_department_grant(db_async):
    department = await make_department(db_async, "strict-expired")
    user = await make_user(db_async)
    await make_employee(db_async, user=user, department_id=department.id)
    role, _ = await make_role_with_permission(db_async, KEY)
    expired = await assign_role(
        db_async, user=user, role=role, scope=RoleAssignmentScope.ALL
    )
    expired.effective_to = utc_now() - timedelta(seconds=1)
    db_async.add(
        UserRoleAssignment(
            organisation_id="gaa",
            user_id=user.id,
            role_id=role.id,
            scope=RoleAssignmentScope.DEPARTMENT,
            department_id=department.id,
        )
    )
    await db_async.commit()
    await access.load_effective_roles(db_async, user)
    assert not has_permission(current_user=user, permission_key=KEY)


async def test_department_grant_is_refused_by_the_route(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    department = await make_department(db_async, "strict-route")
    user = await make_user(db_async)
    await make_employee(db_async, user=user, department_id=department.id)
    role, _ = await make_role_with_permission(db_async, "cap.alert.read")
    await assign_role(
        db_async,
        user=user,
        role=role,
        scope=RoleAssignmentScope.DEPARTMENT,
        department_id=department.id,
    )
    token = create_access_token(
        user.id,
        expires_delta=timedelta(minutes=auth_settings.ACCESS_TOKEN_EXPIRE_MINUTES),
    )
    resp = await async_client.get(
        CATALOGUE_URL, headers={"Authorization": f"Bearer {token}"}
    )
    assert resp.status_code == 403, resp.text


def test_scope_reading_keys_are_pinned() -> None:
    """Keys whose checks read the scope but are not exempt; never widened to ALL."""
    assert list(SCOPE_READING_KEYS) == [
        "auth.roles.read",
        "notifications.manage",
        "notifications.notice.send",
    ]
    assert not set(SCOPE_READING_KEYS) & SCOPE_BOUNDED_KEYS
