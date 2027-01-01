"""Deductions (slice 3): income tax, social insurance and other deductions.

Computed with the period while it is OPEN, from priced lines (slice 2), and
locked with it. Each deduction line records the table it used and that
table's rule state.

HARD RULE: a period whose income tax or social insurance lines used a
PROVISIONAL table cannot be approved for issue. It can be previewed, and the
preview says "Provisional figures".

Money is never logged: logs carry IDs and counts only.
"""

import logging
import uuid
from collections import defaultdict
from dataclasses import dataclass
from datetime import date
from typing import Any

from sqlalchemy import delete, func, insert, or_, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import service as audit_service
from src.auth.models import User
from src.exceptions import AppException, NotFoundError
from src.hr.models import EmploymentRecord
from src.utils.datetime import utc_now

from . import access, statutory, transitions
from . import gross as gross_pay
from .models import (
    LOCKED_STATUSES,
    DeductionCategory,
    DeductionKind,
    DeductionType,
    EmployeeDeduction,
    PayCalendar,
    PayDeductionLine,
    PayItem,
    PayItemMethod,
    PayLine,
    PayPeriod,
    PayPeriodStatus,
    SocialInsuranceScheme,
    TableState,
    TaxBand,
    TaxTable,
)
from .schemas import (
    DeductionTypeCreate,
    EmployeeDeductionCreate,
    SocialInsuranceSchemeCreate,
    TableStateUpdate,
    TaxTableCreate,
)

logger = logging.getLogger(__name__)

STATUTORY = frozenset(
    {DeductionCategory.INCOME_TAX.value, DeductionCategory.SOCIAL_INSURANCE.value}
)
TABLE_BY_CATEGORY: dict[
    str, type[TaxTable] | type[SocialInsuranceScheme] | type[DeductionType]
] = {
    DeductionCategory.INCOME_TAX.value: TaxTable,
    DeductionCategory.SOCIAL_INSURANCE.value: SocialInsuranceScheme,
    DeductionCategory.OTHER.value: DeductionType,
}
LOCKED_VALUES = frozenset(status.value for status in LOCKED_STATUSES)


def _covering(model: Any, day: date) -> Any:
    return (model.effective_from <= day) & or_(
        model.effective_to.is_(None), model.effective_to >= day
    )


@dataclass(frozen=True)
class DeductionSpec:
    user_id: uuid.UUID
    category: str
    code: str
    name: str
    split: statutory.Split
    source_id: uuid.UUID
    source_rule_state: str


