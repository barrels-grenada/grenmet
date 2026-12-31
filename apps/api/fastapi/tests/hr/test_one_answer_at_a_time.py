"""Concurrent decisions on HR forms, timesheets and their rosters."""

import asyncio
import uuid
from collections.abc import Awaitable, Callable
from datetime import timedelta

import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.database import async_session_factory
from src.hr.constants import (
    ERROR_TIMESHEET_ALREADY_SUBMITTED,
    ERROR_TIMESHEET_NOT_SUBMITTED,
    ERROR_TIMESHEET_SELF_SUBMIT_ONLY_OWN,
    ERROR_WORKFLOW_NOT_PENDING,
)
from src.hr.exceptions import (
    HRPermissionDeniedError,
    HRValidationError,
    TimesheetNotFoundError,
)
from src.hr.exchange.models import ShiftSwapRequest
from src.hr.exchange.schemas import ShiftSwapAction
from src.hr.exchange.service import action_shift_swap_request, create_shift_swap_request
from src.hr.leave.models import LeaveType
from src.hr.leave.schemas import LeaveRequestAction, LeaveRequestCreate
from src.hr.leave.service import action_leave_request, create_leave_request
from src.hr.models import RequestStatus
from src.hr.roster.models import RosterAssignment, RosterPeriod
from src.hr.roster.rule_service import RosterRuleWarningsError
from src.hr.roster.service import close_roster_period
from src.hr.timesheet.models import SubmissionMode, Timesheet, TimesheetStatus
from src.hr.timesheet.service import (
    approve_timesheet,
    delete_draft_timesheet,
    submit_timesheet,
)
from src.hr.workflow.models import (
    WorkflowAction,
    WorkflowInstance,
    WorkflowStatus,
    WorkflowType,
)
from src.hr.workflow.schemas import WorkflowActionRequest
from src.hr.workflow.service import apply_workflow_action
from tests.factories import (
    make_department,
    make_ready_staff,
    make_submission_setup,
    make_user,
)
from tests.hr.test_exchange_service import _payload
from tests.hr.test_exchange_workflow import setup_exchange
from tests.hr.test_roster_rules_security import DEPT, FAR, _published_roster, _seed
from tests.hr.test_timesheet_review_keys import (
    _load_user_with_roles,
    _submitted_instance,
)
from tests.hr.test_timesheet_service import _draft_owner
from tests.hr.test_workflow import (
    _leave_payload,
    _make_peer,
    _make_requester,
    _setup_coapproval,
)
from tests.utils.lock_waits import wait_until_blocked

Request = Callable[[AsyncSession], Awaitable[object]]


async def _at_the_same_moment(
    model: type[WorkflowInstance | Timesheet | RosterPeriod | RosterAssignment],
    row_id: uuid.UUID,
    *requests: Request,
    in_order: bool = False,
    after_wait: Request | None = None,
) -> list[object]:
    """Run each request in a session of its own. All have read the row, and wait for it."""

    async def run(request: Request) -> object:
        async with async_session_factory() as session:
            read = await session.get_one(model, row_id)
            answer = await request(session)
            assert read in session
            return answer

    async with async_session_factory() as holder:
        await holder.execute(
            select(model.id).where(model.id == row_id).with_for_update()
        )
        running = []
        try:
            for request in requests:
                running.append(asyncio.create_task(run(request)))
                if in_order:
                    await wait_until_blocked(count=len(running))
            if not in_order:
                await wait_until_blocked(count=len(requests))
            if after_wait is not None:
                await after_wait(holder)
        finally:
            await holder.rollback()
            answers = await asyncio.wait_for(
                asyncio.gather(*running, return_exceptions=True), 20
            )
    return answers


def _refusals(answers: list[object]) -> list[str]:
    for answer in answers:
        if isinstance(answer, BaseException) and not isinstance(
            answer, HRValidationError
        ):
            raise answer
    return [str(a) for a in answers if isinstance(a, HRValidationError)]


