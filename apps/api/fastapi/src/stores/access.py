"""Who the caller is to the stores: organisation, department and scoped authority.

Tenancy is not invented here. The caller's organisation and department come from
their HR employment record; approval and management authority come from role
assignments through ``src.auth.organisation_scope.permitted_departments``.
"""

from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import RoleAssignmentScope, User
from src.auth.organisation_scope import (
    active_assignments,
    holds_organisation_wide,
    permitted_departments,
)
from src.auth.policy import has_permission
from src.staff.models import Department, EmploymentRecord, EmploymentStatus

from .exceptions import StoresPermissionError

VIEW = "stores.view"
REQUEST = "stores.request"
APPROVE = "stores.approve"
MANAGE = "stores.manage"

# Budget requests (one action each).
BUDGET_READ = "stores.budget_request.read"
#: Opens only what is asked of the named deputy, never a department's requests.
BUDGET_READ_AS_DEPUTY = "stores.budget_request.read_as_deputy"
BUDGET_WRITE = "stores.budget_request.write"
BUDGET_SUBMIT = "stores.budget_request.submit"
BUDGET_APPROVE_MANAGER = "stores.budget_request.approve_manager"
BUDGET_APPROVE_DIRECTOR = "stores.budget_request.approve_director"
BUDGET_APPROVE_GENERAL = "stores.budget_request.approve_general"
BUDGET_RECEIVE = "stores.budget_request.receive"
BUDGET_DEPUTY_MANAGE = "stores.budget_deputy.manage"


@dataclass(frozen=True)
class Context:
    user: User
    organisation_id: str
    department_id: str


async def context_for(
    session: AsyncSession, user: User, *, lock_employment: bool = False
) -> Context:
    query = select(EmploymentRecord).where(EmploymentRecord.user_id == user.id)
    if lock_employment:
        query = query.with_for_update(read=True).execution_options(
            populate_existing=True
        )
    employment = await session.scalar(query)
    if employment is None or employment.status != EmploymentStatus.ACTIVE:
        raise StoresPermissionError("Stores access needs an active employment record")
    return Context(user, employment.organisation_id, employment.department_id)


def require(ctx: Context, key: str) -> None:
    if not has_permission(current_user=ctx.user, permission_key=key):
        raise StoresPermissionError("Insufficient permission")


def require_budget_page(ctx: Context, organisation: str | None) -> None:
    if organisation is not None and organisation != ctx.organisation_id:
        raise StoresPermissionError(
            "You no longer work for the organisation on this page. "
            "Open the budget page for your current organisation."
        )


async def holds_in_organisation(
    session: AsyncSession, ctx: Context, key: str, *, at_own_desk: bool = False
) -> bool:
    """The caller holds ``key`` through a grant in effect now of the organisation they
    work for. A grant another organisation gave them counts for nothing here.

    ``at_own_desk`` leaves out grants for a department that is not their own: a
    request is always filed under the department of the person who asks."""
    if not has_permission(current_user=ctx.user, permission_key=key):
        return False
    if ctx.user.is_superuser:
        return True
    roles = {
        role.id
        for role in ctx.user.roles
        if any(p.key.lower() == key for p in role.permissions)
    }
    return any(
        grant.organisation_id == ctx.organisation_id
        and grant.role_id in roles
        and (
            not at_own_desk
            or grant.scope != RoleAssignmentScope.DEPARTMENT
            or grant.department_id == ctx.department_id
        )
        for grant in await active_assignments(session, ctx.user.id)
    )


async def require_at_own_desk(session: AsyncSession, ctx: Context, key: str) -> None:
    if not await holds_in_organisation(session, ctx, key, at_own_desk=True):
        raise StoresPermissionError("Insufficient permission")


async def may_open_budget_requests(session: AsyncSession, ctx: Context) -> bool:
    """Holds one of the two reading keys in the organisation they work for. What they
    may then see is another question (``budget.read_reach``)."""
    return any(
        [
            await holds_in_organisation(session, ctx, key)
            for key in (BUDGET_READ, BUDGET_READ_AS_DEPUTY)
        ]
    )


async def require_budget_reading(session: AsyncSession, ctx: Context) -> None:
    if not await may_open_budget_requests(session, ctx):
        raise StoresPermissionError("Insufficient permission")


async def scoped_departments(session: AsyncSession, ctx: Context, key: str) -> set[str]:
    """Departments of the caller's organisation where the caller holds ``key``."""
    if not has_permission(current_user=ctx.user, permission_key=key):
        return set()
    return await permitted_departments(session, ctx.user, ctx.organisation_id, key)


async def holds_wide(session: AsyncSession, ctx: Context, key: str) -> bool:
    """The caller holds ``key`` for the whole organisation (``ALL`` scope)."""
    return has_permission(
        current_user=ctx.user, permission_key=key
    ) and await holds_organisation_wide(session, ctx.user, ctx.organisation_id, key)


async def organisation_departments(session: AsyncSession, ctx: Context) -> set[str]:
    rows = await session.execute(
        select(Department.id).where(Department.organisation_id == ctx.organisation_id)
    )
    return set(rows.scalars().all())


async def has_organisation_wide_manage(session: AsyncSession, ctx: Context) -> bool:
    """Catalogue, locations and stock belong to the organisation: managing them
    needs a ``stores.manage`` grant at organisation-wide (ALL) scope."""
    return has_permission(
        current_user=ctx.user, permission_key=MANAGE
    ) and await holds_organisation_wide(session, ctx.user, ctx.organisation_id, MANAGE)


async def require_organisation_wide_manage(session: AsyncSession, ctx: Context) -> None:
    if not await has_organisation_wide_manage(session, ctx):
        raise StoresPermissionError(
            "Managing stores needs an organisation-wide stores.manage grant"
        )
