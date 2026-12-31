import logging
import uuid
from typing import Any

from sqlalchemy import exists, false, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import policy as auth_policy
from src.auth.models import User
from src.auth.policy import (
    can_act_on_user,
    can_act_on_user_for_role,
    require_permission,
)
from src.hr import notifications as hr_notifications
from src.hr import organisations
from src.hr.constants import (
    ERROR_WORKFLOW_CANNOT_BE_SUBMITTED,
    ERROR_WORKFLOW_NOT_PENDING,
    ERROR_WORKFLOW_PERMISSION_DENIED,
)
from src.hr.exceptions import (
    HRPermissionDeniedError,
    HRValidationError,
    WorkflowInstanceNotFoundError,
    WorkflowStepNotFoundError,
    WorkflowTemplateNotFoundError,
)
from src.organisations import grants
from src.utils.datetime import utc_now

from . import transitions as workflow_transitions
from .models import (
    ApprovalActionLog,
    WorkflowAction,
    WorkflowInstance,
    WorkflowStatus,
    WorkflowStepInstance,
    WorkflowStepTemplate,
    WorkflowTemplate,
    WorkflowType,
)
from .schemas import (
    WorkflowActionRequest,
    WorkflowInstanceCreate,
    WorkflowStepTemplateCreate,
    WorkflowTemplateCreate,
)

logger = logging.getLogger(__name__)


async def _require_template_scope(
    session: AsyncSession, actor: User, department_id: str, key: str
) -> None:
    department = await organisations.department_for(session, department_id)
    await organisations.require_organisation_permission(
        session, actor, department.organisation_id, key, department_id
    )


async def create_workflow_template(
    *, session: AsyncSession, current_user: User, template_in: WorkflowTemplateCreate
) -> WorkflowTemplate:
    require_permission(
        current_user=current_user, permission_key="workflow.template.manage"
    )
    await _require_template_scope(
        session, current_user, template_in.department_id, "workflow.template.manage"
    )
    db_template = WorkflowTemplate(
        **template_in.model_dump(), created_by=current_user.id
    )
    session.add(db_template)
    await session.commit()
    await session.refresh(db_template)
    return db_template


async def create_workflow_step_template(
    *,
    session: AsyncSession,
    current_user: User,
    workflow_template_id: uuid.UUID,
    step_in: WorkflowStepTemplateCreate,
) -> WorkflowStepTemplate:
    require_permission(
        current_user=current_user, permission_key="workflow.template.manage"
    )
    workflow_template = await session.get(WorkflowTemplate, workflow_template_id)
    if not workflow_template:
        raise WorkflowTemplateNotFoundError()
    await _require_template_scope(
        session,
        current_user,
        workflow_template.department_id,
        "workflow.template.manage",
    )
    if step_in.required_user_id is not None:
        department = await organisations.department_for(
            session, workflow_template.department_id
        )
        if not await _named_actor_in_organisation(
            session, step_in.required_user_id, department.organisation_id
        ):
            raise HRValidationError(
                "Named approver must be an active employee in this organisation"
            )
    step_values = step_in.model_dump()
    step_values["scope_enforced"] = True
    db_step = WorkflowStepTemplate(
        **step_values,
        workflow_template_id=workflow_template_id,
    )
    session.add(db_step)
    await session.commit()
    await session.refresh(db_step)
    return db_step


async def read_workflow_templates(
    *, session: AsyncSession, current_user: User, department_id: str | None = None
) -> list[WorkflowTemplate]:
    require_permission(
        current_user=current_user, permission_key="workflow.template.view"
    )
    statement = select(WorkflowTemplate)
    if department_id:
        await _require_template_scope(
            session, current_user, department_id, "workflow.template.view"
        )
        statement = statement.where(WorkflowTemplate.department_id == department_id)
    elif not current_user.is_superuser:
        from src.auth.models import RoleAssignmentScope
        from src.hr.models import Department

        role_ids = {
            role.id
            for role in current_user.roles
            if any(p.key == "workflow.template.view" for p in role.permissions)
        }
        grants = await organisations.active_assignments(session, current_user.id)
        scopes = [
            Department.organisation_id == grant.organisation_id
            if grant.scope == RoleAssignmentScope.ALL
            else (Department.organisation_id == grant.organisation_id)
            & (Department.id == grant.department_id)
            for grant in grants
            if grant.role_id in role_ids
            and grant.scope in {RoleAssignmentScope.ALL, RoleAssignmentScope.DEPARTMENT}
        ]
        statement = statement.join(
            Department, Department.id == WorkflowTemplate.department_id
        ).where(or_(*scopes) if scopes else false())
    result = await session.execute(statement.limit(100))
    return list(result.scalars().all())