async def compute(session: AsyncSession, period: PayPeriod) -> int:
    """Replace this period's deduction lines; returns rows changed."""
    org, day = period.organisation_id, period.end_date
    taxes = list(
        (
            await session.execute(
                select(TaxTable).where(
                    TaxTable.organisation_id == org, _covering(TaxTable, day)
                )
            )
        ).scalars()
    )
    schemes = list(
        (
            await session.execute(
                select(SocialInsuranceScheme).where(
                    SocialInsuranceScheme.organisation_id == org,
                    _covering(SocialInsuranceScheme, day),
                )
            )
        ).scalars()
    )
    enrolments = list(
        (
            await session.execute(
                select(EmployeeDeduction, DeductionType)
                .join(
                    DeductionType,
                    DeductionType.id == EmployeeDeduction.deduction_type_id,
                )
                .where(
                    EmployeeDeduction.organisation_id == org,
                    DeductionType.is_active.is_(True),
                    or_(
                        DeductionType.requires_authorisation.is_(False),
                        EmployeeDeduction.authorisation_reference.is_not(None),
                    ),
                    _covering(EmployeeDeduction, day),
                    _covering(DeductionType, day),
                )
            )
        ).all()
    )
    existing = {
        (line.user_id, line.category, line.deduction_code): line
        for line in (
            await session.execute(
                select(PayDeductionLine).where(PayDeductionLine.period_id == period.id)
            )
        ).scalars()
    }
    if not (taxes or schemes or enrolments or existing):
        return 0
    frequency = await session.scalar(
        select(PayCalendar.frequency).where(PayCalendar.id == period.calendar_id)
    )
    periods = statutory.periods_per_year(frequency or "MONTHLY")
    totals = (
        await session.execute(
            select(
                PayLine.user_id,
                func.coalesce(func.sum(PayLine.amount_minor), 0),
                func.coalesce(
                    func.sum(PayLine.amount_minor).filter(
                        PayItem.method == PayItemMethod.BASIC_SALARY.value
                    ),
                    0,
                ),
            )
            .join(PayItem, PayItem.id == PayLine.pay_item_id)
            .where(PayLine.period_id == period.id, PayLine.amount_minor.is_not(None))
            .group_by(PayLine.user_id)
        )
    ).all()
    bands_by_table: dict[uuid.UUID, list[statutory.Band]] = defaultdict(list)
    for band in (
        await session.execute(
            select(TaxBand)
            .where(TaxBand.tax_table_id.in_([t.id for t in taxes]))
            .order_by(TaxBand.tax_table_id, TaxBand.sort_order)
        )
    ).scalars():
        bands_by_table[band.tax_table_id].append(
            statutory.Band(width_minor=band.width_minor, rate=band.rate)
        )
    by_user: dict[uuid.UUID, list[tuple[EmployeeDeduction, DeductionType]]] = (
        defaultdict(list)
    )
    for enrolment, kind in enrolments:
        by_user[enrolment.user_id].append((enrolment, kind))

    specs: list[DeductionSpec] = []
    for user_id, gross, basic in totals:
        gross, basic = int(gross), int(basic)
        employee_social = 0
        for scheme in schemes:
            split = statutory.social_insurance(
                gross,
                statutory.insurable_ceiling(
                    frequency or "MONTHLY",
                    monthly_minor=scheme.monthly_ceiling_minor,
                    weekly_minor=scheme.weekly_ceiling_minor,
                    fortnightly_minor=scheme.fortnightly_ceiling_minor,
                ),
                scheme.employee_rate,
                scheme.employer_rate,
            )
            employee_social += split.employee_minor
            specs.append(
                DeductionSpec(
                    user_id,
                    DeductionCategory.SOCIAL_INSURANCE.value,
                    scheme.code,
                    scheme.name,
                    split,
                    scheme.id,
                    scheme.rule_state,
                )
            )
        for table in taxes:
            taxable = gross - (employee_social if table.deduct_social_insurance else 0)
            specs.append(
                DeductionSpec(
                    user_id,
                    DeductionCategory.INCOME_TAX.value,
                    table.code,
                    table.name,
                    statutory.income_tax_annualised(
                        taxable,
                        periods=periods,
                        allowance_minor=table.annual_allowance_minor,
                        bands=bands_by_table[table.id],
                    ),
                    table.id,
                    table.rule_state,
                )
            )
        for enrolment, kind in by_user.get(user_id, []):
            if kind.requires_authorisation and not (
                enrolment.authorised_at and enrolment.employee_confirmed_at
            ):
                continue  # never before the document and the employee's confirmation
            split_or_none = statutory.other_deduction(
                kind.kind,
                basic_minor=basic,
                gross_minor=gross,
                employee_rate=kind.employee_rate,
                employer_rate=kind.employer_rate,
                employee_amount_minor=enrolment.employee_amount_minor
                if enrolment.employee_amount_minor is not None
                else kind.employee_amount_minor,
                employer_amount_minor=kind.employer_amount_minor,
                premium_minor=kind.premium_minor,
                employee_share=kind.employee_share,
            )
            if split_or_none is not None:
                specs.append(
                    DeductionSpec(
                        user_id,
                        DeductionCategory.OTHER.value,
                        kind.code,
                        kind.name,
                        split_or_none,
                        kind.id,
                        kind.rule_state,
                    )
                )
    return await _sync(session, period, specs, existing)


async def _sync(
    session: AsyncSession,
    period: PayPeriod,
    specs: list[DeductionSpec],
    existing: dict[tuple[uuid.UUID, str, str], PayDeductionLine],
) -> int:
    wanted = {(spec.user_id, spec.category, spec.code): spec for spec in specs}
    if len(wanted) != len(specs):
        raise AppException(
            "Overlapping deductions need to be corrected before pay can be calculated",
            409,
        )
    stale = [line.id for key, line in existing.items() if key not in wanted]
    changed = len(stale)
    if stale:
        await session.execute(
            delete(PayDeductionLine).where(PayDeductionLine.id.in_(stale))
        )
    occupied = {
        (line.user_id, line.code) for key, line in existing.items() if key in wanted
    }
    requested = {(spec.user_id, spec.code) for spec in specs}
    inserts = []
    for key, spec in wanted.items():
        values = {
            "category": spec.category,
            "name": spec.name,
            "base_minor": spec.split.base_minor,
            "employee_minor": spec.split.employee_minor,
            "employer_minor": spec.split.employer_minor,
            "source_id": spec.source_id,
            "source_rule_state": spec.source_rule_state,
        }
        line = existing.get(key)
        if line is None:
            stored = spec.code
            if (spec.user_id, stored) in occupied:
                while (spec.user_id, stored) in occupied or (
                    spec.user_id,
                    stored,
                ) in requested:
                    stored = uuid.uuid4().hex
            occupied.add((spec.user_id, stored))
            inserts.append(
                {
                    "id": uuid.uuid4(),
                    "period_id": period.id,
                    "user_id": spec.user_id,
                    "code": stored,
                    "display_code": spec.code if stored != spec.code else None,
                    "created_at": utc_now(),
                    **values,
                }
            )
        elif any(getattr(line, k) != v for k, v in values.items()):
            await session.execute(
                update(PayDeductionLine)
                .where(PayDeductionLine.id == line.id)
                .values(**values)
            )
            changed += 1
    if inserts:
        await session.execute(insert(PayDeductionLine), inserts)
        changed += len(inserts)
    return changed


