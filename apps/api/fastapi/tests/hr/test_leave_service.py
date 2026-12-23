"""Leave service tests — permission requirements and state transitions."""

import asyncio
from datetime import date
from decimal import Decimal

import pytest
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from src.database import async_session_factory
from src.exceptions import AuthorizationError
from src.hr.exceptions import (
    HRPermissionDeniedError,
    HRValidationError,
    LeaveRequestNotFoundError,
)
from src.hr.leave import ledger
from src.hr.leave.models import LeaveRequest, LeaveType
from src.hr.leave.schemas import (
    LeaveRequestAction,
    LeaveRequestCreate,
    LeaveRequestSubmit,
)
from src.hr.leave.service import (
    action_leave_request,
    create_leave_request,
    delete_leave_request,
    submit_leave_request,
    validate_leave_fields,
)
from src.hr.models import EmploymentRecord, RequestStatus
from tests.factories import (
    _load_user_with_roles,
    assign_role,
    make_department,
    make_ready_staff,
    make_role_with_permission,
    make_supervised_pair,
    make_user,
)
from tests.hr.test_workflow import _setup_leave_template
from tests.utils.lock_waits import wait_until_blocked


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


@pytest.mark.parametrize(
    "decision",
    [RequestStatus.APPROVED, RequestStatus.REJECTED, RequestStatus.CANCELLED],
)
@pytest.mark.parametrize("own", [False, True], ids=["a colleague's", "their own"])
async def test_a_form_that_was_never_sent_is_not_decided(
    db_async: AsyncSession, own: bool, decision: RequestStatus
) -> None:
    """A form saved before the department had an approval workflow has none until it
    is sent; nobody decides it before that."""
    manager, employee, dept, _ = await make_supervised_pair(
        db_async, "leave.request.action"
    )
    author = manager if own else employee
    role, _ = await make_role_with_permission(db_async, "leave.request.create.self")
    await assign_role(db_async, user=author, role=role)
    await make_ready_staff(db_async, author, dept.id)
    draft = await create_leave_request(
        session=db_async,
        current_user=author,
        payload=LeaveRequestCreate(
            department_id=dept.id,
            leave_type="VACATION",
            start_date="2026-09-01",
            end_date="2026-09-03",
            days_requested=Decimal("3.0"),
            as_draft=True,
        ),
    )
    assert (draft.status, draft.workflow_instance_id) == (RequestStatus.DRAFT, None)

    with pytest.raises(HRValidationError, match="not been submitted"):
        await action_leave_request(
            session=db_async,
            current_user=manager,
            leave_request_id=draft.id,
            payload=LeaveRequestAction(status=decision),
        )

    await db_async.refresh(draft)
    assert draft.status == RequestStatus.DRAFT
    assert await ledger.balance(db_async, author.id, "VACATION") == Decimal("30")


async def test_a_form_sent_while_a_decision_waits_goes_to_its_workflow(
    db_async: AsyncSession,
) -> None:
    """The manager's request read the form before its author sent it. Once it has the
    employee's lock it must see the workflow, not only the new status."""
    manager, author, dept, _ = await make_supervised_pair(
        db_async, "leave.request.action"
    )
    role, _ = await make_role_with_permission(db_async, "leave.request.create.self")
    await assign_role(db_async, user=author, role=role)
    await make_ready_staff(db_async, author, dept.id)
    draft = await create_leave_request(
        session=db_async,
        current_user=author,
        payload=LeaveRequestCreate(
            department_id=dept.id,
            leave_type="VACATION",
            start_date="2026-09-01",
            end_date="2026-09-03",
            days_requested=Decimal("3.0"),
            as_draft=True,
        ),
    )
    assert draft.workflow_instance_id is None
    await _setup_leave_template(db_async, dept.id)
    author_id, manager_id, draft_id = author.id, manager.id, draft.id
    author_has_the_lock = asyncio.Event()

    async def send() -> None:
        async with async_session_factory() as session:
            sender = await _load_user_with_roles(session, author_id)
            await ledger.lock_employee(session, author_id)
            author_has_the_lock.set()
            await wait_until_blocked()  # the decision has read the draft and waits
            await submit_leave_request(
                session=session,
                current_user=sender,
                leave_request_id=draft_id,
                payload=LeaveRequestSubmit(),
            )

    async def decide() -> None:
        async with async_session_factory() as session:
            actor = await _load_user_with_roles(session, manager_id)
            await author_has_the_lock.wait()
            with pytest.raises(HRValidationError, match="approvals inbox"):
                await action_leave_request(
                    session=session,
                    current_user=actor,
                    leave_request_id=draft_id,
                    payload=LeaveRequestAction(status=RequestStatus.APPROVED),
                )

    await asyncio.gather(send(), decide())

    await db_async.refresh(draft)
    assert draft.status == RequestStatus.SUBMITTED
    assert draft.workflow_instance_id is not None
    assert await ledger.balance(db_async, author_id, "VACATION") == Decimal("30")


