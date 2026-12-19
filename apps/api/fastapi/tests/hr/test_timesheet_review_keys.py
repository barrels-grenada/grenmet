"""One key per review action: timesheet reject and return, phone punch approve and
reject (#3424, D5). Approving a timesheet needs ``timesheet.approve`` on the timesheet
route and on the generic workflow route alike (#4329)."""

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import RoleAssignmentScope, User
from src.auth.permissions import DEFAULT_ROLES, TIMESHEET_REVIEW_SPLIT_KEYS
from src.exceptions import AppException, AuthorizationError
from src.hr.attendance import punch_service
from src.hr.timesheet.models import SubmissionMode, TimesheetStatus
from src.hr.timesheet.service import approve_timesheet, submit_timesheet
from src.hr.workflow import service as workflow_service
from src.hr.workflow.models import (
    WorkflowAction,
    WorkflowInstance,
    WorkflowStatus,
    WorkflowStepInstance,
    WorkflowStepTemplate,
    WorkflowType,
)
from src.hr.workflow.schemas import (
    WorkflowActionRequest,
    WorkflowStepTemplateCreate,
    WorkflowTemplateCreate,
)
from src.hr.workflow.service import (
    create_workflow_step_template,
    create_workflow_template,
)
from tests.factories import (
    _load_user_with_roles,
    assign_role,
    make_department,
    make_employee,
    make_ready_staff,
    make_role_with_permission,
    make_user,
)
from tests.hr.test_phone_punch_approval import (
    _punch,
    _world,
)
from tests.hr.test_timesheet_service import _make_timesheet


def test_every_default_role_holding_approve_holds_the_split_keys() -> None:
    holders = [
        name for name, (_, keys) in DEFAULT_ROLES.items() if "timesheet.approve" in keys
    ]
    assert holders
    for name in holders:
        assert set(TIMESHEET_REVIEW_SPLIT_KEYS) <= set(DEFAULT_ROLES[name][1]), name


def test_the_recording_stage_role_keeps_reject_and_return_but_not_punch_review() -> (
    None
):
    keys = set(DEFAULT_ROLES["hr-recorder"][1])
    assert "timesheet.approve" not in keys
    assert {"timesheet.review.reject", "timesheet.review.return"} <= keys
    assert not keys & {"attendance.punches.approve", "attendance.punches.reject"}


async def _submitted_instance(
    db: AsyncSession, dept_id: str, *extra_keys: str, named_user: bool = False
) -> tuple[WorkflowInstance, User]:
    """A submitted timesheet whose stage 1 is a role holding the workflow keys plus
    ``extra_keys``; returns the instance and a holder of that role."""
    dept = await make_department(db, dept_id)
    admin = await make_user(db, superuser=True)
    sup_role, _ = await make_role_with_permission(
        db, "workflow.instance.action", "workflow.instance.view", *extra_keys
    )
    supervisor = await make_user(db)
    await assign_role(db, user=supervisor, role=sup_role, scope=RoleAssignmentScope.ALL)
    if named_user:
        await make_ready_staff(db, supervisor, dept.id)
    template = await create_workflow_template(
        session=db,
        current_user=admin,
        template_in=WorkflowTemplateCreate(
            department_id=dept.id,
            workflow_type=WorkflowType.TIMESHEET,
            name="Timesheet Flow",
        ),
    )
    await create_workflow_step_template(
        session=db,
        current_user=admin,
        workflow_template_id=template.id,
        step_in=WorkflowStepTemplateCreate(
            step_order=1,
            required_role_id=None if named_user else sup_role.id,
            required_user_id=supervisor.id if named_user else None,
            required_scope=RoleAssignmentScope.ALL,
        ),
    )
    user = await make_user(db)
    role, _ = await make_role_with_permission(db, "timesheet.submit.self")
    await assign_role(db, user=user, role=role)
    await make_ready_staff(db, user, dept.id)
    timesheet = await _make_timesheet(db, user, dept.id)
    await submit_timesheet(
        session=db,
        current_user=user,
        timesheet_id=timesheet.id,
        submission_mode=SubmissionMode.SELF,
    )
    instance = await db.scalar(
        select(WorkflowInstance).where(WorkflowInstance.entity_id == timesheet.id)
    )
    assert instance is not None
    return instance, supervisor


