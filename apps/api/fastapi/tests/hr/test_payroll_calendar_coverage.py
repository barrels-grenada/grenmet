from datetime import date, timedelta
from decimal import Decimal
from typing import Any
from uuid import UUID

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.hr.leave.models import LeaveRequest, LeaveType
from src.hr.models import Department, EmploymentRecord, RequestStatus
from src.hr.payroll import coverage
from src.hr.payroll.models import (
    EmployeeBasicPay,
    EmployeePayProfile,
    PayCalendar,
    PayLine,
    PayPeriod,
    PayRun,
)
from tests.factories import make_user
from tests.hr.payroll_setup import (
    API,
    approval_setup,
    departments,
    employee_in,
    headers_for,
    lines,
    quantities,
    worked_shift,
)
from tests.hr.test_payroll_deductions import _fortnight_with_pay, _summary
from tests.hr.test_payroll_deductions import totp_keys as totp_keys


async def _period_on_monthly(
    client: httpx.AsyncClient,
    headers: dict[str, str],
    department: str,
    start: str,
    *,
    end: str | None = None,
    default: bool = False,
) -> tuple[str, str]:
    calendar = await client.post(
        f"{API}/calendars",
        headers=headers,
        json={
            "organisation_id": "gaa",
            "name": "Monthly",
            "approval_department_id": department,
            "frequency": "MONTHLY",
            "is_default": default,
        },
    )
    assert calendar.status_code == 201, calendar.text
    assert calendar.json()["is_default"] is default
    calendar_id = calendar.json()["id"]
    period = await client.post(
        f"{API}/periods",
        headers=headers,
        json={"calendar_id": calendar_id, "start_date": start, "end_date": end},
    )
    assert period.status_code == 201, period.text
    return calendar_id, period.json()["id"]


async def _fortnight_calendar(
    client: httpx.AsyncClient,
    headers: dict[str, str],
    department: str,
    name: str,
    *,
    default: bool = False,
) -> httpx.Response:
    return await client.post(
        f"{API}/calendars",
        headers=headers,
        json={
            "organisation_id": "gaa",
            "name": name,
            "approval_department_id": department,
            "frequency": "FORTNIGHTLY",
            "anchor_date": "2026-09-13",
            "is_default": default,
        },
    )


async def _open_period(
    client: httpx.AsyncClient, headers: dict[str, str], calendar: str, start: str
) -> str:
    response = await client.post(
        f"{API}/periods",
        headers=headers,
        json={"calendar_id": calendar, "start_date": start},
    )
    assert response.status_code == 201, response.text
    return str(response.json()["id"])


async def _compute(
    client: httpx.AsyncClient, headers: dict[str, str], period: str
) -> dict[str, Any]:
    response = await client.post(f"{API}/periods/{period}/computation", headers=headers)
    assert response.status_code == 200, response.text
    detail: dict[str, Any] = response.json()
    return detail


async def _submit(
    client: httpx.AsyncClient,
    headers: dict[str, str],
    period: str,
    version: str | None = None,
) -> dict[str, str]:
    response = await client.post(
        f"{API}/periods/{period}/submission",
        headers=headers,
        json={"warning_version": version},
    )
    assert response.status_code == 200, response.text
    return {"workflow_instance_id": response.json()["period"]["workflow_instance_id"]}


async def _approve(
    client: httpx.AsyncClient,
    headers: dict[str, str],
    reviewer: dict[str, str],
    period: str,
) -> None:
    detail = await _compute(client, headers, period)
    decision = await _submit(client, headers, period, detail["warning_version"])
    response = await client.post(
        f"{API}/periods/{period}/approval", headers=reviewer, json=decision
    )
    assert response.status_code == 200, response.text