async def _create_step_instances_for_workflow(
    *,
    session: AsyncSession,
    workflow_instance_id: uuid.UUID,
    workflow_template_id: uuid.UUID,
    co_approver_user_ids: list[uuid.UUID] | None = None,
) -> None:
    """Build a workflow's step instances.

    Named co-approvers, when supplied, form a parallel gate at ``step_order`` 1
    (every one is required, order-independent); the template's role-based steps
    are shifted to follow them. With no co-approvers the template steps keep their
    original ordering, starting at 1.
    """
    # De-duplicate, keeping first-seen order: a repeated id must never become
    # a second required step for the same person.
    co_approver_user_ids = list(dict.fromkeys(co_approver_user_ids or []))
    order_offset = 1 if co_approver_user_ids else 0

    if co_approver_user_ids:
        instance = await session.get(WorkflowInstance, workflow_instance_id)
        if instance is None:
            raise WorkflowInstanceNotFoundError()
        department = await organisations.department_for(session, instance.department_id)
        for user_id in co_approver_user_ids:
            if not await _named_actor_in_organisation(
                session, user_id, department.organisation_id
            ):
                raise HRValidationError(
                    "Co-approver must be an active employee in this organisation"
                )
    for peer_user_id in co_approver_user_ids:
        session.add(
            WorkflowStepInstance(
                workflow_instance_id=workflow_instance_id,
                step_order=1,
                required_user_id=peer_user_id,
                required_role_id=None,
                is_required=True,
            )
        )

    result = await session.execute(
        select(WorkflowStepTemplate)
        .where(WorkflowStepTemplate.workflow_template_id == workflow_template_id)
        .order_by(WorkflowStepTemplate.step_order)
    )
    steps = list(result.scalars().all())
    orders = sorted({step.step_order for step in steps})
    if not any(step.is_required for step in steps) or orders != list(
        range(1, len(orders) + 1)
    ):
        raise HRValidationError(
            "Approval workflow requires consecutive required stages starting at 1"
        )
    for step in steps:
        step_instance = WorkflowStepInstance(
            workflow_instance_id=workflow_instance_id,
            step_order=step.step_order + order_offset,
            required_role_id=step.required_role_id,
            required_user_id=step.required_user_id,
            scope_enforced=step.scope_enforced,
            purpose=step.purpose,
            label=step.label,
            required_scope=step.required_scope,
            is_required=step.is_required,
        )
        session.add(step_instance)


def _is_attendance_review(entity_type: str, workflow_type: WorkflowType) -> bool:
    """Attendance and its corrections are the only reviews an employee may submit
    for a department they were transferred out of (same organisation); leave and
    every other form stay bound to the current employment department."""
    return workflow_type == WorkflowType.TIMESHEET and entity_type in {
        "attendance",
        "attendance_correction",
    }


# Entity types whose own form route owns creating and submitting their
# workflow; the generic routes may not create or submit them for a user.
FORM_BACKED_ENTITY_TYPES = frozenset(
    {
        "leave_request",
        "shift_swap",
        "absentee_report",
        "status_report",
        "parking_permit",
        "timesheet",
        "attendance",
        "attendance_correction",
        "pay_period",
    }
)


TIMESHEET_ACTION_KEYS: dict[WorkflowAction, str] = {
    WorkflowAction.REJECT: "timesheet.review.reject",
    WorkflowAction.RETURN: "timesheet.review.return",
}
# Approving a required APPROVAL-purpose step of a timesheet through the generic route
# needs the same key the timesheet route checks (#4329). Recording and non-required
# steps are only marked complete and keep their old rule, as do attendance and
# correction reviews.
TIMESHEET_APPROVE_KEY = "timesheet.approve"


def _timesheet_review_key(
    workflow_instance: WorkflowInstance, action: WorkflowAction
) -> str | None:
    """The key a reject, return or cancel of a timesheet, attendance or attendance
    correction review needs, or None. Approving is gated on the step acted on."""
    if workflow_instance.entity_type != "timesheet" and not _is_attendance_review(
        workflow_instance.entity_type, workflow_instance.workflow_type
    ):
        return None
    if action == WorkflowAction.CANCEL:
        return TIMESHEET_ACTION_KEYS[WorkflowAction.REJECT]
    return TIMESHEET_ACTION_KEYS.get(action)


def _is_named_assignee_at_current_step(
    current_user: User,
    workflow_instance: WorkflowInstance,
    steps: list[WorkflowStepInstance],
    step_id: uuid.UUID | None,
) -> bool:
    """True when the step being acted on is a still-pending required step at the
    current order that names this user (``required_user_id``). Named-user stages
    hold no role to copy keys to. With a ``step_id`` that exact step must name the
    caller; without one the current order must hold a single pending step."""
    if workflow_instance.status != WorkflowStatus.PENDING:
        return False
    pending = [
        step
        for step in steps
        if step.action is None
        and step.is_required
        and step.step_order == workflow_instance.current_step_order
    ]
    if step_id is not None:
        pending = [step for step in pending if step.id == step_id]
    elif len(pending) != 1:
        return False
    return len(pending) == 1 and pending[0].required_user_id == current_user.id


async def create_workflow_instance(
    *,
    session: AsyncSession,
    current_user: User,
    instance_in: WorkflowInstanceCreate,
    require_actor_permission: bool = True,
    commit: bool = True,
    build_steps: bool = True,
    co_approver_user_ids: list[uuid.UUID] | None = None,
) -> WorkflowInstance:
    # The public POST /instances endpoint must be permission-gated (previously any
    # authenticated user could create an instance against any template/entity).
    # The internal start_workflow_for_entity path opts out: it is triggered by an
    # entity create the actor is already authorized for.
    if require_actor_permission:
        require_permission(
            current_user=current_user, permission_key="workflow.instance.action"
        )
    if require_actor_permission and instance_in.entity_type in FORM_BACKED_ENTITY_TYPES:
        raise HRValidationError(
            "Submit the HR form to create its authoritative approval workflow"
        )
    workflow_template = await session.get(
        WorkflowTemplate, instance_in.workflow_template_id
    )
    if not workflow_template:
        raise WorkflowTemplateNotFoundError()
    from src.baseline.models import ApprovalPolicy
    from src.staff.service import require_ready

    # A pay period's requester is its preparer, not the record's subject.
    if instance_in.entity_type != "pay_period":
        await require_ready(
            session,
            current_user.id,
            workflow_template.department_id,
            own_prior_department=_is_attendance_review(
                instance_in.entity_type, workflow_template.workflow_type
            ),
        )
    policy = await session.get(
        ApprovalPolicy,
        f"hr:{workflow_template.department_id}:{workflow_template.workflow_type.value}",
    )
    if policy is None and build_steps:
        from src.exceptions import AppException

        raise AppException(
            "Configure this department approval policy in HR Setup before submitting",
            409,
        )
    db_instance = WorkflowInstance(
        workflow_template_id=workflow_template.id,
        department_id=workflow_template.department_id,
        workflow_type=workflow_template.workflow_type,
        entity_type=instance_in.entity_type,
        entity_id=instance_in.entity_id,
        requested_by_user_id=current_user.id,
        allow_self_approval=policy.allow_self_approval if policy else False,
        require_distinct_approvers=policy.require_distinct_approvers
        if policy
        else True,
    )
    # Flush (not commit) so step creation and any calling entity-create share one
    # transaction; when commit=False the caller owns the terminal commit.
    session.add(db_instance)
    await session.flush()

    if build_steps:
        await _create_step_instances_for_workflow(
            session=session,
            workflow_instance_id=db_instance.id,
            workflow_template_id=workflow_template.id,
            co_approver_user_ids=co_approver_user_ids,
        )
    if commit:
        await session.commit()
        await session.refresh(db_instance)
    else:
        await session.flush()
    return db_instance