# ── Preview and issue approval ─────────────────────────────────────────────────


async def provisional_codes(
    session: AsyncSession, lines: list[PayDeductionLine], *, live: bool = True
) -> list[str]:
    """Tables that still need confirmation or a snapshot refresh."""
    states = await _table_states(session, lines) if live else {}
    return sorted(
        {
            d.deduction_code
            for d in lines
            if d.source_rule_state == TableState.PROVISIONAL
            or (
                live
                and states.get((d.category, d.source_id), TableState.PROVISIONAL)
                == TableState.PROVISIONAL
            )
        }
    )


async def _table_states(
    session: AsyncSession, lines: list[PayDeductionLine]
) -> dict[tuple[str, uuid.UUID], str]:
    states: dict[tuple[str, uuid.UUID], str] = {}
    for category, model in TABLE_BY_CATEGORY.items():
        ids = {line.source_id for line in lines if line.category == category}
        if ids:
            rows = await session.execute(
                select(model.id, model.rule_state).where(model.id.in_(ids))
            )
            states.update({(category, row_id): state for row_id, state in rows})
    return states


async def require_statutory(
    session: AsyncSession, period: PayPeriod, *, issuing: bool = False
) -> None:
    priced = set(
        await session.scalars(
            select(PayLine.user_id)
            .where(PayLine.period_id == period.id, PayLine.amount_minor.is_not(None))
            .distinct()
        )
    )
    covered: dict[uuid.UUID, set[str]] = defaultdict(set)
    rows = await session.execute(
        select(PayDeductionLine.user_id, PayDeductionLine.category).where(
            PayDeductionLine.period_id == period.id,
            PayDeductionLine.category.in_(STATUTORY),
        )
    )
    for user_id, category in rows:
        covered[user_id].add(category)
    if (issuing and not priced) or any(covered[user] != STATUTORY for user in priced):
        raise AppException(
            "Income tax and social insurance must be calculated for everyone with priced pay. "
            "Check that both tables cover the last day of this period.",
            409,
        )


async def pay_summary(
    session: AsyncSession, actor: User, period_id: uuid.UUID, *, token: str
) -> dict[str, Any]:
    from .service import employee_name

    period, _ = await access.load_period(session, actor, period_id)
    await access.require_organisation_wide(
        session, actor, period.organisation_id, access.READ_AMOUNTS
    )
    await access.require_step_up(session, actor, token)
    return await summary_for(session, period, employee_name)


