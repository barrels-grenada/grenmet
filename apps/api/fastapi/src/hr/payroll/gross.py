"""Gross pay (slice 2): basic salary lines, line pricing, rates and basic pay.

Pricing runs at the end of every computation while the period is OPEN, so
amounts are frozen with the lines when the period is submitted. Rates and
basic pay are dated; a line uses the rate and basic in force on its work date
(or the period's last day when it has none). Changing a rate or basic later
never touches a locked period. A retroactive basic-pay change is not adjusted
automatically: enter it as a manual correction.

Money is never logged: logs carry IDs and counts only.
"""

import logging
import uuid
from collections import defaultdict
from dataclasses import dataclass
from datetime import date, timedelta
from decimal import ROUND_HALF_UP, Decimal
from typing import Any

from sqlalchemy import ColumnElement, and_, exists, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from src.auth.models import User
from src.exceptions import AppException, NotFoundError
from src.hr.models import EmploymentRecord

from . import access, pricing
from .models import (
    LOCKED_STATUSES,
    EmployeeBasicPay,
    EmployeePayProfile,
    PayBasis,
    PayCalendar,
    PayFrequency,
    PayItem,
    PayItemMethod,
    PayItemRate,
    PayLine,
    PayLineKind,
    PayPeriod,
    RateKind,
    RuleState,
)
from .schemas import EmployeeBasicPayCreate, PayItemRateCreate

logger = logging.getLogger(__name__)

BASIC_SOURCE = "basic_pay"
#: Employment Act wage periods (secondary source): monthly-rated staff at least
#: monthly, everyone else at least fortnightly. Calendars that satisfy the
#: stricter rule for hourly-paid staff.
WAGE_PERIOD_OK = frozenset({PayFrequency.FORTNIGHTLY.value})
QUANTITY_PLACES = Decimal("0.01")


@dataclass(frozen=True)
class BasicRow:
    basic_pay_id: uuid.UUID
    user_id: uuid.UUID
    department_id: str
    pay_item_id: uuid.UUID
    quantity: Decimal
    work_date: date
    salary_days: list[date]


def _basic(row: EmployeeBasicPay) -> pricing.BasicPayFacts:
    return pricing.BasicPayFacts(
        id=row.id,
        pay_basis=row.pay_basis,
        amount_minor=row.amount_minor,
        standard_monthly_hours=row.standard_monthly_hours,
        effective_from=row.effective_from,
        effective_to=row.effective_to,
    )


def _rate(row: PayItemRate) -> pricing.RateFacts:
    return pricing.RateFacts(
        id=row.id,
        rate_kind=row.rate_kind,
        multiplier=row.multiplier,
        amount_minor=row.amount_minor,
        guaranteed_hours=row.guaranteed_hours,
        guaranteed_multiplier=row.guaranteed_multiplier,
        effective_from=row.effective_from,
        effective_to=row.effective_to,
    )


def _overlaps(start: date, end: date) -> ColumnElement[bool]:
    return (EmployeeBasicPay.effective_from <= end) & or_(
        EmployeeBasicPay.effective_to.is_(None),
        EmployeeBasicPay.effective_to >= start,
    )


def days_between(first: date, last: date) -> list[date]:
    return [first + timedelta(days=n) for n in range((last - first).days + 1)]


def salary_line_days(line: PayLine, period: PayPeriod, frequency: str) -> list[date]:
    if line.salary_days is not None:
        return line.salary_days
    if line.work_date is None:
        return []
    # Older lines covered consecutive days and stored the fraction to two places.
    daily = pricing.salary_fraction(1, period.start_date, frequency)
    count = int((line.quantity / daily).to_integral_value(rounding=ROUND_HALF_UP))
    length = min(count, (period.end_date - line.work_date).days + 1)
    return days_between(line.work_date, line.work_date + timedelta(days=length - 1))


async def salary_coverage(
    session: AsyncSession,
    organisation_id: str,
    users: set[uuid.UUID],
    period_id: uuid.UUID | None = None,
) -> dict[uuid.UUID, set[date]]:
    covered: dict[uuid.UUID, set[date]] = defaultdict(set)
    if not users:
        return covered
    rows = await session.execute(
        select(PayLine, PayPeriod, PayCalendar.frequency)
        .join(PayPeriod, PayPeriod.id == PayLine.period_id)
        .join(PayCalendar, PayCalendar.id == PayPeriod.calendar_id)
        .where(
            PayPeriod.organisation_id == organisation_id,
            PayLine.user_id.in_(users),
            PayLine.source_type == BASIC_SOURCE,
            PayLine.amount_minor.is_not(None),
            or_(PayPeriod.status.in_(LOCKED_STATUSES), PayPeriod.id == period_id),
        )
    )
    for line, period, frequency in rows:
        covered[line.user_id].update(salary_line_days(line, period, frequency))
    return covered