async def read_workflow_instance_details(
    *,
    session: AsyncSession,
    workflow_instance_id: uuid.UUID,
    current_user: User | None = None,
) -> tuple[WorkflowInstance, list[WorkflowStepInstance]]:
    if current_user:
        require_permission(
            current_user=current_user, permission_key="workflow.instance.view"
        )
    workflow_instance = await session.get(WorkflowInstance, workflow_instance_id)
    if not workflow_instance:
        raise WorkflowInstanceNotFoundError()
    result = await session.execute(
        select(WorkflowStepInstance)
        .where(WorkflowStepInstance.workflow_instance_id == workflow_instance_id)
        .order_by(WorkflowStepInstance.step_order)
    )
    steps = list(result.scalars().all())
    if current_user and not current_user.is_superuser:
        department = await organisations.department_for(
            session, workflow_instance.department_id
        )
        own = workflow_instance.requested_by_user_id == current_user.id
        named = any(step.required_user_id == current_user.id for step in steps)
        if not own and not (
            named
            and await _named_actor_in_organisation(
                session, current_user.id, department.organisation_id
            )
            and await can_act_on_user(
                session=session,
                current_user=current_user,
                target_user_id=current_user.id,
                permission_key="workflow.instance.view",
            )
        ):
            await _require_template_scope(
                session,
                current_user,
                workflow_instance.department_id,
                "workflow.instance.view",
            )
    return workflow_instance, steps


async def _named_actor_in_organisation(
    session: AsyncSession,
    user_id: uuid.UUID,
    organisation_id: str,
    *,
    allow_superuser: bool = True,
) -> bool:
    from src.hr.models import EmploymentRecord, live_employment_clause
    from src.utils.timezones import local_today

    # Live means ACTIVE and not past its end date (#797): a named approver whose
    # last day has passed cannot act before the daily job has ended the record.
    placement = exists(
        select(EmploymentRecord.id).where(
            EmploymentRecord.user_id == User.id,
            EmploymentRecord.organisation_id == organisation_id,
            live_employment_clause(local_today()),
        )
    )
    allowed = User.is_superuser.is_(True) | placement if allow_superuser else placement
    return bool(
        await session.scalar(
            select(User.id).where(User.id == user_id, User.is_active.is_(True), allowed)
        )
    )


async def _is_actor_allowed_for_step(
    *,
    session: AsyncSession,
    current_user: User,
    workflow_instance: WorkflowInstance,
    workflow_step: WorkflowStepInstance,
) -> bool:
    if not current_user.is_active:
        return False
    if (
        not workflow_instance.allow_self_approval
        and current_user.id == workflow_instance.requested_by_user_id
    ):
        return False
    if (
        workflow_instance.require_distinct_approvers
        and workflow_step.purpose != "RECORDING"
    ):
        previous = await session.execute(
            select(WorkflowStepInstance).where(
                WorkflowStepInstance.workflow_instance_id == workflow_instance.id,
                WorkflowStepInstance.approver_user_id == current_user.id,
                WorkflowStepInstance.action == WorkflowAction.APPROVE,
                WorkflowStepInstance.purpose != "RECORDING",
            )
        )
        if previous.scalars().first() is not None:
            return False
    if workflow_step.scope_enforced and not current_user.is_superuser:
        from src.auth.models import RoleAssignmentScope
        from src.hr.models import EmploymentRecord

        if (
            workflow_step.required_scope == RoleAssignmentScope.SELF
            and current_user.id != workflow_instance.requested_by_user_id
        ):
            return False
        if workflow_step.required_scope == RoleAssignmentScope.DEPARTMENT:
            actor_department = (
                (
                    await session.execute(
                        select(EmploymentRecord.department_id).where(
                            EmploymentRecord.user_id == current_user.id
                        )
                    )
                )
                .scalars()
                .first()
            )
            if actor_department != workflow_instance.department_id:
                return False
    # A named-user step is satisfied only by that specific person; a role step
    # falls back to the role + scope check against the requester.
    if workflow_step.required_user_id is not None:
        department = await organisations.department_for(
            session, workflow_instance.department_id
        )
        return (
            current_user.id == workflow_step.required_user_id
            and (
                await _named_actor_in_organisation(
                    session, current_user.id, department.organisation_id
                )
            )
            and (
                await can_act_on_user(
                    session=session,
                    current_user=current_user,
                    target_user_id=current_user.id,
                    permission_key="workflow.instance.action",
                )
            )
        )
    if workflow_step.required_role_id is not None:
        department = await organisations.department_for(
            session, workflow_instance.department_id
        )
        if not current_user.is_superuser:
            # A transfer does not re-route an existing workflow. Match the
            # recorded department access required by detail/action endpoints.
            visible_departments = await organisations.permitted_departments(
                session,
                current_user,
                department.organisation_id,
                "workflow.instance.view",
            )
            if workflow_instance.department_id not in visible_departments:
                return False
            if not await _named_actor_in_organisation(
                session,
                workflow_instance.requested_by_user_id,
                department.organisation_id,
            ):
                return False
        return await can_act_on_user_for_role(
            session=session,
            current_user=current_user,
            target_user_id=workflow_instance.requested_by_user_id,
            required_role_id=workflow_step.required_role_id,
        )
    return False