async def summary_for(
    session: AsyncSession, period: PayPeriod, name_of: Any
) -> dict[str, Any]:
    unpriced_ids = await gross_pay.unpriced_lines(session, period)
    gross_rows = (
        await session.execute(
            select(
                PayLine.user_id,
                func.coalesce(func.sum(PayLine.amount_minor), 0),
                func.count(PayLine.id).filter(PayLine.id.in_(unpriced_ids)),
            )
            .where(PayLine.period_id == period.id)
            .group_by(PayLine.user_id)
        )
    ).all()
    lines = list(
        (
            await session.execute(
                select(PayDeductionLine)
                .where(PayDeductionLine.period_id == period.id)
                .order_by(PayDeductionLine.user_id, PayDeductionLine.category)
            )
        ).scalars()
    )
    by_user: dict[uuid.UUID, list[PayDeductionLine]] = defaultdict(list)
    for line in lines:
        by_user[line.user_id].append(line)
    employees = []
    for user_id, gross, unpriced in gross_rows:
        deductions = by_user.get(user_id, [])
        employee_total = sum(d.employee_minor for d in deductions)
        net = int(gross) - employee_total
        employees.append(
            {
                "user_id": user_id,
                "employee_name": await name_of(session, user_id),
                "gross_minor": int(gross),
                "unpriced_line_count": int(unpriced),
                "deductions": [
                    {
                        "category": d.category,
                        "code": d.deduction_code,
                        "name": d.name,
                        "base_minor": d.base_minor,
                        "employee_minor": d.employee_minor,
                        "employer_minor": d.employer_minor,
                        "rule_state": d.source_rule_state,
                    }
                    for d in deductions
                ],
                "employee_deductions_minor": employee_total,
                "employer_contributions_minor": sum(
                    d.employer_minor for d in deductions
                ),
                "net_minor": max(0, net),
                "shortfall_minor": max(0, -net),
            }
        )
    blocking = await provisional_codes(
        session, lines, live=period.issue_approved_at is None
    )
    return {
        "period_id": period.id,
        "currency": "XCD",
        "provisional_figures": bool(blocking),
        "label": "Provisional figures" if blocking else None,
        "blocking_tables": blocking,
        "issue_approved_at": period.issue_approved_at,
        "employees": employees,
    }


async def approve_for_issue(
    session: AsyncSession, actor: User, period_id: uuid.UUID, *, token: str
) -> PayPeriod:
    period = await access.lock_period(session, actor, period_id, access.APPROVE)
    await access.require_organisation_wide(
        session, actor, period.organisation_id, access.READ_AMOUNTS
    )
    await access.require_mfa(session, actor, token)
    await access.require_step_up(session, actor, token)
    from . import payslips

    payslips.current_key()  # fail closed: no signing key, no issue
    if period.status not in LOCKED_VALUES:
        raise AppException("Approve the pay period's quantities first", 409)
    if period.issue_approved_at is not None:
        return period
    lines = list(
        (
            await session.execute(
                select(PayDeductionLine).where(PayDeductionLine.period_id == period.id)
            )
        ).scalars()
    )
    provisional = await provisional_codes(session, lines)
    if provisional:
        raise AppException(
            "Provisional figures: the "
            + ", ".join(provisional)
            + " table is provisional. Confirm it before approving for issue.",
            409,
        )
    await _require_issue_separation(session, actor, period, lines)
    from .service import employee_name

    summary = await summary_for(session, period, employee_name)
    short = sum(1 for e in summary["employees"] if e["shortfall_minor"])
    if short:
        raise AppException(
            f"Deductions exceed gross pay for {short} employee(s); net pay cannot be "
            "below zero. Correct the deductions first.",
            409,
        )
    await require_statutory(session, period, issuing=True)
    unpriced = sum(e["unpriced_line_count"] for e in summary["employees"])
    if unpriced:
        raise AppException(
            f"{unpriced} pay lines have no rate or basic pay; price them first", 409
        )
    period.issue_approved_at = period.updated_at = utc_now()
    period.issue_approved_by_user_id = actor.id
    from . import payslips

    # Itemised payslips are required for every payment (Employment Act ss. 47-48,
    # secondary source): issuing always creates them, in the same transaction.
    await payslips.issue(session, period, actor)
    await audit_service.record_change(
        session,
        entity_type="pay_period",
        entity_id=str(period.id),
        record_type="pay_period_issue",
        record_id=str(period.id),
        action="approve",
        changes={"issue_approved": (False, True)},
        organisation_id=period.organisation_id,
    )
    await session.commit()
    await session.refresh(period)
    logger.info("Pay period approved for issue", extra={"period_id": str(period.id)})
    return period