async def test_a_draft_deleted_while_a_decision_waits_is_not_found(
    db_async: AsyncSession,
) -> None:
    manager, author, dept, _ = await make_supervised_pair(
        db_async, "leave.request.action"
    )
    role, _ = await make_role_with_permission(db_async, "leave.request.create.self")
    await assign_role(db_async, user=author, role=role)
    await make_ready_staff(db_async, author, dept.id)
    draft = LeaveRequest(
        user_id=author.id,
        department_id=dept.id,
        leave_type=LeaveType.VACATION,
        start_date=date(2026, 9, 1),
        end_date=date(2026, 9, 3),
        days_requested=Decimal("3.0"),
        status=RequestStatus.DRAFT,
    )
    db_async.add(draft)
    await db_async.commit()
    author_id, manager_id, draft_id = author.id, manager.id, draft.id
    author_has_the_lock = asyncio.Event()

    async def delete() -> None:
        async with async_session_factory() as session:
            owner = await _load_user_with_roles(session, author_id)
            await ledger.lock_employee(session, author_id)
            author_has_the_lock.set()
            await wait_until_blocked()  # the decision has read the draft and waits
            await delete_leave_request(
                session=session, current_user=owner, leave_request_id=draft_id
            )

    async def decide() -> None:
        async with async_session_factory() as session:
            actor = await _load_user_with_roles(session, manager_id)
            await author_has_the_lock.wait()
            with pytest.raises(LeaveRequestNotFoundError):
                await action_leave_request(
                    session=session,
                    current_user=actor,
                    leave_request_id=draft_id,
                    payload=LeaveRequestAction(status=RequestStatus.APPROVED),
                )

    await asyncio.gather(delete(), decide())

    assert await ledger.balance(db_async, author_id, "VACATION") == Decimal("30")


async def test_a_decision_waits_and_the_person_changes_department(
    db_async: AsyncSession,
) -> None:
    """The scope is asked again under the lock: by then the person works elsewhere."""
    manager, employee, dept, _ = await make_supervised_pair(
        db_async, "leave.request.action"
    )
    await make_ready_staff(db_async, employee, dept.id)
    elsewhere = await make_department(db_async)
    sent = LeaveRequest(
        user_id=employee.id,
        department_id=dept.id,
        leave_type=LeaveType.VACATION,
        start_date=date(2026, 9, 1),
        end_date=date(2026, 9, 3),
        days_requested=Decimal("3.0"),
        status=RequestStatus.SUBMITTED,
    )
    db_async.add(sent)
    await db_async.commit()
    employee_id, manager_id, sent_id = employee.id, manager.id, sent.id
    new_department_id = elsewhere.id
    transfer_has_the_lock = asyncio.Event()

    async def transfer() -> None:
        async with async_session_factory() as session:
            await ledger.lock_employee(session, employee_id)
            transfer_has_the_lock.set()
            await wait_until_blocked()  # the decision passed its first check and waits
            await session.execute(
                update(EmploymentRecord)
                .where(EmploymentRecord.user_id == employee_id)
                .values(department_id=new_department_id)
            )
            await session.commit()

    async def decide() -> None:
        async with async_session_factory() as session:
            actor = await _load_user_with_roles(session, manager_id)
            await transfer_has_the_lock.wait()
            with pytest.raises(HRPermissionDeniedError):
                await action_leave_request(
                    session=session,
                    current_user=actor,
                    leave_request_id=sent_id,
                    payload=LeaveRequestAction(status=RequestStatus.APPROVED),
                )

    await asyncio.gather(transfer(), decide())

    await db_async.refresh(sent)
    assert sent.status == RequestStatus.SUBMITTED
    assert await ledger.balance(db_async, employee_id, "VACATION") == Decimal("30")


@pytest.mark.parametrize("status", [RequestStatus.DRAFT, RequestStatus.SUBMITTED])
async def test_a_decision_never_sets_a_sent_form_back(
    db_async: AsyncSession, status: RequestStatus
) -> None:
    manager, employee, dept, _ = await make_supervised_pair(
        db_async, "leave.request.action"
    )
    sent = LeaveRequest(
        user_id=employee.id,
        department_id=dept.id,
        leave_type=LeaveType.VACATION,
        start_date=date(2026, 9, 1),
        end_date=date(2026, 9, 3),
        days_requested=Decimal("3.0"),
        status=RequestStatus.SUBMITTED,
    )
    db_async.add(sent)
    await db_async.commit()

    with pytest.raises(HRValidationError, match="approved, rejected or cancelled"):
        await action_leave_request(
            session=db_async,
            current_user=manager,
            leave_request_id=sent.id,
            payload=LeaveRequestAction(status=status),
        )

    await db_async.refresh(sent)
    assert sent.status == RequestStatus.SUBMITTED


async def test_nobody_approves_their_own_leave_without_a_workflow(
    db_async: AsyncSession,
) -> None:
    manager, _, dept, _ = await make_supervised_pair(db_async, "leave.request.action")
    await make_ready_staff(db_async, manager, dept.id)
    own = LeaveRequest(
        user_id=manager.id,
        department_id=dept.id,
        leave_type=LeaveType.VACATION,
        start_date=date(2026, 9, 1),
        end_date=date(2026, 9, 3),
        days_requested=Decimal("3.0"),
        status=RequestStatus.SUBMITTED,
    )
    db_async.add(own)
    await db_async.commit()

    with pytest.raises(HRPermissionDeniedError):
        await action_leave_request(
            session=db_async,
            current_user=manager,
            leave_request_id=own.id,
            payload=LeaveRequestAction(status=RequestStatus.APPROVED),
        )

    await db_async.refresh(own)
    assert own.status == RequestStatus.SUBMITTED
    assert await ledger.balance(db_async, manager.id, "VACATION") == Decimal("30")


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