async def apply_workflow_action(
    *,
    session: AsyncSession,
    current_user: User,
    workflow_instance_id: uuid.UUID,
    action_in: WorkflowActionRequest,
    require_actor_permission: bool = True,
    commit: bool = True,
) -> WorkflowInstance:
    # require_actor_permission=False is the internal self-submit path: a requester
    # submitting their own freshly-created instance must not need the approver-only
    # workflow.instance.action (or .view) permission.
    if require_actor_permission:
        require_permission(
            current_user=current_user, permission_key="workflow.instance.action"
        )
        # Both accounts come before the rows, as in a deletion: whoever asked, and whoever
        # decides and may sign. A deleted person decides nothing. A request of a deleted
        # person is left to a superuser or an approver named on the step: a role covers
        # only people who work here (``_is_actor_allowed_for_step``). Not on the internal
        # path: its caller has rows locked already, and takes the account before them
        # (``lock_form``).
        requester_id = await session.scalar(
            select(WorkflowInstance.requested_by_user_id).where(
                WorkflowInstance.id == workflow_instance_id
            )
        )
        await grants.hold_accounts(
            session, current_user.id, requester_id or current_user.id
        )
        await grants.refuse_deleted_account(session, current_user.id)
    await session.execute(
        select(WorkflowInstance)
        .where(WorkflowInstance.id == workflow_instance_id)
        .with_for_update()
        # The route loaded it before this waited: somebody may have decided since.
        .execution_options(populate_existing=True)
    )
    workflow_instance, steps = await read_workflow_instance_details(
        session=session,
        workflow_instance_id=workflow_instance_id,
        current_user=current_user if require_actor_permission else None,
    )
    if require_actor_permission:
        from src.hr.workflow.finalize import REQUEST_MODELS

        model = REQUEST_MODELS.get(workflow_instance.entity_type)
        if model is not None:
            # Internal callers may still have unflushed form edits.
            await session.get(
                model, workflow_instance.entity_id, populate_existing=True
            )
    if require_actor_permission and workflow_instance.entity_type == "pay_period":
        # Payroll approval needs hr.payroll.approve and a two-step-verified
        # session; only the payroll routes check both, so act there.
        raise HRPermissionDeniedError("Approve or return payroll from the payroll page")
    review_key = _timesheet_review_key(workflow_instance, action_in.action)
    if (
        require_actor_permission
        and review_key is not None
        and not _is_named_assignee_at_current_step(
            current_user, workflow_instance, steps, action_in.step_id
        )
    ):
        # Rejecting, returning or cancelling a timesheet, attendance or attendance
        # correction review has its own key on top of the step check (cancel
        # finalizes as a rejection). A user named on the step being acted on keeps
        # acting at it without the key (#3424, D5).
        require_permission(current_user=current_user, permission_key=review_key)

    if (
        workflow_instance.entity_type == "shift_swap"
        and workflow_instance.status == WorkflowStatus.APPROVED
        and action_in.action == WorkflowAction.CANCEL
    ):
        from src.auth.policy import can_act_on_user
        from src.hr.exchange import roster_effects
        from src.hr.exchange.models import ShiftSwapRequest

        require_permission(
            current_user=current_user, permission_key="shift_swap.request.action"
        )
        request = await session.get(ShiftSwapRequest, workflow_instance.entity_id)
        if (
            request is None
            or request.workflow_instance_id != workflow_instance.id
            or not await can_act_on_user(
                session=session,
                current_user=current_user,
                target_user_id=workflow_instance.requested_by_user_id,
                permission_key="shift_swap.request.action",
            )
        ):
            raise HRPermissionDeniedError(ERROR_WORKFLOW_PERMISSION_DENIED)
        from src.hr.roster import change_checks

        await change_checks.check_swap_reversal(
            session,
            swap=request,
            actor_id=current_user.id,
            reason=action_in.rule_override_reason,
        )
        await roster_effects.reverse_exchange(session, request, current_user.id)
        workflow_transitions.move_workflow(workflow_instance, "cancel_approved")
        workflow_transitions.mirror_request_status(request, workflow_instance.status)
        request.updated_at = utc_now()
        workflow_instance.resolved_at = workflow_instance.updated_at = utc_now()
        session.add(
            ApprovalActionLog(
                workflow_instance_id=workflow_instance.id,
                action=WorkflowAction.CANCEL,
                actor_user_id=current_user.id,
                comments=action_in.comments,
            )
        )
        await session.flush()
        await hr_notifications.workflow_transitioned(
            session,
            instance=workflow_instance,
            action=WorkflowAction.CANCEL,
            actor_id=current_user.id,
            previous_status=WorkflowStatus.APPROVED,
            previous_order=workflow_instance.current_step_order,
        )
        if commit:
            await session.commit()
            await session.refresh(workflow_instance)
        return workflow_instance

    if (
        workflow_instance.entity_type == "leave_request"
        and workflow_instance.status == WorkflowStatus.APPROVED
        and action_in.action == WorkflowAction.CANCEL
    ):
        from src.auth.policy import can_act_on_user
        from src.hr.workflow.finalize import finalize_entity

        require_permission(
            current_user=current_user, permission_key="leave.request.action"
        )
        if not await can_act_on_user(
            session=session,
            current_user=current_user,
            target_user_id=workflow_instance.requested_by_user_id,
            permission_key="leave.request.action",
        ):
            raise HRPermissionDeniedError(ERROR_WORKFLOW_PERMISSION_DENIED)
        workflow_transitions.move_workflow(workflow_instance, "cancel_approved")
        workflow_instance.resolved_at = workflow_instance.updated_at = utc_now()
        await finalize_entity(
            session,
            workflow_instance,
            current_user.id,
            rule_override_reason=action_in.rule_override_reason,
        )
        session.add(
            ApprovalActionLog(
                workflow_instance_id=workflow_instance.id,
                action=WorkflowAction.CANCEL,
                actor_user_id=current_user.id,
                comments=action_in.comments,
            )
        )
        await session.flush()
        await hr_notifications.workflow_transitioned(
            session,
            instance=workflow_instance,
            action=WorkflowAction.CANCEL,
            actor_id=current_user.id,
            previous_status=WorkflowStatus.APPROVED,
            previous_order=workflow_instance.current_step_order,
        )
        if commit:
            await session.commit()
            await session.refresh(workflow_instance)
        return workflow_instance

    if action_in.action == WorkflowAction.SUBMIT:
        if workflow_instance.status not in {
            WorkflowStatus.DRAFT,
            WorkflowStatus.RETURNED,
        }:
            raise HRValidationError(ERROR_WORKFLOW_CANNOT_BE_SUBMITTED)
        if (
            require_actor_permission
            and workflow_instance.status
            in {WorkflowStatus.DRAFT, WorkflowStatus.RETURNED}
            and workflow_instance.entity_type in FORM_BACKED_ENTITY_TYPES
        ):
            # A draft or returned form is submitted through its own route, which
            # runs its checks (days cap, overlap, signature, departure, entries)
            # and captures the signature (#3866, #3878).
            raise HRValidationError(
                "Submit through the form so its validation and signature are checked"
            )
        from src.baseline.models import ApprovalPolicy
        from src.hr.leave.readiness import require_leave_ready
        from src.staff.service import require_ready

        # A pay period's requester is its preparer, not a subject of the record:
        # they need not be set-up staff of the approving department.
        if workflow_instance.entity_type != "pay_period":
            await require_ready(
                session,
                workflow_instance.requested_by_user_id,
                workflow_instance.department_id,
                own_prior_department=_is_attendance_review(
                    workflow_instance.entity_type, workflow_instance.workflow_type
                ),
            )
        if workflow_instance.entity_type == "leave_request":
            from src.hr.leave.models import LeaveRequest

            leave = await session.get(LeaveRequest, workflow_instance.entity_id)
            if leave:
                if leave.department_id != workflow_instance.department_id:
                    raise HRValidationError(
                        "Request department changed; create a new draft in the correct department"
                    )
                await require_leave_ready(
                    session, leave.user_id, leave.department_id, leave.leave_type.value
                )
        if workflow_instance.entity_type == "shift_swap":
            from src.hr.exchange import service as exchange_service
            from src.hr.exchange.models import ShiftSwapRequest

            request = await session.get(ShiftSwapRequest, workflow_instance.entity_id)
            if (
                request is None
                or request.workflow_instance_id not in {None, workflow_instance.id}
                or request.department_id != workflow_instance.department_id
            ):
                raise HRValidationError("Workflow does not match this exchange")
            await exchange_service.validate_request(session, request, submitting=True)
            if not any(
                step.required_user_id == request.counterpart_user_id
                and step.is_required
                and step.step_order == 1
                for step in steps
            ):
                raise HRValidationError(
                    "The other employee must be a required first-stage approver"
                )
            request.counterpart_agreed = False
            request.counterpart_agreed_at = None
        if workflow_instance.status == WorkflowStatus.DRAFT:
            policy = await session.get(
                ApprovalPolicy,
                f"hr:{workflow_instance.department_id}:{workflow_instance.workflow_type.value}",
            )
            if policy is None:
                from src.exceptions import AppException

                raise AppException(
                    "Configure the department approval policy before submitting", 409
                )
            workflow_instance.allow_self_approval = policy.allow_self_approval
            workflow_instance.require_distinct_approvers = (
                policy.require_distinct_approvers
            )
        submitted_from = workflow_instance.status
        if workflow_instance.status == WorkflowStatus.RETURNED:
            for step in steps:
                step.action = None
                step.approver_user_id = None
                step.acted_at = None
                step.comments = None
        workflow_transitions.move_workflow(workflow_instance, "submit")
        workflow_instance.submitted_at = utc_now()
        workflow_instance.current_step_order = min(
            (step.step_order for step in steps if step.is_required), default=1
        )
        session.add(
            ApprovalActionLog(
                workflow_instance_id=workflow_instance.id,
                action=WorkflowAction.SUBMIT,
                actor_user_id=current_user.id,
                comments=action_in.comments,
            )
        )
        session.add(workflow_instance)
        await session.flush()
        await hr_notifications.workflow_transitioned(
            session,
            instance=workflow_instance,
            action=WorkflowAction.SUBMIT,
            actor_id=current_user.id,
            previous_status=submitted_from,
            previous_order=0,
        )
        if commit:
            await session.commit()
            await session.refresh(workflow_instance)
        else:
            await session.flush()
        return workflow_instance

    if workflow_instance.status not in {
        WorkflowStatus.PENDING,
        WorkflowStatus.APPROVED,
    }:
        raise HRValidationError(ERROR_WORKFLOW_NOT_PENDING)

    current_order = workflow_instance.current_step_order
    order_steps = [
        step for step in steps if step.step_order == current_order and step.is_required
    ]
    candidates = [
        step
        for step in steps
        if step.action is None
        and (action_in.step_id is None or step.id == action_in.step_id)
        and (
            (
                workflow_instance.status == WorkflowStatus.PENDING
                and step.is_required
                and step.step_order == current_order
            )
            or (
                not step.is_required
                and all(
                    prior.action == WorkflowAction.APPROVE
                    for prior in steps
                    if prior.is_required and prior.step_order < step.step_order
                )
            )
        )
    ]
    if not candidates:
        raise WorkflowStepNotFoundError()

    # A step_order may hold several required steps (parallel co-approval). The
    # actor acts on the first still-pending step at this order they are allowed
    # for; each required step must be satisfied before the order completes.
    target_step: WorkflowStepInstance | None = None
    for step in candidates:
        if step.action is not None:
            continue
        if await _is_actor_allowed_for_step(
            session=session,
            current_user=current_user,
            workflow_instance=workflow_instance,
            workflow_step=step,
        ):
            target_step = step
            break
    if target_step is None:
        raise HRPermissionDeniedError(ERROR_WORKFLOW_PERMISSION_DENIED)

    if (
        require_actor_permission
        and action_in.action == WorkflowAction.APPROVE
        and workflow_instance.entity_type == "timesheet"
        and target_step.is_required
        and target_step.purpose == "APPROVAL"
        and not _is_named_assignee_at_current_step(
            current_user, workflow_instance, steps, target_step.id
        )
    ):
        # Approving a timesheet's approval stage needs timesheet.approve, as the
        # timesheet route does (#4329). Recording and non-blocking stages are only
        # marked complete and keep their old rule.
        require_permission(
            current_user=current_user, permission_key=TIMESHEET_APPROVE_KEY
        )
    if (
        target_step.purpose == "RECORDING" or not target_step.is_required
    ) and action_in.action != WorkflowAction.APPROVE:
        raise HRValidationError(
            "Recording and non-blocking stages can only be marked complete"
        )
    if action_in.action not in {
        WorkflowAction.APPROVE,
        WorkflowAction.REJECT,
        WorkflowAction.RETURN,
        WorkflowAction.CANCEL,
    }:
        raise HRValidationError("Invalid stage action")
    if action_in.action == WorkflowAction.RETURN and not (
        action_in.comments and action_in.comments.strip()
    ):
        raise HRValidationError("Give the author a reason for returning this form")
    previous_status = workflow_instance.status
    if workflow_instance.entity_type == "shift_swap":
        from src.hr.exchange.models import ShiftSwapRequest

        request = await session.get(ShiftSwapRequest, workflow_instance.entity_id)
        if request is None or request.workflow_instance_id != workflow_instance.id:
            raise HRValidationError("Workflow does not match this exchange")
        if target_step.required_user_id == request.counterpart_user_id:
            request.counterpart_agreed = action_in.action == WorkflowAction.APPROVE
            request.counterpart_agreed_at = (
                utc_now() if request.counterpart_agreed else None
            )
        if action_in.action in {
            WorkflowAction.RETURN,
            WorkflowAction.CANCEL,
            WorkflowAction.REJECT,
        }:
            request.counterpart_agreed = False
            request.counterpart_agreed_at = None
        if action_in.action == WorkflowAction.CANCEL:
            workflow_transitions.mirror_request_status(
                request, WorkflowStatus.CANCELLED
            )
        request.updated_at = utc_now()
    target_step.approver_user_id = current_user.id
    target_step.action = action_in.action
    target_step.comments = (action_in.comments or "").strip() or None
    target_step.acted_at = utc_now()
    target_step.updated_at = utc_now()
    session.add(target_step)
    session.add(
        ApprovalActionLog(
            workflow_instance_id=workflow_instance.id,
            workflow_step_instance_id=target_step.id,
            action=action_in.action,
            actor_user_id=current_user.id,
            comments=action_in.comments,
        )
    )

    if not target_step.is_required:
        pass  # Non-blocking completion never changes the request decision.
    elif action_in.action == WorkflowAction.REJECT:
        workflow_transitions.move_workflow(workflow_instance, "reject")
        workflow_instance.resolved_at = utc_now()
    elif action_in.action == WorkflowAction.CANCEL:
        workflow_transitions.move_workflow(workflow_instance, "cancel")
        workflow_instance.resolved_at = utc_now()
    elif action_in.action == WorkflowAction.RETURN:
        workflow_transitions.move_workflow(workflow_instance, "return")
        prev_orders = [s.step_order for s in steps if s.step_order < current_order]
        workflow_instance.current_step_order = max(prev_orders, default=1)
    elif action_in.action == WorkflowAction.APPROVE:
        # The order advances only once EVERY required step at it is approved.
        order_complete = all(
            step.action == WorkflowAction.APPROVE for step in order_steps
        )
        if order_complete:
            next_orders = [
                step.step_order
                for step in steps
                if step.step_order > current_order and step.is_required
            ]
            if next_orders:
                workflow_instance.current_step_order = min(next_orders)
            else:
                workflow_transitions.move_workflow(workflow_instance, "approve")
                workflow_instance.resolved_at = utc_now()

    if workflow_instance.status != previous_status and (
        workflow_instance.status in {WorkflowStatus.APPROVED, WorkflowStatus.REJECTED}
        or (
            workflow_instance.status
            in {WorkflowStatus.RETURNED, WorkflowStatus.CANCELLED}
            and workflow_instance.entity_type
            in {
                "leave_request",
                "shift_swap",
                "absentee_report",
                "status_report",
                "parking_permit",
                "timesheet",
                "pay_period",
            }
        )
    ):
        from src.hr.workflow.finalize import finalize_entity

        await finalize_entity(
            session,
            workflow_instance,
            current_user.id,
            rule_override_reason=action_in.rule_override_reason,
        )
    workflow_instance.updated_at = utc_now()
    session.add(workflow_instance)
    await session.flush()
    await hr_notifications.workflow_transitioned(
        session,
        instance=workflow_instance,
        action=action_in.action,
        actor_id=current_user.id,
        previous_status=previous_status,
        previous_order=current_order,
        comments=action_in.comments,
    )
    if commit:
        await session.commit()
        await session.refresh(workflow_instance)
    else:
        await session.flush()
    logger.info(
        "Workflow action taken",
        extra={
            "instance_id": str(workflow_instance.id),
            "action": action_in.action.value,
            "status": workflow_instance.status.value,
            "actor_id": str(current_user.id),
        },
    )
    return workflow_instance