async def _require_issue_separation(
    session: AsyncSession, actor: User, period: PayPeriod, lines: list[PayDeductionLine]
) -> None:
    """Issue approval is a further pair of eyes.

    Refused to anyone the quantity review already excludes (preparer, line
    adders, own pay, profile changers: ``access.period_conflict``), to anyone
    who approved any of the period's workflow instances, to creators and
    confirmers of every table, scheme or deduction type it used, and to anyone
    who created a rate, a basic-pay row or an enrolment in force during the
    period. A table's confirmer must also differ from the period's submitter
    and approvers.
    """
    from .models import EmployeeBasicPay, PayItemRate

    if reason := await access.period_conflict(session, actor, period):
        raise AppException(
            reason.replace("approve or return", "approve for issue"), 403
        )
    approvers = await access.period_approvers(session, period)
    if actor.id in approvers:
        raise AppException(
            "Whoever approved this period's quantities cannot approve it for issue", 403
        )
    reviewers = approvers | {period.submitted_by_user_id}
    for category, model in TABLE_BY_CATEGORY.items():
        source_ids = {line.source_id for line in lines if line.category == category}
        for created_by, confirmed_by in (
            await session.execute(
                select(model.created_by_user_id, model.confirmed_by_user_id).where(
                    model.id.in_(source_ids)
                )
            )
        ).all():
            if actor.id in {created_by, confirmed_by}:
                raise AppException(
                    "You created or confirmed a tax, social insurance or deduction "
                    "table this period uses, so you cannot approve it for issue",
                    403,
                )
            if confirmed_by is not None and confirmed_by in reviewers:
                raise AppException(
                    "A table this period uses was confirmed by its preparer or "
                    "approver; another person must confirm it",
                    409,
                )
    models: tuple[Any, ...] = (PayItemRate, EmployeeBasicPay, EmployeeDeduction)
    for model in models:
        mine = await session.scalar(
            select(model.id)
            .where(
                model.organisation_id == period.organisation_id,
                model.created_by_user_id == actor.id,
                model.effective_from <= period.end_date,
                or_(
                    model.effective_to.is_(None),
                    model.effective_to >= period.start_date,
                ),
            )
            .limit(1)
        )
        if mine is not None:
            raise AppException(
                "You set a rate, basic pay or deduction in force in this period, "
                "so you cannot approve it for issue",
                403,
            )


async def refresh_table_state(
    session: AsyncSession, actor: User, period_id: uuid.UUID, *, token: str
) -> PayPeriod:
    """Bring a period's frozen table states up to date, before issue approval.

    A period approved while a table was provisional keeps that state on its
    deduction lines, so it could never be issued once the table is confirmed.
    This audited action copies each source table's current state onto the lines
    (state only; no figure changes). It needs the approve key and MFA, runs only
    while quantities are approved and the period is not issued, and the issue
    approval still applies every separation rule to the confirmed tables.
    """
    period = await access.lock_period(session, actor, period_id, access.APPROVE)
    await access.require_organisation_wide(
        session, actor, period.organisation_id, access.READ_AMOUNTS
    )
    await access.require_mfa(session, actor, token)
    await access.require_step_up(session, actor, token)
    if (
        period.status
        not in {PayPeriodStatus.APPROVED.value, PayPeriodStatus.EXPORTED.value}
        or period.issue_approved_at is not None
    ):
        raise AppException(
            "Table states refresh only for a period whose quantities are approved "
            "(not closed) and that has not been approved for issue",
            409,
        )
    if reason := await access.period_conflict(session, actor, period):
        raise AppException(reason.replace("approve or return", "refresh"), 403)
    if actor.id in await access.period_approvers(session, period):
        raise AppException(
            "Whoever approved this period's quantities cannot refresh its table states",
            403,
        )
    lines = list(
        (
            await session.execute(
                select(PayDeductionLine).where(PayDeductionLine.period_id == period.id)
            )
        ).scalars()
    )
    states = await _table_states(session, lines)
    changed = 0
    await session.execute(
        text("SELECT set_config('payroll.refresh_table_state', 'on', true)")
    )
    for line in lines:
        live = states.get((line.category, line.source_id))
        if live is not None and live != line.source_rule_state:
            await session.execute(
                update(PayDeductionLine)
                .where(PayDeductionLine.id == line.id)
                .values(source_rule_state=live)
            )
            changed += 1
    await audit_service.record_change(
        session,
        entity_type="pay_period",
        entity_id=str(period.id),
        record_type="pay_period_table_refresh",
        record_id=str(period.id),
        action="update",
        changes={"refreshed_lines": (None, changed)},
        organisation_id=period.organisation_id,
    )
    await session.commit()
    await session.refresh(period)
    logger.info(
        "Pay period table states refreshed",
        extra={"period_id": str(period.id), "lines": changed},
    )
    return period


# ── Table management (rates.manage + MFA; reads also with read.amounts) ────────


async def _require_reader(session: AsyncSession, actor: User, org: str) -> None:
    from .gross import _require_reader as reader

    await access.require_visible(session, actor, org)
    try:
        await reader(session, actor, org)
    except AppException:
        # Whoever may confirm a table may read it: nobody confirms blind.
        await access.require_organisation_wide(
            session, actor, org, access.TABLES_CONFIRM
        )


