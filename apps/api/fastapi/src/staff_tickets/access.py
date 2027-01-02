"""Who the caller is to the tickets: their organisation, and the teams they are in.

The organisation comes from the employment record, as in the stores. A team is everybody
who holds its key for the whole organisation: a role gives it, never a department.
"""

import uuid
from collections.abc import Collection
from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.access import load_effective_roles
from src.auth.models import Permission, Role, RolePermissionLink, User
from src.auth.organisation_scope import holds_organisation_wide
from src.auth.policy import has_permission
from src.notifications import service as notification_service
from src.staff.models import EmploymentRecord, live_employment_clause
from src.staff.service import employment_for
from src.utils.timezones import local_today

from .exceptions import NotStaffError, NotYourTicketError
from .kinds import TEAMS
from .models import Ticket, TicketKind


@dataclass(frozen=True)
class Context:
    user: User
    organisation_id: str
    teams: frozenset[TicketKind]


async def _teams_of(
    session: AsyncSession, user: User, organisation_id: str
) -> frozenset[TicketKind]:
    return frozenset(
        [
            kind
            for kind, team in TEAMS.items()
            if has_permission(current_user=user, permission_key=team.key)
            and await holds_organisation_wide(session, user, organisation_id, team.key)
        ]
    )


async def context_for(session: AsyncSession, user: User) -> Context:
    employment = await employment_for(session, user.id)
    if employment is None or not employment.is_live(local_today()):
        raise NotStaffError
    organisation_id = employment.organisation_id
    return Context(
        user, organisation_id, await _teams_of(session, user, organisation_id)
    )


async def require_unchanged(session: AsyncSession, ctx: Context) -> None:
    """Asked again under the lock of a ticket: the wait for it can be long enough for a
    job or a role to end. Read from the database, not from what this request holds."""
    if not await employed_among(session, ctx.organisation_id, {ctx.user.id}):
        raise NotStaffError
    await session.refresh(ctx.user, ["is_superuser"])
    # As at sign-in: a role given in an organisation is not in ``user.roles`` itself.
    await load_effective_roles(session, ctx.user)
    if await _teams_of(session, ctx.user, ctx.organisation_id) != ctx.teams:
        raise NotYourTicketError("Your role changed. Read the ticket again.")


def is_reporter(ctx: Context, ticket: Ticket) -> bool:
    return ticket.reporter_user_id == ctx.user.id


def handles(ctx: Context, ticket: Ticket) -> bool:
    return ticket.kind in ctx.teams


def may_open(ctx: Context, ticket: Ticket) -> bool:
    """People see their own tickets only; a team sees all of its kind."""
    return ticket.organisation_id == ctx.organisation_id and (
        is_reporter(ctx, ticket) or handles(ctx, ticket)
    )


def require_team(ctx: Context, kind: TicketKind) -> None:
    if kind not in ctx.teams:
        raise NotYourTicketError


async def employed_among(
    session: AsyncSession, organisation_id: str, people: Collection[uuid.UUID]
) -> set[uuid.UUID]:
    """Those of ``people`` who work there now: nobody else can open a ticket."""
    if not people:
        return set()
    rows = await session.scalars(
        select(EmploymentRecord.user_id).where(
            EmploymentRecord.user_id.in_(people),
            EmploymentRecord.organisation_id == organisation_id,
            live_employment_clause(local_today()),
        )
    )
    return set(rows.all())


async def team_of(
    session: AsyncSession, organisation_id: str, kind: TicketKind
) -> set[uuid.UUID]:
    """Everybody in the team of ``kind`` who can open its tickets. Empty when nobody was
    given its role yet."""
    names = await session.scalars(
        select(Role.name)
        .join(RolePermissionLink, RolePermissionLink.role_id == Role.id)
        .join(Permission, Permission.id == RolePermissionLink.permission_id)
        .where(Permission.key == TEAMS[kind].key)
    )
    holders = await notification_service.users_with_roles(
        session, set(names.all()), organisation_id=organisation_id
    )
    return await employed_among(session, organisation_id, holders)
