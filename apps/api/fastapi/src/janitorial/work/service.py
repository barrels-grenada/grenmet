"""Cleaner-facing work: my shifts and QR area visits.

Everything here is scoped to the signed-in user's own active staff record,
read from the session, never from the URL or the body. A visit may only start
at an area in a zone the cleaner is scheduled on while the shift is on (15 minutes
grace before, 30 after, Grenada time; overnight shifts run past midnight), so a label from another contractor's zone or
another site is refused. Times are written by the database clock.
"""

import logging
from datetime import date, datetime, time, timedelta
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.auth.policy import require_permission
from src.exceptions import AppValidationError, AuthorizationError, NotFoundError
from src.janitorial import access, history, rhythm
from src.janitorial.exceptions import JanitorialConflict
from src.janitorial.models import (
    Area,
    Building,
    Contractor,
    ShiftAssignment,
    ShiftClockIn,
    ShiftPattern,
    Staff,
    Visit,
    Zone,
    ZoneArea,
)
from src.utils.timezones import GRENADA

from . import qr, schemas

logger = logging.getLogger(__name__)

SITE_ZONE = GRENADA
MAX_RANGE_DAYS = 31
GRACE_BEFORE = timedelta(minutes=15)
GRACE_AFTER = timedelta(minutes=30)
NOT_STAFF = "You are not on the active cleaning staff list"
NOT_ON_SHIFT = "This area is not on one of your shifts"
NOT_ON_SHIFT_NOW = "This shift is not on now"
BAD_CODE = "This QR code is not valid"
SCAN_TOO_OLD = "This scan is too old to send"
LATE_SEND_AFTER = timedelta(minutes=5)
# The Janitor app gives up on a waiting scan after 12 hours.
LATE_SEND_LIMIT = timedelta(hours=12)


def _now() -> datetime:
    return datetime.now(SITE_ZONE)


def _today() -> date:
    return _now().date()


def shift_times(work_date: date, pattern: ShiftPattern) -> tuple[datetime, datetime]:
    """Grenada start and end of the shift that begins on ``work_date``.

    A shift that ends at or before its start crosses midnight and ends the next day.
    """
    start = datetime.combine(work_date, pattern.starts_at, tzinfo=SITE_ZONE)
    end = datetime.combine(work_date, pattern.ends_at, tzinfo=SITE_ZONE)
    if pattern.ends_at <= pattern.starts_at:
        end += timedelta(days=1)
    return start, end


def now() -> datetime:
    return _now()


def _shift_is_on(
    assignment: ShiftAssignment, pattern: ShiftPattern, now: datetime
) -> bool:
    """From the start less a grace to the end plus a grace."""
    start, end = shift_times(assignment.work_date, pattern)
    return start - GRACE_BEFORE <= now <= end + GRACE_AFTER


def _nearness(
    assignment: ShiftAssignment, pattern: ShiftPattern, at: datetime
) -> tuple[bool, timedelta, float, UUID]:
    """Which of two shifts that are on a scan belongs to: the smallest wins.

    The shift whose own hours hold the scan, else the nearest one, else the one
    that starts later. The phone chooses the same way (``day.ts``).
    """
    start, end = shift_times(assignment.work_date, pattern)
    away = max(start - at, at - end, timedelta(0))
    return not start <= at < end, away, -start.timestamp(), assignment.id


def scan_time(scanned_at: datetime | None) -> datetime:
    """When the label was scanned, for choosing the shift.

    A phone sends a time only with work that waited for signal. A time ahead of the
    server's is not believed: the server's counts.
    """
    current = _now()
    if scanned_at is None or scanned_at >= current:
        return current
    if current - scanned_at > LATE_SEND_LIMIT:
        raise AppValidationError(SCAN_TOO_OLD)
    return scanned_at.astimezone(SITE_ZONE)


def sent_late(scanned: datetime) -> dict[str, list[str | None]]:
    """The change-event entry of a scan that waited long enough to show as late."""
    if _now() - scanned <= LATE_SEND_AFTER:
        return {}
    return {"scannedAt": [None, scanned.isoformat()]}


def _clock(value: time) -> str:
    return value.strftime("%H:%M")


async def cleaner(session: AsyncSession, user: User) -> Staff:
    """The caller's own active staff record; nothing else identifies a cleaner."""
    require_permission(current_user=user, permission_key="janitorial.work")
    staff = await session.scalar(
        select(Staff)
        .join(Contractor, Contractor.id == Staff.contractor_id)
        .where(
            Staff.user_id == user.id,
            Staff.active.is_(True),
            Contractor.active.is_(True),
        )
    )
    if staff is None:
        raise AuthorizationError(NOT_STAFF)
    return staff