async def _require_writer(
    session: AsyncSession, actor: User, org: str, token: str
) -> None:
    await access.require_visible(session, actor, org)
    await access.require_organisation_wide(session, actor, org, access.RATES_MANAGE)
    await access.require_mfa(session, actor, token)
    await access.require_step_up(session, actor, token)
    await access.lock_organisation(session, org)


async def list_tables(
    session: AsyncSession, actor: User, org: str, *, token: str
) -> dict[str, Any]:
    await _require_reader(session, actor, org)
    await access.require_step_up(session, actor, token)
    return await tables_after_write(session, actor, org)


async def tables_after_write(
    session: AsyncSession, actor: User, org: str
) -> dict[str, Any]:
    """The tables, for echoing back what a rates manager just wrote (two-step
    already checked by the write); a plain read goes through ``list_tables``."""
    await _require_reader(session, actor, org)
    taxes = list(
        (
            await session.execute(
                select(TaxTable)
                .where(TaxTable.organisation_id == org)
                .order_by(TaxTable.effective_from)
            )
        ).scalars()
    )
    bands = defaultdict(list)
    for band in (
        await session.execute(
            select(TaxBand)
            .where(TaxBand.tax_table_id.in_([t.id for t in taxes]))
            .order_by(TaxBand.sort_order)
        )
    ).scalars():
        bands[band.tax_table_id].append(band)
    schemes = (
        await session.execute(
            select(SocialInsuranceScheme)
            .where(SocialInsuranceScheme.organisation_id == org)
            .order_by(SocialInsuranceScheme.effective_from)
        )
    ).scalars()
    types = (
        await session.execute(
            select(DeductionType)
            .where(DeductionType.organisation_id == org)
            .order_by(DeductionType.code)
        )
    ).scalars()
    tax_rows = [{**_row(t), "bands": [_row(b) for b in bands[t.id]]} for t in taxes]
    scheme_rows = [_row(s) for s in schemes]
    type_rows = [_row(d) for d in types]
    names = await _display_names(
        session,
        [
            user_id
            for row in [*tax_rows, *scheme_rows, *type_rows]
            for user_id in (row["created_by_user_id"], row["confirmed_by_user_id"])
        ],
    )
    return {
        "tax_tables": [_with_names(row, names) for row in tax_rows],
        "social_insurance": [_with_names(row, names) for row in scheme_rows],
        "deduction_types": [_with_names(row, names) for row in type_rows],
    }


def _row(record: Any) -> dict[str, Any]:
    return {c.key: getattr(record, c.key) for c in record.__table__.columns}


async def _display_names(
    session: AsyncSession, user_ids: list[uuid.UUID | None]
) -> dict[uuid.UUID, str]:
    """First and last name for each id; ids with no user (or no name) are left out."""
    wanted = {user_id for user_id in user_ids if user_id is not None}
    if not wanted:
        return {}
    result = await session.execute(
        select(
            User.id,
            func.trim(func.concat(User.first_name, " ", User.last_name)),
        ).where(User.id.in_(wanted))
    )
    return {user_id: name for user_id, name in result.all() if name}


def _with_names(row: dict[str, Any], names: dict[uuid.UUID, str]) -> dict[str, Any]:
    return {
        **row,
        "created_by_name": names.get(row["created_by_user_id"]),
        "confirmed_by_name": names.get(row["confirmed_by_user_id"]),
    }


async def table_row(session: AsyncSession, record: Any) -> dict[str, Any]:
    """One saved table in the list shape, with display names, for create responses."""
    row = _row(record)
    names = await _display_names(
        session, [row["created_by_user_id"], row["confirmed_by_user_id"]]
    )
    return _with_names(row, names)


async def _refuse_overlap(
    session: AsyncSession,
    model: Any,
    organisation_id: str,
    code: str,
    start: date,
    end: date | None,
) -> None:
    clash = await session.scalar(
        select(model.id)
        .where(
            model.organisation_id == organisation_id,
            model.code == code,
            model.effective_from <= (end or date.max),
            or_(model.effective_to.is_(None), model.effective_to >= start),
        )
        .limit(1)
    )
    if clash is not None:
        raise AppException(
            f"A {code} entry already covers some of these dates; end it first", 409
        )


def _check_band_widths(widths: list[int | None]) -> None:
    """Every band but the last has a width above zero; the last has none."""
    if not widths or widths[-1] is not None:
        raise AppException("The last tax band must have no upper limit", 400)
    for number, width in enumerate(widths[:-1], start=1):
        if width is None or width <= 0:
            raise AppException(
                f"Tax band {number} must have a width greater than zero", 400
            )