async def list_actionable_instances(
    *,
    session: AsyncSession,
    current_user: User,
) -> list[tuple[WorkflowInstance, WorkflowStepInstance, User | None]]:
    """Pending instances the current user can act on right now.

    A row qualifies when the instance is PENDING and its current-order step is
    still unacted and either names the user (co-approver) or requires a role the
    user holds. Candidate rows are then confirmed with the same step-level
    authorization the action endpoint enforces (so role scope is respected).
    """
    require_permission(
        current_user=current_user, permission_key="workflow.instance.view"
    )
    my_role_ids = (
        set() if current_user.is_superuser else {role.id for role in current_user.roles}
    )
    if my_role_ids:
        my_role_ids = await auth_policy.approval_role_ids(session, my_role_ids)
    match_conditions = [WorkflowStepInstance.required_user_id == current_user.id]
    if current_user.is_superuser:
        match_conditions.append(WorkflowStepInstance.required_role_id.is_not(None))
    if my_role_ids:
        match_conditions.append(WorkflowStepInstance.required_role_id.in_(my_role_ids))

    result = await session.execute(
        select(WorkflowInstance, WorkflowStepInstance)
        .join(
            WorkflowStepInstance,
            WorkflowStepInstance.workflow_instance_id == WorkflowInstance.id,
        )
        .where(
            WorkflowInstance.status.in_(
                [WorkflowStatus.PENDING, WorkflowStatus.APPROVED]
            ),
            WorkflowStepInstance.action.is_(None),
            or_(*match_conditions),
        )
        .order_by(WorkflowInstance.submitted_at)
    )

    actionable: list[tuple[WorkflowInstance, WorkflowStepInstance]] = []
    requester_ids: set[uuid.UUID] = set()
    for instance, step in result.all():
        if step.is_required:
            if (
                instance.status != WorkflowStatus.PENDING
                or step.step_order != instance.current_step_order
            ):
                continue
        else:
            pending_prior = (
                await session.execute(
                    select(WorkflowStepInstance.id).where(
                        WorkflowStepInstance.workflow_instance_id == instance.id,
                        WorkflowStepInstance.is_required.is_(True),
                        WorkflowStepInstance.step_order < step.step_order,
                        or_(
                            WorkflowStepInstance.action.is_(None),
                            WorkflowStepInstance.action != WorkflowAction.APPROVE,
                        ),
                    )
                )
            ).first()
            if pending_prior:
                continue
        if await _is_actor_allowed_for_step(
            session=session,
            current_user=current_user,
            workflow_instance=instance,
            workflow_step=step,
        ):
            actionable.append((instance, step))
            requester_ids.add(instance.requested_by_user_id)

    requesters: dict[uuid.UUID, User] = {}
    if requester_ids:
        requester_result = await session.execute(
            select(User).where(User.id.in_(requester_ids))
        )
        requesters = {user.id: user for user in requester_result.scalars().all()}

    return [
        (instance, step, requesters.get(instance.requested_by_user_id))
        for instance, step in actionable
    ]


