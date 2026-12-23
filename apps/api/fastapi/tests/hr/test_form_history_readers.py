"""The history of a form is read like the form itself: by the department it was filed in,
and by the people on its approval chain while they work there."""

import uuid
from datetime import date, timedelta

import pytest
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import service as audit_service
from src.audit.schemas import AuditChangePublic
from src.auth.models import RoleAssignmentScope, User
from src.exceptions import AppException, AuthorizationError
from src.hr.attendance import service as attendance
from src.hr.attendance.models import AttendanceRecord
from src.hr.dailystatus.models import StatusReport
from src.hr.models import EmploymentRecord, EmploymentStatus
from src.hr.roster.models import WorkerType
from src.hr.roster.rule_service import update_rule_profile
from src.hr.roster.schemas import RosterRuleProfileUpdate
from src.hr.timesheet.models import Timesheet
from src.hr.workflow.models import WorkflowStepInstance
from src.utils.timezones import local_today
from tests.factories import (
    assign_role,
    make_department,
    make_employee,
    make_role_with_permission,
    make_user,
)
from tests.hr.test_attendance import payload, setup_shift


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
    await make_employee(db, user=user, department_id=department_id)
    role, _ = await make_role_with_permission(db, *keys)
    await assign_role(
        db,
        user=user,
        role=role,
        scope=RoleAssignmentScope.DEPARTMENT,
        department_id=department_id,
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


async def test_union_coverage_is_masked_in_a_persons_history(
    db_async: AsyncSession,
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
    trusted = await _reader(
        db_async, department.id, "hr.employment.manage", "audit.view_sensitive"
    )
    coverage = ("union_covered", "rule_worker_type")

    seen = await _history(db_async, employment_manager, "employee", person.id)
    assert seen is not None
    masked = [change for change in seen if change.field in coverage]
    assert {change.field for change in masked} == set(coverage)
    assert {(change.masked, change.old, change.new) for change in masked} == {
        (True, None, None)
    }
    # The rest of the employment history is as readable as before.
    assert any(change.field == "department_id" and change.new for change in seen)

    full = await _history(db_async, trusted, "employee", person.id)
    assert full is not None
    assert not any(change.masked for change in full if change.field in coverage)
