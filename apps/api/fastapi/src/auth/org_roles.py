"""Roles an organisation administrator may assign (#3424, B3).

The list is the delegation rule made visible: ordinary roles only, each within the
caller's own access in that organisation, from one source and with the employment
check a grant makes, so it never lists a role the caller would be refused granting.
"""

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from src.auth.delegation import DELEGATABLE_ROLES, ordinary_role, permission_keys
from src.auth.models import Role, RoleAssignmentScope, User
from src.auth.organisation_scope import require_organisation_permission
from src.auth.policy import _active_assignments

READ_KEY = "auth.roles.read"


async def _grantor_sources(
    session: AsyncSession, actor: User, organisation_id: str
) -> list[set[str]]:
    """One key set per source the actor could grant from in ``organisation_id``.

    The same checks ``assignments.delegation_authority`` makes for a grant: an
    organisation-wide assignment holding ``user.roles.assign``, not itself delegated, with
    the actor in live employment in that organisation. Sources are kept apart, so a
    role is listed only when one source covers all of its keys.
    """
    from src.staff.models import EmploymentRecord, live_employment_clause
    from src.utils.timezones import local_today

    issuer = await session.scalar(
        select(EmploymentRecord).where(
            EmploymentRecord.user_id == actor.id,
            live_employment_clause(local_today()),
        )
    )
    if issuer is None or issuer.organisation_id != organisation_id:
        return []
    roles = {r.id: r for r in actor.roles}
    sources: list[set[str]] = []
    for assignment in await _active_assignments(session=session, user_id=actor.id):
        role = roles.get(assignment.role_id)
        if (
            role is None
            or assignment.organisation_id != organisation_id
            or assignment.scope != RoleAssignmentScope.ALL
            or assignment.authority_assignment_id
        ):
            continue
        held = permission_keys(role)
        if "user.roles.assign" in held:
            sources.append(held)
    return sources


async def assignable_roles(
    session: AsyncSession, actor: User, organisation_id: str
) -> list[Role]:
    """Ordinary roles ``actor`` may assign in ``organisation_id`` (403 without the key)."""
    await require_organisation_permission(session, actor, organisation_id, READ_KEY)
    candidates = [
        role
        for role in (
            await session.scalars(
                select(Role)
                .where(Role.name.in_(DELEGATABLE_ROLES))
                .options(selectinload(Role.permissions))
                .order_by(Role.name)
            )
        ).all()
        if ordinary_role(role)
    ]
    if actor.is_superuser:
        return candidates
    sources = await _grantor_sources(session, actor, organisation_id)
    return [
        role
        for role in candidates
        if any(permission_keys(role) <= source for source in sources)
    ]