async def inbox_context(
    *, session: AsyncSession, instances: list[WorkflowInstance]
) -> dict[uuid.UUID, dict[str, Any]]:
    """Organisation, department name, leave details and form facts for inbox rows.

    Set-based queries only, their number does not grow with the page. Only rows the
    inbox already returned are described, and the leave fields are what the
    approver sees on opening the request.
    """
    from src.hr.leave.models import LeaveRequest
    from src.hr.workflow.inbox_facts import inbox_facts
    from src.staff.models import Department

    if not instances:
        return {}
    department_ids = {instance.department_id for instance in instances}
    department_rows = await session.execute(
        select(Department.id, Department.organisation_id, Department.name).where(
            Department.id.in_(department_ids)
        )
    )
    departments = {row[0]: (row[1], row[2]) for row in department_rows.all()}
    leave_instance_ids = [
        instance.id
        for instance in instances
        if instance.workflow_type == WorkflowType.LEAVE_REQUEST
        and instance.entity_type == "leave_request"
    ]
    leave_by_entity: dict[uuid.UUID, LeaveRequest] = {}
    if leave_instance_ids:
        leave_rows = await session.execute(
            select(LeaveRequest).where(
                LeaveRequest.workflow_instance_id.in_(leave_instance_ids)
            )
        )
        leave_by_entity = {leave.id: leave for leave in leave_rows.scalars().all()}
    facts = await inbox_facts(session, instances)
    context: dict[uuid.UUID, dict[str, Any]] = {}
    for instance in instances:
        organisation_id, name = departments.get(instance.department_id, (None, None))
        values: dict[str, Any] = {
            "organisation_id": organisation_id,
            "department_name": name,
            "facts": facts.get(instance.id, []),
        }
        leave = leave_by_entity.get(instance.entity_id)
        if leave is not None and leave.workflow_instance_id == instance.id:
            values.update(
                leave_type=leave.leave_type.value,
                starts_on=leave.start_date,
                ends_on=leave.end_date,
                days=leave.days_requested,
            )
        context[instance.id] = values
    return context