def _would_pay_salary_again() -> ColumnElement[bool]:
    """A reversal without an amount whose replacement has one.

    The salary already paid those hours and the person is hourly now, so the
    replacement would pay them again.
    """
    other = aliased(PayLine)
    return and_(
        PayLine.line_kind == PayLineKind.REVERSAL.value,
        exists().where(
            other.period_id == PayLine.period_id,
            other.user_id == PayLine.user_id,
            other.pay_item_id == PayLine.pay_item_id,
            other.source_id == PayLine.source_id,
            other.line_kind == PayLineKind.REPLACEMENT.value,
            other.amount_minor.is_not(None),
        ),
    )


async def unpriced_lines(session: AsyncSession, period: PayPeriod) -> set[uuid.UUID]:
    rows = (
        await session.execute(
            select(
                PayLine.id,
                PayLine.user_id,
                PayLine.work_date,
                PayItem.method,
                _would_pay_salary_again(),
            )
            .join(PayItem, PayItem.id == PayLine.pay_item_id)
            .where(PayLine.period_id == period.id, PayLine.amount_minor.is_(None))
        )
    ).all()
    covered = await salary_coverage(
        session,
        period.organisation_id,
        {
            user_id
            for _, user_id, _, method, _ in rows
            if method == PayItemMethod.ATTENDANCE_BASE
        },
        period.id,
    )
    return {
        line_id
        for line_id, user_id, day, method, again in rows
        if again
        or method != PayItemMethod.ATTENDANCE_BASE
        or day not in covered[user_id]
    }


async def basic_salary_rows(
    session: AsyncSession, period: PayPeriod, calendar: PayCalendar
) -> list[BasicRow]:
    """One line per salaried basic-pay row in force during the period."""
    item_id = await session.scalar(
        select(PayItem.id).where(
            PayItem.organisation_id == period.organisation_id,
            PayItem.method == PayItemMethod.BASIC_SALARY.value,
            PayItem.is_active.is_(True),
        )
    )
    if item_id is None:
        return []
    in_calendar = (
        or_(
            EmployeePayProfile.calendar_id.is_(None),
            EmployeePayProfile.calendar_id == calendar.id,
        )
        if calendar.is_default
        else EmployeePayProfile.calendar_id == calendar.id
    )
    rows = (
        await session.execute(
            select(EmployeeBasicPay, EmploymentRecord.department_id)
            .join(
                EmploymentRecord, EmploymentRecord.user_id == EmployeeBasicPay.user_id
            )
            .outerjoin(
                EmployeePayProfile,
                EmployeePayProfile.user_id == EmployeeBasicPay.user_id,
            )
            .where(
                EmployeeBasicPay.organisation_id == period.organisation_id,
                EmploymentRecord.organisation_id == period.organisation_id,
                EmployeeBasicPay.pay_basis == PayBasis.SALARIED.value,
                _overlaps(period.start_date, period.end_date),
                in_calendar,
            )
        )
    ).all()
    covered = await salary_coverage(
        session, period.organisation_id, {basic.user_id for basic, _ in rows}
    )
    result = []
    for basic, department_id in rows:
        days = [
            day
            for day in days_between(
                max(period.start_date, basic.effective_from),
                min(period.end_date, basic.effective_to or period.end_date),
            )
            if day not in covered[basic.user_id]
        ]
        if not days:
            continue
        result.append(
            BasicRow(
                basic_pay_id=basic.id,
                user_id=basic.user_id,
                department_id=department_id,
                pay_item_id=item_id,
                quantity=pricing.salary_fraction(
                    len(days), period.start_date, calendar.frequency
                ).quantize(QUANTITY_PLACES),
                work_date=days[0],
                salary_days=days,
            )
        )
    return result