@pytest.mark.parametrize(
    ("action", "key", "dept_id"),
    [
        (WorkflowAction.REJECT, "timesheet.review.reject", "dept_tskey_reject"),
        (WorkflowAction.RETURN, "timesheet.review.return", "dept_tskey_return"),
    ],
)
async def test_rejecting_or_returning_a_timesheet_needs_its_own_key(
    db_async: AsyncSession, action: WorkflowAction, key: str, dept_id: str
) -> None:
    other = (
        "timesheet.review.return"
        if key == "timesheet.review.reject"
        else "timesheet.review.reject"
    )
    # The step is theirs and they hold timesheet.approve and the other action's key,
    # but not this action's key: refused, and the form stays pending.
    instance, supervisor = await _submitted_instance(
        db_async, dept_id, "timesheet.approve", other
    )
    request = WorkflowActionRequest(action=action, comments="not right")
    with pytest.raises(AuthorizationError):
        await workflow_service.apply_workflow_action(
            session=db_async,
            current_user=supervisor,
            workflow_instance_id=instance.id,
            action_in=request,
        )
    await db_async.refresh(instance)
    assert instance.status == WorkflowStatus.PENDING


@pytest.mark.parametrize(
    ("action", "key", "status", "dept_id"),
    [
        (
            WorkflowAction.REJECT,
            "timesheet.review.reject",
            WorkflowStatus.REJECTED,
            "dept_tskey_reject_ok",
        ),
        (
            WorkflowAction.RETURN,
            "timesheet.review.return",
            WorkflowStatus.RETURNED,
            "dept_tskey_return_ok",
        ),
    ],
)
async def test_the_key_holder_can_reject_or_return(
    db_async: AsyncSession,
    action: WorkflowAction,
    key: str,
    status: WorkflowStatus,
    dept_id: str,
) -> None:
    instance, supervisor = await _submitted_instance(db_async, dept_id, key)
    await workflow_service.apply_workflow_action(
        session=db_async,
        current_user=supervisor,
        workflow_instance_id=instance.id,
        action_in=WorkflowActionRequest(action=action, comments="not right"),
    )
    await db_async.refresh(instance)
    assert instance.status == status


async def test_generic_route_approve_needs_timesheet_approve(
    db_async: AsyncSession,
) -> None:
    # The step is theirs and they hold the review keys, but not timesheet.approve.
    instance, supervisor = await _submitted_instance(
        db_async,
        "dept_tskey_approve_no",
        "timesheet.review.reject",
        "timesheet.review.return",
    )
    with pytest.raises(AuthorizationError):
        await workflow_service.apply_workflow_action(
            session=db_async,
            current_user=supervisor,
            workflow_instance_id=instance.id,
            action_in=WorkflowActionRequest(action=WorkflowAction.APPROVE),
        )
    await db_async.refresh(instance)
    assert instance.status == WorkflowStatus.PENDING


async def test_generic_route_approve_works_with_timesheet_approve(
    db_async: AsyncSession,
) -> None:
    instance, supervisor = await _submitted_instance(
        db_async, "dept_tskey_approve_ok", "timesheet.approve"
    )
    await workflow_service.apply_workflow_action(
        session=db_async,
        current_user=supervisor,
        workflow_instance_id=instance.id,
        action_in=WorkflowActionRequest(action=WorkflowAction.APPROVE),
    )
    await db_async.refresh(instance)
    assert instance.status == WorkflowStatus.APPROVED