async def start_workflow_for_entity(
    *,
    session: AsyncSession,
    current_user: User,
    department_id: str,
    workflow_type: WorkflowType,
    entity_type: str,
    entity_id: uuid.UUID,
    co_approver_user_ids: list[uuid.UUID] | None = None,
    submit: bool = True,
    rule_override_reason: str | None = None,
) -> uuid.UUID | None:
    """Look up an active workflow template and create an instance for an entity.

    Submission requires an active template for the department and workflow type.
    Drafts may be saved without a template. With ``submit=True`` co-approvers attach as
    a parallel first step and the instance is submitted (DRAFT → PENDING). With
    ``submit=False`` the instance is created at DRAFT with no steps yet — steps
    (and co-approvers) are built later by :func:`submit_draft_workflow`.
    """
    result = await session.execute(
        select(WorkflowTemplate).where(
            WorkflowTemplate.department_id == department_id,
            WorkflowTemplate.workflow_type == workflow_type,
            WorkflowTemplate.is_active == True,  # noqa: E712
        )
    )
    template = result.scalars().first()
    if not template:
        if submit:
            from src.exceptions import AppException

            raise AppException(
                "Configure an active approval workflow in HR Setup before submitting",
                409,
            )
        return None
    # commit=False: the calling entity-create owns the terminal commit, so the
    # entity row and its workflow instance/steps land in one atomic transaction.
    instance = await create_workflow_instance(
        session=session,
        current_user=current_user,
        instance_in=WorkflowInstanceCreate(
            workflow_template_id=template.id,
            entity_type=entity_type,
            entity_id=entity_id,
        ),
        require_actor_permission=False,
        commit=False,
        build_steps=submit,
        co_approver_user_ids=co_approver_user_ids if submit else None,
    )
    if not submit:
        return instance.id
    instance = await apply_workflow_action(
        session=session,
        current_user=current_user,
        workflow_instance_id=instance.id,
        action_in=WorkflowActionRequest(
            action=WorkflowAction.SUBMIT,
            # A template without a required step approves at submission, which
            # runs the roster rule checks (#380).
            rule_override_reason=rule_override_reason,
        ),
        require_actor_permission=False,
        commit=False,
    )
    return instance.id if instance else None


