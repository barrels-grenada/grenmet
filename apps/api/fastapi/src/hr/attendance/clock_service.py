"""Token-based clock-in that feeds the existing attendance journey.

A phone punch is not attendance until a supervisor approves it (ADR-0040): a scan
stores a pending ``ClockPunch`` and ``punch_service`` writes the attendance record
on approval, through ``save_attendance``. The site token only proves presence at
a department's clock point.
"""

import hashlib
import secrets
import uuid
from datetime import UTC, date, datetime, timedelta

from sqlalchemy import delete, exists, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import service as audit_service
from src.auth.models import User
from src.auth.policy import require_permission
from src.exceptions import AppException
from src.hr.models import EmploymentRecord
from src.hr.roster.models import (
    RosterAssignment,
    RosterPeriod,
    RosterPeriodStatus,
    ShiftCatalog,
    ShiftCategory,
)
from src.hr.roster.service import require_roster_manage_scope
from src.utils.datetime import utc_now
from src.utils.timezones import GRENADA

from .clock_schemas import (
    CLOCK_ELSEWHERE_RECENTLY,
    CLOCK_KEY_OTHER_POINT,
    CLOCK_NO_SHIFT,
    CLOCK_PUNCH_CONFLICT,
    ClockConflict,
)
from .models import (
    AttendanceRecord,
    ClockPunch,
    ClockPunchKey,
    ClockPunchKind,
    ClockPunchStatus,
    ClockSite,
)
from .service import scheduled_bounds

EARLY_WINDOW = timedelta(hours=2)
LATE_WINDOW = timedelta(hours=1)
DOUBLE_SCAN = timedelta(seconds=60)
#: How long an idempotency key is remembered. Older keys are cleared on the
#: user's next keyed punch, so the key table only guards recent replays.
IDEMPOTENCY_WINDOW = timedelta(hours=48)

ClockOutcome = tuple[str, ClockPunch, ClockSite, int, int, int, datetime | None]


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def new_token() -> str:
    return secrets.token_urlsafe(24)


def _aware(value: datetime) -> datetime:
    return value.replace(tzinfo=UTC)


SITES_KEY = "attendance.sites.manage"


async def _require_sites_manage(
    session: AsyncSession, current_user: User, department_id: str
) -> None:
    """Clock points need ``roster.manage`` and ``attendance.sites.manage``, both over
    the department (#3424)."""
    require_permission(current_user=current_user, permission_key="roster.manage")
    require_permission(current_user=current_user, permission_key=SITES_KEY)
    await require_roster_manage_scope(session, current_user, department_id)
    await require_roster_manage_scope(session, current_user, department_id, SITES_KEY)


async def _site_for_manage(
    session: AsyncSession, current_user: User, site_id: uuid.UUID
) -> ClockSite:
    site = await session.get(ClockSite, site_id)
    if site is None:
        raise AppException("Clock site not found", 404)
    await _require_sites_manage(session, current_user, site.department_id)
    return site


async def create_site(
    *,
    session: AsyncSession,
    current_user: User,
    department_id: str,
    name: str,
) -> tuple[ClockSite, str]:
    await _require_sites_manage(session, current_user, department_id)
    audit_service.set_actor(session, current_user.id)
    token = new_token()
    site = ClockSite(
        department_id=department_id,
        name=name.strip(),
        token_hash=hash_token(token),
        created_by_user_id=current_user.id,
    )
    session.add(site)
    await session.commit()
    await session.refresh(site)
    return site, token


async def list_sites(
    *, session: AsyncSession, current_user: User, department_id: str
) -> list[ClockSite]:
    await _require_sites_manage(session, current_user, department_id)
    result = await session.execute(
        select(ClockSite)
        .where(ClockSite.department_id == department_id)
        .order_by(ClockSite.name)
    )
    return list(result.scalars().all())


