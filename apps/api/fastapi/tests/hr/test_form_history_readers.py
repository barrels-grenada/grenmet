"""The history of a form is read like the form itself: by the department it was filed in,
and by the people on its own approval while they may open that approval."""

import uuid
from collections.abc import Callable
from datetime import date, timedelta

import httpx
import pytest
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import service as audit_service
from src.audit.schemas import AuditChangePublic
from src.auth.models import RoleAssignmentScope, User
from src.config import settings
from src.exceptions import AppException, AuthorizationError
from src.hr.absentee.models import AbsenteeReport
from src.hr.attendance import service as attendance
from src.hr.attendance.models import AttendanceCorrection, AttendanceRecord
from src.hr.dailystatus.models import StatusReport
from src.hr.leave.models import LeaveRequest, LeaveType
from src.hr.models import (
    EmploymentRecord,
    EmploymentStatus,
    Organisation,
    RequestStatus,
)
from src.hr.parking.models import ParkingPermit
from src.hr.roster.models import RosterAssignment, WorkerType
from src.hr.roster.rule_service import update_rule_profile
from src.hr.roster.schemas import RosterRuleProfileUpdate
from src.hr.timesheet.models import Timesheet
from src.hr.timesheet.service import read_timesheet_details
from src.hr.workflow.models import (
    WorkflowInstance,
    WorkflowStatus,
    WorkflowStepInstance,
)
from src.hr.workflow.service import (
    FORM_BACKED_ENTITY_TYPES,
    read_workflow_instance_details,
)
from src.utils.timezones import local_today
from tests.factories import (
    assign_role,
    make_department,
    make_employee,
    make_role_with_permission,
    make_user,
)
from tests.hr.test_attendance import payload, setup_shift
from tests.utils.user import user_authentication_headers_async


async def _history(
    db: AsyncSession, actor: User, entity_type: str, entity_id: uuid.UUID
) -> list[AuditChangePublic] | None:
    """Every recorded change, or None when the history is refused."""
    try:
        page = await audit_service.list_history(
            session=db, actor=actor, entity_type=entity_type, entity_id=str(entity_id)
        )
    except AuthorizationError:
        return None
    assert page.data
    return [change for entry in page.data for change in entry.changes]


async def _reader(db: AsyncSession, department_id: str, *keys: str) -> User:
    user = await make_user(db)
    employment = await make_employee(db, user=user, department_id=department_id)
    role, _ = await make_role_with_permission(db, *keys)
    await assign_role(
        db,
        user=user,
        role=role,
        scope=RoleAssignmentScope.DEPARTMENT,
        department_id=department_id,
        organisation_id=employment.organisation_id,
    )
    return user


async def _attendance(db: AsyncSession) -> tuple[User, AttendanceRecord]:
    employee, assignment = await setup_shift(db)
    record = await attendance.save_attendance(
        session=db, current_user=employee, payload=payload(assignment)
    )
    return employee, record


async def test_history_stays_with_the_department_the_form_was_filed_in(
    db_async: AsyncSession,
) -> None:
    employee, record = await _attendance(db_async)
    first = record.department_id
    report = StatusReport(
        department_id=first,
        report_date=date(2026, 9, 26),
        shift_code="N",
        submitted_by_user_id=employee.id,
        incident_explanation="Synthetic incident",
    )
    timesheet = Timesheet(
        user_id=employee.id,
        department_id=first,
        period_start=date(2026, 9, 1),
        period_end=date(2026, 9, 30),
    )
    db_async.add_all([report, timesheet])
    await db_async.commit()
    forms = {
        "status_report": report.id,
        "attendance": record.id,
        "timesheet": timesheet.id,
    }
    second = (await make_department(db_async)).id
    keys = ("status.report.read", "timesheet.read.department")
    old_reader = await _reader(db_async, first, *keys)
    new_reader = await _reader(db_async, second, *keys)
    await db_async.execute(
        update(EmploymentRecord)
        .where(EmploymentRecord.user_id == employee.id)
        .values(department_id=second)
    )
    await db_async.commit()

    readable = {
        form: [
            await _history(db_async, actor, form, form_id) is not None
            for actor in (employee, old_reader, new_reader)
        ]
        for form, form_id in forms.items()
    }

    assert readable == {
        "status_report": [True, True, False],
        "attendance": [True, True, False],
        "timesheet": [True, True, False],
    }


