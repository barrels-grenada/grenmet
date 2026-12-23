"""How one building's areas stand on one shift, for its supervisor.

A plan is the roster: an area is expected on a shift when somebody is scheduled on
a zone that holds it. A visit counts for the shift it was recorded against, so a
night shift keeps its date past midnight and a late send its own shift.
"""

from collections import Counter, defaultdict
from datetime import date, datetime
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import service as auth_service
from src.auth.models import User
from src.exceptions import NotFoundError
from src.janitorial import access
from src.janitorial.models import (
    Area,
    Building,
    ChangeEvent,
    Problem,
    ShiftAssignment,
    ShiftPattern,
    Staff,
    Visit,
    Zone,
    ZoneArea,
)
from src.janitorial.work import service as work_service

from . import schemas


def _status(
    visits: list[Visit], planned: bool, start: datetime, end: datetime, now: datetime
) -> schemas.AreaStatus:
    closed = now > end + work_service.GRACE_AFTER
    if any(visit.completed_at is not None for visit in visits):
        return "done"
    if visits:
        return "unfinished" if closed else "under_way"
    if not planned:
        return "not_planned"
    if closed:
        return "missed"
    return "late" if now >= start + (end - start) / 2 else "due"


async def shift_overview(
    session: AsyncSession,
    main: AsyncSession,
    user: User,
    building_id: int,
    work_date: date,
    shift_pattern_id: int,
) -> schemas.JanitorialShiftOverview:
    access.require_view(user)
    scope = await access.building_scope(session, user)
    building = await session.get(Building, building_id)
    # Out of scope looks like missing, as for problems.
    if building is None or (scope is not None and building.id not in scope):
        raise NotFoundError("Building not found")
    pattern = await session.get(ShiftPattern, shift_pattern_id)
    if pattern is None or pattern.site_id != building.site_id:
        raise NotFoundError("Shift not found")
    areas = list(
        await session.scalars(
            select(Area)
            .where(Area.building_id == building.id, Area.active.is_(True))
            .order_by(Area.sort_order, Area.id)
        )
    )
    area_ids = [area.id for area in areas]
    this_shift = [
        ShiftAssignment.work_date == work_date,
        ShiftAssignment.shift_pattern_id == pattern.id,
    ]

    assigned: defaultdict[int, set[UUID]] = defaultdict(set)
    for area_id, staff_id in await session.execute(
        select(ZoneArea.area_id, ShiftAssignment.staff_id)
        .join(Zone, Zone.id == ZoneArea.zone_id)
        .join(ShiftAssignment, ShiftAssignment.zone_id == Zone.id)
        .where(
            *this_shift,
            ShiftAssignment.status == "scheduled",
            Zone.active.is_(True),
            ZoneArea.area_id.in_(area_ids),
        )
    ):
        assigned[area_id].add(staff_id)

    visits: defaultdict[int, list[Visit]] = defaultdict(list)
    for visit in await session.scalars(
        select(Visit)
        .join(ShiftAssignment, ShiftAssignment.id == Visit.shift_assignment_id)
        .where(*this_shift, Visit.area_id.in_(area_ids))
        .order_by(Visit.started_at)
    ):
        visits[visit.area_id].append(visit)
    visit_ids = [str(visit.id) for rows in visits.values() for visit in rows]
    sent_later = set(
        await session.scalars(
            select(ChangeEvent.entity_id).where(
                ChangeEvent.entity == "visit",
                ChangeEvent.entity_id.in_(visit_ids),
                ChangeEvent.changes.has_key("scannedAt"),
            )
        )
    )

    problems: dict[int, int] = dict(
        (
            await session.execute(
                select(Problem.area_id, func.count())
                .where(Problem.status == "open", Problem.area_id.in_(area_ids))
                .group_by(Problem.area_id)
            )
        )
        .tuples()
        .all()
    )

    staff_ids = {staff_id for ids in assigned.values() for staff_id in ids} | {
        visit.staff_id for rows in visits.values() for visit in rows
    }
    people = await _people(session, main, staff_ids)

    start, end = work_service.shift_times(work_date, pattern)
    now = work_service.now()
    rows = []
    for area in areas:
        made = visits.get(area.id, [])
        rows.append(
            schemas.JanitorialOverviewArea(
                areaId=area.id,
                areaCode=area.code,
                areaName=area.name,
                status=_status(made, bool(assigned.get(area.id)), start, end, now),
                assigned=[
                    people[i] for i in sorted(assigned.get(area.id, ()), key=str)
                ],
                visitedBy=[
                    people[i] for i in dict.fromkeys(visit.staff_id for visit in made)
                ],
                lastStartedAt=made[-1].started_at if made else None,
                lastCompletedAt=max(
                    (v.completed_at for v in made if v.completed_at), default=None
                ),
                sentLater=any(str(visit.id) in sent_later for visit in made),
                openProblems=problems.get(area.id, 0),
            )
        )
    count = Counter(row.status for row in rows)
    return schemas.JanitorialShiftOverview(
        buildingId=building.id,
        workDate=work_date,
        shiftPatternId=pattern.id,
        shiftName=pattern.name,
        startsAt=start,
        endsAt=end,
        counts=schemas.JanitorialOverviewCounts(
            done=count["done"],
            underWay=count["under_way"],
            unfinished=count["unfinished"],
            due=count["due"],
            late=count["late"],
            missed=count["missed"],
            notPlanned=count["not_planned"],
            openProblems=sum(row.openProblems for row in rows),
        ),
        areas=rows,
    )


async def _people(
    session: AsyncSession, main: AsyncSession, staff_ids: set[UUID]
) -> dict[UUID, schemas.JanitorialOverviewPerson]:
    accounts: dict[UUID, UUID] = dict(
        (
            await session.execute(
                select(Staff.id, Staff.user_id).where(Staff.id.in_(staff_ids))
            )
        )
        .tuples()
        .all()
    )
    users = await auth_service.get_users_by_ids(
        session=main, user_ids=list(accounts.values())
    )
    found = {}
    for staff_id, user_id in accounts.items():
        user = users.get(user_id)
        name = (
            " ".join(part for part in (user.first_name, user.last_name) if part)
            if user
            else None
        )
        found[staff_id] = schemas.JanitorialOverviewPerson(staffId=staff_id, name=name)
    return found
