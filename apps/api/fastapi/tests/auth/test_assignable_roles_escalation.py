"""Granting a role is bounded by the grantor's own keys (#3424, #3526).

A grantor with ``user.roles.assign`` but without every key of ``staff`` must be refused
the grant: a role is delegable only from one source that covers all its keys. The
organisation check refuses a grant to someone employed by another employer.
"""

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from src.auth import service
from src.auth.models import Role, RoleAssignmentScope
from src.auth.permissions import DEFAULT_ROLES, seed_permissions_and_roles_async
from src.auth.schemas import UserRoleAssignmentCreate
from src.exceptions import AppException
from src.hr.models import Organisation
from tests.factories import (
    assign_role,
    make_department,
    make_employee,
    make_role_with_permission,
    make_user,
)

STAFF_KEYS = tuple(DEFAULT_ROLES["staff"][1])
DEPARTMENT = "dept_escalation"


async def _staff_role(db: AsyncSession) -> Role:
    role = await db.scalar(
        select(Role).where(Role.name == "staff").options(selectinload(Role.permissions))
    )
    assert role is not None
    return role


async def _grantor(db: AsyncSession, *keys: str):
    await seed_permissions_and_roles_async(db)
    department = await make_department(db, DEPARTMENT, organisation_id="gaa")
    grantor = await make_user(db)
    await make_employee(db, user=grantor, department_id=department.id)
    role, _ = await make_role_with_permission(db, *keys)
    await assign_role(
        db,
        user=grantor,
        role=role,
        scope=RoleAssignmentScope.ALL,
        organisation_id="gaa",
    )
    target = await make_user(db)
    await make_employee(db, user=target, department_id=department.id)
    await db.commit()
    return grantor, target


async def _grant_staff(db: AsyncSession, grantor, target) -> None:
    staff = await _staff_role(db)
    await service.create_user_role_assignment(
        session=db,
        current_user=grantor,
        assignment_in=UserRoleAssignmentCreate(
            user_id=target.id,
            role_id=staff.id,
            scope=RoleAssignmentScope.SELF,
        ),
    )


async def test_a_grantor_without_the_staff_keys_cannot_grant_staff(
    db_async: AsyncSession,
) -> None:
    grantor, target = await _grantor(db_async, "user.roles.assign", "auth.roles.read")
    with pytest.raises(AppException) as refused:
        await _grant_staff(db_async, grantor, target)
    assert refused.value.status_code == 403


async def test_the_same_grantor_with_the_staff_keys_can_grant_staff(
    db_async: AsyncSession,
) -> None:
    """The control: the refusal above is the missing keys, not the setup."""
    grantor, target = await _grantor(db_async, "user.roles.assign", *STAFF_KEYS)
    await _grant_staff(db_async, grantor, target)


async def test_keys_split_across_two_grantor_sources_do_not_grant_staff(
    db_async: AsyncSession,
) -> None:
    await seed_permissions_and_roles_async(db_async)
    department = await make_department(db_async, DEPARTMENT, organisation_id="gaa")
    grantor = await make_user(db_async)
    await make_employee(db_async, user=grantor, department_id=department.id)
    half = len(STAFF_KEYS) // 2
    for keys in (STAFF_KEYS[:half], STAFF_KEYS[half:]):
        role, _ = await make_role_with_permission(db_async, "user.roles.assign", *keys)
        await assign_role(
            db_async,
            user=grantor,
            role=role,
            scope=RoleAssignmentScope.ALL,
            organisation_id="gaa",
        )
    target = await make_user(db_async)
    await make_employee(db_async, user=target, department_id=department.id)
    await db_async.commit()
    with pytest.raises(AppException) as refused:
        await _grant_staff(db_async, grantor, target)
    assert refused.value.status_code == 403


async def test_a_grantor_cannot_grant_to_someone_employed_by_another_employer(
    db_async: AsyncSession,
) -> None:
    grantor, _target = await _grantor(db_async, "user.roles.assign", *STAFF_KEYS)
    db_async.add(Organisation(id="escalation_other", code="ESCOTHER", name="Other"))
    await db_async.commit()
    other_department = await make_department(
        db_async, "dept_escalation_other", organisation_id="escalation_other"
    )
    outsider = await make_user(db_async)
    await make_employee(db_async, user=outsider, department_id=other_department.id)
    await db_async.commit()
    with pytest.raises(AppException):
        await _grant_staff(db_async, grantor, outsider)
