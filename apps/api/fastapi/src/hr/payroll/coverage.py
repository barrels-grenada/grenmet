"""Pay days and attendance shared by calendar moves and period review."""

import json
import uuid
from collections import defaultdict
from datetime import date, timedelta
from decimal import Decimal
from hashlib import sha256

from sqlalchemy import ColumnElement, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from src.auth.models import User
from src.exceptions import AppException
from src.hr.attendance.models import AttendanceRecord
from src.hr.leave.models import LeaveRequest, LeaveType
from src.hr.models import Department, EmploymentRecord, RequestStatus
from src.hr.roster.models import RosterAssignment
from src.utils.timezones import local_today

from . import gross
from .models import (
    LOCKED_STATUSES,
    EmployeeBasicPay,
    EmployeePayProfile,
    PayBasis,
    PayCalendar,
    PayLine,
    PayLineKind,
    PayPeriod,
    PayPeriodStatus,
)

ATTENDANCE_SOURCE = "attendance"


def assigned_to(calendar: PayCalendar) -> ColumnElement[bool]:
    own = EmployeePayProfile.calendar_id == calendar.id
    return (
        or_(own, EmployeePayProfile.calendar_id.is_(None))
        if calendar.is_default
        else own
    )


async def refuse_move(
    session: AsyncSession, user_id: uuid.UUID, old: PayCalendar, new: PayCalendar
) -> None:
    from .service import approved_shifts

    if old.id == new.id:
        return
    org = old.organisation_id
    has_line = (
        select(PayLine.id)
        .where(PayLine.period_id == PayPeriod.id, PayLine.user_id == user_id)
        .exists()
    )
    has_basic = (
        select(EmployeeBasicPay.id)
        .where(
            EmployeeBasicPay.user_id == user_id,
            EmployeeBasicPay.organisation_id == org,
            EmployeeBasicPay.effective_from <= PayPeriod.end_date,
            or_(
                EmployeeBasicPay.effective_to.is_(None),
                EmployeeBasicPay.effective_to >= PayPeriod.start_date,
            ),
        )
        .exists()
    )
    has_shift = (
        select(AttendanceRecord.id)
        .join(
            RosterAssignment,
            RosterAssignment.id == AttendanceRecord.roster_assignment_id,
        )
        .join(Department, Department.id == AttendanceRecord.department_id)
        .where(
            AttendanceRecord.user_id == user_id,
            Department.organisation_id == org,
            AttendanceRecord.departed_at.is_not(None),
            RosterAssignment.assignment_date.between(
                PayPeriod.start_date, PayPeriod.end_date
            ),
        )
        .exists()
    )
    unfinished = await session.scalar(
        select(PayPeriod.start_date)
        .where(
            PayPeriod.organisation_id == org,
            PayPeriod.status.in_((PayPeriodStatus.OPEN, PayPeriodStatus.IN_REVIEW)),
            or_(
                has_line,
                (PayPeriod.calendar_id == old.id)
                & or_(
                    PayPeriod.start_date <= local_today(),
                    PayPeriod.computed_at.is_not(None),
                    PayPeriod.status == PayPeriodStatus.IN_REVIEW,
                )
                & or_(has_basic, has_shift),
            ),
        )
        .order_by(PayPeriod.start_date)
        .limit(1)
    )
    if unfinished:
        raise AppException(
            f"Finish this person's pay in the period starting {unfinished} before changing calendars.",
            409,
        )

    destination = (
        await session.execute(
            select(PayPeriod.start_date, PayPeriod.end_date, PayPeriod.status).where(
                PayPeriod.calendar_id == new.id
            )
        )
    ).all()
    old_ranges = (
        await session.execute(
            select(PayPeriod.start_date, PayPeriod.end_date).where(
                PayPeriod.calendar_id == old.id, PayPeriod.status.in_(LOCKED_STATUSES)
            )
        )
    ).all()
    known_dates = [end for _, end in old_ranges] + [end for _, end, _ in destination]
    if not known_dates:
        return

    def can_pay(day: date) -> bool:
        return any(
            start <= day <= end and status == PayPeriodStatus.OPEN
            for start, end, status in destination
        )

    covered = (await gross.salary_coverage(session, org, {user_id}))[user_id]
    first = min(covered, default=min((start for start, _ in old_ranges), default=None))
    if first is not None:
        due = (
            await _salary_days_due(session, org, {user_id: first}, max(known_dates))
        )[user_id]
        for day in sorted(due - covered):
            if can_pay(day):
                continue
            raise AppException(
                f"This person's salary for {day} would be missed. Finish their pay on the "
                "current calendar or open a period covering that day on the new calendar.",
                409,
            )
    shifts = await approved_shifts(
        session,
        old,
        [(first, max(known_dates))]
        if first
        else [(start, end) for start, end, _ in destination],
        users={user_id},
    )
    unchecked = {
        shift.attendance_id: shift.work_date
        for shift in shifts
        if shift.user_id == user_id and not can_pay(shift.work_date)
    }
    settled = set(
        await session.scalars(
            select(PayLine.source_id)
            .join(PayPeriod, PayPeriod.id == PayLine.period_id)
            .where(
                PayPeriod.organisation_id == org,
                PayPeriod.status.in_(LOCKED_STATUSES),
                PayLine.source_type == ATTENDANCE_SOURCE,
                PayLine.source_id.in_(unchecked),
            )
        )
    )
    if missing := min(
        (day for key, day in unchecked.items() if key not in settled), default=None
    ):
        raise AppException(
            f"This person's approved shift on {missing} would be missed. Finish their pay "
            "on the current calendar or open a period covering that shift on the new calendar.",
            409,
        )


