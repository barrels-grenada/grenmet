"""Organisation-wide pay amount reads need a fresh step-up (#3934, owner 16 Dec 2026).

Synthetic people and amounts only. A person's own pay (own payslips, own deductions)
keeps needing two-step sign-in alone.
"""

import uuid
from datetime import date, timedelta

import httpx
import pytest
from cryptography.fernet import Fernet
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.config import auth_settings
from tests.auth.test_step_up import make_admin
from tests.factories import assign_role, make_role_with_permission, make_user
from tests.hr.payroll_setup import (
    API,
    calendar_and_period,
    departments,
    employee_in,
    headers_for,
    payroll_user,
)
from tests.hr.test_payroll_payslips import _issued_period

ORG = "organisation_id=gaa"
ORG_READS = (
    "/rates?" + ORG,
    "/basic-pay?" + ORG,
    "/statutory-tables?" + ORG,
    "/employee-deductions?" + ORG,
)
PERIOD_READS = ("/periods/{id}/amounts", "/periods/{id}/pay-summary")
pytestmark = pytest.mark.real_step_up
READ_KEYS = ("hr.payroll.read.amounts", "hr.payroll.read.department")


@pytest.fixture(autouse=True)
def totp_keys(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        auth_settings, "AUTH_TOTP_ENCRYPTION_KEYS", [Fernet.generate_key().decode()]
    )


async def _period(client: httpx.AsyncClient, db: AsyncSession) -> tuple[uuid.UUID, str]:
    _, _, accounts = await departments(db)
    owner = await headers_for(
        db,
        await payroll_user(
            db, *READ_KEYS, "hr.payroll.prepare", department_id=accounts.id
        ),
        mfa=True,
    )
    _, period_id = await calendar_and_period(
        client, owner, accounts.id, date(2026, 9, 1)
    )
    return accounts.id, period_id


def _paths(period_id: str) -> list[str]:
    return [*ORG_READS, *(p.format(id=period_id) for p in PERIOD_READS)]


async def test_holder_without_a_fresh_step_up_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    department_id, period_id = await _period(async_client, db_async)
    holder = await payroll_user(db_async, *READ_KEYS, department_id=department_id)
    for label, headers in (
        ("two-step only", await headers_for(db_async, holder, mfa=True, step_up=False)),
        (
            "stale step-up",
            await headers_for(
                db_async, holder, mfa=True, step_up_age=timedelta(minutes=30)
            ),
        ),
    ):
        for path in _paths(period_id):
            response = await async_client.get(f"{API}{path}", headers=headers)
            assert response.status_code == 403, (label, path, response.text)
            assert response.json()["code"] == "step_up_required", (label, path)


