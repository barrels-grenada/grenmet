"""Leave service tests — permission requirements and state transitions."""

from datetime import date
from decimal import Decimal

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.exceptions import AuthorizationError
from src.hr.exceptions import HRValidationError
from src.hr.leave.models import LeaveType
from src.hr.leave.schemas import LeaveRequestAction, LeaveRequestCreate
from src.hr.leave.service import (
    action_leave_request,
    create_leave_request,
    validate_leave_fields,
)
from src.hr.models import RequestStatus
from tests.factories import make_ready_staff, make_supervised_pair, make_user
from tests.hr.test_workflow import _setup_leave_template


@pytest.mark.parametrize(
    ("changes", "message"),
    [
        ({"end_date": date(2026, 9, 30)}, "End date must be"),
        ({"days_requested": Decimal("0")}, "positive number of days"),
        ({"leave_type": LeaveType.OTHER}, "reason for other leave"),
        ({"leave_type": LeaveType.JURY_DUTY}, "jury summons reference"),
        (
            {"leave_type": LeaveType.JURY_DUTY, "reason": "   "},
            "jury summons reference",
        ),
        (
            {"leave_type": LeaveType.PROFESSIONAL_APPOINTMENT},
            "professional appointment type",
        ),
        ({"travel_from_date": date(2026, 10, 1)}, "both travel dates"),
    ],
)
def test_leave_submission_rejects_incomplete_or_impossible_fields(changes, message):
    fields = {
        "start_date": date(2026, 10, 1),
        "end_date": date(2026, 10, 3),
        "days_requested": Decimal("2"),
        "leave_type": LeaveType.VACATION,
        "professional_appointment_subtype": None,
        "reason": None,
        "travel_from_date": None,
        "travel_to_date": None,
        "submitting": True,
    }
    with pytest.raises(HRValidationError, match=message):
        validate_leave_fields(**(fields | changes))


def test_leave_draft_allows_zero_days_before_submission():
    validate_leave_fields(
        start_date=date(2026, 10, 1),
        end_date=date(2026, 10, 3),
        days_requested=Decimal("0"),
        leave_type=LeaveType.PROFESSIONAL_APPOINTMENT,
        professional_appointment_subtype=None,
        reason=None,
        travel_from_date=None,
        travel_to_date=None,
        submitting=False,
    )


async def test_create_leave_request_requires_permission(db_async: AsyncSession) -> None:
    """create_leave_request raises AuthorizationError when user lacks permission."""
    user = await make_user(db_async)

    with pytest.raises(AuthorizationError):
        await create_leave_request(
            session=db_async,
            current_user=user,
            payload=LeaveRequestCreate(
                department_id="dept_x",
                leave_type="VACATION",
                start_date="2026-07-01",
                end_date="2026-07-02",
                days_requested=Decimal("1.0"),
            ),
        )


async def test_create_leave_request_with_permission(db_async: AsyncSession) -> None:
    """create_leave_request succeeds when the user has the required permission."""
    from tests.factories import assign_role, make_department, make_role_with_permission

    user = await make_user(db_async)
    dept = await make_department(db_async, "dept_leave_create")
    role, _ = await make_role_with_permission(db_async, "leave.request.create.self")
    await assign_role(db_async, user=user, role=role)

    await make_ready_staff(db_async, user, dept.id)
    await _setup_leave_template(db_async, dept.id)

    leave_request = await create_leave_request(
        session=db_async,
        current_user=user,
        payload=LeaveRequestCreate(
            department_id=dept.id,
            leave_type="VACATION",
            start_date="2026-07-01",
            end_date="2026-07-02",
            days_requested=Decimal("1.0"),
        ),
    )

    assert leave_request.user_id == user.id
    assert leave_request.status == RequestStatus.SUBMITTED


async def test_action_leave_request_requires_permission(db_async: AsyncSession) -> None:
    """action_leave_request raises AuthorizationError for a user without the action permission."""
    from tests.factories import assign_role, make_department, make_role_with_permission

    creator = await make_user(db_async)
    actor = await make_user(db_async)
    dept = await make_department(db_async, "dept_leave_action")

    creator_role, _ = await make_role_with_permission(
        db_async, "leave.request.create.self"
    )
    await assign_role(db_async, user=creator, role=creator_role)

    await make_ready_staff(db_async, creator, dept.id)
    await _setup_leave_template(db_async, dept.id)

    leave_request = await create_leave_request(
        session=db_async,
        current_user=creator,
        payload=LeaveRequestCreate(
            department_id=dept.id,
            leave_type="SICK",
            start_date="2026-08-01",
            end_date="2026-08-01",
            days_requested=Decimal("1.0"),
        ),
    )

    with pytest.raises(AuthorizationError):
        await action_leave_request(
            session=db_async,
            current_user=actor,
            leave_request_id=leave_request.id,
            payload=LeaveRequestAction(status=RequestStatus.APPROVED),
        )


