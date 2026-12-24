"""How one building's areas stand on one shift, for its supervisor.

A plan is the roster: an area is expected on a shift when somebody is scheduled on
a zone that holds it, and is due again as often as its most frequent task says. A
visit counts for the shift it was recorded against, so a night shift keeps its
date past midnight and a late send its own shift. Where nothing has been heard
from the rostered cleaners (no clock-in, scan or report: perhaps no signal), the
answer is ``unknown``, never late or missed.
"""

from collections import Counter, defaultdict
from datetime import date, datetime
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import service as auth_service
from src.auth.models import User
from src.exceptions import NotFoundError
from src.janitorial import access, rhythm
from src.janitorial.models import (
    Area,
    Building,
    ChangeEvent,
    Problem,
    ProofPhoto,
    ShiftAssignment,
    ShiftClockIn,
    ShiftPattern,
    Staff,
    Visit,
    Zone,
    ZoneArea,
)
from src.janitorial.work import service as work_service

from . import schemas


def _status(
    visits: list[Visit],
    planned: bool,
    heard: bool,
    due: datetime | None,
    end: datetime,
    now: datetime,
) -> schemas.AreaStatus:
    closed = now > end + work_service.GRACE_AFTER
    done = any(visit.completed_at is not None for visit in visits)
    open_visit = any(visit.completed_at is None for visit in visits)
    # First, so that an earlier finished round never hides one left open.
    if open_visit:
        return "unfinished" if closed else "under_way"
    if closed and done:
        return "done"
    if not planned:
        return "done" if done else "not_planned"
    if closed:
        return "missed" if heard else "unknown"
    if due is not None and now > due:
        return "late" if heard else "unknown"
    return "done" if done else "due"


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
    # When a late send says it was scanned.
    sent_later = {
        entity_id: datetime.fromisoformat(changes["scannedAt"][1])
        for entity_id, changes in await session.execute(
            select(ChangeEvent.entity_id, ChangeEvent.changes).where(
                ChangeEvent.entity == "visit",
                ChangeEvent.entity_id.in_(visit_ids),
                ChangeEvent.changes.has_key("scannedAt"),
            )
        )
    }

    visit_photos = await session.execute(
        select(ProofPhoto.visit_id, func.count())
        .where(
            ProofPhoto.visit_id.in_([v.id for made in visits.values() for v in made])
        )
        .group_by(ProofPhoto.visit_id)
    )
    photos = dict(visit_photos.tuples().all())

    # Everything heard from anyone on this shift, and where each last scanned.
    heard: set[UUID] = set()
    last_scan: dict[UUID, tuple[str, datetime]] = {}
    scans = await session.execute(
        select(
            Visit.staff_id,
            Area.name,
            Area.building_id,
            Visit.started_at,
            ChangeEvent.changes,
        )
        .join(ShiftAssignment, ShiftAssignment.id == Visit.shift_assignment_id)
        .join(Area, Area.id == Visit.area_id)
        .outerjoin(ChangeEvent, rhythm.sent_late_event())
        .where(*this_shift)
        .order_by(Visit.started_at)
    )
    for staff_id, name, building_of, started_at, changes in scans:
        heard.add(staff_id)
        if scope is not None and building_of not in scope:
            continue
        scanned = rhythm.scan_made(started_at, changes)
        if staff_id not in last_scan or scanned >= last_scan[staff_id][1]:
            last_scan[staff_id] = (name, scanned)
    for model in (ShiftClockIn, Problem):
        column = (
            ShiftClockIn.staff_id
            if model is ShiftClockIn
            else Problem.reported_by_staff_id
        )
        heard.update(
            staff_id
            for staff_id in await session.scalars(
                select(column)
                .join(
                    ShiftAssignment,
                    ShiftAssignment.id == model.shift_assignment_id,
                )
                .where(*this_shift)
            )
            if staff_id is not None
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
    people = await _people(session, main, staff_ids, last_scan)
    rhythms = await rhythm.rhythms(session, area_ids)

    start, end = work_service.shift_times(work_date, pattern)
    now = work_service.now()
    rows = []
    for area in areas:
        made = visits.get(area.id, [])
        rostered = assigned.get(area.id, set())
        rounds = [
            sent_later.get(str(v.id), v.started_at)
            for v in made
            if v.completed_at is not None
        ]
        due = rhythm.due_at(max(rounds, default=None), rhythms.get(area.id), start, end)
        status = _status(made, bool(rostered), bool(rostered & heard), due, end, now)
        rows.append(
            schemas.JanitorialOverviewArea(
                areaId=area.id,
                areaCode=area.code,
                areaName=area.name,
                status=status,
                rhythmMinutes=rhythms.get(area.id),
                dueAt=due,
                minutesLate=int((now - due).total_seconds() // 60)
                if status == "late" and due is not None
                else None,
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
                visits=[
                    schemas.JanitorialOverviewVisit(
                        visitId=v.id,
                        staffId=v.staff_id,
                        name=people[v.staff_id].name,
                        startedAt=v.started_at,
                        completedAt=v.completed_at,
                        scannedAt=sent_later.get(str(v.id)),
                        photos=photos.get(v.id, 0),
                    )
                    for v in made
                ],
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
        cleanersRostered=len(set().union(*assigned.values())),
        counts=schemas.JanitorialOverviewCounts(
            done=count["done"],
            underWay=count["under_way"],
            unfinished=count["unfinished"],
            due=count["due"],
            late=count["late"],
            missed=count["missed"],
            notPlanned=count["not_planned"],
            unknown=count["unknown"],
            openProblems=sum(row.openProblems for row in rows),
        ),
        areas=rows,
    )


async def _people(
    session: AsyncSession,
    main: AsyncSession,
    staff_ids: set[UUID],
    last_scan: dict[UUID, tuple[str, datetime]],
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
        area_name, scanned_at = last_scan.get(staff_id, (None, None))
        found[staff_id] = schemas.JanitorialOverviewPerson(
            staffId=staff_id,
            name=name,
            lastScanArea=area_name,
            lastScanAt=scanned_at,
        )
    return found