async def rotate_site(
    *, session: AsyncSession, current_user: User, site_id: uuid.UUID
) -> tuple[ClockSite, str]:
    require_permission(current_user=current_user, permission_key=SITES_KEY)
    site = await _site_for_manage(session, current_user, site_id)
    audit_service.set_actor(session, current_user.id)
    token = new_token()
    site.token_hash = hash_token(token)
    site.updated_at = utc_now()
    await session.commit()
    await session.refresh(site)
    return site, token


async def set_site_active(
    *, session: AsyncSession, current_user: User, site_id: uuid.UUID, active: bool
) -> ClockSite:
    require_permission(current_user=current_user, permission_key=SITES_KEY)
    site = await _site_for_manage(session, current_user, site_id)
    audit_service.set_actor(session, current_user.id)
    site.is_active = active
    site.updated_at = utc_now()
    await session.commit()
    await session.refresh(site)
    return site


async def _open_record(
    session: AsyncSession, user_id: uuid.UUID, now: datetime
) -> AttendanceRecord | None:
    result = await session.execute(
        select(AttendanceRecord)
        .where(
            AttendanceRecord.user_id == user_id,
            AttendanceRecord.departed_at.is_(None),
            AttendanceRecord.arrived_at >= now - timedelta(hours=24),
        )
        .order_by(AttendanceRecord.arrived_at.desc())
        .limit(1)
    )
    return result.scalars().first()


async def current_assignment(
    session: AsyncSession,
    user_id: uuid.UUID,
    now: datetime,
    department_id: str,
) -> tuple[RosterAssignment, ShiftCatalog] | None:
    """Rostered work shift to arrive at: the one starting closest to ``now`` among
    those whose window (two hours early to one hour after the end) contains it.

    Only shifts of the department whose clock point was scanned qualify, so the
    punch department, the roster department and the reviewers always agree (a
    transferred employee's old-department shift is never claimed at the new site)."""
    local: date = _aware(now).astimezone(GRENADA).date()
    rows = (
        await session.execute(
            select(RosterAssignment, ShiftCatalog)
            .join(RosterPeriod, RosterPeriod.id == RosterAssignment.roster_period_id)
            .join(ShiftCatalog, ShiftCatalog.code == RosterAssignment.shift_code)
            .outerjoin(
                AttendanceRecord,
                AttendanceRecord.roster_assignment_id == RosterAssignment.id,
            )
            .where(
                RosterAssignment.user_id == user_id,
                RosterAssignment.assignment_date >= local - timedelta(days=1),
                RosterAssignment.assignment_date <= local + timedelta(days=1),
                RosterPeriod.status == RosterPeriodStatus.PUBLISHED,
                RosterPeriod.department_id == department_id,
                ShiftCatalog.category == ShiftCategory.WORK,
                AttendanceRecord.id.is_(None),
                ~exists().where(
                    ClockPunch.roster_assignment_id == RosterAssignment.id,
                    ClockPunch.kind == ClockPunchKind.ARRIVE.value,
                    ClockPunch.status != ClockPunchStatus.REJECTED.value,
                ),
            )
        )
    ).all()
    best: tuple[timedelta, RosterAssignment, ShiftCatalog] | None = None
    for assignment, shift in rows:
        start, end = scheduled_bounds(assignment, shift)
        if start - EARLY_WINDOW <= now <= end + LATE_WINDOW:
            distance = abs(now - start)
            if best is None or distance < best[0]:
                best = (distance, assignment, shift)
    return None if best is None else (best[1], best[2])


#: Kept so that tests can patch the name clock() calls; new code uses current_assignment.
_current_assignment = current_assignment


