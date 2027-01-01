from datetime import date
from uuid import UUID

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.hr.leave.models import LeaveRequest, LeaveType
from src.hr.models import Department, EmploymentRecord, RequestStatus
from src.hr.payroll.models import EmployeePayProfile
from tests.factories import make_user
from tests.hr.payroll_setup import API, departments, headers_for, lines, worked_shift
from tests.hr.test_payroll_deductions import _fortnight_with_pay, _summary
from tests.hr.test_payroll_deductions import totp_keys as totp_keys


async def _period_on_monthly(
    client: httpx.AsyncClient, headers: dict[str, str], department: str, start: str
) -> tuple[str, str]:
    calendar = await client.post(
        f"{API}/calendars",
        headers=headers,
        json={
            "organisation_id": "gaa",
            "name": "Monthly",
            "approval_department_id": department,
            "frequency": "MONTHLY",
        },
    )
    assert calendar.status_code == 201, calendar.text
    calendar_id = calendar.json()["id"]
    period = await client.post(
        f"{API}/periods",
        headers=headers,
        json={"calendar_id": calendar_id, "start_date": start},
    )
    assert period.status_code == 201, period.text
    return calendar_id, period.json()["id"]


@pytest.mark.usefixtures("totp_keys")
@pytest.mark.parametrize("return_first", [False, True])
async def test_overlapping_calendars_pay_each_salary_day_and_shift_once(
    async_client: httpx.AsyncClient, db_async: AsyncSession, return_first: bool
) -> None:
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
