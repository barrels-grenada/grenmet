"""A form that is sent again is stored once (absence, exchange, daily status)."""

import asyncio
import uuid
from typing import Any

import pytest
from httpx import AsyncClient, Response
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import (
    RoleAssignmentScope,
    User,
    UserRoleAssignment,
    UserRoleLink,
)
from src.hr.absentee.models import AbsenteeReport
from src.hr.dailystatus.models import StatusReport, StatusReportEntry
from src.hr.exchange.models import ShiftSwapRequest
from src.hr.filing import ERROR_FORM_ALREADY_SENT, ERROR_FORM_NOT_YOURS_NOW
from src.hr.models import EmploymentRecord
from src.hr.workflow.models import WorkflowInstance, WorkflowType
from src.idempotency import IdempotencyKey
from src.orm import Base
from tests.factories import (
    assign_role,
    make_department,
    make_ready_staff,
    make_role_with_permission,
    make_submission_setup,
    make_user,
)
from tests.hr.test_exchange_service import roster_for_exchange
from tests.utils.user import user_authentication_headers_async

type Form = tuple[str, type[Base], User, dict[str, Any]]


async def _count(db: AsyncSession, model: type[Base]) -> int:
    return (await db.scalar(select(func.count()).select_from(model))) or 0


async def _filer(
    db: AsyncSession, permission: str, workflow: WorkflowType
) -> tuple[User, str]:
    user = await make_user(db, password="password123")
    role, _ = await make_role_with_permission(db, permission)
    await assign_role(db, user=user, role=role)
    department = await make_department(db)
    await make_submission_setup(db, user, department.id, workflow)
    return user, department.id


async def _absence(db: AsyncSession) -> Form:
    user, department_id = await _filer(
        db, "absentee.report.create", WorkflowType.ABSENTEE_REPORT
    )
    return (
        "absentee-reports",
        AbsenteeReport,
        user,
        {
            "user_id": str(user.id),
            "department_id": department_id,
            "report_date": "2026-09-26",
            "reason": "TIME_OFF",
            "notes": "First answer",
        },
    )


async def _exchange(db: AsyncSession) -> Form:
    user, department_id = await _filer(
        db, "shift_swap.request.create.self", WorkflowType.SHIFT_SWAP
    )
    colleague = await make_user(db)
    await make_ready_staff(db, colleague, department_id)
    await roster_for_exchange(db, user, colleague, department_id)
    return (
        "shift-swaps",
        ShiftSwapRequest,
        user,
        {
            "counterpart_user_id": str(colleague.id),
            "department_id": department_id,
            "source_date": "2026-07-01",
            "source_shift_code": "D",
            "target_date": "2026-07-02",
            "target_shift_code": "N",
        },
    )


async def _status(db: AsyncSession) -> Form:
    user, department_id = await _filer(
        db, "status.report.create", WorkflowType.STATUS_REPORT
    )
    return (
        "status-reports",
        StatusReport,
        user,
        {
            "department_id": department_id,
            "report_date": "2026-09-26",
            "shift_code": "N",
            "all_personnel_reported_on_time": True,
            "affected_operations": False,
            "all_equipment_operational": True,
            "incident_reports_submitted": True,
            "entries": [{"user_id": str(user.id), "personnel_status": "PRESENT"}],
        },
    )


async def _send(
    client: AsyncClient, form: Form, key: str | None, **changes: Any
) -> Response:
    path, _model, user, payload = form
    headers = await user_authentication_headers_async(
        client=client, email=user.email, password="password123"
    )
    if key:
        headers = {**headers, "Idempotency-Key": key}
    return await client.post(
        f"/api/v1/hr/{path}", headers=headers, json={**payload, **changes}
    )


@pytest.mark.parametrize("make_form", [_absence, _exchange, _status])
async def test_sending_again_returns_the_first_form(
    db_async: AsyncSession, async_client: AsyncClient, make_form: Any
) -> None:
    form = await make_form(db_async)
    key = str(uuid.uuid4())

    first = await _send(async_client, form, key)
    again = await _send(async_client, form, key)

    assert first.status_code == 201, first.text
    assert again.status_code == 201, again.text
    assert again.json() == first.json()
    assert await _count(db_async, form[1]) == 1
    assert await _count(db_async, WorkflowInstance) == 1
    assert await _count(db_async, StatusReportEntry) == (form[1] is StatusReport)
    # The key keeps the id only, never an answer from the form.
    stored = await db_async.scalar(select(IdempotencyKey))
    assert stored is not None
    assert stored.response is not None
    assert list(stored.response) == ["id"]


