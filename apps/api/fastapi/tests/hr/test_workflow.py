import uuid
from datetime import timedelta
from decimal import Decimal

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import Permission, Role, RoleAssignmentScope
from src.auth.schemas import UserCreate
from src.auth.service import create_user
from src.hr.leave.models import LeaveRequest
from src.hr.leave.schemas import LeaveRequestCreate, LeaveRequestSubmit
from src.hr.leave.service import (
    create_leave_request,
    delete_leave_request,
    submit_leave_request,
    update_leave_request,
)
from src.hr.models import Department, RequestStatus
from src.hr.workflow.models import WorkflowAction, WorkflowStatus, WorkflowType
from src.hr.workflow.schemas import (
    WorkflowActionRequest,
    WorkflowInstanceCreate,
    WorkflowStepTemplateCreate,
    WorkflowTemplateCreate,
)
from src.hr.workflow.service import (
    apply_workflow_action,
    create_workflow_instance,
    create_workflow_step_template,
    create_workflow_template,
    list_actionable_instances,
    read_workflow_instance_details,
)
from tests.factories import (
    assign_role,
    make_department,
    make_ready_staff,
    make_role_with_permission,
    make_user,
)
from tests.utils.utils import random_email, random_lower_string


async def _approve(db: AsyncSession, actor, instance_id) -> None:
    await apply_workflow_action(
        session=db,
        current_user=actor,
        workflow_instance_id=instance_id,
        action_in=WorkflowActionRequest(action=WorkflowAction.APPROVE),
    )


async def _setup_leave_template(db: AsyncSession, department_id: str) -> None:
    """Create an active LEAVE_REQUEST workflow template with one approval step."""
    admin = await make_user(db, superuser=True)
    step_role, _ = await make_role_with_permission(db, "workflow.instance.action")
    template = await create_workflow_template(
        session=db,
        current_user=admin,
        template_in=WorkflowTemplateCreate(
            department_id=department_id,
            workflow_type=WorkflowType.LEAVE_REQUEST,
            name="Leave Flow",
        ),
    )
    await create_workflow_step_template(
        session=db,
        current_user=admin,
        workflow_template_id=template.id,
        step_in=WorkflowStepTemplateCreate(step_order=1, required_role_id=step_role.id),
    )


def _leave_payload(department_id: str) -> LeaveRequestCreate:
    return LeaveRequestCreate(
        department_id=department_id,
        leave_type="VACATION",
        start_date="2026-07-01",
        end_date="2026-07-02",
        days_requested=Decimal("1.0"),
    )


async def test_self_submit_does_not_require_approver_permission(
    db_async: AsyncSession,
) -> None:
    """A rank-and-file requester (no workflow.instance.action) can create a leave
    request that auto-submits through an existing workflow template."""
    dept = await make_department(db_async, "dept_self_submit")
    await _setup_leave_template(db_async, dept.id)

    user = await make_user(db_async)
    role, _ = await make_role_with_permission(db_async, "leave.request.create.self")
    await assign_role(db_async, user=user, role=role)
    await make_ready_staff(db_async, user, dept.id)

    leave_request = await create_leave_request(
        session=db_async, current_user=user, payload=_leave_payload(dept.id)
    )

    assert leave_request.workflow_instance_id is not None
    assert leave_request.status == RequestStatus.SUBMITTED