@pytest.mark.usefixtures("totp_keys")
@pytest.mark.parametrize("return_first", [False, True])
async def test_overlapping_calendars_pay_each_salary_day_and_shift_once(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    return_first: bool,
) -> None:
    monkeypatch.setattr(coverage, "local_today", lambda: date(2026, 9, 26))
    admin, original, _, employee, _ = await _fortnight_with_pay(async_client, db_async)
    employment = await db_async.scalar(
        select(EmploymentRecord).where(EmploymentRecord.user_id == employee.id)
    )
    assert employment is not None
    ops = await db_async.get(Department, employment.department_id)
    assert ops is not None
    await worked_shift(
        db_async,
        employee,
        ops,
        day=date(2026, 9, 14),
        arrive="2026-09-14T08:00:00-04:00",
        depart="2026-09-14T16:00:00-04:00",
    )
    _, _, accounts = await departments(db_async)
    calendar, overlap = await _period_on_monthly(
        async_client, admin, accounts.id, "2026-09-01"
    )
    change = {"organisation_id": "gaa", "calendar_id": calendar}
    refused_open = await async_client.put(
        f"{API}/profiles/{employee.id}", headers=admin, json=change
    )
    assert refused_open.status_code == 409, refused_open.text
    assert "Finish this person's pay" in refused_open.text
    submitted = await async_client.post(
        f"{API}/periods/{original}/submission", headers=admin
    )
    assert submitted.status_code == 200, submitted.text
    decision = {
        "workflow_instance_id": submitted.json()["period"]["workflow_instance_id"]
    }
    reviewer = await headers_for(
        db_async, await make_user(db_async, superuser=True), mfa=True
    )
    refused_pending = await async_client.put(
        f"{API}/profiles/{employee.id}", headers=admin, json=change
    )
    assert refused_pending.status_code == 409, refused_pending.text
    if return_first:
        # A submitted period can already exist when the calendar assignment is loaded.
        db_async.add(
            EmployeePayProfile(
                user_id=employee.id, organisation_id="gaa", calendar_id=UUID(calendar)
            )
        )
        await db_async.commit()
        waiting = await async_client.post(
            f"{API}/periods/{overlap}/submission", headers=admin
        )
        assert waiting.status_code == 409, waiting.text
        assert "Wait for the pay period" in waiting.text
        returned = await async_client.post(
            f"{API}/periods/{original}/return",
            headers=reviewer,
            json={**decision, "comments": "Review the pay lines"},
        )
        assert returned.status_code == 200, returned.text
    else:
        approved = await async_client.post(
            f"{API}/periods/{original}/approval", headers=reviewer, json=decision
        )
        assert approved.status_code == 200, approved.text
        moved = await async_client.put(
            f"{API}/profiles/{employee.id}", headers=admin, json=change
        )
        assert moved.status_code == 200, moved.text
    computed = await async_client.post(
        f"{API}/periods/{overlap}/computation", headers=admin
    )
    assert computed.status_code == 200, computed.text
    rows = await lines(async_client, admin, overlap)
    assert any(row["source_type"] == "attendance" for row in rows) == return_first
    pay = (await _summary(async_client, admin, overlap))["employees"][0]
    assert pay["gross_minor"] == (520_000 if return_first else 277_333)