async def _may_review(db: AsyncSession, actor: User, record_id: uuid.UUID) -> bool:
    try:
        await attendance.read_review(
            session=db, current_user=actor, attendance_id=record_id, correction_id=None
        )
    except AppException as exc:
        if exc.status_code != 403:
            raise
        return False
    return True


@pytest.mark.parametrize(
    ("last_day", "status"),
    [
        (-1, EmploymentStatus.ACTIVE),
        (None, EmploymentStatus.TERMINATED),
        (None, EmploymentStatus.INACTIVE),
    ],
    ids=["day after the last day", "ended", "paused"],
)
async def test_a_named_approver_reads_attendance_only_while_they_work_there(
    db_async: AsyncSession, last_day: int | None, status: EmploymentStatus
) -> None:
    employee, record = await _attendance(db_async)
    record_id = record.id
    await attendance.submit_attendance(
        session=db_async,
        current_user=employee,
        attendance_id=record_id,
        expected_revision=1,
    )
    approver = await make_user(db_async)
    employment = await make_employee(
        db_async, user=approver, department_id=record.department_id
    )
    role, _ = await make_role_with_permission(db_async, "workflow.instance.view")
    await assign_role(db_async, user=approver, role=role)
    step = await db_async.scalar(
        select(WorkflowStepInstance).where(
            WorkflowStepInstance.workflow_instance_id == record.workflow_instance_id
        )
    )
    assert step is not None
    step.required_role_id, step.required_user_id = None, approver.id
    await db_async.commit()

    assert await _may_review(db_async, approver, record_id)
    assert await _history(db_async, approver, "attendance", record_id) is not None

    employment.end_date = (
        local_today() + timedelta(days=last_day) if last_day is not None else None
    )
    employment.status = status
    await db_async.commit()

    assert not await _may_review(db_async, approver, record_id)
    assert await _history(db_async, approver, "attendance", record_id) is None


@pytest.mark.parametrize(
    "status", [EmploymentStatus.TERMINATED, EmploymentStatus.INACTIVE]
)
async def test_whoever_approved_a_step_reads_its_history_only_while_they_work_there(
    db_async: AsyncSession, status: EmploymentStatus
) -> None:
    """Recorded as the approver of a role's step, not named for it."""
    employee, record = await _attendance(db_async)
    record_id = record.id
    await attendance.submit_attendance(
        session=db_async,
        current_user=employee,
        attendance_id=record_id,
        expected_revision=1,
    )
    approver = await _reader(db_async, record.department_id, "workflow.instance.view")
    step = await db_async.scalar(
        select(WorkflowStepInstance).where(
            WorkflowStepInstance.workflow_instance_id == record.workflow_instance_id
        )
    )
    assert step is not None
    step.approver_user_id = approver.id
    await db_async.commit()
    assert await _history(db_async, approver, "attendance", record_id) is not None

    await db_async.execute(
        update(EmploymentRecord)
        .where(EmploymentRecord.user_id == approver.id)
        .values(status=status)
    )
    await db_async.commit()

    assert await _history(db_async, approver, "attendance", record_id) is None


async def _in_approval(
    db: AsyncSession,
) -> tuple[User, AttendanceRecord, WorkflowInstance, WorkflowStepInstance]:
    employee, record = await _attendance(db)
    await attendance.submit_attendance(
        session=db,
        current_user=employee,
        attendance_id=record.id,
        expected_revision=1,
    )
    approval = await db.get(WorkflowInstance, record.workflow_instance_id)
    step = await db.scalar(
        select(WorkflowStepInstance).where(
            WorkflowStepInstance.workflow_instance_id == record.workflow_instance_id
        )
    )
    assert approval is not None
    assert step is not None
    return employee, record, approval, step


