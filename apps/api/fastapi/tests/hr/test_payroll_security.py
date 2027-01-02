"""Payroll security review fixes (slice 1): history scope, separation of duty."""

from datetime import date
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
from cryptography.fernet import Fernet
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.config import auth_settings
from src.auth.models import RoleAssignmentScope
from src.hr.payroll import export, service
from src.hr.payroll.models import PayPeriod
from src.hr.workflow.models import WorkflowStatus, WorkflowType
from tests.factories import make_user
from tests.hr.payroll_setup import (
    API,
    approval_setup,
    calendar_and_period,
    departments,
    employee_in,
    headers_for,
    lines,
    payroll_user,
    worked_shift,
)

SEPTEMBER = date(2026, 9, 1)


@pytest.fixture
def totp_keys(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        auth_settings, "AUTH_TOTP_ENCRYPTION_KEYS", [Fernet.generate_key().decode()]
    )


async def test_department_readers_never_read_payroll_history(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    ops, _, accounts = await departments(db_async)
    admin = await headers_for(db_async, await make_user(db_async, superuser=True))
    _, period_id = await calendar_and_period(
        async_client, admin, accounts.id, SEPTEMBER
    )
    reader = await payroll_user(
        db_async,
        "hr.payroll.read.department",
        "audit.view_sensitive",
        department_id=ops.id,
        scope=RoleAssignmentScope.DEPARTMENT,
        scoped_department=ops.id,
    )
    reader_headers = await headers_for(db_async, reader)
    for path in (
        f"/api/v1/audit/pay_period/{period_id}",
        "/api/v1/audit/payroll_settings/gaa",
    ):
        response = await async_client.get(path, headers=reader_headers)
        assert response.status_code == 403, path
    preparer = await payroll_user(db_async, "hr.payroll.prepare", department_id=ops.id)
    allowed = await async_client.get(
        f"/api/v1/audit/pay_period/{period_id}",
        headers=await headers_for(db_async, preparer),
    )
    assert allowed.status_code == 200, allowed.text


@pytest.mark.usefixtures("totp_keys")
async def test_separation_of_duty_and_hidden_reasons(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    ops, _, accounts = await departments(db_async)
    await approval_setup(db_async, accounts.id)
    employee = await employee_in(db_async, ops)
    await worked_shift(
        db_async,
        employee,
        ops,
        day=date(2026, 9, 8),
        arrive="2026-09-08T08:00:00-04:00",
        depart="2026-09-08T16:00:00-04:00",
    )
    preparer_user = await make_user(db_async, superuser=True)
    preparer = await headers_for(db_async, preparer_user)
    _, period_id = await calendar_and_period(
        async_client, preparer, accounts.id, SEPTEMBER
    )
    response = await async_client.post(
        f"{API}/periods/{period_id}/computation", headers=preparer
    )
    assert response.headers["cache-control"] == "no-store"
    # A second person adds a call-out, then tries to approve the period.
    helper_user = await make_user(db_async, superuser=True)
    helper = await headers_for(db_async, helper_user, mfa=True)
    items = (await async_client.get(f"{API}/items", headers=helper)).json()["data"]
    call_out = next(i for i in items if i["code"] == "CALL_OUT")
    added = await async_client.post(
        f"{API}/periods/{period_id}/lines",
        headers=helper,
        json={
            "user_id": str(employee.id),
            "pay_item_id": call_out["id"],
            "quantity": "1",
            "reason": "Recalled after the shift",
        },
    )
    assert added.status_code == 201, added.text
    own = await async_client.post(
        f"{API}/periods/{period_id}/lines",
        headers=helper,
        json={
            "user_id": str(helper_user.id),
            "pay_item_id": call_out["id"],
            "quantity": "1",
            "reason": "My own call-out",
        },
    )
    assert own.status_code == 403
    own_profile = await async_client.put(
        f"{API}/profiles/{helper_user.id}",
        headers=helper,
        json={"organisation_id": "gaa", "shift_worker": True},
    )
    assert own_profile.status_code == 403
    submitted = await async_client.post(
        f"{API}/periods/{period_id}/submission", headers=preparer
    )
    assert submitted.status_code == 200, submitted.text
    refused = await async_client.post(
        f"{API}/periods/{period_id}/approval",
        headers=helper,
        json={
            "workflow_instance_id": submitted.json()["period"]["workflow_instance_id"]
        },
    )
    assert refused.status_code == 403
    assert "added lines" in refused.json()["detail"]

    reader = await payroll_user(
        db_async,
        "hr.payroll.read.department",
        department_id=ops.id,
        scope=RoleAssignmentScope.DEPARTMENT,
        scoped_department=ops.id,
    )
    rows = await lines(async_client, await headers_for(db_async, reader), period_id)
    manual = [r for r in rows if r["line_kind"] == "MANUAL"]
    assert manual
    assert manual[0]["reason"] is None
    full = await lines(async_client, preparer, period_id)
    assert any(r["reason"] == "Recalled after the shift" for r in full)


async def test_finalize_only_moves_a_period_in_review() -> None:
    period = PayPeriod(
        calendar_id=None,
        organisation_id="gaa",
        start_date=SEPTEMBER,
        end_date=SEPTEMBER,
        status="OPEN",
    )
    instance: Any = SimpleNamespace(
        entity_id=period.id,
        workflow_type=WorkflowType.PAYROLL_RUN,
        status=WorkflowStatus.APPROVED,
    )

    async def scalar(_statement: object) -> PayPeriod:
        return period

    fake: Any = SimpleNamespace(scalar=scalar)
    period.workflow_instance_id = None
    instance.id = None
    with pytest.raises(service.PayrollConflictError):
        await service.finalize_review(fake, instance, period.id)


def test_download_names_are_sanitised() -> None:
    assert export.safe_filename('pay"; evil\r\n.csv') == "pay---evil--.csv"
    assert export.safe_filename("../../x") == "x"


@pytest.mark.usefixtures("totp_keys")
async def test_own_pay_and_changed_profiles_bar_approval(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    ops, _, accounts = await departments(db_async)
    await approval_setup(db_async, accounts.id)
    employee = await employee_in(db_async, ops)
    other = await employee_in(db_async, ops)
    await worked_shift(
        db_async,
        employee,
        ops,
        day=date(2026, 9, 8),
        arrive="2026-09-08T08:00:00-04:00",
        depart="2026-09-08T16:00:00-04:00",
    )
    preparer = await headers_for(db_async, await make_user(db_async, superuser=True))
    _, period_id = await calendar_and_period(
        async_client, preparer, accounts.id, SEPTEMBER
    )
    # An approver who has their own pay in the period is refused.
    employee.is_superuser = True
    await db_async.commit()
    own = await headers_for(db_async, employee, mfa=True)
    # Someone who changed the shift-worker default of the period's department.
    changer_user = await make_user(db_async, superuser=True)
    changer = await headers_for(db_async, changer_user, mfa=True)
    changed = await async_client.put(
        f"{API}/department-settings/{ops.id}",
        headers=changer,
        json={"shift_worker_default": True},
    )
    assert changed.status_code == 200, changed.text
    other_profile = await async_client.put(
        f"{API}/profiles/{other.id}",
        headers=changer,
        json={"organisation_id": "gaa", "shift_worker": True},
    )
    assert other_profile.status_code == 200
    await async_client.post(f"{API}/periods/{period_id}/computation", headers=preparer)
    submitted = await async_client.post(
        f"{API}/periods/{period_id}/submission", headers=preparer
    )
    assert submitted.status_code == 200, submitted.text
    decision = {
        "workflow_instance_id": submitted.json()["period"]["workflow_instance_id"]
    }
    for who, text in ((own, "your own pay"), (changer, "changed a pay profile")):
        for path, body in (("approval", {}), ("return", {"comments": "No thanks"})):
            refused = await async_client.post(
                f"{API}/periods/{period_id}/{path}",
                headers=who,
                json={**decision, **body},
            )
            assert refused.status_code == 403, (text, path, refused.text)
            assert text in refused.json()["detail"]
    clean = await headers_for(
        db_async, await make_user(db_async, superuser=True), mfa=True
    )
    approved = await async_client.post(
        f"{API}/periods/{period_id}/approval", headers=clean, json=decision
    )
    assert approved.status_code == 200, approved.text


@pytest.mark.usefixtures("totp_keys")
async def test_review_decisions_name_the_submission_the_reviewer_saw(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    _, _, accounts = await departments(db_async)
    await approval_setup(db_async, accounts.id)
    preparer = await headers_for(db_async, await make_user(db_async, superuser=True))
    reviewer = await headers_for(
        db_async, await make_user(db_async, superuser=True), mfa=True
    )
    _, period = await calendar_and_period(
        async_client, preparer, accounts.id, SEPTEMBER
    )
    path = f"{API}/periods/{period}"
    first = await async_client.post(f"{path}/submission", headers=preparer)
    assert first.status_code == 200, first.text
    old = first.json()["period"]["workflow_instance_id"]
    returned = await async_client.post(
        f"{path}/return",
        headers=reviewer,
        # An older page does not name the submission.
        json={"comments": "Check the period again"},
    )
    assert returned.status_code == 200, returned.text
    second = await async_client.post(f"{path}/submission", headers=preparer)
    assert second.status_code == 200, second.text
    current = second.json()["period"]["workflow_instance_id"]
    assert current != old
    for action, details in (("approval", {}), ("return", {"comments": "Please check"})):
        refused = await async_client.post(
            f"{path}/{action}",
            headers=reviewer,
            json={**details, "workflow_instance_id": old},
        )
        assert refused.status_code == 409, refused.text
        assert "submitted again" in refused.text
    approved = await async_client.post(
        f"{path}/approval", headers=reviewer, json={"workflow_instance_id": current}
    )
    assert approved.status_code == 200, approved.text


@pytest.mark.usefixtures("totp_keys")
@pytest.mark.parametrize("action", ["compute", "add", "remove"])
async def test_period_review_needs_someone_who_did_not_work_on_its_lines(
    async_client: httpx.AsyncClient, db_async: AsyncSession, action: str
) -> None:
    ops, _, accounts = await departments(db_async)
    await approval_setup(db_async, accounts.id)
    employee = await employee_in(db_async, ops)
    preparer = await headers_for(db_async, await make_user(db_async, superuser=True))
    helper = await headers_for(
        db_async, await make_user(db_async, superuser=True), mfa=True
    )
    _, period = await calendar_and_period(
        async_client, preparer, accounts.id, SEPTEMBER
    )
    path = f"{API}/periods/{period}"
    if action == "compute":
        computed = await async_client.post(f"{path}/computation", headers=helper)
        assert computed.status_code == 200, computed.text
    else:
        items = (
            await async_client.get(f"{API}/items?organisation_id=gaa", headers=preparer)
        ).json()
        call_out = next(item for item in items["data"] if item["code"] == "CALL_OUT")
        line = await async_client.post(
            f"{path}/lines",
            headers=helper if action == "add" else preparer,
            json={
                "user_id": str(employee.id),
                "pay_item_id": call_out["id"],
                "quantity": "1",
                "reason": "Approved call-out",
            },
        )
        assert line.status_code == 201, line.text
        if action == "remove":
            removed = await async_client.delete(
                f"{path}/lines/{line.json()['id']}", headers=helper
            )
            assert removed.status_code == 204, removed.text
    submitted = await async_client.post(f"{path}/submission", headers=preparer)
    assert submitted.status_code == 200, submitted.text
    detail = await async_client.get(path, headers=helper)
    assert detail.status_code == 200, detail.text
    assert detail.json()["prepared_by_caller"] is False
    assert detail.json()["review_blocked_by_caller"] is True
    assert detail.json()["allowed_actions"] == []
    assert detail.json()["line_count"] == (1 if action == "add" else 0)
    refused = await async_client.post(
        f"{path}/approval",
        headers=helper,
        json={
            "workflow_instance_id": submitted.json()["period"]["workflow_instance_id"]
        },
    )
    assert refused.status_code == 403, refused.text
    assert (
        "prepared or added lines" if action == "add" else "worked out or changed lines"
    ) in refused.text


async def test_recompute_stops_when_manual_bands_would_count_twice(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    from src.hr.payroll import overtime

    ops, _, accounts = await departments(db_async)
    employee = await employee_in(db_async, ops)
    admin = await headers_for(db_async, await make_user(db_async, superuser=True))
    _, period_id = await calendar_and_period(
        async_client, admin, accounts.id, SEPTEMBER
    )
    items = (await async_client.get(f"{API}/items", headers=admin)).json()["data"]
    band = next(i for i in items if i["code"] == "OT_TIME_AND_HALF")
    previous = overtime.install(overtime.PendingOvertimeBands())
    try:
        added = await async_client.post(
            f"{API}/periods/{period_id}/lines",
            headers=admin,
            json={
                "user_id": str(employee.id),
                "pay_item_id": band["id"],
                "quantity": "2",
                "reason": "Typed in before the roster computed bands",
            },
        )
        assert added.status_code == 201, added.text
    finally:
        overtime.install(previous)  # the department now computes bands
    refused = await async_client.post(
        f"{API}/periods/{period_id}/computation", headers=admin
    )
    assert refused.status_code == 409
    assert "duplicate" in refused.json()["detail"]
    removed = await async_client.delete(
        f"{API}/periods/{period_id}/lines/{added.json()['id']}", headers=admin
    )
    assert removed.status_code == 204
    again = await async_client.post(
        f"{API}/periods/{period_id}/computation", headers=admin
    )
    assert again.status_code == 200, again.text
