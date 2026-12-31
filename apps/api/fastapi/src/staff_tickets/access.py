"""Who the caller is to the tickets: their organisation, and the teams they are in.

The organisation comes from the employment record, as in the stores. A team is everybody
who holds its key for the whole organisation: a role gives it, never a department.
"""

import uuid
from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import Permission, Role, RolePermissionLink, User
from src.auth.organisation_scope import holds_organisation_wide
from src.auth.policy import has_permission
from src.notifications import service as notification_service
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


async def context_for(session: AsyncSession, user: User) -> Context:
    employment = await employment_for(session, user.id)
    if employment is None or not employment.is_live(local_today()):
        raise NotStaffError
    organisation_id = employment.organisation_id
    teams = {
        kind
        for kind, team in TEAMS.items()
        if has_permission(current_user=user, permission_key=team.key)
        and await holds_organisation_wide(session, user, organisation_id, team.key)
    }
    return Context(user, organisation_id, frozenset(teams))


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


async def team_of(
    session: AsyncSession, organisation_id: str, kind: TicketKind
) -> set[uuid.UUID]:
    """Everybody in the team of ``kind``. Empty when nobody was given its role yet."""
    names = await session.scalars(
        select(Role.name)
        .join(RolePermissionLink, RolePermissionLink.role_id == Role.id)
        .join(Permission, Permission.id == RolePermissionLink.permission_id)
        .where(Permission.key == TEAMS[kind].key)
    )
    return await notification_service.users_with_roles(
        session, set(names.all()), organisation_id=organisation_id
    )
