"""A person cannot hold two pending or approved leave requests on the same dates (#3866)."""

from datetime import date, timedelta
from decimal import Decimal

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.utils import create_access_token
from src.exceptions import AppException
from src.hr.exceptions import LeaveOverlapError
from src.hr.leave.models import LeaveRequest, LeaveType
from src.hr.leave.schemas import LeaveRequestCreate, LeaveRequestSubmit
from src.hr.leave.service import (
    create_leave_request,
    submit_leave_request,
    update_leave_request,
)
from src.hr.models import RequestStatus
from tests.factories import (
    assign_role,
    make_department,
    make_ready_staff,
    make_role_with_permission,
    make_user,
)
from tests.hr.test_returned_state import _return, _submitted_leave
from tests.hr.test_workflow import _setup_leave_template


async def _requester(db: AsyncSession, dept_id: str):
    user = await make_user(db)
    dept = await make_department(db, dept_id)
    role, _ = await make_role_with_permission(db, "leave.request.create.self")
    await assign_role(db, user=user, role=role)
    await make_ready_staff(db, user, dept.id)
    await _setup_leave_template(db, dept.id)
    return user, dept


def _payload(
    dept_id: str, start: date, end: date, *, draft: bool = False
) -> LeaveRequestCreate:
    return LeaveRequestCreate(
        department_id=dept_id,
        leave_type=LeaveType.VACATION,
        start_date=start,
        end_date=end,
        days_requested=Decimal("1"),
        as_draft=draft,
    )


async def _create(db, user, dept_id, start, end, *, draft=False):
    return await create_leave_request(
        session=db,
        current_user=user,
        payload=_payload(dept_id, start, end, draft=draft),
    )


JULY_6 = date(2026, 7, 6)
JULY_7 = date(2026, 7, 7)
JULY_8 = date(2026, 7, 8)
JULY_9 = date(2026, 7, 9)


async def test_create_over_a_submitted_request_is_a_409(db_async: AsyncSession):
    user, dept = await _requester(db_async, "dept_ovl_create")
    await _create(db_async, user, dept.id, JULY_6, JULY_7)

    with pytest.raises(LeaveOverlapError) as caught:
        await _create(db_async, user, dept.id, JULY_7, JULY_8)

    assert caught.value.status_code == 409
    assert caught.value.extra == {"code": "leave_overlap"}
    assert "2026-07-06" in caught.value.message


async def test_create_over_an_approved_request_is_refused(db_async: AsyncSession):
    user, dept = await _requester(db_async, "dept_ovl_approved")
    first = await _create(db_async, user, dept.id, JULY_6, JULY_7)
    first.status = RequestStatus.APPROVED
    await db_async.commit()

    with pytest.raises(LeaveOverlapError):
        await _create(db_async, user, dept.id, JULY_6, JULY_6)


async def test_adjacent_dates_and_other_people_do_not_clash(db_async: AsyncSession):
    user, dept = await _requester(db_async, "dept_ovl_ok")
    await _create(db_async, user, dept.id, JULY_6, JULY_7)
    await _create(db_async, user, dept.id, JULY_8, JULY_9)

    other = await make_user(db_async)
    role, _ = await make_role_with_permission(db_async, "leave.request.create.self")
    await assign_role(db_async, user=other, role=role)
    await make_ready_staff(db_async, other, dept.id)
    await _create(db_async, other, dept.id, JULY_6, JULY_7)


@pytest.mark.parametrize(
    "status", [RequestStatus.REJECTED, RequestStatus.CANCELLED, RequestStatus.RETURNED]
)
async def test_released_or_private_requests_do_not_hold_dates(
    db_async: AsyncSession, status: RequestStatus
):
    user, dept = await _requester(db_async, f"dept_ovl_{status.value.lower()}")
    first = await _create(db_async, user, dept.id, JULY_6, JULY_7)
    first.status = status
    await db_async.commit()

    await _create(db_async, user, dept.id, JULY_6, JULY_7)


async def test_a_draft_does_not_block_but_is_checked_itself(db_async: AsyncSession):
    user, dept = await _requester(db_async, "dept_ovl_draft")
    await _create(db_async, user, dept.id, JULY_6, JULY_7, draft=True)
    # Another draft over the same dates is allowed ...
    await _create(db_async, user, dept.id, JULY_6, JULY_7, draft=True)
    # ... and so is a submitted request, because drafts hold nothing.
    await _create(db_async, user, dept.id, JULY_6, JULY_7)
    # A draft is still checked against submitted requests when saved.
    with pytest.raises(LeaveOverlapError):
        await _create(db_async, user, dept.id, JULY_7, JULY_8, draft=True)