async def _approval_for(
    db: AsyncSession,
    like: WorkflowInstance,
    reviewer: User,
    *,
    entity_type: str,
    entity_id: uuid.UUID,
    department_id: str,
) -> WorkflowInstance:
    """A pending approval of the same template that names ``reviewer``."""
    approval = WorkflowInstance(
        workflow_template_id=like.workflow_template_id,
        department_id=department_id,
        workflow_type=like.workflow_type,
        entity_type=entity_type,
        entity_id=entity_id,
        requested_by_user_id=like.requested_by_user_id,
        status=WorkflowStatus.PENDING,
        current_step_order=1,
    )
    db.add(approval)
    await db.flush()
    db.add(
        WorkflowStepInstance(
            workflow_instance_id=approval.id,
            step_order=1,
            required_user_id=reviewer.id,
            required_scope=RoleAssignmentScope.ALL,
            is_required=True,
        )
    )
    await db.commit()
    return approval


async def _may_open_timesheet(
    db: AsyncSession, actor: User, timesheet_id: uuid.UUID
) -> bool:
    try:
        await read_timesheet_details(
            session=db, current_user=actor, timesheet_id=timesheet_id
        )
    except AppException:
        return False
    return True


async def _may_open(db: AsyncSession, actor: User, approval_id: uuid.UUID) -> bool:
    try:
        await read_workflow_instance_details(
            session=db, workflow_instance_id=approval_id, current_user=actor
        )
    except AppException as exc:
        if exc.status_code != 403:
            raise
        return False
    return True


@pytest.mark.parametrize("on_the_step", ["required_user_id", "approver_user_id"])
async def test_an_approver_reads_the_history_only_while_the_approval_opens(
    db_async: AsyncSession, on_the_step: str
) -> None:
    """Still employed, but no longer allowed to look at approvals."""
    _, record, approval, step = await _in_approval(db_async)
    record_id, approval_id = record.id, approval.id
    department_id = record.department_id
    view = "workflow.instance.view"
    approver = await _reader(db_async, department_id, view, "roster.view")
    if on_the_step == "required_user_id":
        step.required_role_id = None
    setattr(step, on_the_step, approver.id)
    await db_async.commit()
    assert await _may_open(db_async, approver, approval_id)
    assert await _history(db_async, approver, "attendance", record_id) is not None

    [role] = approver.roles
    role.permissions = [held for held in role.permissions if held.key != view]
    await db_async.commit()

    assert not await _may_open(db_async, approver, approval_id)
    assert await _history(db_async, approver, "attendance", record_id) is None


async def test_an_edited_form_leaves_the_reviewer_who_returned_it(
    db_async: AsyncSession,
) -> None:
    employee, record, approval, step = await _in_approval(db_async)
    record_id = record.id
    reviewer = await _reader(db_async, record.department_id, "workflow.instance.view")
    step.required_role_id, step.required_user_id = None, reviewer.id
    approval.status = WorkflowStatus.RETURNED
    await db_async.commit()
    assert await _history(db_async, reviewer, "attendance", record_id) is not None

    shift = await db_async.get(RosterAssignment, record.roster_assignment_id)
    assert shift is not None
    await attendance.save_attendance(
        session=db_async,
        current_user=employee,
        payload=payload(shift, break_minutes=45, expected_revision=record.revision),
    )

    assert await _history(db_async, reviewer, "attendance", record_id) is None
    assert await _history(db_async, employee, "attendance", record_id) is not None


async def test_a_form_sent_again_is_read_by_its_present_reviewer(
    db_async: AsyncSession,
) -> None:
    employee, record, like, _ = await _in_approval(db_async)
    department_id = record.department_id
    report = StatusReport(
        department_id=department_id,
        report_date=date(2026, 9, 26),
        shift_code="N",
        submitted_by_user_id=employee.id,
    )
    db_async.add(report)
    await db_async.commit()
    reviewers = [
        await _reader(db_async, department_id, "workflow.instance.view")
        for _ in range(2)
    ]

    readable = []
    for reviewer in reviewers:
        sent = await _approval_for(
            db_async,
            like,
            reviewer,
            entity_type="status_report",
            entity_id=report.id,
            department_id=department_id,
        )
        report.workflow_instance_id = sent.id
        await db_async.commit()
        readable.append(
            [
                await _history(db_async, person, "status_report", report.id) is not None
                for person in reviewers
            ]
        )

    assert readable == [[True, False], [False, True]]