async def my_shifts(
    session: AsyncSession, user: User, start: date | None, end: date | None
) -> list[schemas.CleanerShift]:
    staff = await cleaner(session, user)
    start = start or _today()
    end = end or start + timedelta(days=6)
    if end < start or (end - start) > timedelta(days=MAX_RANGE_DAYS):
        raise AppValidationError(
            f"Choose a date range of at most {MAX_RANGE_DAYS} days"
        )
    rows = (
        await session.execute(
            select(ShiftAssignment, ShiftPattern, Zone)
            .join(ShiftPattern, ShiftPattern.id == ShiftAssignment.shift_pattern_id)
            .join(Zone, Zone.id == ShiftAssignment.zone_id)
            .where(
                ShiftAssignment.staff_id == staff.id,
                ShiftAssignment.status == "scheduled",
                ShiftAssignment.work_date.between(start, end),
            )
            .order_by(ShiftAssignment.work_date, ShiftPattern.starts_at)
        )
    ).all()
    areas: dict[int, list[Area]] = {}
    zone_ids = {zone.id for _, _, zone in rows}
    if zone_ids:
        for zone_id, area in await session.execute(
            select(ZoneArea.zone_id, Area)
            .join(Area, Area.id == ZoneArea.area_id)
            .where(ZoneArea.zone_id.in_(zone_ids), Area.active.is_(True))
            .order_by(Area.sort_order, Area.id)
        ):
            areas.setdefault(zone_id, []).append(area)
    area_ids = {area.id for listed in areas.values() for area in listed}
    every = await rhythm.rhythms(session, list(area_ids))
    rounds = await rhythm.last_rounds(
        session,
        {(a.work_date, pattern.id) for a, pattern, _ in rows},
        set(every),
    )

    def shown(
        assignment: ShiftAssignment, pattern: ShiftPattern, area: Area
    ) -> schemas.CleanerArea:
        minutes = every.get(area.id)
        begins, ends = shift_times(assignment.work_date, pattern)
        last = rounds.get((assignment.work_date, pattern.id, area.id))
        return schemas.CleanerArea(
            id=area.id,
            code=area.code,
            name=area.name,
            buildingId=area.building_id,
            dueAt=None
            if minutes is None
            else rhythm.due_at(last, minutes, begins, ends),
        )

    return [
        schemas.CleanerShift(
            id=assignment.id,
            workDate=assignment.work_date,
            shiftName=pattern.name,
            startsAt=_clock(pattern.starts_at),
            endsAt=_clock(pattern.ends_at),
            zoneId=zone.id,
            zoneName=zone.name,
            note=assignment.note,
            areas=[shown(assignment, pattern, area) for area in areas.get(zone.id, [])],
        )
        for assignment, pattern, zone in rows
    ]


def _visit(visit: Visit, area: Area) -> schemas.CleanerVisit:
    return schemas.CleanerVisit(
        id=visit.id,
        areaId=area.id,
        areaCode=area.code,
        areaName=area.name,
        shiftAssignmentId=visit.shift_assignment_id,
        startedAt=visit.started_at,
        completedAt=visit.completed_at,
    )


async def assignment_for(
    session: AsyncSession,
    user: User,
    staff: Staff,
    area_id: int,
    scanned: datetime,
) -> ShiftAssignment:
    """The caller's shift that covers this area at ``scanned``, else 403.

    Shared by visits and problem reports: an area off the cleaner's shift window
    (another zone, another site, outside the grace) is refused. A scan of the last
    few minutes may also use the shift that is on now: the phone's clock can be a
    little slow, and the cleaner could simply scan again.
    """
    found = await _assignment_at(session, staff, area_id, scanned)
    current = _now()
    if found is None and current - scanned <= LATE_SEND_AFTER:
        found = await _assignment_at(session, staff, area_id, current)
    if found is None:
        logger.warning(
            "Refused work outside the cleaner's shifts",
            extra={"user_id": str(user.id)},
        )
        raise AuthorizationError(NOT_ON_SHIFT)
    return found


