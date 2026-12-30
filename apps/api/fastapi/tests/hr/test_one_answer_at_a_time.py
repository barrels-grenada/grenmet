"""Two people answer the same request at the same moment, or one person submits the same
timesheet twice. Both requests have read the row before either may change it, as the routes
do. One goes through; the other is refused and changes nothing."""

import asyncio
import uuid
from collections.abc import Awaitable, Callable

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.database import async_session_factory
from src.hr.constants import (
    ERROR_TIMESHEET_ALREADY_SUBMITTED,
    ERROR_WORKFLOW_NOT_PENDING,
)
from src.hr.exceptions import HRValidationError
from src.hr.leave.service import create_leave_request
from src.hr.timesheet.models import SubmissionMode, Timesheet, TimesheetStatus
from src.hr.timesheet.service import submit_timesheet
from src.hr.workflow.models import WorkflowAction, WorkflowInstance, WorkflowStatus
from src.hr.workflow.schemas import WorkflowActionRequest
from src.hr.workflow.service import apply_workflow_action
from tests.factories import make_department, make_ready_staff
from tests.hr.test_timesheet_review_keys import (
    _load_user_with_roles,
    _submitted_instance,
)
from tests.hr.test_workflow import (
    _leave_payload,
    _make_peer,
    _make_requester,
    _setup_coapproval,
)
from tests.utils.lock_waits import wait_until_blocked

Request = Callable[[AsyncSession], Awaitable[object]]


async def _at_the_same_moment(
    model: type[WorkflowInstance] | type[Timesheet],
    row_id: uuid.UUID,
    *requests: Request,
) -> list[object]:
    """Run each request in a session of its own. All have read the row, and wait for it."""

    async def run(request: Request) -> object:
        async with async_session_factory() as session:
            read = await session.get_one(model, row_id)
            answer = await request(session)
            assert read in session  # the route keeps it until the end
            return answer

    async with async_session_factory() as holder:
        await holder.execute(
            select(model.id).where(model.id == row_id).with_for_update()
        )
        running = [asyncio.create_task(run(request)) for request in requests]
        await wait_until_blocked(count=len(requests))
        await holder.rollback()
    return await asyncio.wait_for(asyncio.gather(*running, return_exceptions=True), 20)


def _refusals(answers: list[object]) -> list[str]:
    for answer in answers:
        if isinstance(answer, BaseException) and not isinstance(
            answer, HRValidationError
        ):
            raise answer
    return [str(a) for a in answers if isinstance(a, HRValidationError)]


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