async def submit_draft_workflow(
    *,
    session: AsyncSession,
    current_user: User,
    workflow_instance_id: uuid.UUID,
    co_approver_user_ids: list[uuid.UUID] | None = None,
    commit: bool = True,
    rule_override_reason: str | None = None,
) -> WorkflowInstance:
    """Build the approval chain for a DRAFT instance and submit it.

    Steps are built at submit time (not draft-create) so the co-approvers chosen
    at submission are the ones that take effect.
    """
    instance = await session.scalar(
        select(WorkflowInstance)
        .where(WorkflowInstance.id == workflow_instance_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if not instance:
        raise WorkflowInstanceNotFoundError()
    if instance.status == WorkflowStatus.RETURNED:
        from src.hr.absentee.models import AbsenteeReport
        from src.hr.dailystatus.models import StatusReport
        from src.hr.exchange.models import ShiftSwapRequest
        from src.hr.leave.models import LeaveRequest
        from src.hr.parking.models import ParkingPermit

        models = {
            "leave_request": LeaveRequest,
            "shift_swap": ShiftSwapRequest,
            "absentee_report": AbsenteeReport,
            "status_report": StatusReport,
            "parking_permit": ParkingPermit,
        }
        model = models.get(instance.entity_type)
        entity = (
            await session.get(model, instance.entity_id, populate_existing=True)
            if model
            else None
        )
        if (
            not isinstance(
                entity,
                (
                    LeaveRequest,
                    ShiftSwapRequest,
                    AbsenteeReport,
                    StatusReport,
                    ParkingPermit,
                ),
            )
            or entity.workflow_instance_id != instance.id
            or entity.department_id != instance.department_id
            or instance.requested_by_user_id != current_user.id
        ):
            raise HRValidationError("Returned workflow does not match this form")
        new_id = await start_workflow_for_entity(
            session=session,
            current_user=current_user,
            department_id=instance.department_id,
            workflow_type=instance.workflow_type,
            entity_type=instance.entity_type,
            entity_id=instance.entity_id,
            submit=False,
        )
        if new_id is None:
            raise HRValidationError(
                "Configure an active approval workflow before resubmitting"
            )
        entity.workflow_instance_id = new_id
        session.add(entity)
        await session.flush()
        return await submit_draft_workflow(
            session=session,
            current_user=current_user,
            workflow_instance_id=new_id,
            co_approver_user_ids=co_approver_user_ids,
            commit=commit,
        )
    if instance.status != WorkflowStatus.DRAFT:
        raise HRValidationError(ERROR_WORKFLOW_CANNOT_BE_SUBMITTED)
    await _create_step_instances_for_workflow(
        session=session,
        workflow_instance_id=instance.id,
        workflow_template_id=instance.workflow_template_id,
        co_approver_user_ids=co_approver_user_ids,
    )
    await session.flush()
    return await apply_workflow_action(
        session=session,
        current_user=current_user,
        workflow_instance_id=instance.id,
        action_in=WorkflowActionRequest(
            action=WorkflowAction.SUBMIT,
            # A template without a required step approves at submission, which
            # runs the roster rule checks (#380).
            rule_override_reason=rule_override_reason,
        ),
        require_actor_permission=False,
        commit=commit,
    )