@pytest.mark.usefixtures("totp_keys")
async def test_calendar_move_requires_an_open_period_for_known_salary_days(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    admin, original, _, employee, _ = await _fortnight_with_pay(async_client, db_async)
    submitted = await async_client.post(
        f"{API}/periods/{original}/submission", headers=admin
    )
    assert submitted.status_code == 200, submitted.text
    reviewer = await headers_for(
        db_async, await make_user(db_async, superuser=True), mfa=True
    )
    approved = await async_client.post(
        f"{API}/periods/{original}/approval",
        headers=reviewer,
        json={
            "workflow_instance_id": submitted.json()["period"]["workflow_instance_id"]
        },
    )
    assert approved.status_code == 200, approved.text
    _, _, accounts = await departments(db_async)
    calendar, _ = await _period_on_monthly(
        async_client, admin, accounts.id, "2026-10-01"
    )
    moved = await async_client.put(
        f"{API}/profiles/{employee.id}",
        headers=admin,
        json={"organisation_id": "gaa", "calendar_id": calendar},
    )
    assert moved.status_code == 409, moved.text
    assert "2026-09-27 would be missed" in moved.text


@pytest.mark.usefixtures("totp_keys")
async def test_salary_warnings_require_acknowledging_the_current_dates(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    admin, period, _, employee, _ = await _fortnight_with_pay(async_client, db_async)
    employment = await db_async.scalar(
        select(EmploymentRecord).where(EmploymentRecord.user_id == employee.id)
    )
    assert employment is not None
    employment.start_date = date(2026, 9, 15)
    employment.end_date = date(2026, 9, 24)
    db_async.add(
        LeaveRequest(
            user_id=employee.id,
            department_id=employment.department_id,
            leave_type=LeaveType.WITHOUT_PAY,
            start_date=date(2026, 9, 17),
            end_date=date(2026, 9, 18),
            status=RequestStatus.APPROVED,
        )
    )
    await db_async.commit()
    done = await async_client.post(f"{API}/periods/{period}/computation", headers=admin)
    assert done.status_code == 200, done.text
    detail = done.json()
    warnings = " ".join(detail["warnings"])
    assert employee.first_name is not None
    assert employee.first_name in warnings
    assert "before starting work (2026-09-13, 2026-09-14)" in warnings
    assert "after leaving (2026-09-25, 2026-09-26)" in warnings
    assert "unpaid time from 2026-09-17 to 2026-09-18" in warnings
    refused = await async_client.post(
        f"{API}/periods/{period}/submission", headers=admin
    )
    assert refused.status_code == 409, refused.text
    stale = await async_client.post(
        f"{API}/periods/{period}/submission",
        headers=admin,
        json={"warning_version": "0" * 64},
    )
    assert stale.status_code == 409, stale.text
    submitted = await async_client.post(
        f"{API}/periods/{period}/submission",
        headers=admin,
        json={"warning_version": detail["warning_version"]},
    )
    assert submitted.status_code == 200, submitted.text
    assert (await _summary(async_client, admin, period))["employees"][0][
        "gross_minor"
    ] == 240_000
    entry = await db_async.scalar(
        select(AuditEntry).where(
            AuditEntry.entity_id == period,
            AuditEntry.record_type == "pay_period_warnings",
        )
    )
    assert entry is not None
    assert {change["field"]: change["new"] for change in entry.changes} == {
        "warning_count": 3,
        "warning_version": detail["warning_version"],
    }


@pytest.mark.usefixtures("totp_keys")
async def test_late_attendance_and_uncovered_salary_days_are_named_after_a_move(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    admin, original, _, employee, _ = await _fortnight_with_pay(async_client, db_async)
    submitted = await async_client.post(
        f"{API}/periods/{original}/submission", headers=admin
    )
    assert submitted.status_code == 200, submitted.text
    reviewer = await headers_for(
        db_async, await make_user(db_async, superuser=True), mfa=True
    )
    approved = await async_client.post(
        f"{API}/periods/{original}/approval",
        headers=reviewer,
        json={
            "workflow_instance_id": submitted.json()["period"]["workflow_instance_id"]
        },
    )
    assert approved.status_code == 200, approved.text
    _, _, accounts = await departments(db_async)
    calendar, _ = await _period_on_monthly(
        async_client, admin, accounts.id, "2026-09-01"
    )
    october = await async_client.post(
        f"{API}/periods",
        headers=admin,
        json={"calendar_id": calendar, "start_date": "2026-10-01"},
    )
    assert october.status_code == 201, october.text
    moved = await async_client.put(
        f"{API}/profiles/{employee.id}",
        headers=admin,
        json={"organisation_id": "gaa", "calendar_id": calendar},
    )
    assert moved.status_code == 200, moved.text
    employment = await db_async.scalar(
        select(EmploymentRecord).where(EmploymentRecord.user_id == employee.id)
    )
    assert employment is not None
    ops = await db_async.get(Department, employment.department_id)
    assert ops is not None
    await worked_shift(
        db_async,
        employee,
        ops,
        day=date(2026, 9, 23),
        arrive="2026-09-23T08:00:00-04:00",
        depart="2026-09-23T16:00:00-04:00",
    )
    period_id = october.json()["id"]
    computed = await async_client.post(
        f"{API}/periods/{period_id}/computation", headers=admin
    )
    assert computed.status_code == 200, computed.text
    warnings = " ".join(computed.json()["warnings"])
    assert "no salary line covers 2026-09-27" in warnings
    assert "no attendance line lists the approved shift on 2026-09-23" in warnings


@pytest.mark.usefixtures("totp_keys")
@pytest.mark.parametrize(
    ("change_default", "opened_ahead"), [(False, False), (True, False), (False, True)]
)
async def test_calendar_move_keeps_paid_shifts_on_the_original_calendar(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    change_default: bool,
    opened_ahead: bool,
) -> None:
    monkeypatch.setattr(coverage, "local_today", lambda: date(2026, 9, 26))
    admin, original, _, employee, _ = await _fortnight_with_pay(async_client, db_async)
    period = await db_async.get(PayPeriod, UUID(original))
    assert period is not None
    old = await db_async.get(PayCalendar, period.calendar_id)
    employment = await db_async.scalar(
        select(EmploymentRecord).where(EmploymentRecord.user_id == employee.id)
    )
    assert old is not None
    assert employment is not None
    ops = await db_async.get(Department, employment.department_id)
    assert ops is not None
    await worked_shift(
        db_async,
        employee,
        ops,
        day=date(2026, 9, 14),
        arrive="2026-09-14T08:00:00-04:00",
        depart="2026-09-14T16:00:00-04:00",
    )
    await _compute(async_client, admin, original)
    assert quantities(await lines(async_client, admin, original))["BASE"] == 8
    if change_default:
        refused = await _fortnight_calendar(
            async_client, admin, old.approval_department_id, "New default", default=True
        )
        assert refused.status_code == 409, refused.text
        assert "Finish this person's pay" in refused.text
    reviewer = await headers_for(
        db_async, await make_user(db_async, superuser=True), mfa=True
    )
    await _approve(async_client, admin, reviewer, original)
    next_old = None
    if opened_ahead:
        next_old = await _open_period(async_client, admin, str(old.id), "2026-09-27")
        assert len(await lines(async_client, admin, next_old)) == 0
    if change_default:
        moved = await _fortnight_calendar(
            async_client, admin, old.approval_department_id, "New default", default=True
        )
        assert moved.status_code == 201, moved.text
    else:
        new, _ = await _period_on_monthly(
            async_client, admin, old.approval_department_id, "2026-09-01"
        )
        moved = await async_client.put(
            f"{API}/profiles/{employee.id}",
            headers=admin,
            json={"organisation_id": "gaa", "calendar_id": new},
        )
        assert moved.status_code == 200, moved.text
    if next_old is None:
        next_old = await _open_period(async_client, admin, str(old.id), "2026-09-27")
    await _compute(async_client, admin, next_old)
    assert quantities(await lines(async_client, admin, next_old)) == {}
    assert quantities(await lines(async_client, admin, original))["BASE"] == 8


@pytest.mark.usefixtures("totp_keys")
async def test_late_replacement_is_paid_and_reviewed_only_once_across_calendars(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    ops, _, accounts = await departments(db_async)
    await approval_setup(db_async, accounts.id)
    employee = await employee_in(db_async, ops)
    admin = await headers_for(
        db_async, await make_user(db_async, superuser=True), mfa=True
    )
    reviewer = await headers_for(
        db_async, await make_user(db_async, superuser=True), mfa=True
    )
    a = await _fortnight_calendar(async_client, admin, accounts.id, "Calendar A")
    b = await _fortnight_calendar(async_client, admin, accounts.id, "Calendar B")
    assert a.status_code == b.status_code == 201
    a1 = await _open_period(async_client, admin, a.json()["id"], "2026-09-13")
    b1 = await _open_period(async_client, admin, b.json()["id"], "2026-09-13")
    basic = await async_client.post(
        f"{API}/basic-pay",
        headers=admin,
        json={
            "organisation_id": "gaa",
            "user_id": str(employee.id),
            "pay_basis": "HOURLY",
            "amount_minor": 2_000,
            "standard_monthly_hours": "160",
            "effective_from": "2026-09-13",
        },
    )
    assert basic.status_code == 201, basic.text
    tables = await async_client.get(
        f"{API}/statutory-tables?organisation_id=gaa", headers=admin
    )
    assert tables.status_code == 200, tables.text
    await _approve(async_client, admin, reviewer, a1)
    await _approve(async_client, admin, reviewer, b1)
    shift = await worked_shift(
        db_async,
        employee,
        ops,
        day=date(2026, 9, 14),
        arrive="2026-09-14T08:00:00-04:00",
        depart="2026-09-14T16:00:00-04:00",
    )
    a2 = await _open_period(async_client, admin, a.json()["id"], "2026-09-27")
    await _approve(async_client, admin, reviewer, a2)
    paid = await lines(async_client, admin, a2)
    assert {row["line_kind"] for row in paid} == {"REPLACEMENT"}
    assert quantities(paid) == {"BASE": 8}
    assert (await _summary(async_client, admin, a2))["employees"][0][
        "gross_minor"
    ] == 16_000
    b2 = await _open_period(async_client, admin, b.json()["id"], "2026-09-27")
    moved = await async_client.put(
        f"{API}/profiles/{employee.id}",
        headers=admin,
        json={"organisation_id": "gaa", "calendar_id": b.json()["id"]},
    )
    assert moved.status_code == 200, moved.text
    shift.revision += 1
    await db_async.commit()
    same_hours = await _compute(async_client, admin, b2)
    assert quantities(await lines(async_client, admin, b2)) == {}
    assert same_hours["warnings"] == []
    assert shift.departed_at is not None
    shift.departed_at -= timedelta(hours=2)
    shift.revision += 1
    await db_async.commit()
    revised = await _compute(async_client, admin, b2)
    assert revised["line_count"] == 0
    assert len(revised["warnings"]) == 1
    assert "check the revised shift on 2026-09-14" in revised["warnings"][0]

    # Load a submitted review snapshot containing its own replacement.
    decision = await _submit(async_client, admin, b2, revised["warning_version"])
    period = await db_async.get(PayPeriod, UUID(b2))
    original = await db_async.get(PayLine, UUID(str(paid[0]["id"])))
    run = await db_async.scalar(
        select(PayRun).where(PayRun.period_id == UUID(b2), PayRun.kind == "ADJUSTMENT")
    )
    assert period is not None
    assert original is not None
    assert run is not None
    period.status = "OPEN"
    await db_async.flush()
    db_async.add(
        PayLine(
            period_id=period.id,
            run_id=run.id,
            user_id=original.user_id,
            department_id=original.department_id,
            pay_item_id=original.pay_item_id,
            quantity=original.quantity,
            line_kind="REPLACEMENT",
            source_type="attendance",
            source_id=original.source_id,
            source_key=original.source_key,
            source_revision=original.source_revision,
            work_date=original.work_date,
            adjusts_period_id=UUID(b1),
            amount_minor=original.amount_minor,
        )
    )
    await db_async.flush()
    period.status = "IN_REVIEW"
    await db_async.commit()
    refused = await async_client.post(
        f"{API}/periods/{b2}/approval", headers=reviewer, json=decision
    )
    assert refused.status_code == 409, refused.text
    assert "already in the approved period starting 2026-09-27" in refused.text
    assert quantities(await lines(async_client, admin, b2)) == {"BASE": 8}


@pytest.mark.usefixtures("totp_keys")
@pytest.mark.parametrize("hired", [date(2026, 9, 1), date(2026, 9, 20)])
async def test_a_late_shift_is_named_for_somebody_never_paid_before_the_move(
    async_client: httpx.AsyncClient, db_async: AsyncSession, hired: date
) -> None:
    ops, _, accounts = await departments(db_async)
    await approval_setup(db_async, accounts.id)
    employee = await employee_in(db_async, ops)
    employment = await db_async.scalar(
        select(EmploymentRecord).where(EmploymentRecord.user_id == employee.id)
    )
    assert employment is not None
    employment.start_date = hired
    await db_async.commit()
    admin = await headers_for(
        db_async, await make_user(db_async, superuser=True), mfa=True
    )
    reviewer = await headers_for(
        db_async, await make_user(db_async, superuser=True), mfa=True
    )
    a = await _fortnight_calendar(async_client, admin, accounts.id, "Calendar A")
    b = await _fortnight_calendar(async_client, admin, accounts.id, "Calendar B")
    assert a.status_code == b.status_code == 201
    a1 = await _open_period(async_client, admin, a.json()["id"], "2026-09-13")
    await _approve(async_client, admin, reviewer, a1)
    assert await lines(async_client, admin, a1) == []
    moved = await async_client.put(
        f"{API}/profiles/{employee.id}",
        headers=admin,
        json={"organisation_id": "gaa", "calendar_id": b.json()["id"]},
    )
    assert moved.status_code == 200, moved.text
    await worked_shift(
        db_async,
        employee,
        ops,
        day=date(2026, 9, 21),
        arrive="2026-09-21T08:00:00-04:00",
        depart="2026-09-21T16:00:00-04:00",
    )
    b1 = await _open_period(async_client, admin, b.json()["id"], "2026-09-27")
    detail = await _compute(async_client, admin, b1)
    assert quantities(await lines(async_client, admin, b1)) == {}
    assert len(detail["warnings"]) == 1
    assert (
        "no attendance line lists the approved shift on 2026-09-21 at 08:00"
        in detail["warnings"][0]
    )


@pytest.mark.usefixtures("totp_keys")
async def test_withdrawn_approval_is_reversed_where_the_shift_was_paid(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    admin, original, _, employee, _ = await _fortnight_with_pay(async_client, db_async)
    period = await db_async.get(PayPeriod, UUID(original))
    employment = await db_async.scalar(
        select(EmploymentRecord).where(EmploymentRecord.user_id == employee.id)
    )
    assert period is not None
    assert employment is not None
    calendar_id = str(period.calendar_id)
    ops = await db_async.get(Department, employment.department_id)
    assert ops is not None
    shift = await worked_shift(
        db_async,
        employee,
        ops,
        day=date(2026, 9, 14),
        arrive="2026-09-14T08:00:00-04:00",
        depart="2026-09-14T16:00:00-04:00",
    )
    reviewer = await headers_for(
        db_async, await make_user(db_async, superuser=True), mfa=True
    )
    await _approve(async_client, admin, reviewer, original)
    assert quantities(await lines(async_client, admin, original))["BASE"] == 8

    _, _, accounts = await departments(db_async)
    await approval_setup(db_async, accounts.id)
    _, overlap = await _period_on_monthly(
        async_client, admin, accounts.id, "2026-09-01"
    )
    catalogue = await async_client.get(
        f"{API}/items?organisation_id=gaa", headers=admin
    )
    assert catalogue.status_code == 200, catalogue.text
    call_out = next(
        item for item in catalogue.json()["data"] if item["code"] == "CALL_OUT"
    )
    manual = await async_client.post(
        f"{API}/periods/{overlap}/lines",
        headers=admin,
        json={
            "user_id": str(employee.id),
            "pay_item_id": call_out["id"],
            "quantity": "1",
            "reason": "Approved call-out",
        },
    )
    assert manual.status_code == 201, manual.text
    await _approve(async_client, admin, reviewer, overlap)
    assert quantities(await lines(async_client, admin, overlap)) == {"CALL_OUT": 1}

    shift.workflow_instance_id = None
    await db_async.commit()
    next_period = await _open_period(async_client, admin, calendar_id, "2026-09-27")
    await _compute(async_client, admin, next_period)
    corrections = [
        row
        for row in await lines(async_client, admin, next_period)
        if row["line_kind"] == "REVERSAL"
    ]
    assert quantities(corrections) == {"BASE": -8}
    assert corrections[0]["adjusts_period_id"] == original


@pytest.mark.usefixtures("totp_keys")
@pytest.mark.parametrize("legacy", [False, True])
async def test_monthly_to_fortnight_move_mid_month_pays_each_salary_day_once(
    async_client: httpx.AsyncClient, db_async: AsyncSession, legacy: bool
) -> None:
    ops, _, accounts = await departments(db_async)
    await approval_setup(db_async, accounts.id)
    employee = await employee_in(db_async, ops)
    admin = await headers_for(
        db_async, await make_user(db_async, superuser=True), mfa=True
    )
    _, monthly = await _period_on_monthly(
        async_client, admin, accounts.id, "2026-09-01", end="2026-09-15", default=True
    )
    basic = await async_client.post(
        f"{API}/basic-pay",
        headers=admin,
        json={
            "organisation_id": "gaa",
            "user_id": str(employee.id),
            "pay_basis": "SALARIED",
            "amount_minor": 520_000,
            "standard_monthly_hours": "160",
            "effective_from": "2026-09-01",
        },
    )
    assert basic.status_code == 201, basic.text
    if legacy:
        await _compute(async_client, admin, monthly)
        row = await db_async.scalar(
            select(PayLine).where(PayLine.period_id == UUID(monthly))
        )
        period = await db_async.get(PayPeriod, UUID(monthly))
        assert row is not None
        assert period is not None
        assert row.quantity == Decimal("0.50")
        row.salary_days = None
        await db_async.flush()
        period.status = "APPROVED"
        await db_async.commit()
    else:
        reviewer = await headers_for(
            db_async, await make_user(db_async, superuser=True), mfa=True
        )
        await _approve(async_client, admin, reviewer, monthly)
    assert (await _summary(async_client, admin, monthly))["employees"][0][
        "gross_minor"
    ] == 260_000
    fortnight = await _fortnight_calendar(
        async_client, admin, accounts.id, "Fortnightly"
    )
    assert fortnight.status_code == 201, fortnight.text
    calendar_id = fortnight.json()["id"]
    new = await _open_period(async_client, admin, calendar_id, "2026-09-13")
    moved = await async_client.put(
        f"{API}/profiles/{employee.id}",
        headers=admin,
        json={"organisation_id": "gaa", "calendar_id": calendar_id},
    )
    assert moved.status_code == 200, moved.text
    detail = await _compute(async_client, admin, new)
    assert detail["warnings"] == []
    assert (await _summary(async_client, admin, new))["employees"][0][
        "gross_minor"
    ] == 188_571
    destination = await db_async.scalar(
        select(PayLine).where(PayLine.period_id == UUID(new))
    )
    assert destination is not None
    assert destination.salary_days == [date(2026, 9, day) for day in range(16, 27)]


@pytest.mark.usefixtures("totp_keys")
@pytest.mark.parametrize(
    ("hire", "earlier_period", "gap"),
    [
        (None, True, "2026-09-11, 2026-09-12"),
        (date(2026, 9, 12), True, "2026-09-12"),
        (None, False, None),
    ],
)
async def test_first_salary_period_names_earlier_uncovered_days(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    hire: date | None,
    earlier_period: bool,
    gap: str | None,
) -> None:
    admin, period, _, employee, _ = await _fortnight_with_pay(async_client, db_async)
    if earlier_period:
        _, _, accounts = await departments(db_async)
        await _period_on_monthly(
            async_client, admin, accounts.id, "2026-09-01", end="2026-09-10"
        )
    employment = await db_async.scalar(
        select(EmploymentRecord).where(EmploymentRecord.user_id == employee.id)
    )
    basic = await db_async.scalar(
        select(EmployeeBasicPay).where(EmployeeBasicPay.user_id == employee.id)
    )
    assert employment is not None
    assert basic is not None
    employment.start_date = hire
    basic.effective_from = date(2026, 9, 11)
    await db_async.commit()
    detail = await _compute(async_client, admin, period)
    if gap is None:
        assert detail["warnings"] == []
    else:
        assert len(detail["warnings"]) == 1
        assert f"no salary line covers {gap}." in detail["warnings"][0]
    assert (await _summary(async_client, admin, period))["employees"][0][
        "gross_minor"
    ] == 240_000


@pytest.mark.usefixtures("totp_keys")
@pytest.mark.parametrize("now_hourly", [False, True])
async def test_salaried_hours_are_not_paid_again_after_a_backdated_hourly_rate(
    async_client: httpx.AsyncClient, db_async: AsyncSession, now_hourly: bool
) -> None:
    admin, original, _, employee, _ = await _fortnight_with_pay(async_client, db_async)
    period = await db_async.get(PayPeriod, UUID(original))
    employment = await db_async.scalar(
        select(EmploymentRecord).where(EmploymentRecord.user_id == employee.id)
    )
    assert period is not None
    assert employment is not None
    calendar_id = str(period.calendar_id)
    ops = await db_async.get(Department, employment.department_id)
    assert ops is not None
    shift = await worked_shift(
        db_async,
        employee,
        ops,
        day=date(2026, 9, 14),
        arrive="2026-09-14T08:00:00-04:00",
        depart="2026-09-14T16:00:00-04:00",
    )
    reviewer = await headers_for(
        db_async, await make_user(db_async, superuser=True), mfa=True
    )
    await _approve(async_client, admin, reviewer, original)
    if now_hourly:
        changed = await async_client.post(
            f"{API}/basic-pay",
            headers=admin,
            json={
                "organisation_id": "gaa",
                "user_id": str(employee.id),
                "pay_basis": "HOURLY",
                "amount_minor": 2_000,
                "standard_monthly_hours": "160",
                "effective_from": "2026-09-14",
            },
        )
        assert changed.status_code == 201, changed.text
    assert shift.departed_at is not None
    shift.departed_at -= timedelta(hours=2)
    shift.revision += 1
    await db_async.commit()
    next_period = await _open_period(async_client, admin, calendar_id, "2026-09-27")
    await _compute(async_client, admin, next_period)
    corrections = [
        row
        for row in await lines(async_client, admin, next_period)
        if row["source_type"] == "attendance"
    ]
    assert {row["line_kind"] for row in corrections} == {"REVERSAL", "REPLACEMENT"}
    pay = (await _summary(async_client, admin, next_period))["employees"][0]
    assert pay["unpriced_line_count"] == (1 if now_hourly else 0)