async def test_a_named_user_stage_approver_approves_without_the_key(
    db_async: AsyncSession,
) -> None:
    instance, assignee = await _submitted_instance(
        db_async, "dept_tskey_approve_named", named_user=True
    )
    await workflow_service.apply_workflow_action(
        session=db_async,
        current_user=assignee,
        workflow_instance_id=instance.id,
        action_in=WorkflowActionRequest(action=WorkflowAction.APPROVE),
    )
    await db_async.refresh(instance)
    assert instance.status == WorkflowStatus.APPROVED


async def test_timesheet_route_approve_needs_timesheet_approve(
    db_async: AsyncSession,
) -> None:
    instance, supervisor = await _submitted_instance(
        db_async, "dept_tskey_route_no", "timesheet.review.reject"
    )
    with pytest.raises(AuthorizationError):
        await approve_timesheet(
            session=db_async,
            current_user=supervisor,
            timesheet_id=instance.entity_id,
        )
    await db_async.refresh(instance)
    assert instance.status == WorkflowStatus.PENDING


async def test_timesheet_route_approve_works_with_timesheet_approve(
    db_async: AsyncSession,
) -> None:
    instance, supervisor = await _submitted_instance(
        db_async, "dept_tskey_route_ok", "timesheet.approve"
    )
    timesheet = await approve_timesheet(
        session=db_async,
        current_user=supervisor,
        timesheet_id=instance.entity_id,
    )
    assert timesheet.status == TimesheetStatus.APPROVED


async def test_a_stage_approver_cannot_cancel_a_timesheet_without_the_reject_key(
    db_async: AsyncSession,
) -> None:
    # Cancel finalizes as a rejection, so it needs the reject key (not return).
    instance, supervisor = await _submitted_instance(
        db_async, "dept_tskey_cancel", "timesheet.approve", "timesheet.review.return"
    )
    with pytest.raises(AuthorizationError):
        await workflow_service.apply_workflow_action(
            session=db_async,
            current_user=supervisor,
            workflow_instance_id=instance.id,
            action_in=WorkflowActionRequest(action=WorkflowAction.CANCEL),
        )
    await db_async.refresh(instance)
    assert instance.status == WorkflowStatus.PENDING


async def test_the_reject_key_holder_can_cancel_a_timesheet(
    db_async: AsyncSession,
) -> None:
    instance, supervisor = await _submitted_instance(
        db_async, "dept_tskey_cancel_ok", "timesheet.review.reject"
    )
    await workflow_service.apply_workflow_action(
        session=db_async,
        current_user=supervisor,
        workflow_instance_id=instance.id,
        action_in=WorkflowActionRequest(action=WorkflowAction.CANCEL),
    )
    await db_async.refresh(instance)
    assert instance.status == WorkflowStatus.CANCELLED


@pytest.mark.parametrize(
    "action", [WorkflowAction.REJECT, WorkflowAction.RETURN, WorkflowAction.CANCEL]
)
async def test_a_named_user_stage_approver_acts_without_the_keys(
    db_async: AsyncSession, action: WorkflowAction
) -> None:
    # A step naming a user holds no role to copy the keys to; being the named
    # assignee at the current step is the authority.
    instance, assignee = await _submitted_instance(
        db_async, f"dept_tskey_named_{action.value.lower()}", named_user=True
    )
    await workflow_service.apply_workflow_action(
        session=db_async,
        current_user=assignee,
        workflow_instance_id=instance.id,
        action_in=WorkflowActionRequest(action=action, comments="not right"),
    )
    await db_async.refresh(instance)
    assert instance.status != WorkflowStatus.PENDING