async def _decide(
    session: AsyncSession, actor: User, instance_id: uuid.UUID, action: WorkflowAction
) -> WorkflowInstance:
    return await apply_workflow_action(
        session=session,
        current_user=actor,
        workflow_instance_id=instance_id,
        action_in=WorkflowActionRequest(
            action=action, rule_override_reason="Reviewed roster change"
        ),
    )


async def test_the_second_decision_on_a_request_is_refused(
    db_async: AsyncSession,
) -> None:
    dept = await make_department(db_async, "dept_same_moment")
    await _setup_coapproval(db_async, dept.id)
    requester = await _make_requester(db_async)
    await make_ready_staff(db_async, requester, dept.id)
    peers = [await _make_peer(db_async, dept.id) for _ in range(2)]
    payload = _leave_payload(dept.id)
    payload.co_approver_user_ids = [peer.id for peer in peers]
    leave = await create_leave_request(
        session=db_async, current_user=requester, payload=payload
    )
    instance_id = leave.workflow_instance_id
    assert instance_id is not None

    def decide(actor: User, action: WorkflowAction) -> Request:
        return lambda session: apply_workflow_action(
            session=session,
            current_user=actor,
            workflow_instance_id=instance_id,
            action_in=WorkflowActionRequest(action=action, comments="Other dates"),
        )

    answers = await _at_the_same_moment(
        WorkflowInstance,
        instance_id,
        decide(peers[0], WorkflowAction.REJECT),
        decide(peers[1], WorkflowAction.RETURN),
    )

    assert _refusals(answers) == [ERROR_WORKFLOW_NOT_PENDING]
    first = (
        WorkflowStatus.RETURNED
        if isinstance(answers[0], Exception)
        else WorkflowStatus.REJECTED
    )
    async with async_session_factory() as session:
        saved = await session.get_one(WorkflowInstance, instance_id)
    assert saved.status == first


async def test_cancelling_newly_approved_leave_checks_the_roster(
    db_async: AsyncSession,
) -> None:
    await _seed(db_async)
    owner, approver, reviewer = [
        await make_user(db_async, superuser=True) for _ in range(3)
    ]
    await make_submission_setup(db_async, owner, DEPT, WorkflowType.LEAVE_REQUEST)
    await _published_roster(
        db_async, approver, owner, {FAR + timedelta(days=n): "D" for n in range(4)}
    )
    leave_day = FAR + timedelta(days=1)
    leave = await create_leave_request(
        session=db_async,
        current_user=owner,
        payload=LeaveRequestCreate(
            department_id=DEPT,
            leave_type=LeaveType.JURY_DUTY,
            start_date=leave_day,
            end_date=leave_day,
            days_requested=1,
            reason="Jury service",
        ),
    )
    instance_id = leave.workflow_instance_id
    assert instance_id is not None

    approval, cancellation = await _at_the_same_moment(
        WorkflowInstance,
        instance_id,
        lambda session: _decide(session, approver, instance_id, WorkflowAction.APPROVE),
        lambda session: action_leave_request(
            session=session,
            current_user=reviewer,
            leave_request_id=leave.id,
            payload=LeaveRequestAction(status=RequestStatus.CANCELLED),
        ),
        in_order=True,
    )

    assert isinstance(approval, WorkflowInstance), approval
    assert approval.status == WorkflowStatus.APPROVED
    assert isinstance(cancellation, RosterRuleWarningsError), cancellation
    await db_async.refresh(leave)
    assert leave.status == RequestStatus.APPROVED