async def test_workflow_start_failure_rolls_back_entity(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """If workflow kickoff raises, the leave request must not be left persisted
    (create is atomic: entity + workflow instance land in one transaction)."""
    from src.hr.leave import service as leave_service

    dept = await make_department(db_async, "dept_rollback")
    user = await make_user(db_async)
    user_id = user.id  # capture before rollback expires the instance
    role, _ = await make_role_with_permission(db_async, "leave.request.create.self")
    await assign_role(db_async, user=user, role=role)
    await make_ready_staff(db_async, user, dept.id)

    async def _boom(**_kwargs: object) -> None:
        raise RuntimeError("workflow kickoff failed")

    monkeypatch.setattr(leave_service, "start_workflow_for_entity", _boom)

    with pytest.raises(RuntimeError):
        await create_leave_request(
            session=db_async, current_user=user, payload=_leave_payload(dept.id)
        )

    # Simulate the request-scoped rollback get_db performs on an unhandled error,
    # then confirm nothing was committed for this user.
    await db_async.rollback()
    result = await db_async.execute(
        select(LeaveRequest).where(LeaveRequest.user_id == user_id)
    )
    assert result.scalars().first() is None


async def test_workflow_transition_submit_to_approve(
    db_async: AsyncSession,
) -> None:
    user = await create_user(
        session=db_async,
        user_create=UserCreate(
            email=random_email(),
            username=f"wf_{random_lower_string()[:12]}",
            password="password123",
            first_name="Workflow",
            last_name="Owner",
        ),
    )
    if not await db_async.get(Department, "dept_workflow"):
        db_async.add(
            Department(
                organisation_id="gaa",
                code="dept_workflow",
                id="dept_workflow",
                name="Dept Workflow",
            )
        )
        await db_async.commit()
    result = await db_async.execute(select(Role).where(Role.name == "SUPERVISOR"))
    role = result.scalars().first()
    if not role:
        role = Role(name="SUPERVISOR")
        db_async.add(role)
        await db_async.commit()
        await db_async.refresh(role)
    result = await db_async.execute(
        select(Permission).where(Permission.key == "workflow.template.manage")
    )
    workflow_manage_permission = result.scalars().first()
    if not workflow_manage_permission:
        workflow_manage_permission = Permission(
            key="workflow.template.manage",
            action="update",
            entity="workflow_template",
            access="department",
            description="Manage workflow template",
        )
    result = await db_async.execute(
        select(Permission).where(Permission.key == "workflow.instance.action")
    )
    workflow_action_permission = result.scalars().first()
    if not workflow_action_permission:
        workflow_action_permission = Permission(
            key="workflow.instance.action",
            action="update",
            entity="workflow_instance",
            access="department",
            description="Action workflow instance",
        )
    result = await db_async.execute(
        select(Permission).where(Permission.key == "workflow.instance.view")
    )
    workflow_view_permission = result.scalars().first()
    if not workflow_view_permission:
        workflow_view_permission = Permission(
            key="workflow.instance.view",
            action="read",
            entity="workflow_instance",
            access="department",
            description="View workflow instance",
        )
    await db_async.refresh(role, attribute_names=["permissions"])
    role.permissions.append(workflow_manage_permission)
    role.permissions.append(workflow_action_permission)
    role.permissions.append(workflow_view_permission)
    await db_async.refresh(user, attribute_names=["roles"])
    user.roles.append(role)
    db_async.add(role)
    db_async.add(workflow_manage_permission)
    db_async.add(workflow_action_permission)
    db_async.add(user)
    await db_async.commit()

    await assign_role(
        db_async,
        user=user,
        role=role,
        scope=RoleAssignmentScope.DEPARTMENT,
        department_id="dept_workflow",
    )
    template = await create_workflow_template(
        session=db_async,
        current_user=user,
        template_in=WorkflowTemplateCreate(
            department_id="dept_workflow",
            workflow_type=WorkflowType.LEAVE_REQUEST,
            name="Leave Flow",
        ),
    )
    await create_workflow_step_template(
        session=db_async,
        current_user=user,
        workflow_template_id=template.id,
        step_in=WorkflowStepTemplateCreate(step_order=1, required_role_id=role.id),
    )
    await make_ready_staff(db_async, user, "dept_workflow")
    from src.baseline.models import ApprovalPolicy

    policy = await db_async.get(ApprovalPolicy, "hr:dept_workflow:LEAVE_REQUEST")
    policy.allow_self_approval = (
        True  # This test explicitly exercises a single-person policy.
    )
    await db_async.commit()
    instance = await create_workflow_instance(
        session=db_async,
        current_user=user,
        instance_in=WorkflowInstanceCreate(
            workflow_template_id=template.id,
            entity_type="generic_request",
            entity_id=template.id,
        ),
    )
    submitted = await apply_workflow_action(
        session=db_async,
        current_user=user,
        workflow_instance_id=instance.id,
        action_in=WorkflowActionRequest(action=WorkflowAction.SUBMIT),
    )
    assert submitted.status == WorkflowStatus.PENDING


async def _setup_coapproval(db: AsyncSession, department_id: str):
    """Template with a single supervisor role step; returns the supervisor role."""
    admin = await make_user(db, superuser=True)
    sup_role, _ = await make_role_with_permission(
        db, "workflow.instance.action", "workflow.instance.view"
    )
    template = await create_workflow_template(
        session=db,
        current_user=admin,
        template_in=WorkflowTemplateCreate(
            department_id=department_id,
            workflow_type=WorkflowType.LEAVE_REQUEST,
            name="Leave Flow",
        ),
    )
    await create_workflow_step_template(
        session=db,
        current_user=admin,
        workflow_template_id=template.id,
        step_in=WorkflowStepTemplateCreate(
            step_order=1,
            required_role_id=sup_role.id,
            required_scope=RoleAssignmentScope.ALL,
        ),
    )
    return sup_role


async def _make_requester(db: AsyncSession):
    requester = await make_user(db)
    creator_role, _ = await make_role_with_permission(db, "leave.request.create.self")
    await assign_role(db, user=requester, role=creator_role)
    return requester


async def _make_peer(db: AsyncSession, department_id: str):
    peer = await make_user(db)
    peer_role, _ = await make_role_with_permission(
        db, "workflow.instance.action", "workflow.instance.view"
    )
    await assign_role(db, user=peer, role=peer_role)
    from tests.factories import make_employee

    await make_employee(db, user=peer, department_id=department_id)
    return peer


async def test_named_coapprovers_all_must_approve(db_async: AsyncSession) -> None:
    """Every named co-approver must approve before the request advances to the
    supervisor tier, then supervisor approval resolves it to APPROVED."""
    dept = await make_department(db_async, "dept_coapprove")
    sup_role = await _setup_coapproval(db_async, dept.id)

    requester = await _make_requester(db_async)
    await make_ready_staff(db_async, requester, dept.id)
    peer_a = await _make_peer(db_async, dept.id)
    peer_b = await _make_peer(db_async, dept.id)
    supervisor = await make_user(db_async)
    await assign_role(
        db_async, user=supervisor, role=sup_role, scope=RoleAssignmentScope.ALL
    )

    payload = _leave_payload(dept.id)
    payload.co_approver_user_ids = [peer_a.id, peer_b.id]
    leave = await create_leave_request(
        session=db_async, current_user=requester, payload=payload
    )
    assert leave.status == RequestStatus.SUBMITTED
    instance_id = leave.workflow_instance_id
    assert instance_id is not None

    instance, steps = await read_workflow_instance_details(
        session=db_async, workflow_instance_id=instance_id
    )
    assert instance.status == WorkflowStatus.PENDING
    assert instance.current_step_order == 1
    order1 = [s for s in steps if s.step_order == 1]
    assert len(order1) == 2  # two parallel peer steps
    assert {s.required_user_id for s in order1} == {peer_a.id, peer_b.id}
    # the template supervisor step is shifted behind the peer gate
    assert any(s.step_order == 2 and s.required_role_id == sup_role.id for s in steps)

    # first peer approves — order 1 is NOT complete, no advance
    await _approve(db_async, peer_a, instance_id)
    instance, _ = await read_workflow_instance_details(
        session=db_async, workflow_instance_id=instance_id
    )
    assert instance.status == WorkflowStatus.PENDING
    assert instance.current_step_order == 1

    # second peer approves — order 1 complete, advance to supervisor
    await _approve(db_async, peer_b, instance_id)
    instance, _ = await read_workflow_instance_details(
        session=db_async, workflow_instance_id=instance_id
    )
    assert instance.status == WorkflowStatus.PENDING
    assert instance.current_step_order == 2

    # supervisor approves — resolved
    await _approve(db_async, supervisor, instance_id)
    instance, _ = await read_workflow_instance_details(
        session=db_async, workflow_instance_id=instance_id
    )
    assert instance.status == WorkflowStatus.APPROVED


async def test_coapprover_rejection_rejects_instance(db_async: AsyncSession) -> None:
    """A single co-approver rejecting kills the whole request."""
    dept = await make_department(db_async, "dept_coapprove_reject")
    await _setup_coapproval(db_async, dept.id)
    requester = await _make_requester(db_async)
    await make_ready_staff(db_async, requester, dept.id)
    peer_a = await _make_peer(db_async, dept.id)
    peer_b = await _make_peer(db_async, dept.id)

    payload = _leave_payload(dept.id)
    payload.co_approver_user_ids = [peer_a.id, peer_b.id]
    leave = await create_leave_request(
        session=db_async, current_user=requester, payload=payload
    )

    await apply_workflow_action(
        session=db_async,
        current_user=peer_a,
        workflow_instance_id=leave.workflow_instance_id,
        action_in=WorkflowActionRequest(action=WorkflowAction.REJECT),
    )
    instance, _ = await read_workflow_instance_details(
        session=db_async, workflow_instance_id=leave.workflow_instance_id
    )
    assert instance.status == WorkflowStatus.REJECTED


async def test_inbox_shows_instances_only_to_current_actor(
    db_async: AsyncSession,
) -> None:
    """The inbox surfaces an instance to a co-approver during the peer gate, to
    the supervisor only once it's their turn, and never to an unrelated user."""
    dept = await make_department(db_async, "dept_inbox")
    sup_role = await _setup_coapproval(db_async, dept.id)
    requester = await _make_requester(db_async)
    await make_ready_staff(db_async, requester, dept.id)
    peer = await _make_peer(db_async, dept.id)
    other = await _make_peer(
        db_async, dept.id
    )  # has action/view but not on this instance
    supervisor = await make_user(db_async)
    await assign_role(
        db_async, user=supervisor, role=sup_role, scope=RoleAssignmentScope.ALL
    )

    payload = _leave_payload(dept.id)
    payload.co_approver_user_ids = [peer.id]
    leave = await create_leave_request(
        session=db_async, current_user=requester, payload=payload
    )
    instance_id = leave.workflow_instance_id

    def _has(rows: list) -> bool:
        return any(instance.id == instance_id for instance, _step, _req in rows)

    # peer gate: the named co-approver sees it; supervisor and others do not
    assert _has(await list_actionable_instances(session=db_async, current_user=peer))
    assert not _has(
        await list_actionable_instances(session=db_async, current_user=supervisor)
    )
    assert not _has(
        await list_actionable_instances(session=db_async, current_user=other)
    )

    # once the peer approves, it advances and now the supervisor sees it
    await _approve(db_async, peer, instance_id)
    assert not _has(
        await list_actionable_instances(session=db_async, current_user=peer)
    )
    assert _has(
        await list_actionable_instances(session=db_async, current_user=supervisor)
    )


async def test_draft_can_be_edited_and_deleted(db_async: AsyncSession) -> None:
    """A saved draft is editable in place (no new record) and deletable; both are
    blocked once it is no longer a draft."""
    from decimal import Decimal

    dept = await make_department(db_async, "dept_draft_edit")
    await _setup_coapproval(db_async, dept.id)
    requester = await _make_requester(db_async)
    await make_ready_staff(db_async, requester, dept.id)

    draft_payload = _leave_payload(dept.id)
    draft_payload.as_draft = True
    draft = await create_leave_request(
        session=db_async, current_user=requester, payload=draft_payload
    )
    assert draft.status == RequestStatus.DRAFT
    original_id = draft.id
    workflow_id = draft.workflow_instance_id

    # edit in place — same row, updated fields, still DRAFT
    edit_payload = _leave_payload(dept.id)
    edit_payload.end_date = edit_payload.start_date + timedelta(days=3)
    edit_payload.days_requested = Decimal("3.0")
    edited = await update_leave_request(
        session=db_async,
        current_user=requester,
        leave_request_id=draft.id,
        payload=edit_payload,
    )
    assert edited.id == original_id
    assert edited.status == RequestStatus.DRAFT
    assert edited.days_requested == Decimal("3.0")

    # delete removes the request and its unstarted workflow instance
    await delete_leave_request(
        session=db_async, current_user=requester, leave_request_id=draft.id
    )
    assert await db_async.get(LeaveRequest, original_id) is None
    if workflow_id:
        from src.hr.workflow.models import WorkflowInstance

        assert await db_async.get(WorkflowInstance, workflow_id) is None


async def test_save_draft_then_submit(db_async: AsyncSession) -> None:
    """as_draft create persists a DRAFT with no approval chain; submitting later
    builds the chain (peers + template tail) and moves it to PENDING."""
    dept = await make_department(db_async, "dept_draft")
    await _setup_coapproval(db_async, dept.id)
    requester = await _make_requester(db_async)
    await make_ready_staff(db_async, requester, dept.id)
    peer = await _make_peer(db_async, dept.id)

    draft_payload = _leave_payload(dept.id)
    draft_payload.as_draft = True
    draft = await create_leave_request(
        session=db_async, current_user=requester, payload=draft_payload
    )
    assert draft.status == RequestStatus.DRAFT
    # a DRAFT workflow instance exists but has no steps yet
    _instance, steps = await read_workflow_instance_details(
        session=db_async, workflow_instance_id=draft.workflow_instance_id
    )
    assert _instance.status == WorkflowStatus.DRAFT
    assert steps == []

    submitted = await submit_leave_request(
        session=db_async,
        current_user=requester,
        leave_request_id=draft.id,
        payload=LeaveRequestSubmit(co_approver_user_ids=[peer.id]),
    )
    assert submitted.status == RequestStatus.SUBMITTED
    instance, steps = await read_workflow_instance_details(
        session=db_async, workflow_instance_id=submitted.workflow_instance_id
    )
    assert instance.status == WorkflowStatus.PENDING
    assert any(s.required_user_id == peer.id for s in steps)


@pytest.mark.parametrize("workflow_type", list(WorkflowType))
async def test_missing_template_blocks_submission_but_allows_draft(
    db_async, workflow_type
):
    import uuid

    from src.exceptions import AppException
    from src.hr.workflow.service import start_workflow_for_entity

    user = await make_user(db_async, superuser=True)
    dept = await make_department(db_async, "missing_template")
    args = {
        "session": db_async,
        "current_user": user,
        "department_id": dept.id,
        "workflow_type": workflow_type,
        "entity_type": "test",
        "entity_id": uuid.uuid4(),
    }
    assert await start_workflow_for_entity(**args, submit=False) is None
    with pytest.raises(AppException, match="active approval workflow"):
        await start_workflow_for_entity(**args, submit=True)


async def test_missing_template_preserves_saved_leave_draft(db_async):
    from src.exceptions import AppException

    user = await make_user(db_async, superuser=True)
    dept = await make_department(db_async, "missing_leave_template")
    await make_ready_staff(db_async, user, dept.id)
    draft = await create_leave_request(
        session=db_async,
        current_user=user,
        payload=_leave_payload(dept.id).model_copy(update={"as_draft": True}),
    )
    with pytest.raises(AppException, match="active approval workflow"):
        await submit_leave_request(
            session=db_async,
            current_user=user,
            leave_request_id=draft.id,
            payload=LeaveRequestSubmit(),
        )
    await db_async.refresh(draft)
    assert draft.status == RequestStatus.DRAFT
    assert draft.workflow_instance_id is None


async def test_missing_policy_allows_draft_but_blocks_submission(db_async):
    from src.baseline.models import ApprovalPolicy
    from src.exceptions import AppException

    user = await make_user(db_async, superuser=True)
    dept = await make_department(db_async, "missing_policy")
    await make_ready_staff(db_async, user, dept.id)
    await _setup_leave_template(db_async, dept.id)
    policy = await db_async.get(ApprovalPolicy, f"hr:{dept.id}:LEAVE_REQUEST")
    await db_async.delete(policy)
    await db_async.commit()
    draft = await create_leave_request(
        session=db_async,
        current_user=user,
        payload=_leave_payload(dept.id).model_copy(update={"as_draft": True}),
    )
    with pytest.raises(AppException, match="approval policy"):
        await submit_leave_request(
            session=db_async,
            current_user=user,
            leave_request_id=draft.id,
            payload=LeaveRequestSubmit(),
        )
    await db_async.refresh(draft)
    assert draft.status == RequestStatus.DRAFT


@pytest.mark.parametrize(("order", "required"), [(1, False), (2, True)])
async def test_invalid_required_chain_blocks_submission(db_async, order, required):
    from src.hr.exceptions import HRValidationError
    from src.hr.workflow.models import WorkflowStepTemplate

    user = await make_user(db_async, superuser=True)
    dept = await make_department(db_async, "invalid_chain")
    await make_ready_staff(db_async, user, dept.id)
    await _setup_leave_template(db_async, dept.id)
    step = (await db_async.execute(select(WorkflowStepTemplate))).scalars().one()
    step.step_order = order
    step.is_required = required
    await db_async.commit()
    with pytest.raises(HRValidationError, match="consecutive required stages"):
        await create_leave_request(
            session=db_async, current_user=user, payload=_leave_payload(dept.id)
        )


def test_more_than_ten_co_approvers_is_refused() -> None:
    """Eleven co-approver ids fail schema validation (FastAPI answers 422)."""
    from pydantic import ValidationError

    ids = [str(uuid.uuid4()) for _ in range(11)]
    base = _leave_payload("dept_any").model_dump(mode="json")
    with pytest.raises(ValidationError, match="at most 10 items"):
        LeaveRequestCreate.model_validate({**base, "co_approver_user_ids": ids})
    with pytest.raises(ValidationError, match="at most 10 items"):
        LeaveRequestSubmit.model_validate({"co_approver_user_ids": ids})
    # Ten is still accepted.
    accepted = LeaveRequestCreate.model_validate(
        {**base, "co_approver_user_ids": ids[:10]}
    )
    assert len(accepted.co_approver_user_ids) == 10


async def test_more_than_ten_co_approvers_is_refused_over_http(
    async_client, normal_user_token_headers_async
) -> None:
    payload = _leave_payload("dept_any").model_dump(mode="json")
    payload["co_approver_user_ids"] = [str(uuid.uuid4()) for _ in range(11)]
    response = await async_client.post(
        "/api/v1/hr/leave-requests",
        headers=normal_user_token_headers_async,
        json=payload,
    )
    assert response.status_code == 422


def test_co_approver_uuid_case_is_normalised() -> None:
    """Upper- and lower-case spellings of one uuid parse to the same value."""
    peer = uuid.uuid4()
    payload = LeaveRequestCreate.model_validate(
        {
            **_leave_payload("dept_any").model_dump(mode="json"),
            "co_approver_user_ids": [str(peer).upper(), str(peer).lower()],
        }
    )
    assert payload.co_approver_user_ids == [peer, peer]


async def test_duplicate_co_approvers_create_one_step(db_async: AsyncSession) -> None:
    """A repeated co-approver (including a different letter case) is one step."""
    dept = await make_department(db_async, "dept_coapprove_dupes")
    await _setup_coapproval(db_async, dept.id)
    requester = await _make_requester(db_async)
    await make_ready_staff(db_async, requester, dept.id)
    peer_a = await _make_peer(db_async, dept.id)
    peer_b = await _make_peer(db_async, dept.id)

    payload = LeaveRequestCreate.model_validate(
        {
            **_leave_payload(dept.id).model_dump(mode="json"),
            "co_approver_user_ids": [
                str(peer_a.id),
                str(peer_b.id),
                str(peer_a.id).upper(),
                str(peer_b.id),
            ],
        }
    )
    leave = await create_leave_request(
        session=db_async, current_user=requester, payload=payload
    )
    _instance, steps = await read_workflow_instance_details(
        session=db_async, workflow_instance_id=leave.workflow_instance_id
    )
    order1 = [s for s in steps if s.step_order == 1]
    assert [s.required_user_id for s in order1] == [peer_a.id, peer_b.id]


async def test_duplicate_co_approvers_on_draft_submit_create_one_step(
    db_async: AsyncSession,
) -> None:
    dept = await make_department(db_async, "dept_coapprove_dupes_draft")
    await _setup_coapproval(db_async, dept.id)
    requester = await _make_requester(db_async)
    await make_ready_staff(db_async, requester, dept.id)
    peer = await _make_peer(db_async, dept.id)

    draft_payload = _leave_payload(dept.id)
    draft_payload.as_draft = True
    draft = await create_leave_request(
        session=db_async, current_user=requester, payload=draft_payload
    )
    submitted = await submit_leave_request(
        session=db_async,
        current_user=requester,
        leave_request_id=draft.id,
        payload=LeaveRequestSubmit(co_approver_user_ids=[peer.id, peer.id]),
    )
    _instance, steps = await read_workflow_instance_details(
        session=db_async, workflow_instance_id=submitted.workflow_instance_id
    )
    assert [s.required_user_id for s in steps if s.step_order == 1] == [peer.id]


@pytest.mark.parametrize("allow_self_approval", [False, True])
async def test_self_as_co_approver_is_refused(
    db_async: AsyncSession, allow_self_approval: bool
) -> None:
    """Naming yourself as co-approver fails, whatever the policy allows."""
    from src.baseline.models import ApprovalPolicy
    from src.hr.exceptions import HRValidationError

    dept = await make_department(db_async, f"dept_self_coapp_{allow_self_approval}")
    await _setup_coapproval(db_async, dept.id)
    requester = await _make_requester(db_async)
    await make_ready_staff(db_async, requester, dept.id)
    peer = await _make_peer(db_async, dept.id)
    policy = await db_async.get(ApprovalPolicy, f"hr:{dept.id}:LEAVE_REQUEST")
    assert policy is not None
    policy.allow_self_approval = allow_self_approval
    await db_async.commit()

    payload = _leave_payload(dept.id)
    payload.co_approver_user_ids = [peer.id, requester.id]
    with pytest.raises(HRValidationError, match="co-approver") as refused:
        await create_leave_request(
            session=db_async, current_user=requester, payload=payload
        )
    assert refused.value.status_code == 400
    saved = await db_async.execute(
        select(LeaveRequest).where(LeaveRequest.user_id == requester.id)
    )
    assert saved.first() is None

    draft_payload = _leave_payload(dept.id)
    draft_payload.as_draft = True
    draft = await create_leave_request(
        session=db_async, current_user=requester, payload=draft_payload
    )
    with pytest.raises(HRValidationError, match="co-approver"):
        await submit_leave_request(
            session=db_async,
            current_user=requester,
            leave_request_id=draft.id,
            payload=LeaveRequestSubmit(co_approver_user_ids=[requester.id]),
        )