async def test_action_leave_request_approved_writes_balance_event(
    db_async: AsyncSession,
) -> None:
    """Approving a leave request writes a balance event (factory-assisted version)."""
    from sqlalchemy import select

    from src.hr.leave.models import LeaveBalanceEvent

    supervisor, employee, dept, _ = await make_supervised_pair(
        db_async,
        "leave.request.action",
        "leave.request.create.self",
    )

    # Give the employee the create permission via the role already attached by the factory
    # (the factory attaches the permission to the supervisor's role; employee needs their own)
    from tests.factories import assign_role, make_role_with_permission

    emp_role, _ = await make_role_with_permission(db_async, "leave.request.create.self")
    await assign_role(db_async, user=employee, role=emp_role)

    await make_ready_staff(db_async, employee, dept.id)

    from src.hr.leave.models import LeaveRequest, LeaveType

    # Existing pre-workflow records must remain actionable after deployment.
    leave_request = LeaveRequest(
        user_id=employee.id,
        department_id=dept.id,
        leave_type=LeaveType.VACATION,
        start_date=date(2026, 9, 1),
        end_date=date(2026, 9, 3),
        days_requested=Decimal("3.0"),
        status=RequestStatus.SUBMITTED,
    )
    db_async.add(leave_request)
    await db_async.commit()

    await action_leave_request(
        session=db_async,
        current_user=supervisor,
        leave_request_id=leave_request.id,
        payload=LeaveRequestAction(status=RequestStatus.APPROVED),
    )

    result = await db_async.execute(
        select(LeaveBalanceEvent).where(
            LeaveBalanceEvent.related_leave_request_id == leave_request.id
        )
    )
    events = list(result.scalars().all())
    assert len(events) == 1
    assert events[0].delta_days == Decimal("-3.0")


def test_jury_duty_submission_accepts_a_summons_reference():
    validate_leave_fields(
        start_date=date(2026, 10, 1),
        end_date=date(2026, 10, 3),
        days_requested=Decimal("2"),
        leave_type=LeaveType.JURY_DUTY,
        professional_appointment_subtype=None,
        reason="Summons HC-2026/114",
        travel_from_date=None,
        travel_to_date=None,
        submitting=True,
    )


async def _ready_requester(db_async: AsyncSession, dept_id: str):
    from tests.factories import assign_role, make_department, make_role_with_permission

    user = await make_user(db_async)
    dept = await make_department(db_async, dept_id)
    role, _ = await make_role_with_permission(db_async, "leave.request.create.self")
    await assign_role(db_async, user=user, role=role)
    await make_ready_staff(db_async, user, dept.id)
    await _setup_leave_template(db_async, dept.id)
    return user, dept


async def test_create_leave_request_refuses_days_above_the_range(
    db_async: AsyncSession,
) -> None:
    """Two calendar days (no roster published) cannot hold five days."""
    user, dept = await _ready_requester(db_async, "dept_leave_days_cap")

    with pytest.raises(HRValidationError, match="cannot exceed the 2 days available"):
        await create_leave_request(
            session=db_async,
            current_user=user,
            payload=LeaveRequestCreate(
                department_id=dept.id,
                leave_type="VACATION",
                start_date="2026-07-01",
                end_date="2026-07-02",
                days_requested=Decimal("5"),
            ),
        )


async def test_create_leave_request_refuses_foreign_department(
    db_async: AsyncSession,
) -> None:
    """A department that is not the caller's employment one is refused (409)."""
    from src.exceptions import AppException
    from tests.factories import make_department

    user, _ = await _ready_requester(db_async, "dept_leave_own")
    other = await make_department(db_async, "dept_leave_foreign")

    with pytest.raises(AppException) as raised:
        await create_leave_request(
            session=db_async,
            current_user=user,
            payload=LeaveRequestCreate(
                department_id=other.id,
                leave_type="VACATION",
                start_date="2026-07-01",
                end_date="2026-07-02",
                days_requested=Decimal("1"),
            ),
        )
    assert raised.value.status_code == 409


async def test_employment_for_filters_by_organisation(db_async: AsyncSession) -> None:
    from src.staff.service import employment_for

    user, _dept = await _ready_requester(db_async, "dept_leave_org_filter")

    assert await employment_for(db_async, user.id, "gaa") is not None
    assert await employment_for(db_async, user.id, "no-such-org") is None
