"""The daily status report lists who is planned; recorded times keep the attendance rule."""

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import RoleAssignmentScope, User
from src.config import settings
from src.hr.attendance import service as attendance_service
from src.hr.attendance.schemas import AttendanceSave
from src.hr.workflow.models import WorkflowType
from tests.factories import (
    assign_role,
    make_department,
    make_employee,
    make_role_with_permission,
    make_submission_setup,
    make_user,
)
from tests.hr.test_roster_availability import rostered_employee
from tests.utils.user import user_authentication_headers_async

STAFFING = f"{settings.API_V1_STR}/hr/status-reports/staffing"
TIMES = ("attendance_id", "arrived_at", "departed_at", "attendance_review_status")


async def _reporter(
    db: AsyncSession, department_id: str, *more: tuple[str, RoleAssignmentScope, str]
) -> User:
    """A member of staff who may file the report, with further scoped rights."""
    user = await make_user(db)
    await make_employee(db, user=user, department_id=department_id)
    role, _ = await make_role_with_permission(db, "status.report.create")
    await assign_role(db, user=user, role=role)
    for key, scope, where in more:
        role, _ = await make_role_with_permission(db, key)
        await assign_role(db, user=user, role=role, scope=scope, department_id=where)
    return user


async def _entry(
    client: httpx.AsyncClient, user: User, department_id: str
) -> dict[str, object]:
    headers = await user_authentication_headers_async(
        client=client, email=user.email, password="password123"
    )
    response = await client.get(
        STAFFING,
        headers=headers,
        params={
            "department_id": department_id,
            "report_date": "2026-09-26",
            "shift_code": "N",
        },
    )
    assert response.status_code == 200, response.text
    [entry] = response.json()["entries"]
    assert isinstance(entry, dict)
    return entry


@pytest.mark.parametrize("submitted", [False, True], ids=["saved", "with departure"])
async def test_recorded_times_need_the_departments_attendance_right(
    db_async: AsyncSession, async_client: httpx.AsyncClient, submitted: bool
) -> None:
    employee, department, _, assignment = await rostered_employee(db_async)
    elsewhere = await make_department(db_async)
    record = await attendance_service.save_attendance(
        session=db_async,
        current_user=employee,
        payload=AttendanceSave(
            roster_assignment_id=assignment.id,
            arrived_at="2026-09-26T22:41:00-04:00",
            departed_at="2026-09-27T06:07:00-04:00" if submitted else None,
        ),
    )
    if submitted:
        # Sent for review, so all four fields hold a value to keep from others.
        await make_submission_setup(
            db_async, employee, department.id, WorkflowType.TIMESHEET
        )
        await attendance_service.submit_attendance(
            session=db_async,
            current_user=employee,
            attendance_id=record.id,
            expected_revision=record.revision,
        )
    record_id = str(record.id)
    scoped = RoleAssignmentScope.DEPARTMENT
    read = "timesheet.read.department"
    reporter = await _reporter(db_async, department.id)
    outside = await _reporter(db_async, department.id, (read, scoped, elsewhere.id))
    supervisor = await _reporter(db_async, department.id, (read, scoped, department.id))

    for person in (reporter, outside):
        entry = await _entry(async_client, person, department.id)
        assert entry["user_id"] == str(employee.id)
        assert entry["scheduled_shift_code"] == "N"
        assert entry["personnel_status"] == "UNCONFIRMED"
        assert {name: entry[name] for name in TIMES} == dict.fromkeys(TIMES)

    entry = await _entry(async_client, supervisor, department.id)
    assert entry["attendance_id"] == record_id
    assert str(entry["arrived_at"]).startswith("2026-09-27T02:41:00")
    assert (entry["departed_at"] is not None) is submitted
    assert entry["attendance_review_status"] == ("PENDING" if submitted else None)


async def test_a_reporter_still_sees_their_own_recorded_times(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    employee, department, _, assignment = await rostered_employee(db_async)
    role, _ = await make_role_with_permission(db_async, "status.report.create")
    await assign_role(db_async, user=employee, role=role)
    record = await attendance_service.save_attendance(
        session=db_async,
        current_user=employee,
        payload=AttendanceSave(
            roster_assignment_id=assignment.id,
            arrived_at="2026-09-26T22:41:00-04:00",
        ),
    )
    record_id = str(record.id)

    entry = await _entry(async_client, employee, department.id)

    assert entry["attendance_id"] == record_id
    assert str(entry["arrived_at"]).startswith("2026-09-27T02:41:00")