async def test_exchange_approval_reads_the_colleagues_agreement(
    db_async: AsyncSession,
) -> None:
    owner, colleague, manager, dept, _ = await setup_exchange(db_async)
    swap = await create_shift_swap_request(
        session=db_async, current_user=owner, payload=_payload(colleague.id, dept.id)
    )
    instance_id = swap.workflow_instance_id
    assert instance_id is not None

    agreement, approval = await _at_the_same_moment(
        WorkflowInstance,
        instance_id,
        lambda session: _decide(
            session, colleague, instance_id, WorkflowAction.APPROVE
        ),
        lambda session: action_shift_swap_request(
            session=session,
            current_user=manager,
            shift_swap_id=swap.id,
            payload=ShiftSwapAction(status=RequestStatus.APPROVED),
        ),
        in_order=True,
    )

    assert isinstance(agreement, WorkflowInstance), agreement
    assert isinstance(approval, ShiftSwapRequest), approval
    assert approval.status == RequestStatus.APPROVED
    await db_async.refresh(swap)
    assert swap.counterpart_agreed
    assert swap.status == RequestStatus.APPROVED


@pytest.mark.parametrize("action", [WorkflowAction.APPROVE, WorkflowAction.CANCEL])
@pytest.mark.parametrize("roster_change", ["close", "edit"])
async def test_exchange_decisions_check_the_roster_after_waiting(
    db_async: AsyncSession, action: WorkflowAction, roster_change: str
) -> None:
    owner, colleague, manager, dept, rows = await setup_exchange(db_async)
    swap = await create_shift_swap_request(
        session=db_async, current_user=owner, payload=_payload(colleague.id, dept.id)
    )
    instance_id = swap.workflow_instance_id
    assert instance_id is not None

    await _decide(db_async, colleague, instance_id, WorkflowAction.APPROVE)
    if action == WorkflowAction.CANCEL:
        await _decide(db_async, manager, instance_id, WorkflowAction.APPROVE)

    async def close(session: AsyncSession) -> RosterPeriod:
        return await close_roster_period(
            session=session, current_user=manager, period_id=rows[0].roster_period_id
        )

    async def edit(session: AsyncSession) -> None:
        assignment = await session.get_one(RosterAssignment, rows[0].id)
        assignment.shift_code = "M"
        await session.commit()

    if roster_change == "close":
        model, row_id, change = RosterPeriod, rows[0].roster_period_id, close
        message = {
            WorkflowAction.APPROVE: "Exchange requires published, open roster periods",
            WorkflowAction.CANCEL: "A closed or missing roster requires an HR correction before cancellation",
        }[action]
    else:
        model, row_id, change = RosterAssignment, rows[0].id, edit
        message = {
            WorkflowAction.APPROVE: "The roster changed; review the requested shifts before approval",
            WorkflowAction.CANCEL: "The exchanged roster changed again; HR must reconcile before cancellation",
        }[action]

    answers = await _at_the_same_moment(
        model,
        row_id,
        lambda session: _decide(session, manager, instance_id, action),
        after_wait=change,
    )

    assert _refusals(answers) == [message]
    await db_async.refresh(swap)
    assert swap.status == (
        RequestStatus.APPROVED
        if action == WorkflowAction.CANCEL
        else RequestStatus.SUBMITTED
    )


async def test_a_timesheet_submitted_twice_starts_one_approval(
    db_async: AsyncSession,
) -> None:
    instance, approver = await _submitted_instance(
        db_async, "dept_same_moment_ts", "timesheet.review.return"
    )
    timesheet_id = instance.entity_id
    await apply_workflow_action(
        session=db_async,
        current_user=approver,
        workflow_instance_id=instance.id,
        action_in=WorkflowActionRequest(action=WorkflowAction.RETURN, comments="Hours"),
    )
    owner = await _load_user_with_roles(db_async, instance.requested_by_user_id)
    assert owner is not None

    def submit(session: AsyncSession) -> Awaitable[object]:
        return submit_timesheet(
            session=session,
            current_user=owner,
            timesheet_id=timesheet_id,
            submission_mode=SubmissionMode.SELF,
        )

    answers = await _at_the_same_moment(Timesheet, timesheet_id, submit, submit)

    assert _refusals(answers) == [ERROR_TIMESHEET_ALREADY_SUBMITTED]
    async with async_session_factory() as session:
        saved = await session.get_one(Timesheet, timesheet_id)
        approvals = await session.scalar(
            select(func.count())
            .select_from(WorkflowInstance)
            .where(WorkflowInstance.entity_id == timesheet_id)
        )
    assert saved.status == TimesheetStatus.SUBMITTED
    assert approvals == 2  # the returned one and the new one