async def test_approve_only_cannot_reject_a_punch_and_reject_only_cannot_approve(
    db_async: AsyncSession,
) -> None:
    employee, _, token = await _world(db_async)
    arrive = await _punch(db_async, employee, token, 9, 30)
    depart = await _punch(db_async, employee, token, 18, 0)
    dept = arrive.department_id
    approver = await make_user(db_async)
    rejecter = await make_user(db_async)
    for user, key in (
        (approver, "attendance.punches.approve"),
        (rejecter, "attendance.punches.reject"),
    ):
        await make_employee(db_async, user=user, department_id=dept)
        role, _ = await make_role_with_permission(db_async, key)
        await assign_role(
            db_async,
            user=user,
            role=role,
            scope=RoleAssignmentScope.DEPARTMENT,
            department_id=dept,
        )
    with pytest.raises(AuthorizationError):
        await punch_service.reject_punch(
            session=db_async,
            current_user=approver,
            punch_id=depart.id,
            reason="no",
        )
    with pytest.raises(AuthorizationError):
        await punch_service.approve_punch(
            session=db_async, current_user=rejecter, punch_id=arrive.id
        )
    # Either key lists the pending punches; the key decides the action.
    for user in (approver, rejecter):
        rows, _ = await punch_service.list_pending(
            session=db_async, current_user=user, limit=50, offset=0
        )
        assert {row[0].id for row in rows} == {arrive.id, depart.id}
    rejected = await punch_service.reject_punch(
        session=db_async, current_user=rejecter, punch_id=depart.id, reason="no"
    )
    assert rejected.status == "REJECTED"


async def test_a_punch_review_role_without_the_keys_sees_nothing(
    db_async: AsyncSession,
) -> None:
    employee, _, token = await _world(db_async)
    await _punch(db_async, employee, token, 9, 30)
    only_timesheet = await make_user(db_async)
    await make_employee(db_async, user=only_timesheet, department_id=_dept())
    role, _ = await make_role_with_permission(db_async, "timesheet.approve")
    await assign_role(db_async, user=only_timesheet, role=role)
    with pytest.raises(AuthorizationError):
        await punch_service.list_pending(
            session=db_async, current_user=only_timesheet, limit=50, offset=0
        )


def _dept() -> str:
    from tests.hr.test_clock_in import DEPT

    return DEPT


@pytest.mark.parametrize("entity_type", ["attendance", "attendance_correction"])
@pytest.mark.parametrize(
    "action",
    [WorkflowAction.REJECT, WorkflowAction.RETURN, WorkflowAction.CANCEL],
)
async def test_attendance_reviews_need_the_same_keys_as_timesheets(
    db_async: AsyncSession, entity_type: str, action: WorkflowAction
) -> None:
    dept_id = f"dept_attkey_{entity_type}_{action.value.lower()}"
    instance, supervisor = await _submitted_instance(
        db_async, dept_id, "timesheet.approve"
    )
    instance.entity_type = entity_type
    await db_async.commit()
    with pytest.raises(AuthorizationError):
        await workflow_service.apply_workflow_action(
            session=db_async,
            current_user=supervisor,
            workflow_instance_id=instance.id,
            action_in=WorkflowActionRequest(action=action, comments="no"),
        )
    await db_async.refresh(instance)
    assert instance.status == WorkflowStatus.PENDING


@pytest.mark.parametrize("entity_type", ["attendance", "attendance_correction"])
async def test_attendance_review_key_holder_passes_the_key_gate(
    db_async: AsyncSession, entity_type: str
) -> None:
    # The holder is past the key check: the failure is the finalizer finding no real
    # attendance record behind this stand-in instance, not an authorization error.
    instance, supervisor = await _submitted_instance(
        db_async, f"dept_attkey_ok_{entity_type}", "timesheet.review.reject"
    )
    instance.entity_type = entity_type
    await db_async.commit()
    with pytest.raises(AppException, match=r"does not match|not found"):
        await workflow_service.apply_workflow_action(
            session=db_async,
            current_user=supervisor,
            workflow_instance_id=instance.id,
            action_in=WorkflowActionRequest(
                action=WorkflowAction.REJECT, comments="no"
            ),
        )


