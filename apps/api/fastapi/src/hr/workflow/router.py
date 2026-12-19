from typing import Any

from fastapi import APIRouter, status

from src.dependencies import CurrentUser, SessionDep
from src.hr.dependencies import WorkflowInstanceDep, WorkflowTemplateDep
from src.hr.roster.schemas import with_rule_warnings
from src.models import ApiError

from . import service
from .schemas import (
    WorkflowActionRequest,
    WorkflowInboxItem,
    WorkflowInboxList,
    WorkflowInstanceCreate,
    WorkflowInstanceDetails,
    WorkflowInstancePublic,
    WorkflowStepInstancePublic,
    WorkflowStepTemplateCreate,
    WorkflowStepTemplatePublic,
    WorkflowTemplateCreate,
    WorkflowTemplatePublic,
    WorkflowTemplatesPublic,
)

router = APIRouter(prefix="/hr/workflows", tags=["hr-workflows"])


@router.post(
    "/templates",
    response_model=WorkflowTemplatePublic,
    status_code=status.HTTP_201_CREATED,
    summary="Create workflow template",
    description="Create a new workflow template. Requires workflow.template.manage permission.",
    responses={
        status.HTTP_200_OK: {"description": "Template created"},
        status.HTTP_403_FORBIDDEN: {
            "model": ApiError,
            "description": "Insufficient permission",
        },
    },
)
async def create_template(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    template_in: WorkflowTemplateCreate,
) -> Any:
    return await service.create_workflow_template(
        session=session, current_user=current_user, template_in=template_in
    )


@router.get(
    "/templates",
    response_model=WorkflowTemplatesPublic,
    summary="List workflow templates",
    description="List workflow templates, optionally filtered by department_id. Requires workflow.template.view permission.",
    responses={
        status.HTTP_200_OK: {"description": "Templates returned"},
        status.HTTP_403_FORBIDDEN: {
            "model": ApiError,
            "description": "Insufficient permission",
        },
    },
)
async def read_templates(
    session: SessionDep, current_user: CurrentUser, department_id: str | None = None
) -> Any:
    templates = await service.read_workflow_templates(
        session=session, current_user=current_user, department_id=department_id
    )
    return WorkflowTemplatesPublic(
        data=[
            WorkflowTemplatePublic.model_validate(template, from_attributes=True)
            for template in templates
        ],
        count=len(templates),
    )


@router.post(
    "/templates/{template_id}/steps",
    response_model=WorkflowStepTemplatePublic,
    status_code=status.HTTP_201_CREATED,
    summary="Add step to workflow template",
    description="Create a step template for a workflow template. Requires workflow.template.manage permission.",
    responses={
        status.HTTP_200_OK: {"description": "Step created"},
        status.HTTP_404_NOT_FOUND: {
            "model": ApiError,
            "description": "Workflow template not found",
        },
        status.HTTP_403_FORBIDDEN: {
            "model": ApiError,
            "description": "Insufficient permission",
        },
    },
)
async def create_template_step(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    _template: WorkflowTemplateDep,
    step_in: WorkflowStepTemplateCreate,
) -> Any:
    return await service.create_workflow_step_template(
        session=session,
        current_user=current_user,
        workflow_template_id=_template.id,
        step_in=step_in,
    )


@router.post(
    "/instances",
    response_model=WorkflowInstancePublic,
    status_code=status.HTTP_201_CREATED,
    summary="Create workflow instance",
    description="Create a new workflow instance from a template. Template must exist.",
    responses={
        status.HTTP_200_OK: {"description": "Instance created"},
        status.HTTP_404_NOT_FOUND: {
            "model": ApiError,
            "description": "Workflow template not found",
        },
        status.HTTP_403_FORBIDDEN: {
            "model": ApiError,
            "description": "Insufficient permission",
        },
    },
)
async def create_instance(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    instance_in: WorkflowInstanceCreate,
) -> Any:
    return await service.create_workflow_instance(
        session=session, current_user=current_user, instance_in=instance_in
    )