async def _salary_days_due(
    session: AsyncSession, org: str, first_by_user: dict[uuid.UUID, date], last: date
) -> dict[uuid.UUID, set[date]]:
    due: dict[uuid.UUID, set[date]] = defaultdict(set)
    if not first_by_user:
        return due
    rows = await session.execute(
        select(
            EmployeeBasicPay.user_id,
            EmployeeBasicPay.effective_from,
            EmployeeBasicPay.effective_to,
        ).where(
            EmployeeBasicPay.organisation_id == org,
            EmployeeBasicPay.user_id.in_(first_by_user),
            EmployeeBasicPay.pay_basis == PayBasis.SALARIED,
            EmployeeBasicPay.effective_from <= last,
            or_(
                EmployeeBasicPay.effective_to.is_(None),
                EmployeeBasicPay.effective_to >= min(first_by_user.values()),
            ),
        )
    )
    for user_id, start, end in rows:
        due[user_id].update(
            gross.days_between(
                max(first_by_user[user_id], start), min(last, end or last)
            )
        )
    return due


async def refuse_conflicting_review(session: AsyncSession, period: PayPeriod) -> None:
    """A submitted period cannot rely on another period still awaiting a decision."""
    other_line = aliased(PayLine)
    other = aliased(PayPeriod)
    pairs = (
        await session.execute(
            select(PayLine, other_line, other, PayCalendar.frequency)
            .select_from(PayLine)
            .join(other_line, other_line.user_id == PayLine.user_id)
            .join(other, other.id == other_line.period_id)
            .join(PayCalendar, PayCalendar.id == other.calendar_id)
            .where(
                PayLine.period_id == period.id,
                other.organisation_id == period.organisation_id,
                other.id != period.id,
                other.status.in_((*LOCKED_STATUSES, PayPeriodStatus.IN_REVIEW)),
                or_(
                    (PayLine.source_type == gross.BASIC_SOURCE)
                    & (other_line.source_type == gross.BASIC_SOURCE)
                    & (other.start_date <= period.end_date)
                    & (other.end_date >= period.start_date),
                    (PayLine.source_type == ATTENDANCE_SOURCE)
                    & (other_line.source_type == ATTENDANCE_SOURCE)
                    & (PayLine.source_id == other_line.source_id),
                ),
            )
        )
    ).all()
    frequency = await session.scalar(
        select(PayCalendar.frequency).where(PayCalendar.id == period.calendar_id)
    )
    assert frequency is not None
    for line, previous, earlier, earlier_frequency in pairs:
        if line.source_type == gross.BASIC_SOURCE:
            if not set(gross.salary_line_days(line, period, frequency)).intersection(
                gross.salary_line_days(previous, earlier, earlier_frequency)
            ):
                continue
        elif (
            earlier.status != PayPeriodStatus.IN_REVIEW
            and earlier.calendar_id == period.calendar_id
            and line.line_kind != PayLineKind.COMPUTED
        ):
            continue
        if earlier.status == PayPeriodStatus.IN_REVIEW:
            raise AppException(
                f"Wait for the pay period starting {earlier.start_date} to be reviewed. "
                "It contains some of the same salary days or shifts.",
                409,
            )
        raise AppException(
            f"Some salary days or shifts are already in the approved period starting "
            f"{earlier.start_date}. Return this period and calculate it again.",
            409,
        )


def warning_version(warnings: list[str]) -> str | None:
    return sha256(json.dumps(warnings).encode()).hexdigest() if warnings else None