async def create_tax_table(
    session: AsyncSession, actor: User, payload: TaxTableCreate, *, token: str
) -> TaxTable:
    await _require_writer(session, actor, payload.organisation_id, token)
    _check_band_widths([band.width_minor for band in payload.bands])
    await _refuse_overlap(
        session,
        TaxTable,
        payload.organisation_id,
        payload.code,
        payload.effective_from,
        payload.effective_to,
    )
    table = TaxTable(
        **payload.model_dump(exclude={"bands", "method"}),
        method=payload.method.value,
        rule_state=TableState.PROVISIONAL.value,
        created_by_user_id=actor.id,
    )
    session.add(table)
    await session.flush()
    session.add_all(
        TaxBand(tax_table_id=table.id, sort_order=i, **band.model_dump())
        for i, band in enumerate(payload.bands, start=1)
    )
    await session.commit()
    await session.refresh(table)
    return table


async def create_scheme(
    session: AsyncSession,
    actor: User,
    payload: SocialInsuranceSchemeCreate,
    *,
    token: str,
) -> SocialInsuranceScheme:
    await _require_writer(session, actor, payload.organisation_id, token)
    await _refuse_overlap(
        session,
        SocialInsuranceScheme,
        payload.organisation_id,
        payload.code,
        payload.effective_from,
        payload.effective_to,
    )
    scheme = SocialInsuranceScheme(
        **payload.model_dump(),
        rule_state=TableState.PROVISIONAL.value,
        created_by_user_id=actor.id,
    )
    session.add(scheme)
    await session.commit()
    await session.refresh(scheme)
    return scheme


async def create_deduction_type(
    session: AsyncSession, actor: User, payload: DeductionTypeCreate, *, token: str
) -> DeductionType:
    await _require_writer(session, actor, payload.organisation_id, token)
    await _refuse_overlap(
        session,
        DeductionType,
        payload.organisation_id,
        payload.code,
        payload.effective_from,
        payload.effective_to,
    )
    kind = DeductionType(
        **payload.model_dump(exclude={"kind"}),
        kind=payload.kind.value,
        rule_state=TableState.PROVISIONAL.value,
        created_by_user_id=actor.id,
    )
    session.add(kind)
    await session.commit()
    await session.refresh(kind)
    return kind


async def set_table_state(
    session: AsyncSession,
    actor: User,
    kind: str,
    table_id: uuid.UUID,
    payload: TableStateUpdate,
    *,
    token: str,
) -> Any:
    model: Any = {
        "tax": TaxTable,
        "social-insurance": SocialInsuranceScheme,
        "deduction": DeductionType,
    }.get(kind)
    if model is None:
        raise NotFoundError("Unknown table kind")
    record: Any = await session.get(model, table_id)
    if record is None:
        raise NotFoundError("Table not found")
    await access.require_visible(session, actor, record.organisation_id)
    await access.require_organisation_wide(
        session, actor, record.organisation_id, access.TABLES_CONFIRM
    )
    await access.require_mfa(session, actor, token)
    await access.require_step_up(session, actor, token)
    if record.created_by_user_id == actor.id:
        raise AppException(
            "Someone other than the table's creator must confirm it", 403
        )
    await access.lock_organisation(session, record.organisation_id)
    await session.refresh(record)
    if kind == "tax" and payload.rule_state is not TableState.PROVISIONAL:
        stored = await session.scalars(
            select(TaxBand.width_minor)
            .where(TaxBand.tax_table_id == record.id)
            .order_by(TaxBand.sort_order)
        )
        _check_band_widths(list(stored))
    previous = record.rule_state
    transitions.set_table_state(
        record, payload.rule_state, confirmer_id=actor.id, at=utc_now()
    )
    # The original source note is provenance and is never rewritten.
    record.confirmation_note = payload.note
    await audit_service.record_change(
        session,
        entity_type="payroll_settings",
        entity_id=record.organisation_id,
        record_type=model.__tablename__,
        record_id=str(record.id),
        action="update",
        changes={"rule_state": (previous, record.rule_state)},
        organisation_id=record.organisation_id,
    )
    await session.commit()
    await session.refresh(record)
    return record