def _minutes(delta: timedelta) -> int:
    return max(0, int(delta.total_seconds() // 60))


async def _latest_live_punch(
    session: AsyncSession, user_id: uuid.UUID, now: datetime
) -> ClockPunch | None:
    return (
        (
            await session.execute(
                select(ClockPunch)
                .where(
                    ClockPunch.user_id == user_id,
                    ClockPunch.status != ClockPunchStatus.REJECTED.value,
                    ClockPunch.punched_at >= now - timedelta(hours=24),
                )
                .order_by(ClockPunch.punched_at.desc())
                .limit(1)
            )
        )
        .scalars()
        .first()
    )


async def _assignment_and_shift(
    session: AsyncSession, assignment_id: uuid.UUID
) -> tuple[RosterAssignment, ShiftCatalog]:
    row = (
        await session.execute(
            select(RosterAssignment, ShiftCatalog)
            .join(ShiftCatalog, ShiftCatalog.code == RosterAssignment.shift_code)
            .where(RosterAssignment.id == assignment_id)
        )
    ).one()
    return row[0], row[1]


async def _open_arrival(
    session: AsyncSession, user_id: uuid.UUID, now: datetime
) -> tuple[uuid.UUID, datetime] | None:
    """The shift this scan departs from: an arrival punch not yet closed, or a
    manually recorded open attendance with no departure punch against it."""
    last = await _latest_live_punch(session, user_id, now)
    if last is not None and last.kind == ClockPunchKind.ARRIVE.value:
        return last.roster_assignment_id, last.punched_at
    record = await _open_record(session, user_id, now)
    if record is None:
        return None
    closing = await session.scalar(
        select(ClockPunch.id).where(
            ClockPunch.roster_assignment_id == record.roster_assignment_id,
            ClockPunch.kind == ClockPunchKind.DEPART.value,
            ClockPunch.status != ClockPunchStatus.REJECTED.value,
        )
    )
    return None if closing else (record.roster_assignment_id, record.arrived_at)


async def replay(
    *,
    session: AsyncSession,
    user_id: uuid.UUID,
    idempotency_key: str,
    now: datetime | None = None,
) -> ClockOutcome | None:
    """The original result for this user's earlier punch with this key, if any.

    Clears this user's keys older than the window first, so a key is remembered
    only for a bounded time. Another user's identical key is never matched.
    """
    now = now or utc_now()
    cutoff = now - IDEMPOTENCY_WINDOW
    await session.execute(
        delete(ClockPunchKey).where(
            ClockPunchKey.user_id == user_id, ClockPunchKey.created_at < cutoff
        )
    )
    # Keys written by an older API into the one-key column before #3351.
    await session.execute(
        update(ClockPunch)
        .where(
            ClockPunch.user_id == user_id,
            ClockPunch.idempotency_key.is_not(None),
            ClockPunch.created_at < cutoff,
        )
        .values(idempotency_key=None)
    )
    punch = await session.scalar(
        select(ClockPunch)
        .join(ClockPunchKey, ClockPunchKey.punch_id == ClockPunch.id)
        .where(ClockPunchKey.user_id == user_id, ClockPunchKey.key == idempotency_key)
    )
    if punch is None:
        punch = await session.scalar(
            select(ClockPunch).where(
                ClockPunch.user_id == user_id,
                ClockPunch.idempotency_key == idempotency_key,
            )
        )
    await session.commit()
    if punch is None:
        return None
    site = await session.get(ClockSite, punch.clock_site_id)
    if site is None:
        return None
    arrived_at = None
    if punch.kind == ClockPunchKind.DEPART.value:
        arrived_at = await session.scalar(
            select(ClockPunch.punched_at).where(
                ClockPunch.roster_assignment_id == punch.roster_assignment_id,
                ClockPunch.kind == ClockPunchKind.ARRIVE.value,
                ClockPunch.status != ClockPunchStatus.REJECTED.value,
            )
        )
    action = "DEPARTED" if punch.kind == ClockPunchKind.DEPART.value else "ARRIVED"
    return action, punch, site, 0, 0, 0, arrived_at


async def clock(
    *,
    session: AsyncSession,
    current_user: User,
    token: str,
    now: datetime | None = None,
    idempotency_key: str | None = None,
    device_time: datetime | None = None,
    location_accuracy_m: float | None = None,
) -> ClockOutcome:
    """``clock_checked`` without the duplicate flag (kept for existing callers)."""
    outcome, _ = await clock_checked(
        session=session,
        current_user=current_user,
        token=token,
        now=now,
        idempotency_key=idempotency_key,
        device_time=device_time,
        location_accuracy_m=location_accuracy_m,
    )
    return outcome


async def _remember_key(
    session: AsyncSession, punch: ClockPunch, idempotency_key: str | None
) -> None:
    """Store the key against a punch this call answered with, so a later retry of
    the same key replays it instead of creating a new punch. A punch keeps every
    key that received its result (#3351). A key already stored for this user (a
    concurrent retry) is left as it is: the existence check and the unique
    constraint together make a clash a duplicate, never a 500. ``ClockPunchKey`` is
    not an audited model, so there is no actor to set here (#3321)."""
    if idempotency_key is None:
        return
    punch_id, user_id = punch.id, punch.user_id
    if await session.scalar(
        select(ClockPunchKey.id).where(
            ClockPunchKey.user_id == user_id, ClockPunchKey.key == idempotency_key
        )
    ):
        return
    session.add(ClockPunchKey(punch_id=punch_id, user_id=user_id, key=idempotency_key))
    try:
        await session.commit()
    except IntegrityError:
        await session.rollback()


async def clock_checked(
    *,
    session: AsyncSession,
    current_user: User,
    token: str,
    now: datetime | None = None,
    idempotency_key: str | None = None,
    device_time: datetime | None = None,
    location_accuracy_m: float | None = None,
) -> tuple[ClockOutcome, bool]:
    """Record a pending arrival, or a pending departure when a shift is open.

    Returns ((action, punch, site, late, early_departure, overtime, arrived_at),
    duplicate). ``duplicate`` is True when the idempotency key repeats an earlier
    punch; that answer is given only after the permission, employment, department
    and token checks, and only for the clock point the key was first used at.
    ``arrived_at`` is the arrival a departure closes (None for an arrival). ``now``
    is injectable for tests; production uses the server clock. Nothing here
    writes attendance: a supervisor's approval does.
    """
    require_permission(
        current_user=current_user, permission_key="timesheet.submit.self"
    )
    user_id = current_user.id  # read before any rollback expires the user
    site = await session.scalar(
        select(ClockSite).where(ClockSite.token_hash == hash_token(token))
    )
    if site is None or not site.is_active:
        raise AppException("Clock-in code is not valid", 404)
    employment = await session.scalar(
        select(EmploymentRecord).where(EmploymentRecord.user_id == user_id)
    )
    if employment is None or employment.department_id != site.department_id:
        raise AppException("This clock point belongs to another department", 403)
    now = now or utc_now()
    site_id = site.id

    if idempotency_key is not None:
        replayed = await replay(
            session=session,
            user_id=user_id,
            idempotency_key=idempotency_key,
            now=now,
        )
        if replayed is not None:
            if replayed[1].clock_site_id != site_id:
                raise ClockConflict(
                    "This idempotency key was used at another clock point",
                    CLOCK_KEY_OTHER_POINT,
                )
            return replayed, True

    last = await _latest_live_punch(session, user_id, now)
    if last is not None and now - last.punched_at < DOUBLE_SCAN:
        if idempotency_key is not None and last.clock_site_id != site_id:
            # The punch belongs to another clock point: storing this key on it
            # would make a later retry here look like a key reused elsewhere.
            raise ClockConflict(
                "You clocked at another clock point a moment ago; try again shortly",
                CLOCK_ELSEWHERE_RECENTLY,
            )
        repeat = "DEPARTED" if last.kind == ClockPunchKind.DEPART.value else "ARRIVED"
        await _remember_key(session, last, idempotency_key)
        return (repeat, last, site, 0, 0, 0, None), False  # repeat scan, no change

    open_arrival = await _open_arrival(session, user_id, now)
    if open_arrival is not None:
        assignment_id, arrived_at = open_arrival
        assignment, shift = await _assignment_and_shift(session, assignment_id)
        start, end = scheduled_bounds(assignment, shift)
        kind = ClockPunchKind.DEPART
        late, early, overtime = (
            _minutes(arrived_at - start),
            _minutes(end - now),
            _minutes(now - end),
        )
    else:
        found = await _current_assignment(session, user_id, now, site.department_id)
        if found is None:
            raise ClockConflict(
                "No rostered shift to clock in to at this time", CLOCK_NO_SHIFT
            )
        assignment, shift = found
        start, _ = scheduled_bounds(assignment, shift)
        kind = ClockPunchKind.ARRIVE
        arrived_at = None
        late, early, overtime = _minutes(now - start), 0, 0

    # An arrival is in the site's department by construction. A departure closes
    # the open shift wherever it was rostered, so after a mid-shift transfer it
    # keeps that shift's department rather than the new site's: the reviewers who
    # saw the arrival then see the departure, and punch and roster agree.
    punch_department = site.department_id
    if kind == ClockPunchKind.DEPART:
        punch_department = (
            await session.scalar(
                select(RosterPeriod.department_id).where(
                    RosterPeriod.id == assignment.roster_period_id
                )
            )
            or site.department_id
        )
    punch = ClockPunch(
        id=uuid.uuid4(),
        user_id=user_id,
        department_id=punch_department,
        clock_site_id=site.id,
        roster_assignment_id=assignment.id,
        kind=kind.value,
        punched_at=now,
        status=ClockPunchStatus.PENDING.value,
        device_time=device_time.astimezone(UTC).replace(tzinfo=None)
        if device_time
        else None,
        location_accuracy_m=location_accuracy_m,
    )
    audit_service.set_actor(session, user_id)
    assignment_id_value = assignment.id
    session.add(punch)
    if idempotency_key is not None:
        session.add(
            ClockPunchKey(punch_id=punch.id, user_id=user_id, key=idempotency_key)
        )
    try:
        await session.commit()
    except IntegrityError:
        # A concurrent scan won the race for this shift: return its punch.
        await session.rollback()
        if idempotency_key is not None:
            again = await replay(
                session=session,
                user_id=user_id,
                idempotency_key=idempotency_key,
            )
            if again is not None:
                if again[1].clock_site_id != site_id:
                    raise ClockConflict(
                        "This idempotency key was used at another clock point",
                        CLOCK_KEY_OTHER_POINT,
                    ) from None
                return again, True
        existing = await session.scalar(
            select(ClockPunch).where(
                ClockPunch.roster_assignment_id == assignment_id_value,
                ClockPunch.kind == kind.value,
                ClockPunch.status != ClockPunchStatus.REJECTED.value,
            )
        )
        if existing is None:
            raise ClockConflict(
                "Clock punch conflict; try again", CLOCK_PUNCH_CONFLICT
            ) from None
        await session.refresh(site)
        repeat = "DEPARTED" if kind == ClockPunchKind.DEPART else "ARRIVED"
        await _remember_key(session, existing, idempotency_key)
        return (repeat, existing, site, 0, 0, 0, arrived_at), False
    await session.refresh(punch)
    action = "DEPARTED" if kind == ClockPunchKind.DEPART else "ARRIVED"
    return (action, punch, site, late, early, overtime, arrived_at), False


def provisional_attendance(
    punch: ClockPunch, arrived_at: datetime | None
) -> AttendanceRecord:
    """A transient, never-persisted view of what the punch would record."""
    departing = punch.kind == ClockPunchKind.DEPART.value
    return AttendanceRecord(
        roster_assignment_id=punch.roster_assignment_id,
        user_id=punch.user_id,
        department_id=punch.department_id,
        arrived_at=arrived_at if departing and arrived_at else punch.punched_at,
        departed_at=punch.punched_at if departing else None,
        break_minutes=0,
        revision=0,
        workflow_instance_id=None,
    )