async def test_a_named_user_cannot_use_the_exception_on_a_parallel_role_step(
    db_async: AsyncSession,
) -> None:
    instance, named = await _submitted_instance(
        db_async, "dept_tskey_parallel", named_user=True
    )
    role, _ = await make_role_with_permission(
        db_async, "workflow.instance.action", "workflow.instance.view"
    )
    await assign_role(db_async, user=named, role=role, scope=RoleAssignmentScope.ALL)
    steps = list(
        await db_async.scalars(
            select(WorkflowStepInstance).where(
                WorkflowStepInstance.workflow_instance_id == instance.id
            )
        )
    )
    named_step = steps[0]
    assert named_step.required_user_id == named.id
    role_step = WorkflowStepInstance(
        workflow_instance_id=instance.id,
        step_order=named_step.step_order,
        required_role_id=role.id,
        required_scope=RoleAssignmentScope.ALL,
        is_required=True,
    )
    db_async.add(role_step)
    await db_async.commit()
    with pytest.raises(AuthorizationError):
        await workflow_service.apply_workflow_action(
            session=db_async,
            current_user=named,
            workflow_instance_id=instance.id,
            action_in=WorkflowActionRequest(
                step_id=role_step.id, action=WorkflowAction.REJECT, comments="no"
            ),
        )
    await db_async.refresh(instance)
    assert instance.status == WorkflowStatus.PENDING
    await workflow_service.apply_workflow_action(
        session=db_async,
        current_user=named,
        workflow_instance_id=instance.id,
        action_in=WorkflowActionRequest(
            step_id=named_step.id, action=WorkflowAction.REJECT, comments="no"
        ),
    )
    await db_async.refresh(instance)
    assert instance.status == WorkflowStatus.REJECTED


async def test_resubmission_after_a_template_change_follows_the_current_stage_roles(
    db_async: AsyncSession,
) -> None:
    # A returned timesheet resubmits as a fresh instance built from the current
    # template, so a role removed from the template loses reject and the role now
    # on the template gains it (#4329).
    instance, old_approver = await _submitted_instance(
        db_async, "dept_tskey_resubmit", "timesheet.review.return"
    )
    instance_id, entity_id = instance.id, instance.entity_id
    old_approver_id = old_approver.id
    template_id, owner_id = instance.workflow_template_id, instance.requested_by_user_id
    await workflow_service.apply_workflow_action(
        session=db_async,
        current_user=old_approver,
        workflow_instance_id=instance.id,
        action_in=WorkflowActionRequest(
            action=WorkflowAction.RETURN, comments="fix it"
        ),
    )
    await db_async.refresh(instance)
    assert instance.status == WorkflowStatus.RETURNED

    new_role, _ = await make_role_with_permission(
        db_async,
        "workflow.instance.action",
        "workflow.instance.view",
        "timesheet.review.reject",
    )
    new_approver = await make_user(db_async)
    new_role_id, new_approver_id = new_role.id, new_approver.id
    await assign_role(
        db_async, user=new_approver, role=new_role, scope=RoleAssignmentScope.ALL
    )
    step_template = await db_async.scalar(
        select(WorkflowStepTemplate).where(
            WorkflowStepTemplate.workflow_template_id == template_id
        )
    )
    assert step_template is not None
    step_template.required_role_id = new_role_id
    db_async.add(step_template)
    await db_async.flush()

    owner = await _load_user_with_roles(db_async, owner_id)
    assert owner is not None
    await submit_timesheet(
        session=db_async,
        current_user=owner,
        timesheet_id=entity_id,
        submission_mode=SubmissionMode.SELF,
    )
    fresh = await db_async.scalar(
        select(WorkflowInstance)
        .where(
            WorkflowInstance.entity_id == entity_id,
            WorkflowInstance.id != instance_id,
        )
        .order_by(WorkflowInstance.created_at.desc())
    )
    assert fresh is not None
    fresh_id = fresh.id
    assert fresh.status == WorkflowStatus.PENDING
    step_roles = set(
        await db_async.scalars(
            select(WorkflowStepInstance.required_role_id).where(
                WorkflowStepInstance.workflow_instance_id == fresh_id
            )
        )
    )
    assert step_roles == {new_role_id}

    old_approver = await _load_user_with_roles(db_async, old_approver_id)
    new_approver = await _load_user_with_roles(db_async, new_approver_id)
    with pytest.raises(AppException):
        await workflow_service.apply_workflow_action(
            session=db_async,
            current_user=old_approver,
            workflow_instance_id=fresh_id,
            action_in=WorkflowActionRequest(
                action=WorkflowAction.REJECT, comments="no"
            ),
        )
    await workflow_service.apply_workflow_action(
        session=db_async,
        current_user=new_approver,
        workflow_instance_id=fresh_id,
        action_in=WorkflowActionRequest(action=WorkflowAction.REJECT, comments="no"),
    )
    await db_async.refresh(fresh)
    assert fresh.status == WorkflowStatus.REJECTED


