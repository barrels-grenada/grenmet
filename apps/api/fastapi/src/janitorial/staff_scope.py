"""Which cleaning staff somebody may see and roster.

Staff belong to a contractor, not to a building. Superusers, scope managers and staff
managers see everybody. Anyone else sees the people rostered in a building they hold a
grant for. Who plans shifts also sees the active staff of the contractors at their
sites, because a first shift needs somebody who is not rostered yet.
"""

from datetime import date

from sqlalchemy import ColumnElement, and_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.auth.policy import has_permission
from src.utils.timezones import local_today

from . import access
from .models import (
    Area,
    Building,
    Contractor,
    ContractorSite,
    ShiftAssignment,
    Staff,
    ZoneArea,
)


def sees_everybody(user: User) -> bool:
    return access.all_buildings(user) or has_permission(
        current_user=user, permission_key="janitorial.staff.manage"
    )


def _rostered_in(buildings: set[int]) -> ColumnElement[bool]:
    return Staff.id.in_(
        select(ShiftAssignment.staff_id)
        .join(ZoneArea, ZoneArea.zone_id == ShiftAssignment.zone_id)
        .join(Area, Area.id == ZoneArea.area_id)
        .where(Area.building_id.in_(buildings))
    )


def _available_at(buildings: set[int], today: date) -> ColumnElement[bool]:
    serving = select(ContractorSite.contractor_id).where(
        ContractorSite.site_id.in_(
            select(Building.site_id).where(Building.id.in_(buildings))
        ),
        or_(ContractorSite.ends_on.is_(None), ContractorSite.ends_on >= today),
    )
    # A contractor without any site was never set up; it must stay possible to roster.
    set_up = select(ContractorSite.contractor_id)
    return and_(
        Staff.active,
        Staff.contractor_id.in_(select(Contractor.id).where(Contractor.active)),
        or_(Staff.contractor_id.in_(serving), Staff.contractor_id.not_in(set_up)),
    )


async def visible(session: AsyncSession, user: User) -> ColumnElement[bool] | None:
    """The condition on ``Staff`` for this reader; ``None`` means everybody."""
    if sees_everybody(user):
        return None
    buildings = await access.building_scope(session, user) or set()
    if not buildings:
        return Staff.id.in_([])
    if has_permission(current_user=user, permission_key="janitorial.shifts.manage"):
        return or_(_rostered_in(buildings), _available_at(buildings, local_today()))
    return _rostered_in(buildings)


async def list_rosterable(
    session: AsyncSession, user: User
) -> ColumnElement[bool] | None:
    """Who this planner may give a new shift; ``None`` means everybody.

    Narrower than ``visible``: an old shift keeps a name on the board, no more.
    """
    if sees_everybody(user):
        return None
    if not has_permission(current_user=user, permission_key="janitorial.shifts.manage"):
        return Staff.id.in_([])
    buildings = await access.building_scope(session, user) or set()
    return _available_at(buildings, local_today())


async def may_roster(session: AsyncSession, user: User, member: Staff) -> bool:
    condition = await list_rosterable(session, user)
    if condition is None:
        return True
    return bool(
        await session.scalar(select(Staff.id).where(Staff.id == member.id, condition))
    )