async def price_period(session: AsyncSession, period: PayPeriod) -> int:
    """Set the amount columns of every line in this period; returns rows changed."""
    rates_by_item: dict[uuid.UUID, list[PayItemRate]] = defaultdict(list)
    for rate in (
        await session.execute(
            select(PayItemRate).where(
                PayItemRate.organisation_id == period.organisation_id
            )
        )
    ).scalars():
        rates_by_item[rate.pay_item_id].append(rate)
    lines = list(
        (
            await session.execute(
                select(PayLine, PayItem.method)
                .join(PayItem, PayItem.id == PayLine.pay_item_id)
                .where(PayLine.period_id == period.id)
            )
        ).all()
    )
    users = {line.user_id for line, _ in lines}
    basics_by_user: dict[uuid.UUID, list[EmployeeBasicPay]] = defaultdict(list)
    if users:
        for basic in (
            await session.execute(
                select(EmployeeBasicPay).where(EmployeeBasicPay.user_id.in_(users))
            )
        ).scalars():
            basics_by_user[basic.user_id].append(basic)
    if not rates_by_item and not basics_by_user:
        return 0  # nothing priced in this organisation: slice 1 behaviour
    reversed_amounts = await _recorded_amounts(session, period, lines)
    frequency = (
        await session.scalar(
            select(PayCalendar.frequency).where(PayCalendar.id == period.calendar_id)
        )
        or PayFrequency.MONTHLY.value
    )
    changed = 0
    for line, method in lines:
        day = line.work_date or period.end_date
        rate_row = next(
            (
                r
                for r in rates_by_item.get(line.pay_item_id, [])
                if _rate(r).covers(day)
            ),
            None,
        )
        basic_row = next(
            (b for b in basics_by_user.get(line.user_id, []) if _basic(b).covers(day)),
            None,
        )
        if line.line_kind == PayLineKind.REVERSAL:
            price = pricing.Price(
                reversed_amounts.get((line.source_id, line.pay_item_id))
            )
            rate_id = basic_id = None
        elif method == PayItemMethod.BASIC_SALARY:
            own_basic = next(
                (
                    b
                    for b in basics_by_user.get(line.user_id, [])
                    if b.id == line.source_id
                ),
                None,
            )
            price = (
                pricing.Price(
                    pricing.basic_salary_minor(
                        _basic(own_basic),
                        pricing.salary_fraction(
                            len(salary_line_days(line, period, frequency)),
                            period.start_date,
                            frequency,
                        ),
                    )
                )
                if own_basic
                else pricing.UNPRICED
            )
            rate_id, basic_id = None, own_basic.id if own_basic else None
        else:
            price = pricing.price_line(
                quantity=line.quantity,
                method=method,
                rate=_rate(rate_row) if rate_row else None,
                basic=_basic(basic_row) if basic_row else None,
            )
            rate_id = (
                rate_row.id if rate_row and price.amount_minor is not None else None
            )
            basic_id = (
                basic_row.id if basic_row and price.hourly_rate is not None else None
            )
        values = {
            "amount_minor": price.amount_minor,
            "hourly_rate": price.hourly_rate,
            "multiplier": price.multiplier,
            "fixed_amount_minor": price.fixed_amount_minor,
            "pay_item_rate_id": rate_id,
            "basic_pay_id": basic_id,
        }
        if any(getattr(line, key) != value for key, value in values.items()):
            await session.execute(
                update(PayLine).where(PayLine.id == line.id).values(**values)
            )
            changed += 1
    return changed


async def _recorded_amounts(
    session: AsyncSession, period: PayPeriod, lines: list[Any]
) -> dict[tuple[uuid.UUID | None, uuid.UUID], int | None]:
    """Net recorded amount, outside this period, of each reversed source."""
    keys = {
        (line.source_id, line.pay_item_id)
        for line, _ in lines
        if line.line_kind == PayLineKind.REVERSAL and line.source_id
    }
    if not keys:
        return {}
    rows = (
        await session.execute(
            select(
                PayLine.source_id,
                PayLine.pay_item_id,
                func.sum(PayLine.amount_minor),
                func.count(PayLine.id) - func.count(PayLine.amount_minor),
            )
            .join(PayPeriod, PayPeriod.id == PayLine.period_id)
            .where(
                PayPeriod.organisation_id == period.organisation_id,
                PayPeriod.status.in_(LOCKED_STATUSES),
                PayLine.period_id != period.id,
                PayLine.source_id.in_({key[0] for key in keys}),
            )
            .group_by(PayLine.source_id, PayLine.pay_item_id)
        )
    ).all()
    # A reversal is priced only when everything it reverses was priced.
    return {
        (source_id, item_id): (
            -int(total) if total is not None and not unpriced else None
        )
        for source_id, item_id, total, unpriced in rows
        if (source_id, item_id) in keys
    }


# ── Reading amounts ────────────────────────────────────────────────────────────