async def test_the_same_key_with_other_answers_is_refused(
    db_async: AsyncSession, async_client: AsyncClient
) -> None:
    form = await _absence(db_async)
    key = str(uuid.uuid4())
    assert (await _send(async_client, form, key)).status_code == 201

    changed = await _send(async_client, form, key, notes="Second answer")

    assert changed.status_code == 409
    assert changed.json()["detail"] == ERROR_FORM_ALREADY_SENT
    assert await _count(db_async, AbsenteeReport) == 1


async def test_a_refused_form_can_be_repaired_and_sent_with_its_key(
    db_async: AsyncSession, async_client: AsyncClient
) -> None:
    form = await _absence(db_async)
    key = str(uuid.uuid4())

    refused = await _send(
        async_client, form, key, reason="UNCERTIFIED_SICK", notes=None
    )
    repaired = await _send(async_client, form, key)

    assert refused.status_code == 400
    assert repaired.status_code == 201, repaired.text
    assert await _count(db_async, AbsenteeReport) == 1


async def test_a_key_shows_nothing_to_somebody_else(
    db_async: AsyncSession, async_client: AsyncClient
) -> None:
    path, model, _user, payload = form = await _absence(db_async)
    key = str(uuid.uuid4())
    assert (await _send(async_client, form, key)).status_code == 201
    other = await make_user(db_async, password="password123")

    answer = await _send(async_client, (path, model, other, payload), key)

    assert answer.status_code == 403

    role, _ = await make_role_with_permission(db_async, "absentee.report.create")
    await assign_role(db_async, user=other, role=role)
    answer = await _send(async_client, (path, model, other, payload), key)
    assert answer.status_code == 409
    assert answer.json()["detail"] == ERROR_FORM_ALREADY_SENT


async def test_a_stored_form_is_not_shown_after_the_right_is_taken_away(
    db_async: AsyncSession, async_client: AsyncClient
) -> None:
    form = await _absence(db_async)
    key = str(uuid.uuid4())
    assert (await _send(async_client, form, key)).status_code == 201
    for held in (UserRoleAssignment, UserRoleLink):
        await db_async.execute(delete(held).where(held.user_id == form[2].id))
    await db_async.commit()

    assert (await _send(async_client, form, key)).status_code == 403


async def test_a_stored_form_is_not_shown_after_the_work_there_ended(
    db_async: AsyncSession, async_client: AsyncClient
) -> None:
    form = await _absence(db_async)
    key = str(uuid.uuid4())
    assert (await _send(async_client, form, key)).status_code == 201
    await db_async.execute(
        delete(EmploymentRecord).where(EmploymentRecord.user_id == form[2].id)
    )
    await db_async.commit()

    answer = await _send(async_client, form, key)

    assert answer.status_code == 403
    assert answer.json()["detail"] == ERROR_FORM_NOT_YOURS_NOW


async def test_a_role_there_shows_the_stored_form_without_employment(
    db_async: AsyncSession, async_client: AsyncClient
) -> None:
    form = await _absence(db_async)
    user, department_id = form[2], form[3]["department_id"]
    role, _ = await make_role_with_permission(db_async, "absentee.report.create")
    await assign_role(
        db_async,
        user=user,
        role=role,
        scope=RoleAssignmentScope.DEPARTMENT,
        department_id=department_id,
    )
    key = str(uuid.uuid4())
    first = await _send(async_client, form, key)
    assert first.status_code == 201
    await db_async.execute(
        delete(EmploymentRecord).where(EmploymentRecord.user_id == user.id)
    )
    await db_async.commit()

    again = await _send(async_client, form, key)

    assert again.status_code == 201, again.text
    assert again.json()["id"] == first.json()["id"]


async def test_two_sends_at_the_same_moment_store_one_form(
    db_async: AsyncSession, async_client: AsyncClient
) -> None:
    form = await _absence(db_async)
    key = str(uuid.uuid4())

    answers = await asyncio.gather(*(_send(async_client, form, key) for _ in range(2)))

    assert [answer.status_code for answer in answers] == [201, 201]
    assert answers[0].json()["id"] == answers[1].json()["id"]
    assert await _count(db_async, AbsenteeReport) == 1


async def test_without_a_key_each_request_is_a_form(
    db_async: AsyncSession, async_client: AsyncClient
) -> None:
    form = await _absence(db_async)
    for _ in range(2):
        assert (await _send(async_client, form, None)).status_code == 201
    assert await _count(db_async, AbsenteeReport) == 2
