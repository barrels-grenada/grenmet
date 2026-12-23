"""Department calendar: the record of what a department is doing.

Meetings, training, inspections, visits, maintenance windows, deadlines — any
dated thing a member of the department thinks is worth recording. The duty
roster is a separate layer that the calendar reads alongside these entries (see
`src/hr/roster/service.read_roster_calendar`); rostered shifts are never copied
in here.

Who may write: anyone with `calendar.event.create` may add an entry, and may
edit or cancel their own. Changing someone else's entry needs `calendar.manage`.
Entries are cancelled rather than deleted — "the inspection was called off" is
part of the record.
"""

import logging
import uuid
from datetime import date, datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.auth.policy import require_permission
from src.hr.constants import (
    ERROR_CALENDAR_EVENT_END_BEFORE_START,
    ERROR_CALENDAR_EVENT_NO_DEPARTMENT,
    ERROR_CALENDAR_EVENT_NOT_AUTHOR,
    ERROR_CALENDAR_RANGE_INVALID,
    ERROR_CALENDAR_RANGE_TOO_LONG,
)
from src.hr.exceptions import (
    CalendarEventNotFoundError,
    DepartmentNotFoundError,
    HRPermissionDeniedError,
    HRValidationError,
)
from src.hr.models import Department, EmploymentRecord
from src.hr.organisations import permitted_departments
from src.utils.datetime import utc_now
from src.utils.timezones import local_today

from .models import CalendarEvent
from .schemas import CalendarEventCreate, CalendarEventUpdate

logger = logging.getLogger(__name__)

#: Matches the roster feed's window, so one calendar month is one pair of reads.
CALENDAR_MAX_DAYS = 92


def _strip_offset(value: datetime) -> datetime:
    """Department-local wall clock: drop any offset a client happens to send.

    The whole calendar — roster shifts and events alike — is stored and read in
    department-local wall time. Accepting an offset here and keeping it would
    put two time bases on one grid.
    """
    return value.replace(tzinfo=None)


async def _department_for(session: AsyncSession, user: User) -> str | None:
    result = await session.execute(
        select(EmploymentRecord).where(EmploymentRecord.user_id == user.id)
    )
    employment = result.scalars().first()
    if employment is None or not employment.is_live(local_today()):
        return None
    return employment.department_id


async def _require_department_permission(
    session: AsyncSession, user: User, department_id: str, key: str
) -> Department:
    department = await session.get(Department, department_id)
    if department is None:
        raise DepartmentNotFoundError()
    permitted = await permitted_departments(
        session, user, department.organisation_id, key
    )
    if department_id not in permitted:
        raise HRPermissionDeniedError("Department access denied")
    return department


async def list_calendar_events(
    *,
    session: AsyncSession,
    current_user: User,
    start: date,
    end: date,
    department_id: str | None = None,
    include_cancelled: bool = False,
) -> list[tuple[CalendarEvent, User | None]]:
    """Entries overlapping a window, with their author, oldest first."""
    require_permission(current_user=current_user, permission_key="calendar.view")
    if end < start:
        raise HRValidationError(ERROR_CALENDAR_RANGE_INVALID)
    if (end - start).days + 1 > CALENDAR_MAX_DAYS:
        raise HRValidationError(
            ERROR_CALENDAR_RANGE_TOO_LONG.format(max_days=CALENDAR_MAX_DAYS)
        )

    if department_id is None:
        department_id = await _department_for(session, current_user)
        if department_id is None:
            return []
    await _require_department_permission(
        session, current_user, department_id, "calendar.view"
    )

    # An entry belongs in the window if it overlaps it at all, so a week-long
    # training that starts before the window still shows.
    statement = (
        select(CalendarEvent, User)
        .outerjoin(User, CalendarEvent.created_by_user_id == User.id)
        .where(
            CalendarEvent.department_id == department_id,
            CalendarEvent.starts_at < datetime.combine(end, datetime.max.time()),
            CalendarEvent.ends_at >= datetime.combine(start, datetime.min.time()),
        )
        .order_by(CalendarEvent.starts_at)
    )
    if not include_cancelled:
        statement = statement.where(CalendarEvent.cancelled_at.is_(None))

    result = await session.execute(statement)
    return [(event, author) for event, author in result.all()]


async def create_calendar_event(
    *, session: AsyncSession, current_user: User, payload: CalendarEventCreate
) -> CalendarEvent:
    require_permission(
        current_user=current_user, permission_key="calendar.event.create"
    )
    starts_at = _strip_offset(payload.starts_at)
    ends_at = _strip_offset(payload.ends_at)
    if ends_at < starts_at:
        raise HRValidationError(ERROR_CALENDAR_EVENT_END_BEFORE_START)

    department_id = payload.department_id
    if department_id is None:
        department_id = await _department_for(session, current_user)
        if department_id is None:
            raise HRValidationError(ERROR_CALENDAR_EVENT_NO_DEPARTMENT)
    await _require_department_permission(
        session, current_user, department_id, "calendar.event.create"
    )

    event = CalendarEvent(
        department_id=department_id,
        title=payload.title,
        description=payload.description,
        kind=payload.kind,
        starts_at=starts_at,
        ends_at=ends_at,
        all_day=payload.all_day,
        location=payload.location,
        created_by_user_id=current_user.id,
    )
    session.add(event)
    await session.commit()
    await session.refresh(event)
    logger.info(
        "calendar event created",
        extra={"event_id": str(event.id), "department_id": department_id},
    )
    return event


async def get_calendar_event(
    *, session: AsyncSession, event_id: uuid.UUID
) -> CalendarEvent:
    event = await session.get(CalendarEvent, event_id)
    if event is None:
        raise CalendarEventNotFoundError()
    return event


async def update_calendar_event(
    *,
    session: AsyncSession,
    current_user: User,
    event_id: uuid.UUID,
    payload: CalendarEventUpdate,
) -> CalendarEvent:
    """Edit or cancel an entry. Your own needs nothing extra; anyone else's
    needs `calendar.manage`."""
    require_permission(current_user=current_user, permission_key="calendar.view")
    event = await get_calendar_event(session=session, event_id=event_id)
    department = await _require_department_permission(
        session, current_user, event.department_id, "calendar.view"
    )

    is_author = event.created_by_user_id == current_user.id
    may_manage = event.department_id in await permitted_departments(
        session, current_user, department.organisation_id, "calendar.manage"
    )
    if not (is_author or may_manage or current_user.is_superuser):
        logger.warning(
            "calendar event edit denied",
            extra={"event_id": str(event_id), "user_id": str(current_user.id)},
        )
        raise HRPermissionDeniedError(ERROR_CALENDAR_EVENT_NOT_AUTHOR)

    data = payload.model_dump(exclude_unset=True)
    cancelled = data.pop("cancelled", None)
    for field, value in data.items():
        if value is None:
            continue
        if field in {"starts_at", "ends_at"}:
            value = _strip_offset(value)
        setattr(event, field, value)
    if event.ends_at < event.starts_at:
        raise HRValidationError(ERROR_CALENDAR_EVENT_END_BEFORE_START)
    if cancelled is not None:
        event.cancelled_at = utc_now() if cancelled else None
    event.updated_at = utc_now()

    session.add(event)
    await session.commit()
    await session.refresh(event)
    return event