async def list_amounts(
    session: AsyncSession, actor: User, period_id: uuid.UUID, *, token: str
) -> dict[str, Any]:
    from .service import _line_columns

    period, _ = await access.load_period(session, actor, period_id)
    await access.require_organisation_wide(
        session, actor, period.organisation_id, access.READ_AMOUNTS
    )
    await access.require_step_up(session, actor, token)
    rows = [
        dict(row._mapping)
        for row in (
            await session.execute(
                _line_columns()
                .add_columns(
                    PayLine.amount_minor,
                    PayLine.hourly_rate,
                    PayLine.multiplier,
                    PayLine.fixed_amount_minor,
                )
                .where(PayLine.period_id == period.id)
                .order_by(
                    PayLine.user_id, PayLine.work_date.nulls_last(), PayLine.created_at
                )
            )
        ).all()
    ]
    missing = await unpriced_lines(session, period)
    employees: dict[uuid.UUID, dict[str, Any]] = {}
    for row in rows:
        entry = employees.setdefault(
            row["user_id"],
            {
                "user_id": row["user_id"],
                "employee_name": row["employee_name"],
                "employee_number": row["employee_number"],
                "gross_minor": 0,
                "unpriced_line_count": 0,
            },
        )
        if row["id"] in missing:
            entry["unpriced_line_count"] = int(entry["unpriced_line_count"]) + 1
        if row["amount_minor"] is not None:
            entry["gross_minor"] = int(entry["gross_minor"]) + row["amount_minor"]
    logger.info(
        "Payroll amounts read",
        extra={"period_id": str(period.id), "actor_id": str(actor.id)},
    )
    return {
        "period_id": period.id,
        "currency": "XCD",
        "lines": rows,
        "employees": list(employees.values()),
        "gross_minor": sum(int(e["gross_minor"]) for e in employees.values()),
    }


# ── Rates and basic pay ────────────────────────────────────────────────────────


async def _require_reader(
    session: AsyncSession, actor: User, organisation_id: str
) -> None:
    try:
        await access.require_organisation_wide(
            session, actor, organisation_id, access.READ_AMOUNTS
        )
    except AppException:
        await access.require_organisation_wide(
            session, actor, organisation_id, access.RATES_MANAGE
        )


async def list_rates(
    session: AsyncSession, actor: User, organisation_id: str, *, token: str
) -> list[PayItemRate]:
    await access.require_visible(session, actor, organisation_id)
    await _require_reader(session, actor, organisation_id)
    await access.require_step_up(session, actor, token)
    return list(
        (
            await session.execute(
                select(PayItemRate)
                .where(PayItemRate.organisation_id == organisation_id)
                .order_by(PayItemRate.pay_item_id, PayItemRate.effective_from)
            )
        )
        .scalars()
        .all()
    )


async def create_rate(
    session: AsyncSession, actor: User, payload: PayItemRateCreate, *, token: str
) -> PayItemRate:
    item = await session.get(PayItem, payload.pay_item_id)
    if item is None:
        raise NotFoundError("Pay item not found")
    await access.require_visible(session, actor, item.organisation_id)
    await access.require_organisation_wide(
        session, actor, item.organisation_id, access.RATES_MANAGE
    )
    await access.require_mfa(session, actor, token)
    await access.require_step_up(session, actor, token)
    await access.lock_organisation(session, item.organisation_id)
    if payload.rate_kind == RateKind.HOURLY_MULTIPLIER and payload.multiplier is None:
        raise AppException("A multiplier rate needs a multiplier", 400)
    if payload.rate_kind == RateKind.FIXED_AMOUNT and payload.amount_minor is None:
        raise AppException("A fixed rate needs an amount", 400)
    await _close_open_ended(
        session,
        PayItemRate,
        PayItemRate.pay_item_id == item.id,
        payload.effective_from,
        payload.effective_to,
    )
    rate = PayItemRate(
        pay_item_id=item.id,
        organisation_id=item.organisation_id,
        rate_kind=payload.rate_kind.value,
        multiplier=payload.multiplier,
        amount_minor=payload.amount_minor,
        guaranteed_hours=payload.guaranteed_hours,
        guaranteed_multiplier=payload.guaranteed_multiplier,
        effective_from=payload.effective_from,
        effective_to=payload.effective_to,
        # Created rates are always provisional; nobody self-certifies a rate.
        rule_state=RuleState.PROVISIONAL.value,
        source_reference=payload.source_reference,
        created_by_user_id=actor.id,
    )
    session.add(rate)
    await session.commit()
    await session.refresh(rate)
    logger.info("Pay item rate created", extra={"rate_id": str(rate.id)})
    return rate