type SentForm = LeaveRequest | AbsenteeReport | ParkingPermit | StatusReport
SENT_FORMS: dict[str, Callable[[uuid.UUID, str], SentForm]] = {
    "leave_request": lambda person, department: LeaveRequest(
        user_id=person,
        department_id=department,
        leave_type=LeaveType.VACATION,
        start_date=date(2026, 9, 1),
        end_date=date(2026, 9, 3),
    ),
    "absentee_report": lambda person, department: AbsenteeReport(
        user_id=person,
        department_id=department,
        report_date=date(2026, 9, 1),
        submitted_by_user_id=person,
    ),
    "parking_permit": lambda person, department: ParkingPermit(
        user_id=person,
        department_id=department,
        vehicle_registration_no="P1234",
        submitted_by_user_id=person,
    ),
    "status_report": lambda person, department: StatusReport(
        department_id=department,
        report_date=date(2026, 9, 1),
        shift_code="N",
        submitted_by_user_id=person,
    ),
}


@pytest.mark.parametrize("entity_type", list(SENT_FORMS))
async def test_a_returned_form_leaves_its_reviewer_until_it_is_sent_again(
    db_async: AsyncSession, entity_type: str
) -> None:
    employee, record, like, _ = await _in_approval(db_async)
    department_id = record.department_id
    form = SENT_FORMS[entity_type](employee.id, department_id)
    db_async.add(form)
    await db_async.commit()
    reviewer = await _reader(db_async, department_id, "workflow.instance.view")
    approval = await _approval_for(
        db_async,
        like,
        reviewer,
        entity_type=entity_type,
        entity_id=form.id,
        department_id=department_id,
    )
    form.workflow_instance_id = approval.id

    readable = {}
    for status in RequestStatus:
        form.status = status
        await db_async.commit()
        assert await _history(db_async, employee, entity_type, form.id) is not None
        readable[status] = (
            await _history(db_async, reviewer, entity_type, form.id) is not None
        )

    assert {status for status, reads in readable.items() if not reads} == {
        RequestStatus.DRAFT,
        RequestStatus.RETURNED,
    }


async def test_a_timesheets_history_is_read_by_whoever_may_open_the_timesheet(
    db_async: AsyncSession,
) -> None:
    employee, record, like, _ = await _in_approval(db_async)
    department_id = record.department_id
    timesheet = Timesheet(
        user_id=employee.id,
        department_id=department_id,
        period_start=date(2026, 9, 1),
        period_end=date(2026, 9, 30),
    )
    db_async.add(timesheet)
    await db_async.commit()
    timesheet_id = timesheet.id
    first, second = [
        await _reader(db_async, department_id, "workflow.instance.view")
        for _ in range(2)
    ]
    department = await _reader(db_async, department_id, "timesheet.read.department")

    async def readers() -> list[bool]:
        answers = []
        for person in (employee, department, first, second):
            reads = await _history(db_async, person, "timesheet", timesheet_id)
            assert (reads is not None) == await _may_open_timesheet(
                db_async, person, timesheet_id
            )
            answers.append(reads is not None)
        return answers

    assert await readers() == [True, True, False, False]
    for reviewer, expected in (
        (first, [True, True, True, False]),
        (second, [True, True, False, True]),
    ):
        await _approval_for(
            db_async,
            like,
            reviewer,
            entity_type="timesheet",
            entity_id=timesheet_id,
            department_id=department_id,
        )
        assert await readers() == expected

    # The owner keeps their own record after the last day.
    await db_async.execute(
        update(EmploymentRecord)
        .where(EmploymentRecord.user_id == employee.id)
        .values(status=EmploymentStatus.INACTIVE)
    )
    await db_async.commit()
    assert await readers() == [True, True, False, True]


@pytest.mark.parametrize("other", ["kind of record", "record", "organisation"])
async def test_only_the_forms_own_approval_opens_its_history(
    db_async: AsyncSession, other: str
) -> None:
    """An approval made for something else, even when the form points to it."""
    _, record, like, _ = await _in_approval(db_async)
    record_id = record.id
    department_id = record.department_id
    if other == "organisation":
        organisation = Organisation(
            id="org_other_forms", name="Other organisation", code="OTHERFORMS"
        )
        db_async.add(organisation)
        await db_async.commit()
        elsewhere = await make_department(db_async, organisation_id=organisation.id)
        department_id = elsewhere.id
    reader = await _reader(db_async, department_id, "workflow.instance.view")
    lookalike = await _approval_for(
        db_async,
        like,
        reader,
        entity_type="attendance_correction"
        if other == "kind of record"
        else "attendance",
        entity_id=uuid.uuid4() if other == "record" else record_id,
        department_id=department_id,
    )
    assert await _may_open(db_async, reader, lookalike.id)
    assert await _history(db_async, reader, "attendance", record_id) is None

    record.workflow_instance_id = lookalike.id
    await db_async.commit()

    assert await _history(db_async, reader, "attendance", record_id) is None