async def test_a_recording_stage_completes_without_timesheet_approve(
    db_async: AsyncSession,
) -> None:
    # The seeded HR recording stage is not required and has the RECORDING purpose;
    # its role holds the workflow keys but never timesheet.approve (#4329).
    dept = await make_department(db_async, "dept_tskey_recording")
    admin = await make_user(db_async, superuser=True)
    appr_role, _ = await make_role_with_permission(
        db_async,
        "workflow.instance.action",
        "workflow.instance.view",
        "timesheet.approve",
    )
    rec_role, _ = await make_role_with_permission(
        db_async, "workflow.instance.action", "workflow.instance.view"
    )
    approver = await make_user(db_async)
    recorder = await make_user(db_async)
    await assign_role(
        db_async, user=approver, role=appr_role, scope=RoleAssignmentScope.ALL
    )
    await assign_role(
        db_async, user=recorder, role=rec_role, scope=RoleAssignmentScope.ALL
    )
    template = await create_workflow_template(
        session=db_async,
        current_user=admin,
        template_in=WorkflowTemplateCreate(
            department_id=dept.id,
            workflow_type=WorkflowType.TIMESHEET,
            name="Timesheet Flow",
        ),
    )
    for order, role, required, purpose in (
        (1, appr_role, True, "APPROVAL"),
        (2, rec_role, False, "RECORDING"),
    ):
        await create_workflow_step_template(
            session=db_async,
            current_user=admin,
            workflow_template_id=template.id,
            step_in=WorkflowStepTemplateCreate(
                step_order=order,
                required_role_id=role.id,
                required_scope=RoleAssignmentScope.ALL,
                is_required=required,
                purpose=purpose,
            ),
        )
    user = await make_user(db_async)
    role, _ = await make_role_with_permission(db_async, "timesheet.submit.self")
    await assign_role(db_async, user=user, role=role)
    await make_ready_staff(db_async, user, dept.id)
    timesheet = await _make_timesheet(db_async, user, dept.id)
    await submit_timesheet(
        session=db_async,
        current_user=user,
        timesheet_id=timesheet.id,
        submission_mode=SubmissionMode.SELF,
    )
    instance = await db_async.scalar(
        select(WorkflowInstance).where(WorkflowInstance.entity_id == timesheet.id)
    )
    assert instance is not None
    instance_id = instance.id
    await workflow_service.apply_workflow_action(
        session=db_async,
        current_user=approver,
        workflow_instance_id=instance_id,
        action_in=WorkflowActionRequest(action=WorkflowAction.APPROVE),
    )
    recorder = await _load_user_with_roles(db_async, recorder.id)
    await workflow_service.apply_workflow_action(
        session=db_async,
        current_user=recorder,
        workflow_instance_id=instance_id,
        action_in=WorkflowActionRequest(action=WorkflowAction.APPROVE),
    )
    recording = await db_async.scalar(
        select(WorkflowStepInstance).where(
            WorkflowStepInstance.workflow_instance_id == instance_id,
            WorkflowStepInstance.purpose == "RECORDING",
        )
    )
    assert recording is not None
    await db_async.refresh(recording)
    assert recording.action == WorkflowAction.APPROVE
