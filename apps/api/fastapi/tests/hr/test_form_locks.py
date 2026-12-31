"""An edit, a send and a delete of one form take turns: each waits for the one before it
and decides on what that one saved. Shift exchanges: ``test_exchange_participants.py``."""

import asyncio
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from typing import Any

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.database import async_session_factory
from src.exceptions import AppException
from src.hr.absentee import service as absentee
from src.hr.absentee.models import AbsenceReason, AbsenteeReport
from src.hr.absentee.schemas import AbsenteeReportCreate, AbsenteeReportSubmit
from src.hr.dailystatus import service as dailystatus
from src.hr.dailystatus.models import StatusReport
from src.hr.dailystatus.schemas import StatusReportCreate, StatusReportSubmit
from src.hr.leave import service as leave
from src.hr.leave.models import LeaveRequest, LeaveType
from src.hr.leave.schemas import LeaveRequestCreate, LeaveRequestSubmit
from src.hr.models import RequestStatus
from src.hr.parking import service as parking
from src.hr.parking.models import ParkingPermit
from src.hr.parking.schemas import ParkingPermitCreate, ParkingPermitSubmit
from src.hr.workflow.models import WorkflowType
from tests.factories import (
    assign_role,
    make_department,
    make_role_with_permission,
    make_submission_setup,
    make_user,
)
from tests.utils.lock_waits import wait_until_blocked

type Change = Callable[[AsyncSession, User, uuid.UUID, Any], Awaitable[object]]


@dataclass(frozen=True)
class Form:
    model: type[Any]
    workflow: WorkflowType
    key: str
    remark: str
    draft: Callable[[User, str], Any]
    create: Callable[..., Awaitable[Any]]
    changes: dict[str, Change]


LEAVE = Form(
    model=LeaveRequest,
    workflow=WorkflowType.LEAVE_REQUEST,
    key="leave.request.create.self",
    remark="reason",
    draft=lambda _user, department_id: LeaveRequestCreate(
        department_id=department_id,
        leave_type=LeaveType.VACATION,
        start_date=date(2026, 9, 1),
        end_date=date(2026, 9, 3),
        days_requested=Decimal("1"),
        as_draft=True,
    ),
    create=leave.create_leave_request,
    changes={
        "edit": lambda db, user, form_id, payload: leave.update_leave_request(
            session=db, current_user=user, leave_request_id=form_id, payload=payload
        ),
        "send": lambda db, user, form_id, _: leave.submit_leave_request(
            session=db,
            current_user=user,
            leave_request_id=form_id,
            payload=LeaveRequestSubmit(),
        ),
        "delete": lambda db, user, form_id, _: leave.delete_leave_request(
            session=db, current_user=user, leave_request_id=form_id
        ),
    },
)
ABSENCE = Form(
    model=AbsenteeReport,
    workflow=WorkflowType.ABSENTEE_REPORT,
    key="absentee.report.create",
    remark="notes",
    draft=lambda user, department_id: AbsenteeReportCreate(
        user_id=user.id,
        department_id=department_id,
        report_date=date(2026, 9, 1),
        reason=AbsenceReason.TIME_OFF,
        as_draft=True,
    ),
    create=absentee.create_absentee_report,
    changes={
        "edit": lambda db, user, form_id, payload: absentee.update_absentee_report(
            session=db, current_user=user, absentee_report_id=form_id, payload=payload
        ),
        "send": lambda db, user, form_id, _: absentee.submit_absentee_report(
            session=db,
            current_user=user,
            absentee_report_id=form_id,
            payload=AbsenteeReportSubmit(),
        ),
        "delete": lambda db, user, form_id, _: absentee.delete_absentee_report(
            session=db, current_user=user, absentee_report_id=form_id
        ),
    },
)
STATUS = Form(
    model=StatusReport,
    workflow=WorkflowType.STATUS_REPORT,
    key="status.report.create",
    remark="general_remarks",
    draft=lambda _user, department_id: StatusReportCreate(
        department_id=department_id,
        report_date=date(2026, 9, 1),
        shift_code="AM",
        as_draft=True,
    ),
    create=dailystatus.create_status_report,
    changes={
        "edit": lambda db, user, form_id, payload: dailystatus.update_status_report(
            session=db, current_user=user, report_id=form_id, payload=payload
        ),
        "send": lambda db, user, form_id, _: dailystatus.submit_status_report(
            session=db,
            current_user=user,
            status_report_id=form_id,
            payload=StatusReportSubmit(),
        ),
        "delete": lambda db, user, form_id, _: dailystatus.delete_status_report(
            session=db, current_user=user, report_id=form_id
        ),
    },
)
# A parking permit has no delete.
PARKING = Form(
    model=ParkingPermit,
    workflow=WorkflowType.PARKING_PERMIT,
    key="parking.permit.create",
    remark="company_name",
    draft=lambda user, department_id: ParkingPermitCreate(
        user_id=user.id,
        department_id=department_id,
        vehicle_registration_no="P1234",
        as_draft=True,
    ),
    create=parking.create_parking_permit,
    changes={
        "edit": lambda db, user, form_id, payload: parking.update_permit(
            session=db, current_user=user, permit_id=form_id, payload=payload
        ),
        "send": lambda db, user, form_id, _: parking.submit_permit(
            session=db,
            current_user=user,
            permit_id=form_id,
            payload=ParkingPermitSubmit(),
        ),
    },
)
NAMES = {"leave": LEAVE, "absence": ABSENCE, "status": STATUS, "parking": PARKING}
SENT_THEN = pytest.mark.parametrize(
    ("name", "change"),
    [(name, change) for name, form in NAMES.items() for change in form.changes],
)
DELETED_THEN = pytest.mark.parametrize(
    ("name", "change"),
    [
        (name, change)
        for name, form in NAMES.items()
        if "delete" in form.changes
        for change in form.changes
    ],
)


