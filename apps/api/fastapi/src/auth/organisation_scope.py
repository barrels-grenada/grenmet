"""Organisation-scoped permission checks on role assignments (#2873).

Moved from ``src/hr/organisations.py`` so platform modules (auth, notifications)
check organisation scope without importing the HR product. They read only auth
role assignments and the staff directory. HR re-exports the names for its own
code and keeps its wider organisation list (``hr.organisations``), which also
counts the organisations of a person's HR documents and training records.
"""

import uuid

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import RoleAssignmentScope, User, UserRoleAssignment
from src.exceptions import AppException, NotFoundError
from src.staff.models import (
    Department,
    EmploymentRecord,
    Organisation,
    live_employment_clause,
)
from src.utils.timezones import local_today

DEPARTMENT_NOT_FOUND = "Department not found"


async def active_assignments(
    session: AsyncSession, user_id: uuid.UUID
) -> list[UserRoleAssignment]:
    """The person's role assignments in effect now (``auth.policy``)."""
    from src.auth.policy import _active_assignments

    return await _active_assignments(session=session, user_id=user_id)


async def department_for(session: AsyncSession, department_id: str) -> Department:
    """The department, or 404 ``Department not found``."""
    department = await session.get(Department, department_id)
    if not department:
        raise NotFoundError(DEPARTMENT_NOT_FOUND)
    return department


async def require_organisation_permission(
    session: AsyncSession,
    actor: User,
    organisation_id: str,
    key: str,
    department_id: str | None = None,
) -> None:
    """403 unless an assignment in ``organisation_id`` grants ``key``.

    An organisation-wide assignment always counts; a department assignment
    counts only for ``department_id``. Superusers pass.
    """
    from src.auth.policy import AccessScope, can

    if organisation_id is None:
        # A caller that lost its organisation: refuse (fail closed) rather than let
        # ``can`` raise a ValueError for a department id with no organisation (#3318).
        raise AppException("Insufficient scope for this organisation", 403)
    if await can(
        session,
        actor,
        key,
        organisation=organisation_id,
        scope=AccessScope(department_id=department_id),
    ):
        return
    raise AppException("Insufficient scope for this organisation", 403)


async def member_organisation_ids(session: AsyncSession, actor: User) -> set[str]:
    """Organisations the person has a role assignment or employment record in.

    Superusers get every organisation.
    """
    if actor.is_superuser:
        return set((await session.scalars(select(Organisation.id))).all())
    ids = {a.organisation_id for a in await active_assignments(session, actor.id)}
    employment = await session.scalar(
        select(EmploymentRecord.organisation_id).where(
            EmploymentRecord.user_id == actor.id
        )
    )
    if employment:
        ids.add(employment)
    return ids


async def resolve_organisation(
    session: AsyncSession, actor: User, organisation_id: str | None = None
) -> str:
    """The organisation a request acts in.

    A given id must be one of the person's organisations (else 403); with none
    given, the person must belong to exactly one (else 400).
    """
    choices = await member_organisation_ids(session, actor)
    if organisation_id is not None:
        if organisation_id not in choices:
            raise AppException("Organisation access denied", 403)
        return organisation_id
    if len(choices) != 1:
        raise AppException("Select an organisation; context is not unique", 400)
    return next(iter(choices))


# Keys for which a SELF grant widens to the holder's own department: the view keys
# that let staff see their department's roster, calendar and workflow items, and the
# keys that let staff file into their own department (calendar entry, status report).
# Every other key at SELF means the holder's own records only (as in training).
# It widens only while the person's employment is live: ACTIVE and not past its last day.
SELF_WIDENS_TO_DEPARTMENT_KEYS = frozenset(
    {
        "roster.view",
        "calendar.view",
        "calendar.event.create",
        "workflow.instance.view",
        "status.report.create",
    }
)


async def holds_organisation_wide(
    session: AsyncSession, actor: User, organisation_id: str, key: str
) -> bool:
    """True when ``actor`` holds ``key`` through an ``ALL`` scope assignment there."""
    if actor.is_superuser:
        return True
    roles = {
        r.id
        for r in actor.roles
        if any(p.key.lower() == key.lower() for p in r.permissions)
    }
    return any(
        a.organisation_id == organisation_id
        and a.role_id in roles
        and a.scope == RoleAssignmentScope.ALL
        for a in await active_assignments(session, actor.id)
    )


async def permitted_departments(
    session: AsyncSession, actor: User, organisation_id: str, key: str
) -> set[str]:
    departments = set(
        (
            await session.execute(
                select(Department.id).where(
                    Department.organisation_id == organisation_id
                )
            )
        )
        .scalars()
        .all()
    )
    if actor.is_superuser:
        return departments
    roles = {
        r.id
        for r in actor.roles
        if any(p.key.lower() == key.lower() for p in r.permissions)
    }
    # The staff role outlives employment for the person's own records (#2361); the
    # department is theirs only while they work there. Asked of the database, not of a
    # record this session loaded earlier.
    own_department_id = await session.scalar(
        select(EmploymentRecord.department_id).where(
            EmploymentRecord.user_id == actor.id,
            EmploymentRecord.organisation_id == organisation_id,
            live_employment_clause(local_today()),
        )
    )
    permitted: set[str] = set()
    for assignment in await active_assignments(session, actor.id):
        if (
            assignment.organisation_id != organisation_id
            or assignment.role_id not in roles
        ):
            continue
        if assignment.scope == RoleAssignmentScope.ALL:
            return departments
        if (
            assignment.scope == RoleAssignmentScope.DEPARTMENT
            and assignment.department_id
        ):
            permitted.add(assignment.department_id)
        elif (
            assignment.scope == RoleAssignmentScope.SELF
            and own_department_id
            and key.lower() in SELF_WIDENS_TO_DEPARTMENT_KEYS
        ):
            permitted.add(own_department_id)
    return permitted & departments
