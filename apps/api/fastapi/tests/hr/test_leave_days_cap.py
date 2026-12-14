"""Days requested are capped on create, update and submit; department checks (#3725)."""

from datetime import date
from decimal import Decimal

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.exceptions import AppException
from src.hr.exceptions import HRValidationError
from src.hr.leave.models import LeaveType
from src.hr.leave.schemas import LeaveRequestCreate, LeaveRequestSubmit
from src.hr.leave.service import (
    create_leave_request,
    submit_leave_request,
    update_leave_request,
)
from src.hr.roster.models import (
    RosterAssignment,
    RosterPeriod,
    RosterPeriodStatus,
    ShiftCatalog,
    ShiftCategory,
)
from tests.factories import (
    assign_role,
    make_department,
    make_ready_staff,
    make_role_with_permission,
    make_user,
)
from tests.hr.test_workflow import _setup_leave_template

MONDAY = date(2026, 7, 6)


async def _requester(db: AsyncSession, dept_id: str):
    user = await make_user(db)
    dept = await make_department(db, dept_id)
    role, _ = await make_role_with_permission(db, "leave.request.create.self")
    await assign_role(db, user=user, role=role)
    await make_ready_staff(db, user, dept.id)
    await _setup_leave_template(db, dept.id)
    return user, dept


def _payload(dept_id: str, days: str, **changes) -> LeaveRequestCreate:
    values = {
        "department_id": dept_id,
        "leave_type": LeaveType.VACATION,
        "start_date": date(2026, 7, 6),
        "end_date": date(2026, 7, 7),
        "days_requested": Decimal(days),
        "as_draft": True,
    }
    values.update(changes)
    return LeaveRequestCreate(**values)


async def _draft(db: AsyncSession, user, dept_id: str):
    return await create_leave_request(
        session=db, current_user=user, payload=_payload(dept_id, "0")
    )


async def test_update_cannot_raise_a_zero_day_draft_over_the_range(
    db_async: AsyncSession,
) -> None:
    user, dept = await _requester(db_async, "dept_cap_update")
    draft = await _draft(db_async, user, dept.id)

    with pytest.raises(HRValidationError, match="cannot exceed the 2 days"):
        await update_leave_request(
            session=db_async,
            current_user=user,
            leave_request_id=draft.id,
            payload=_payload(dept.id, "300"),
        )


async def test_submit_checks_the_stored_days(db_async: AsyncSession) -> None:
    user, dept = await _requester(db_async, "dept_cap_submit")
    draft = await _draft(db_async, user, dept.id)
    draft.days_requested = Decimal("300")
    db_async.add(draft)
    await db_async.commit()

    with pytest.raises(HRValidationError, match="cannot exceed the 2 days"):
        await submit_leave_request(
            session=db_async,
            current_user=user,
            leave_request_id=draft.id,
            payload=LeaveRequestSubmit(),
        )


async def test_update_refuses_a_department_that_is_not_the_callers(
    db_async: AsyncSession,
) -> None:
    user, dept = await _requester(db_async, "dept_cap_own_update")
    other = await make_department(db_async, "dept_cap_foreign_update")
    draft = await _draft(db_async, user, dept.id)

    with pytest.raises(AppException) as raised:
        await update_leave_request(
            session=db_async,
            current_user=user,
            leave_request_id=draft.id,
            payload=_payload(other.id, "1"),
        )
    assert raised.value.status_code == 409


async def test_submit_refuses_a_stored_department_that_is_not_the_callers(
    db_async: AsyncSession,
) -> None:
    user, dept = await _requester(db_async, "dept_cap_own_submit")
    other = await make_department(db_async, "dept_cap_foreign_submit")
    draft = await _draft(db_async, user, dept.id)
    draft.department_id = other.id
    draft.days_requested = Decimal("1")
    db_async.add(draft)
    await db_async.commit()

    with pytest.raises(AppException) as raised:
        await submit_leave_request(
            session=db_async,
            current_user=user,
            leave_request_id=draft.id,
            payload=LeaveRequestSubmit(),
        )
    assert raised.value.status_code == 409


async def test_range_over_a_year_names_the_limit(db_async: AsyncSession) -> None:
    user, dept = await _requester(db_async, "dept_cap_year")

    with pytest.raises(HRValidationError, match="must not exceed 366 days"):
        await create_leave_request(
            session=db_async,
            current_user=user,
            payload=_payload(
                dept.id, "5", start_date=date(2026, 7, 1), end_date=date(2027, 8, 1)
            ),
        )


async def _shift(db: AsyncSession, code: str, category: ShiftCategory) -> None:
    if await db.get(ShiftCatalog, code) is None:
        db.add(
            ShiftCatalog(
                code=code,
                label=code,
                category=category,
                start_time="08:00" if category == ShiftCategory.WORK else None,
                end_time="16:00" if category == ShiftCategory.WORK else None,
                counts_as_work_hours=category == ShiftCategory.WORK,
            )
        )
        await db.flush()


async def test_roster_cap_counts_work_and_rostered_leave_but_not_off(
    db_async: AsyncSession,
) -> None:
    """Mon work, Tue already rostered LEAVE, Wed OFF: 2 days fit, 3 do not."""
    user, dept = await _requester(db_async, "dept_cap_roster")
    for code, category in (
        ("CAPW", ShiftCategory.WORK),
        ("CAPL", ShiftCategory.LEAVE),
        ("CAPO", ShiftCategory.OFF),
    ):
        await _shift(db_async, code, category)
    period = RosterPeriod(
        created_by_user_id=user.id,
        department_id=dept.id,
        period_start=date(2026, 7, 1),
        period_end=date(2026, 7, 31),
        status=RosterPeriodStatus.PUBLISHED,
    )
    db_async.add(period)
    await db_async.flush()
    for offset, code in enumerate(("CAPW", "CAPL", "CAPO")):
        db_async.add(
            RosterAssignment(
                roster_period_id=period.id,
                user_id=user.id,
                assignment_date=date(2026, 7, 6 + offset),
                shift_code=code,
            )
        )
    await db_async.commit()

    ok = await create_leave_request(
        session=db_async,
        current_user=user,
        payload=_payload(dept.id, "2", end_date=date(2026, 7, 8)),
    )
    assert ok.days_requested == Decimal("2")

    with pytest.raises(HRValidationError, match="cannot exceed the 2 days"):
        await create_leave_request(
            session=db_async,
            current_user=user,
            payload=_payload(dept.id, "3", end_date=date(2026, 7, 8)),
        )