async def warnings_for(session: AsyncSession, period: PayPeriod) -> list[str]:
    from .service import _computed_items, approved_shifts, shift_quantities

    calendar = await session.get(PayCalendar, period.calendar_id)
    assert calendar is not None
    people = (
        await session.execute(
            select(EmploymentRecord, func.concat(User.first_name, " ", User.last_name))
            .join(User, User.id == EmploymentRecord.user_id)
            .outerjoin(EmployeePayProfile, EmployeePayProfile.user_id == User.id)
            .where(
                EmploymentRecord.organisation_id == period.organisation_id,
                assigned_to(calendar),
            )
        )
    ).all()
    names = {row.user_id: name for row, name in people}
    covered = await gross.salary_coverage(session, period.organisation_id, set(names))
    current_salary: dict[uuid.UUID, set[date]] = defaultdict(set)
    for row in await gross.basic_salary_rows(session, period, calendar):
        current_salary[row.user_id].update(row.salary_days)
    warnings = []
    first_due = {}
    # Salary before the organisation's first pay period was paid outside this system.
    first_period = await session.scalar(
        select(func.min(PayPeriod.start_date)).where(
            PayPeriod.organisation_id == period.organisation_id
        )
    )
    assert first_period is not None
    for employment, name in people:
        user = employment.user_id
        days = current_salary[user]
        before = sorted(
            day for day in days if employment.start_date and day < employment.start_date
        )
        after = sorted(
            day for day in days if employment.end_date and day > employment.end_date
        )
        for dates, label in (
            (before, "before starting work"),
            (after, "after leaving"),
        ):
            if dates:
                warnings.append(
                    f"{name}: salary includes days {label} ({_dates(dates)})."
                )
        prior = [day for day in covered[user] if day < period.start_date]
        first_due[user] = (
            max(prior) + timedelta(days=1)
            if prior
            else max(employment.start_date or date.min, first_period)
        )
    due = await _salary_days_due(
        session, period.organisation_id, first_due, period.end_date
    )
    for user, name in names.items():
        missing = sorted(due[user] - covered[user] - current_salary[user])
        if missing:
            warnings.append(f"{name}: no salary line covers {_dates(missing)}.")

    leaves = await session.scalars(
        select(LeaveRequest).where(
            LeaveRequest.user_id.in_(current_salary.keys()),
            LeaveRequest.department_id.in_(
                select(Department.id).where(
                    Department.organisation_id == period.organisation_id
                )
            ),
            LeaveRequest.status == RequestStatus.APPROVED,
            LeaveRequest.start_date <= period.end_date,
            LeaveRequest.end_date >= period.start_date,
            or_(
                LeaveRequest.leave_type == LeaveType.WITHOUT_PAY,
                LeaveRequest.days_without_pay > 0,
            ),
        )
    )
    for leave in leaves:
        if any(
            leave.start_date <= day <= leave.end_date
            for day in current_salary[leave.user_id]
        ):
            warnings.append(
                f"{names[leave.user_id]}: leave includes unpaid time from "
                f"{leave.start_date} to {leave.end_date}. Check the salary."
            )

    recorded: dict[uuid.UUID, int] = {}
    recorded_quantities: dict[uuid.UUID, dict[uuid.UUID, Decimal]] = defaultdict(dict)
    first_paid: dict[uuid.UUID, date] = {}
    history = await session.execute(
        select(PayLine, PayPeriod.start_date, PayPeriod.id)
        .join(PayPeriod, PayPeriod.id == PayLine.period_id)
        .where(
            PayPeriod.organisation_id == period.organisation_id,
            PayLine.user_id.in_(names),
            or_(PayPeriod.status.in_(LOCKED_STATUSES), PayPeriod.id == period.id),
        )
    )
    for line, start, period_id in history:
        if period_id != period.id:
            if line.source_type == ATTENDANCE_SOURCE and line.work_date is not None:
                start = min(start, line.work_date)
            first_paid[line.user_id] = min(start, first_paid.get(line.user_id, start))
        if line.source_type == ATTENDANCE_SOURCE and line.source_id is not None:
            recorded[line.source_id] = max(
                recorded.get(line.source_id, 0), line.source_revision or 0
            )
            quantities = recorded_quantities[line.source_id]
            quantities[line.pay_item_id] = (
                quantities.get(line.pay_item_id, Decimal(0)) + line.quantity
            )
    first = min(period.start_date, min(first_paid.values(), default=period.start_date))
    shifts = await approved_shifts(
        session, calendar, [(first, period.end_date)], users=set(names)
    )
    revised = []
    for shift in shifts:
        if shift.work_date < min(
            period.start_date, first_paid.get(shift.user_id, period.start_date)
        ):
            continue
        name = names[shift.user_id]
        if shift.attendance_id not in recorded:
            warnings.append(
                f"{name}: no attendance line lists the approved shift on {shift.work_date} "
                f"at {shift.arrived:%H:%M}."
            )
        elif recorded[shift.attendance_id] < shift.revision:
            revised.append(shift)
    if revised:
        items = await _computed_items(session, period.organisation_id, period.end_date)
        current: dict[uuid.UUID, dict[uuid.UUID, Decimal]] = defaultdict(dict)
        for (source, item), (_, quantity) in (
            await shift_quantities(session, period.organisation_id, items, revised)
        ).items():
            current[source][item] = quantity
        for shift in revised:
            source = shift.attendance_id
            paid = {
                item: qty for item, qty in recorded_quantities[source].items() if qty
            }
            if current[source] == paid:
                continue
            warnings.append(
                f"{names[shift.user_id]}: check the revised shift on {shift.work_date} "
                f"at {shift.arrived:%H:%M} against its earlier pay."
            )
    return sorted(set(warnings))


def _dates(days: list[date]) -> str:
    return ", ".join(day.isoformat() for day in days)