async def list_employee_deductions(
    session: AsyncSession,
    actor: User,
    org: str,
    user_id: uuid.UUID | None,
    *,
    token: str,
) -> list[EmployeeDeduction]:
    from .gross import _require_reader as require_amounts_reader

    # What each person pays is money data: confirming tables does not open it.
    await access.require_visible(session, actor, org)
    await require_amounts_reader(session, actor, org)
    await access.require_step_up(session, actor, token)
    statement = select(EmployeeDeduction).where(
        EmployeeDeduction.organisation_id == org
    )
    if user_id is not None:
        statement = statement.where(EmployeeDeduction.user_id == user_id)
    return list((await session.execute(statement)).scalars())


async def create_employee_deduction(
    session: AsyncSession, actor: User, payload: EmployeeDeductionCreate, *, token: str
) -> EmployeeDeduction:
    await _require_writer(session, actor, payload.organisation_id, token)
    kind = await session.get(DeductionType, payload.deduction_type_id)
    if kind is None or kind.organisation_id != payload.organisation_id:
        raise NotFoundError("Deduction type not found")
    employment = await session.scalar(
        select(EmploymentRecord.id).where(
            EmploymentRecord.user_id == payload.user_id,
            EmploymentRecord.organisation_id == payload.organisation_id,
        )
    )
    if employment is None:
        raise NotFoundError("Employee not found in this organisation")
    if payload.user_id == actor.id:
        raise AppException("You cannot set up your own deductions", 403)
    if payload.employee_amount_minor is not None and kind.kind != DeductionKind.FIXED:
        raise AppException("An employee amount is only used for a fixed deduction", 400)
    # An unsigned enrolment is never taken, so it does not stand in a signed one's way.
    unsigned_may_overlap = (
        [EmployeeDeduction.authorisation_reference.is_not(None)]
        if kind.requires_authorisation and payload.authorisation_reference
        else []
    )
    overlap = await session.scalar(
        select(EmployeeDeduction.id)
        .where(
            EmployeeDeduction.deduction_type_id == kind.id,
            EmployeeDeduction.user_id == payload.user_id,
            *unsigned_may_overlap,
            EmployeeDeduction.effective_from <= (payload.effective_to or date.max),
            or_(
                EmployeeDeduction.effective_to.is_(None),
                EmployeeDeduction.effective_to >= payload.effective_from,
            ),
        )
        .limit(1)
    )
    if overlap is not None:
        raise AppException(
            "This employee already has this deduction on some of those dates", 409
        )
    enrolment = EmployeeDeduction(
        **payload.model_dump(exclude={"authorisation_reference"}),
        created_by_user_id=actor.id,
    )
    if payload.authorisation_reference:
        enrolment.authorisation_reference = payload.authorisation_reference
        enrolment.authorised_at = utc_now()
        enrolment.authorised_by_user_id = actor.id
    session.add(enrolment)
    await session.commit()
    await session.refresh(enrolment)
    return enrolment


async def my_deductions(session: AsyncSession, actor: User) -> list[dict[str, Any]]:
    from src.auth.policy import require_permission

    require_permission(current_user=actor, permission_key=access.READ_SELF)
    rows = (
        await session.execute(
            select(EmployeeDeduction, DeductionType.code, DeductionType.name)
            .join(
                DeductionType, DeductionType.id == EmployeeDeduction.deduction_type_id
            )
            .where(EmployeeDeduction.user_id == actor.id)
            .order_by(EmployeeDeduction.effective_from.desc())
        )
    ).all()
    return [
        {
            "id": enrolment.id,
            "deduction_code": code,
            "deduction_name": name,
            "effective_from": enrolment.effective_from,
            "effective_to": enrolment.effective_to,
            "authorisation_reference": enrolment.authorisation_reference,
            "employee_confirmed_at": enrolment.employee_confirmed_at,
        }
        for enrolment, code, name in rows
    ]


async def confirm_my_deduction(
    session: AsyncSession, actor: User, deduction_id: uuid.UUID
) -> list[dict[str, Any]]:
    """The employee confirms a deduction set up for them (hr.payroll.read.self)."""
    from src.auth.policy import require_permission

    require_permission(current_user=actor, permission_key=access.READ_SELF)
    enrolment = await session.get(EmployeeDeduction, deduction_id)
    if enrolment is None or enrolment.user_id != actor.id:
        raise NotFoundError("Deduction not found")
    await access.lock_organisation(session, enrolment.organisation_id)
    await session.refresh(enrolment)
    if enrolment.authorisation_reference is None:
        raise AppException(
            "HR must record your signed authorisation before you confirm", 409
        )
    if enrolment.employee_confirmed_at is None:
        enrolment.employee_confirmed_at = utc_now()
        await session.commit()
    return await my_deductions(session, actor)