async def test_whoever_approved_a_correction_reads_the_attendance_history(
    db_async: AsyncSession,
) -> None:
    """After an approved correction an attendance points to the correction's approval."""
    employee, record, like, _ = await _in_approval(db_async)
    record_id, department_id = record.id, record.department_id
    reviewers = {
        name: await _reader(db_async, department_id, "workflow.instance.view")
        for name in ("approved", "another round")
    }
    corrections = {}
    for name, reviewer in reviewers.items():
        correction = AttendanceCorrection(
            attendance_id=record_id,
            proposed_by_user_id=employee.id,
            expected_revision=1,
            arrived_at=record.arrived_at,
            departed_at=record.arrived_at + timedelta(hours=7),
            break_minutes=0,
            reason="Left early",
        )
        db_async.add(correction)
        await db_async.flush()
        approval = await _approval_for(
            db_async,
            like,
            reviewer,
            entity_type="attendance_correction",
            entity_id=correction.id,
            department_id=department_id,
        )
        correction.workflow_instance_id = approval.id
        corrections[name] = correction
    await db_async.commit()

    async def readers() -> list[bool]:
        return [
            await _history(db_async, reviewer, "attendance", record_id) is not None
            for reviewer in reviewers.values()
        ]

    assert await readers() == [False, False]

    record.workflow_instance_id = corrections["approved"].workflow_instance_id
    await db_async.commit()
    assert await readers() == [True, False]


def test_every_form_opened_by_an_approval_points_to_its_own() -> None:
    """The form names its approval, and only the form's own route creates one: the
    general workflow route refuses these kinds."""
    from src.hr import audit

    for model, entity_type in audit.APPROVAL_ENTITY_TYPES.items():
        assert "workflow_instance_id" in model.__table__.columns, entity_type
        assert entity_type in FORM_BACKED_ENTITY_TYPES


async def test_union_coverage_is_masked_in_a_persons_history(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    department = await make_department(db_async)
    person = await make_user(db_async)
    await make_employee(db_async, user=person, department_id=department.id)
    await update_rule_profile(
        session=db_async,
        current_user=await make_user(db_async, superuser=True),
        user_id=person.id,
        data=RosterRuleProfileUpdate(
            union_covered=False, worker_type=WorkerType.NON_SHIFT
        ),
    )
    employment_manager = await _reader(db_async, department.id, "hr.employment.manage")
    # The key to see masked values counts for the whole organisation only (#4255).
    in_department = await _reader(
        db_async, department.id, "hr.employment.manage", "audit.view_sensitive"
    )
    trusted = await _reader(db_async, department.id, "hr.employment.manage")
    role, _ = await make_role_with_permission(db_async, "audit.view_sensitive")
    await assign_role(db_async, user=trusted, role=role, scope=RoleAssignmentScope.ALL)
    coverage = ("union_covered", "rule_worker_type")

    async def changes(reader: User) -> list[AuditChangePublic]:
        headers = await user_authentication_headers_async(
            client=async_client, email=reader.email, password="password123"
        )
        answer = await async_client.get(
            f"{settings.API_V1_STR}/audit/employee/{person.id}", headers=headers
        )
        assert answer.status_code == 200, answer.text
        return [
            AuditChangePublic.model_validate(change)
            for entry in answer.json()["data"]
            for change in entry["changes"]
        ]

    for reader in (employment_manager, in_department):
        seen = await changes(reader)
        masked = [change for change in seen if change.field in coverage]
        assert {change.field for change in masked} == set(coverage)
        assert {(change.masked, change.old, change.new) for change in masked} == {
            (True, None, None)
        }
        # The rest of the employment history is as readable as before.
        assert any(change.field == "department_id" and change.new for change in seen)

    full = [change for change in await changes(trusted) if change.field in coverage]
    assert {change.field for change in full} == set(coverage)
    assert not any(change.masked for change in full)