async def _draft(db: AsyncSession, form: Form) -> tuple[User, uuid.UUID, Any]:
    user = await make_user(db)
    department = await make_department(db)
    role, _ = await make_role_with_permission(db, form.key)
    await assign_role(db, user=user, role=role)
    await make_submission_setup(db, user, department.id, form.workflow)
    payload = form.draft(user, department.id)
    made = await form.create(session=db, current_user=user, payload=payload)
    saved = made[0] if isinstance(made, tuple) else made
    return user, saved.id, payload.model_copy(update={form.remark: "Too late"})


async def _saved(form: Form, form_id: uuid.UUID) -> Any:
    async with async_session_factory() as session:
        return await session.get(form.model, form_id)


@SENT_THEN
async def test_a_form_sent_in_one_tab_is_closed_in_the_other(
    db_async: AsyncSession, name: str, change: str
) -> None:
    form = NAMES[name]
    user, form_id, late = await _draft(db_async, form)
    async with async_session_factory() as other_tab:
        seen_as_draft = await other_tab.get(form.model, form_id)
        assert seen_as_draft is not None
        await form.changes["send"](db_async, user, form_id, None)

        with pytest.raises(AppException) as refused:
            await form.changes[change](other_tab, user, form_id, late)

    assert refused.value.status_code == 400
    saved = await _saved(form, form_id)
    assert saved.status == RequestStatus.SUBMITTED
    assert getattr(saved, form.remark) is None


@DELETED_THEN
async def test_a_form_deleted_in_one_tab_is_not_found_in_the_other(
    db_async: AsyncSession, name: str, change: str
) -> None:
    form = NAMES[name]
    user, form_id, late = await _draft(db_async, form)
    async with async_session_factory() as other_tab:
        seen_as_draft = await other_tab.get(form.model, form_id)
        assert seen_as_draft is not None
        await form.changes["delete"](db_async, user, form_id, None)

        with pytest.raises(AppException) as refused:
            await form.changes[change](other_tab, user, form_id, late)

    assert refused.value.status_code == 404


async def _while_another_tab_waits(
    db: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    first: Callable[[], Awaitable[object]],
    second: Callable[[AsyncSession], Awaitable[object]],
) -> asyncio.Task[object]:
    """Run ``first`` up to its save, let ``second`` reach the lock, then save."""
    save = db.commit
    waiting: list[asyncio.Task[object]] = []

    async def in_another_tab() -> object:
        async with async_session_factory() as other_tab:
            return await second(other_tab)

    async def save_while_the_other_waits() -> None:
        waiting.append(asyncio.create_task(in_another_tab()))
        await wait_until_blocked()
        await save()

    monkeypatch.setattr(db, "commit", save_while_the_other_waits)
    await first()
    [task] = waiting
    return task


@SENT_THEN
async def test_a_change_waits_for_a_send_in_progress_and_is_refused(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch, name: str, change: str
) -> None:
    form = NAMES[name]
    user, form_id, late = await _draft(db_async, form)
    waiting = await _while_another_tab_waits(
        db_async,
        monkeypatch,
        lambda: form.changes["send"](db_async, user, form_id, None),
        lambda other_tab: form.changes[change](other_tab, user, form_id, late),
    )

    with pytest.raises(AppException) as refused:
        await waiting

    assert refused.value.status_code == 400
    saved = await _saved(form, form_id)
    assert saved.status == RequestStatus.SUBMITTED
    assert getattr(saved, form.remark) is None


@DELETED_THEN
async def test_a_change_waits_for_a_delete_in_progress_and_finds_nothing(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch, name: str, change: str
) -> None:
    form = NAMES[name]
    user, form_id, late = await _draft(db_async, form)
    waiting = await _while_another_tab_waits(
        db_async,
        monkeypatch,
        lambda: form.changes["delete"](db_async, user, form_id, None),
        lambda other_tab: form.changes[change](other_tab, user, form_id, late),
    )

    with pytest.raises(AppException) as refused:
        await waiting

    assert refused.value.status_code == 404
    assert await _saved(form, form_id) is None