async def test_update_into_a_held_range_is_refused(db_async: AsyncSession):
    user, dept = await _requester(db_async, "dept_ovl_update")
    await _create(db_async, user, dept.id, JULY_6, JULY_7)
    draft = await _create(db_async, user, dept.id, JULY_8, JULY_9, draft=True)

    with pytest.raises(LeaveOverlapError):
        await update_leave_request(
            session=db_async,
            current_user=user,
            leave_request_id=draft.id,
            payload=_payload(dept.id, JULY_7, JULY_8, draft=True),
        )
    # Re-saving a draft over its own dates is not an overlap with itself.
    await update_leave_request(
        session=db_async,
        current_user=user,
        leave_request_id=draft.id,
        payload=_payload(dept.id, JULY_8, JULY_9, draft=True),
    )


async def test_submit_is_refused_when_dates_were_taken_meanwhile(
    db_async: AsyncSession,
):
    user, dept = await _requester(db_async, "dept_ovl_submit")
    draft = await _create(db_async, user, dept.id, JULY_6, JULY_7, draft=True)
    await _create(db_async, user, dept.id, JULY_7, JULY_8)

    with pytest.raises(LeaveOverlapError):
        await submit_leave_request(
            session=db_async,
            current_user=user,
            leave_request_id=draft.id,
            payload=LeaveRequestSubmit(),
        )
    stored = await db_async.get(LeaveRequest, draft.id)
    assert stored is not None
    assert stored.status == RequestStatus.DRAFT


async def test_resubmitting_a_returned_request_over_held_dates_is_refused(
    db_async: AsyncSession,
):
    dept = await make_department(db_async, "dept_ovl_returned")
    requester, supervisor, leave = await _submitted_leave(db_async, dept.id)
    await _return(db_async, supervisor, leave.workflow_instance_id, "Fix the dates")
    await db_async.refresh(leave)
    assert leave.status == RequestStatus.RETURNED
    # RETURNED holds nothing, so the dates can be taken again meanwhile.
    await _create(db_async, requester, dept.id, leave.start_date, leave.end_date)

    with pytest.raises(LeaveOverlapError):
        await submit_leave_request(
            session=db_async,
            current_user=requester,
            leave_request_id=leave.id,
            payload=LeaveRequestSubmit(),
        )


async def test_workflow_route_cannot_submit_a_draft_leave_instance(
    db_async: AsyncSession,
):
    from src.hr.workflow.models import WorkflowAction
    from src.hr.workflow.schemas import WorkflowActionRequest
    from src.hr.workflow.service import apply_workflow_action

    user, dept = await _requester(db_async, "dept_ovl_wf_guard")
    role, _ = await make_role_with_permission(
        db_async, "workflow.instance.action", "workflow.instance.view"
    )
    await assign_role(db_async, user=user, role=role)
    draft = await _create(db_async, user, dept.id, JULY_6, JULY_7, draft=True)
    assert draft.workflow_instance_id is not None

    with pytest.raises(AppException, match="Submit through the form"):
        await apply_workflow_action(
            session=db_async,
            current_user=user,
            workflow_instance_id=draft.workflow_instance_id,
            action_in=WorkflowActionRequest(action=WorkflowAction.SUBMIT),
        )


async def test_api_answers_409_with_the_overlap_code(
    async_client: httpx.AsyncClient, db_async: AsyncSession
):
    user, dept = await _requester(db_async, "dept_ovl_api")
    await _create(db_async, user, dept.id, JULY_6, JULY_7)
    token = create_access_token(user.id, expires_delta=timedelta(minutes=5))

    response = await async_client.post(
        "/api/v1/hr/leave-requests",
        headers={"Authorization": f"Bearer {token}"},
        json={
            "department_id": dept.id,
            "leave_type": "VACATION",
            "start_date": "2026-07-07",
            "end_date": "2026-07-08",
            "days_requested": "1",
            "as_draft": False,
        },
    )

    assert response.status_code == 409
    body = response.json()
    assert body["code"] == "leave_overlap"
    assert "2026-07-06" in body["detail"]