async def _assignment_at(
    session: AsyncSession, staff: Staff, area_id: int, at: datetime
) -> ShiftAssignment | None:
    # A shift belongs to the date it starts on: last night's may still be on, and
    # one that starts at midnight opens the evening before.
    days = [at.date() + timedelta(days=days) for days in (-1, 0, 1)]
    candidates = (
        await session.execute(
            select(ShiftAssignment, ShiftPattern)
            .join(ShiftPattern, ShiftPattern.id == ShiftAssignment.shift_pattern_id)
            .join(Zone, Zone.id == ShiftAssignment.zone_id)
            .join(ZoneArea, ZoneArea.zone_id == Zone.id)
            .where(
                ShiftAssignment.staff_id == staff.id,
                ShiftAssignment.status == "scheduled",
                ShiftAssignment.work_date.in_(days),
                Zone.active.is_(True),
                ZoneArea.area_id == area_id,
            )
            .order_by(ShiftAssignment.id)
            # A supervisor cannot move the shift while work is being filed on it.
            .with_for_update(read=True, key_share=True, of=ShiftAssignment)
        )
    ).all()
    on: list[tuple[ShiftAssignment, ShiftPattern]] = [
        (a, pattern) for a, pattern in candidates if _shift_is_on(a, pattern, at)
    ]
    if not on:
        return None
    return min(on, key=lambda pair: _nearness(pair[0], pair[1], at))[0]


def _clock_in(row: ShiftClockIn, duplicate: bool) -> schemas.CleanerClockIn:
    return schemas.CleanerClockIn(
        id=row.id,
        shiftAssignmentId=row.shift_assignment_id,
        clockedInAt=row.clocked_in_at,
        duplicate=duplicate,
    )


async def clock_in(
    session: AsyncSession,
    user: User,
    assignment_id: UUID,
    payload: schemas.ClockInRequest,
) -> schemas.CleanerClockIn:
    """Clock the caller in on their own scheduled shift while it is on.

    Idempotent: one record per assignment, and a key already used by this cleaner
    returns its record. Another cleaner's or unknown assignment is a 404. The
    time is the database clock.
    """
    staff = await cleaner(session, user)
    key = payload.idempotencyKey
    if key is not None:
        keyed = await session.scalar(
            select(ShiftClockIn).where(
                ShiftClockIn.staff_id == staff.id, ShiftClockIn.idempotency_key == key
            )
        )
        if keyed is not None:
            if keyed.shift_assignment_id != assignment_id:
                raise JanitorialConflict("This key was used for another shift")
            return _clock_in(keyed, True)
    found = (
        await session.execute(
            select(ShiftAssignment, ShiftPattern, Zone.active)
            .join(ShiftPattern, ShiftPattern.id == ShiftAssignment.shift_pattern_id)
            .join(Zone, Zone.id == ShiftAssignment.zone_id)
            .where(
                ShiftAssignment.id == assignment_id,
                ShiftAssignment.staff_id == staff.id,
                ShiftAssignment.status == "scheduled",
            )
            .with_for_update(of=ShiftAssignment)
        )
    ).first()
    if found is None:
        raise NotFoundError("Shift not found")
    assignment, pattern, zone_active = found
    existing = await session.scalar(
        select(ShiftClockIn).where(ShiftClockIn.shift_assignment_id == assignment.id)
    )
    if existing is not None:
        return _clock_in(existing, True)
    # As for visits, a deactivated zone is no longer worked: refuse a new clock-in.
    if not zone_active or not _shift_is_on(assignment, pattern, _now()):
        logger.warning(
            "Refused a clock-in outside the shift window",
            extra={"user_id": str(user.id)},
        )
        raise AuthorizationError(NOT_ON_SHIFT_NOW)
    row = ShiftClockIn(
        shift_assignment_id=assignment.id,
        staff_id=staff.id,
        idempotency_key=key,
        device_time=payload.deviceTime,
    )
    session.add(row)
    await history.flush(session, "You are already clocked in on this shift")
    await session.refresh(row)
    history.record(
        session,
        entity="shift_clock_in",
        entity_id=row.id,
        revision=1,
        action="clocked_in",
        actor_id=user.id,
        changes={"shiftAssignmentId": [None, str(assignment.id)]},
    )
    await history.commit(session, "You are already clocked in on this shift")
    return _clock_in(row, False)


async def _replay_visit(
    session: AsyncSession, staff_id: UUID, area_id: int, key: str
) -> schemas.CleanerVisit | None:
    """The cleaner's earlier visit under this key, or None; another area is a 409.

    A replay answers even after the shift window has closed."""
    earlier = await session.scalar(
        select(Visit).where(Visit.staff_id == staff_id, Visit.idempotency_key == key)
    )
    if earlier is None:
        return None
    if earlier.area_id != area_id:
        raise JanitorialConflict("This key was used for another visit")
    area = await session.get(Area, area_id)
    return None if area is None else _visit(earlier, area)