async def _close_open_ended(
    session: AsyncSession,
    model: Any,
    scope: Any,
    start: date,
    end: date | None,
) -> None:
    """End an open-ended earlier row the day before; refuse any other overlap."""
    rows = list(
        (
            await session.execute(
                select(model)
                .where(
                    scope,
                    model.effective_from <= (end or date.max),
                    or_(model.effective_to.is_(None), model.effective_to >= start),
                )
                .with_for_update()
            )
        )
        .scalars()
        .all()
    )
    for row in rows:
        if row.effective_to is None and row.effective_from < start:
            row.effective_to = start - timedelta(days=1)
        else:
            raise AppException(
                "These dates overlap an existing entry; end it or choose other dates",
                409,
            )


async def list_basic_pay(
    session: AsyncSession,
    actor: User,
    organisation_id: str,
    user_id: uuid.UUID | None,
    *,
    token: str,
) -> list[tuple[EmployeeBasicPay, str]]:
    await access.require_visible(session, actor, organisation_id)
    await _require_reader(session, actor, organisation_id)
    await access.require_step_up(session, actor, token)
    statement = (
        select(EmployeeBasicPay, func.concat(User.first_name, " ", User.last_name))
        .join(User, User.id == EmployeeBasicPay.user_id)
        .where(EmployeeBasicPay.organisation_id == organisation_id)
        .order_by(User.last_name, User.first_name, EmployeeBasicPay.effective_from)
    )
    if user_id is not None:
        statement = statement.where(EmployeeBasicPay.user_id == user_id)
    return [(row[0], row[1]) for row in (await session.execute(statement)).all()]


async def create_basic_pay(
    session: AsyncSession, actor: User, payload: EmployeeBasicPayCreate, *, token: str
) -> EmployeeBasicPay:
    await access.require_visible(session, actor, payload.organisation_id)
    await access.require_organisation_wide(
        session, actor, payload.organisation_id, access.RATES_MANAGE
    )
    await access.require_mfa(session, actor, token)
    await access.require_step_up(session, actor, token)
    await access.lock_organisation(session, payload.organisation_id)
    if actor.id == payload.user_id:
        raise AppException("You cannot set your own basic pay", 403)
    employment = await session.scalar(
        select(EmploymentRecord).where(
            EmploymentRecord.user_id == payload.user_id,
            EmploymentRecord.organisation_id == payload.organisation_id,
        )
    )
    if employment is None:
        raise NotFoundError("Employee not found in this organisation")
    reason = payload.reason
    if payload.pay_basis == PayBasis.HOURLY:
        frequency = await calendar_frequency(
            session, payload.organisation_id, payload.user_id
        )
        if frequency is not None and frequency not in WAGE_PERIOD_OK:
            if not payload.calendar_override_reason:
                raise AppException(
                    "Hourly-paid staff must be paid at least fortnightly, and this "
                    "person's pay calendar is monthly. Move them to a fortnightly "
                    "calendar, or give an override reason.",
                    409,
                )
            reason = f"Calendar override: {payload.calendar_override_reason}" + (
                f" | {reason}" if reason else ""
            )
    await _close_open_ended(
        session,
        EmployeeBasicPay,
        EmployeeBasicPay.user_id == payload.user_id,
        payload.effective_from,
        payload.effective_to,
    )
    basic = EmployeeBasicPay(
        user_id=payload.user_id,
        organisation_id=payload.organisation_id,
        pay_basis=payload.pay_basis.value,
        amount_minor=payload.amount_minor,
        standard_monthly_hours=payload.standard_monthly_hours,
        effective_from=payload.effective_from,
        effective_to=payload.effective_to,
        reason=reason[:300] if reason else None,
        created_by_user_id=actor.id,
    )
    session.add(basic)
    await session.commit()
    await session.refresh(basic)
    logger.info("Basic pay recorded", extra={"basic_pay_id": str(basic.id)})
    return basic


async def calendar_frequency(
    session: AsyncSession, organisation_id: str, user_id: uuid.UUID
) -> str | None:
    """The frequency of the calendar a person is paid on (own, else default)."""
    profile = await session.get(EmployeePayProfile, user_id)
    if profile is not None and profile.calendar_id is not None:
        calendar = await session.get(PayCalendar, profile.calendar_id)
    else:
        calendar = await session.scalar(
            select(PayCalendar).where(
                PayCalendar.organisation_id == organisation_id,
                PayCalendar.is_default.is_(True),
            )
        )
    return calendar.frequency if calendar else None


async def current_basis(
    session: AsyncSession, user_id: uuid.UUID, on: date
) -> str | None:
    basis: str | None = await session.scalar(
        select(EmployeeBasicPay.pay_basis)
        .where(EmployeeBasicPay.user_id == user_id, _overlaps(on, on))
        .order_by(EmployeeBasicPay.effective_from.desc())
        .limit(1)
    )
    return basis