@pytest.mark.parametrize("operation", ["submit", "delete"])
async def test_timesheet_draft_changes_are_checked_after_waiting(
    db_async: AsyncSession, operation: str
) -> None:
    owner, _, timesheet_id = await _draft_owner(db_async, "dept_ts_draft_wait")

    async def submit(session: AsyncSession) -> Timesheet:
        return await submit_timesheet(
            session=session,
            current_user=owner,
            timesheet_id=timesheet_id,
            submission_mode=SubmissionMode.SELF,
        )

    async def delete(session: AsyncSession) -> None:
        await delete_draft_timesheet(
            session=session, current_user=owner, timesheet_id=timesheet_id
        )

    if operation == "submit":
        (answer,) = await _at_the_same_moment(
            Timesheet, timesheet_id, submit, after_wait=delete
        )
        assert isinstance(answer, TimesheetNotFoundError), answer
        assert answer.status_code == 404
    else:
        (answer,) = await _at_the_same_moment(
            Timesheet, timesheet_id, delete, after_wait=submit
        )
        assert isinstance(answer, HRValidationError), answer
        assert str(answer) == "Only an unsubmitted draft timesheet can be deleted"
        saved = await db_async.get_one(Timesheet, timesheet_id, populate_existing=True)
        assert saved.status == TimesheetStatus.SUBMITTED


async def test_a_legacy_timesheet_keeps_its_first_approval(
    db_async: AsyncSession,
) -> None:
    owner, _, timesheet_id = await _draft_owner(db_async, "dept_ts_legacy_wait")
    approvers = [await make_user(db_async, superuser=True) for _ in range(2)]
    await submit_timesheet(
        session=db_async,
        current_user=owner,
        timesheet_id=timesheet_id,
        submission_mode=SubmissionMode.SELF,
    )

    def approve(actor: User) -> Request:
        return lambda session: approve_timesheet(
            session=session, current_user=actor, timesheet_id=timesheet_id
        )

    approval, refusal = await _at_the_same_moment(
        Timesheet, timesheet_id, *map(approve, approvers), in_order=True
    )

    assert isinstance(approval, Timesheet), approval
    assert _refusals([refusal]) == [ERROR_TIMESHEET_NOT_SUBMITTED]
    saved = await db_async.get_one(Timesheet, timesheet_id, populate_existing=True)
    assert saved.status == TimesheetStatus.APPROVED
    assert saved.approved_by_user_id == approvers[0].id


@pytest.mark.parametrize("operation", ["submit", "delete"])
async def test_another_employees_draft_is_refused_without_waiting(
    db_async: AsyncSession, operation: str
) -> None:
    _, _, timesheet_id = await _draft_owner(db_async, "dept_ts_draft_access")
    other = await make_user(db_async, superuser=True)
    async with (
        async_session_factory() as holder,
        async_session_factory() as session,
        asyncio.timeout(5),
    ):
        await holder.execute(
            select(Timesheet.id).where(Timesheet.id == timesheet_id).with_for_update()
        )
        if operation == "submit":
            with pytest.raises(HRPermissionDeniedError) as denied:
                await submit_timesheet(
                    session=session,
                    current_user=other,
                    timesheet_id=timesheet_id,
                    submission_mode=SubmissionMode.SELF,
                )
            assert str(denied.value) == ERROR_TIMESHEET_SELF_SUBMIT_ONLY_OWN
        else:
            with pytest.raises(TimesheetNotFoundError):
                await delete_draft_timesheet(
                    session=session, current_user=other, timesheet_id=timesheet_id
                )
