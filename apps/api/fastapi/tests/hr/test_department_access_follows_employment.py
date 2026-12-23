"""The staff role opens the person's own department only while they work there."""

from datetime import date, datetime, time, timedelta

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import Role
from src.auth.organisation_scope import (
    SELF_WIDENS_TO_DEPARTMENT_KEYS,
    permitted_departments,
)
from src.auth.policy import STAFF_ROLE
from src.exceptions import AppException
from src.hr.calendar.models import CalendarEvent
from src.hr.calendar.schemas import CalendarEventCreate
from src.hr.calendar.service import create_calendar_event, list_calendar_events
from src.hr.models import EmploymentRecord, EmploymentStatus
from src.hr.roster.models import (
    RosterAssignment,
    RosterPeriod,
    RosterPeriodStatus,
    ShiftCatalog,
    ShiftCategory,
)
from src.hr.roster.service import read_roster_calendar
from src.hr.service import list_department_members
from src.utils.timezones import local_today
from tests.factories import (
    assign_role,
    make_department,
    make_employee,
    make_role_with_permission,
    make_user,
)


async def _member(db: AsyncSession):
    """A member of staff with nothing but the staff role, over their own records."""
    department = await make_department(db)
    user = await make_user(db)
    employment = await make_employee(db, user=user, department_id=department.id)
    role = await db.scalar(select(Role).where(Role.name == STAFF_ROLE))
    if role is None:
        role, _ = await make_role_with_permission(db, role_name=STAFF_ROLE)
    held = {permission.key for permission in role.permissions}
    missing = sorted(SELF_WIDENS_TO_DEPARTMENT_KEYS - held)
    if missing:
        extra, _ = await make_role_with_permission(db, *missing)
        role.permissions.extend(extra.permissions)
        await db.commit()
    await assign_role(db, user=user, role=role)
    return user, department, employment


async def _open_departments(db: AsyncSession, user, department) -> set[str]:
    return {
        key
        for key in SELF_WIDENS_TO_DEPARTMENT_KEYS
        if department.id
        in await permitted_departments(db, user, department.organisation_id, key)
    }


async def _published_shifts(db: AsyncSession, department, day: date, *users) -> None:
    """One published shift for each of ``users`` on ``day``."""
    db.add(ShiftCatalog(code="TST", label="Test shift", category=ShiftCategory.WORK))
    period = RosterPeriod(
        department_id=department.id,
        period_start=day,
        period_end=day,
        status=RosterPeriodStatus.PUBLISHED,
        created_by_user_id=users[0].id,
    )
    db.add(period)
    await db.flush()
    db.add_all(
        RosterAssignment(
            roster_period_id=period.id,
            user_id=user.id,
            assignment_date=day,
            shift_code="TST",
        )
        for user in users
    )
    await db.commit()


async def _rostered(db: AsyncSession, user, day: date, **scope) -> set:
    """Whose shifts ``user`` reads on ``day``."""
    rows = await read_roster_calendar(
        session=db, current_user=user, start=day, end=day, **scope
    )
    return {assignment.user_id for assignment, *_ in rows}


def _leaves(employment: EmploymentRecord, last_day: date | None, status) -> None:
    employment.end_date = last_day
    employment.status = status


@pytest.mark.parametrize(
    ("days_from_today", "status"),
    [
        (-1, EmploymentStatus.ACTIVE),
        (-1, EmploymentStatus.TERMINATED),
        (None, EmploymentStatus.INACTIVE),
    ],
    ids=["day after the last day", "ended", "paused"],
)
async def test_the_department_closes_when_employment_is_not_live(
    db_async: AsyncSession, days_from_today: int | None, status: EmploymentStatus
) -> None:
    user, department, employment = await _member(db_async)
    colleague = await make_user(db_async)
    await make_employee(db_async, user=colleague, department_id=department.id)
    today = local_today()
    await _published_shifts(db_async, department, today, user, colleague)
    db_async.add(
        CalendarEvent(
            department_id=department.id,
            title="Team meeting",
            starts_at=datetime.combine(today, time(9)),
            ends_at=datetime.combine(today, time(10)),
            created_by_user_id=user.id,
        )
    )
    await db_async.commit()
    assert await _open_departments(db_async, user, department) == set(
        SELF_WIDENS_TO_DEPARTMENT_KEYS
    )
    assert await list_calendar_events(
        session=db_async, current_user=user, start=today, end=today
    )
    assert await _rostered(db_async, user, today, department_scope=True) == {
        user.id,
        colleague.id,
    }

    _leaves(
        employment,
        today + timedelta(days=days_from_today) if days_from_today else None,
        status,
    )
    await db_async.commit()

    assert await _open_departments(db_async, user, department) == set()
    assert (
        await list_calendar_events(
            session=db_async, current_user=user, start=today, end=today
        )
        == []
    )
    for refused_read in (
        lambda: list_calendar_events(
            session=db_async,
            current_user=user,
            start=today,
            end=today,
            department_id=department.id,
        ),
        lambda: list_department_members(
            session=db_async, current_user=user, department_id=department.id
        ),
        lambda: read_roster_calendar(
            session=db_async,
            current_user=user,
            start=today,
            end=today,
            department_scope=True,
            department_id=department.id,
        ),
        lambda: create_calendar_event(
            session=db_async,
            current_user=user,
            payload=CalendarEventCreate(
                department_id=department.id,
                title="Added later",
                starts_at=datetime.combine(today, time(9)),
                ends_at=datetime.combine(today, time(10)),
            ),
        ),
    ):
        with pytest.raises(AppException) as refused:
            await refused_read()
        assert refused.value.status_code == 403
    # Their own planned days stay readable, and only those.
    assert await _rostered(db_async, user, today) == {user.id}


async def test_the_last_day_is_a_working_day(db_async: AsyncSession) -> None:
    user, department, employment = await _member(db_async)
    _leaves(employment, local_today(), EmploymentStatus.ACTIVE)
    await db_async.commit()

    assert await _open_departments(db_async, user, department) == set(
        SELF_WIDENS_TO_DEPARTMENT_KEYS
    )
