"""Department- and self-scoped grants never satisfy an organisation-wide key (#4255)."""

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import access
from src.auth.models import RoleAssignmentScope
from src.auth.permissions import SCOPE_BOUNDED_KEYS
from src.auth.policy import can, has_permission, require_permission
from src.exceptions import AuthorizationError
from tests.factories import (
    assign_role,
    make_department,
    make_employee,
    make_role_with_permission,
    make_user,
)

KEY = "cap.alert.escalate"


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