async def test_holder_with_a_fresh_step_up_reads(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    department_id, period_id = await _period(async_client, db_async)
    holder = await payroll_user(db_async, *READ_KEYS, department_id=department_id)
    headers = await headers_for(db_async, holder, mfa=True)
    for path in _paths(period_id):
        response = await async_client.get(f"{API}{path}", headers=headers)
        assert response.status_code == 200, (path, response.text)


async def test_a_code_given_in_operations_does_not_open_pay(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    """It is for Janitor access alone (#5225); the same code in GMS Admin opens pay."""
    _, period_id = await _period(async_client, db_async)
    ops = await make_admin(db_async, app_name="ops", stepped_up=True)
    portal = await make_admin(db_async, app_name="gaa-admin", stepped_up=True)
    for path in _paths(period_id):
        refused = await async_client.get(f"{API}{path}", headers=ops.headers)
        assert refused.status_code == 403, (path, refused.text)
        assert refused.json()["code"] == "step_up_required", path
        read = await async_client.get(f"{API}{path}", headers=portal.headers)
        assert read.status_code == 200, (path, read.text)


async def test_rates_manager_reading_needs_step_up_too(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    department_id, _ = await _period(async_client, db_async)
    manager = await payroll_user(
        db_async, "hr.payroll.rates.manage", department_id=department_id
    )
    plain = await headers_for(db_async, manager, mfa=True, step_up=False)
    for path in ("/rates?" + ORG, "/basic-pay?" + ORG):
        refused = await async_client.get(f"{API}{path}", headers=plain)
        assert refused.status_code == 403
        assert refused.json()["code"] == "step_up_required"
    stepped = await headers_for(db_async, manager, mfa=True)
    assert (
        await async_client.get(f"{API}/rates?{ORG}", headers=stepped)
    ).status_code == 200


async def test_a_person_without_the_key_is_refused_without_a_step_up_prompt(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    department_id, period_id = await _period(async_client, db_async)
    nobody = await payroll_user(
        db_async, "hr.payroll.read.department", department_id=department_id
    )
    headers = await headers_for(db_async, nobody, mfa=True)
    for path in _paths(period_id):
        response = await async_client.get(f"{API}{path}", headers=headers)
        assert response.status_code in {403, 404}, (path, response.text)
        assert response.json().get("code") != "step_up_required", path


async def test_own_pay_needs_two_step_sign_in_but_no_step_up(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    _, _, employee = await _issued_period(async_client, db_async)
    role, _ = await make_role_with_permission(db_async, "hr.payroll.read.self")
    await assign_role(db_async, user=employee, role=role)
    own = await headers_for(db_async, employee, mfa=True, step_up=False)
    for path in ("/me/payslips", "/me/deductions"):
        response = await async_client.get(f"{API}{path}", headers=own)
        assert response.status_code == 200, (path, response.text)
    [slip] = (await async_client.get(f"{API}/me/payslips", headers=own)).json()["data"]
    pdf = await async_client.get(f"{API}/payslips/{slip['id']}/pdf", headers=own)
    assert pdf.status_code == 200, pdf.text


async def test_everyone_elses_payslips_need_a_step_up(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    _, period_id, _ = await _issued_period(async_client, db_async)
    reader = await payroll_user(
        db_async, *READ_KEYS, department_id=(await departments(db_async))[2].id
    )
    plain = await headers_for(db_async, reader, mfa=True, step_up=False)
    listed = await async_client.get(
        f"{API}/periods/{period_id}/payslips", headers=plain
    )
    assert listed.status_code == 403
    assert listed.json()["code"] == "step_up_required"
    stepped = await headers_for(db_async, reader, mfa=True)
    ok = await async_client.get(f"{API}/periods/{period_id}/payslips", headers=stepped)
    assert ok.status_code == 200, ok.text
    [slip] = ok.json()["data"]
    refused = await async_client.get(f"{API}/payslips/{slip['id']}/pdf", headers=plain)
    assert refused.status_code == 403
    assert refused.json()["code"] == "step_up_required"
    pdf = await async_client.get(f"{API}/payslips/{slip['id']}/pdf", headers=stepped)
    assert pdf.status_code == 200, pdf.text


@pytest.mark.parametrize("file", ["bank-transfer.csv", "gl-journal.csv"])
async def test_payroll_exports_need_a_step_up(
    async_client: httpx.AsyncClient, db_async: AsyncSession, file: str
) -> None:
    _, period_id, _ = await _issued_period(async_client, db_async)
    exporter = await make_user(db_async, superuser=True)
    plain = await headers_for(db_async, exporter, mfa=True, step_up=False)
    refused = await async_client.post(
        f"{API}/periods/{period_id}/{file}", headers=plain
    )
    assert refused.status_code == 403, refused.text
    assert refused.json()["code"] == "step_up_required"
    stepped = await headers_for(db_async, exporter, mfa=True)
    allowed = await async_client.post(
        f"{API}/periods/{period_id}/{file}", headers=stepped
    )
    assert allowed.status_code == 200, allowed.text
    assert allowed.headers["content-type"].startswith("text/csv")


async def _writes(
    client: httpx.AsyncClient, db: AsyncSession
) -> list[tuple[str, str, dict[str, object]]]:
    """Every change of an amount, a table or the pay files, with a body that is right."""
    ops, _, accounts = await departments(db)
    employee = await employee_in(db, ops)
    owner = await headers_for(db, await make_user(db, superuser=True), mfa=True)
    _, period_id = await calendar_and_period(
        client, owner, accounts.id, date(2026, 9, 1)
    )
    tables = (await client.get(f"{API}/statutory-tables?{ORG}", headers=owner)).json()
    items = (await client.get(f"{API}/items?{ORG}", headers=owner)).json()["data"]
    item = next(i["id"] for i in items if i["method"] != "BASIC_SALARY")
    dated = {"organisation_id": "gaa", "effective_from": "2031-01-01"}
    named = {**dated, "code": "STEPUP", "name": "Synthetic"}
    return [
        (
            "POST",
            "/basic-pay",
            {
                **dated,
                "user_id": str(employee.id),
                "pay_basis": "SALARIED",
                "amount_minor": 100_000,
                "standard_monthly_hours": "160",
            },
        ),
        (
            "POST",
            "/rates",
            {
                "pay_item_id": item,
                "rate_kind": "HOURLY_MULTIPLIER",
                "multiplier": "1.5",
                "effective_from": "2031-01-01",
            },
        ),
        (
            "POST",
            "/tax-tables",
            {**named, "annual_allowance_minor": 0, "bands": [{"rate": "0.1"}]},
        ),
        (
            "POST",
            "/social-insurance-schemes",
            {
                **named,
                "employee_rate": "0.05",
                "employer_rate": "0.05",
                "monthly_ceiling_minor": 1,
                "weekly_ceiling_minor": 1,
            },
        ),
        (
            "POST",
            "/deduction-types",
            {**named, "kind": "FIXED", "employee_amount_minor": 1},
        ),
        (
            "PUT",
            f"/statutory-tables/tax/{tables['tax_tables'][0]['id']}/state",
            {"rule_state": "CONFIRMED", "note": "Checked, synthetic"},
        ),
        (
            "POST",
            "/employee-deductions",
            {
                **dated,
                "user_id": str(employee.id),
                "deduction_type_id": tables["deduction_types"][0]["id"],
            },
        ),
        (
            "PUT",
            "/export-settings",
            {
                "organisation_id": "gaa",
                "bank_columns": ["employee_name"],
                "gl_accounts": {},
            },
        ),
        ("POST", f"/periods/{period_id}/issue-approval", {}),
        ("POST", f"/periods/{period_id}/table-state-refresh", {}),
    ]


async def test_changing_pay_needs_a_step_up_as_reading_it_does(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    writes = await _writes(async_client, db_async)
    holder = await make_user(db_async, superuser=True)
    stale = await headers_for(
        db_async, holder, mfa=True, step_up_age=timedelta(minutes=30)
    )
    for method, path, body in writes:
        refused = await async_client.request(
            method, f"{API}{path}", headers=stale, json=body
        )
        assert refused.status_code == 403, (path, refused.text)
        assert refused.json()["code"] == "step_up_required", path
    # Refused, so not saved: the same bodies are taken with a fresh code, and only once.
    fresh = await headers_for(db_async, holder, mfa=True)
    for method, path, body in writes:
        if path.startswith("/periods/"):
            continue  # open still, so refused for another reason
        saved = await async_client.request(
            method, f"{API}{path}", headers=fresh, json=body
        )
        assert saved.status_code in {200, 201}, (path, saved.text)


async def test_changing_pay_without_the_key_never_asks_for_a_code(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    writes = await _writes(async_client, db_async)
    reader = await payroll_user(
        db_async,
        "hr.payroll.read.amounts",
        department_id=(await departments(db_async))[2].id,
    )
    headers = await headers_for(db_async, reader, mfa=True, step_up=False)
    for method, path, body in writes:
        refused = await async_client.request(
            method, f"{API}{path}", headers=headers, json=body
        )
        assert refused.status_code == 403, (path, refused.text)
        assert "code" not in refused.json() or (
            refused.json()["code"] != "step_up_required"
        ), path