@router.get(
    "/instances/inbox",
    response_model=WorkflowInboxList,
    summary="List my pending approvals",
    description="Return workflow instances awaiting an action the current user is authorized to take (named co-approver or role-based approver). Requires workflow.instance.view permission.",
    responses={
        status.HTTP_200_OK: {"description": "Pending approvals returned"},
        status.HTTP_403_FORBIDDEN: {
            "model": ApiError,
            "description": "Insufficient permission",
        },
    },
)
async def read_inbox(session: SessionDep, current_user: CurrentUser) -> Any:
    rows = await service.list_actionable_instances(
        session=session, current_user=current_user
    )
    context = await service.inbox_context(
        session=session, instances=[row[0] for row in rows]
    )
    items = [
        WorkflowInboxItem(
            instance_id=instance.id,
            workflow_type=instance.workflow_type,
            entity_type=instance.entity_type,
            entity_id=instance.entity_id,
            department_id=instance.department_id,
            requested_by_user_id=instance.requested_by_user_id,
            requester_name=requester.full_name if requester else None,
            submitted_at=instance.submitted_at,
            current_step_order=instance.current_step_order,
            step_is_named=step.required_user_id is not None,
            step_id=step.id,
            is_required=step.is_required,
            purpose=step.purpose,
            label=step.label,
            **context.get(instance.id, {}),
        )
        for instance, step, requester in rows
    ]
    return WorkflowInboxList(data=items, count=len(items))


@router.get(
    "/instances/{instance_id}",
    response_model=WorkflowInstanceDetails,
    summary="Get workflow instance details",
    description="Return a workflow instance and its step instances. Requires workflow.instance.view permission.",
    responses={
        status.HTTP_200_OK: {"description": "Instance and steps returned"},
        status.HTTP_404_NOT_FOUND: {
            "model": ApiError,
            "description": "Workflow instance not found",
        },
        status.HTTP_403_FORBIDDEN: {
            "model": ApiError,
            "description": "Insufficient permission",
        },
    },
)
async def read_instance(
    session: SessionDep,
    current_user: CurrentUser,
    workflow_instance: WorkflowInstanceDep,
) -> Any:
    instance, steps = await service.read_workflow_instance_details(
        session=session,
        current_user=current_user,
        workflow_instance_id=workflow_instance.id,
    )
    return WorkflowInstanceDetails(
        instance=WorkflowInstancePublic.model_validate(instance, from_attributes=True),
        steps=[
            WorkflowStepInstancePublic.model_validate(step, from_attributes=True)
            for step in steps
        ],
    )


@router.post(
    "/instances/{instance_id}/actions",
    response_model=WorkflowInstancePublic,
    summary="Perform workflow action",
    description="Submit, approve, reject, return, or cancel a workflow instance. Return requires comments (the reason shown to the author). Requires workflow.instance.action and step-level role. May return 400 if workflow state does not allow the action.",
    responses=with_rule_warnings(
        {
            status.HTTP_200_OK: {"description": "Action applied"},
            status.HTTP_400_BAD_REQUEST: {
                "model": ApiError,
                "description": "Workflow cannot be submitted or is not pending",
            },
            status.HTTP_404_NOT_FOUND: {
                "model": ApiError,
                "description": "Workflow instance or step not found",
            },
            status.HTTP_403_FORBIDDEN: {
                "model": ApiError,
                "description": "Not allowed to perform this workflow action",
            },
        }
    ),
)
async def take_action(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    workflow_instance: WorkflowInstanceDep,
    action_in: WorkflowActionRequest,
) -> Any:
    # Notifications (approvers, requester, HR) are queued inside the service
    # transaction and emailed by the worker; see src/hr/notifications.py.
    return await service.apply_workflow_action(
        session=session,
        current_user=current_user,
        workflow_instance_id=workflow_instance.id,
        action_in=action_in,
    )