async def start_visit(
    session: AsyncSession, user: User, payload: schemas.VisitStart
) -> schemas.CleanerVisit:
    staff = await cleaner(session, user)
    code = qr.verify_area(payload.qrToken)
    if code is None:
        logger.warning("Refused an unsigned or altered area QR code")
        raise AppValidationError(BAD_CODE)
    area = await session.scalar(
        select(Area)
        .join(Building, Building.id == Area.building_id)
        .where(Area.code == code, Area.active.is_(True), Building.active.is_(True))
    )
    if area is None:
        raise AppValidationError(BAD_CODE)
    staff_id = staff.id
    area_id = area.id
    key = payload.idempotencyKey
    if key is not None:
        replay = await _replay_visit(session, staff_id, area_id, key)
        if replay is not None:
            return replay
    scanned = scan_time(payload.scannedAt)
    assignment = await assignment_for(session, user, staff, area.id, scanned)
    open_visit = await session.scalar(
        select(Visit.id).where(
            Visit.staff_id == staff.id,
            Visit.area_id == area.id,
            Visit.completed_at.is_(None),
        )
    )
    if open_visit is not None:
        # The open visit may be this very key's, filed by a request that raced
        # the first look: answer with it.
        if key is not None:
            replay = await _replay_visit(session, staff_id, area_id, key)
            if replay is not None:
                return replay
        raise JanitorialConflict("You already have an open visit at this area")
    visit = Visit(
        area_id=area.id,
        staff_id=staff.id,
        shift_assignment_id=assignment.id,
        idempotency_key=key,
    )
    session.add(visit)
    try:
        await history.flush(session, "You already have an open visit at this area")
    except JanitorialConflict:
        # A retry of the same key that raced this request won the unique index.
        if key is not None:
            replay = await _replay_visit(session, staff_id, area_id, key)
            if replay is not None:
                return replay
        raise
    await session.refresh(visit)
    history.record(
        session,
        entity="visit",
        entity_id=visit.id,
        revision=1,
        action="started",
        actor_id=user.id,
        # The visit's own times stay the server's; a late send's is kept here.
        changes={"areaId": [None, area.id], **sent_late(scanned)},
    )
    await history.commit(session, "You already have an open visit at this area")
    return _visit(visit, area)


async def complete_visit(
    session: AsyncSession, user: User, visit_id: UUID
) -> schemas.CleanerVisit:
    staff = await cleaner(session, user)
    found = (
        await session.execute(
            select(Visit, Area)
            .join(Area, Area.id == Visit.area_id)
            .where(Visit.id == visit_id, Visit.staff_id == staff.id)
            .with_for_update(of=Visit)
        )
    ).first()
    if found is None:
        raise NotFoundError("Visit not found")
    visit, area = found
    if visit.completed_at is None:
        visit.completed_at = func.now()
        history.record(
            session,
            entity="visit",
            entity_id=visit.id,
            revision=2,
            action="completed",
            actor_id=user.id,
        )
        await history.commit(session, "This visit was already completed")
        await session.refresh(visit)
    return _visit(visit, area)


async def my_visits(session: AsyncSession, user: User) -> list[schemas.CleanerVisit]:
    """The cleaner's visits since local midnight yesterday plus every unfinished one.

    Grenada time defines the day. Yesterday's visits stay listed so an overnight
    shift shows its finished areas as Done after midnight, and an unfinished
    visit stays listed so the cleaner can still complete it; the partial unique
    index keeps that set small, so it is never row-limited. Newest first.
    """
    staff = await cleaner(session, user)
    midnight = datetime.combine(
        _today() - timedelta(days=1), datetime.min.time(), tzinfo=SITE_ZONE
    )
    unfinished = await session.execute(
        select(Visit, Area)
        .join(Area, Area.id == Visit.area_id)
        .where(Visit.staff_id == staff.id, Visit.completed_at.is_(None))
    )
    today = await session.execute(
        select(Visit, Area)
        .join(Area, Area.id == Visit.area_id)
        .where(Visit.staff_id == staff.id, Visit.started_at >= midnight)
        .order_by(Visit.started_at.desc())
        .limit(200)
    )
    merged = {visit.id: (visit, area) for visit, area in [*today, *unfinished]}
    ordered = sorted(merged.values(), key=lambda pair: pair[0].started_at, reverse=True)
    return [_visit(visit, area) for visit, area in ordered]


async def area_qr(session: AsyncSession, user: User, area_id: int) -> schemas.AreaQr:
    """Supervisor: the signed label value for an area in their scope."""
    access.require_shifts(user)
    area = await session.get(Area, area_id)
    if area is None:
        raise NotFoundError("Area not found")
    await access.require_areas(session, user, {area.id})
    token = qr.sign_area(area.code)
    return schemas.AreaQr(
        areaId=area.id, areaCode=area.code, token=token, path=f"/a/{token}"
    )
