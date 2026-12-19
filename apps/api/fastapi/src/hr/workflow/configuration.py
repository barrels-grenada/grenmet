"""Edit future workflow stages atomically; running instances retain their snapshots."""

import logging
import uuid

from sqlalchemy import delete, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.service import stage_setup_entry
from src.auth.models import Role, User
from src.baseline import policy_guard
from src.baseline.models import ApprovalPolicy
from src.exceptions import AppException
from src.hr.organisations import organisation_choices
from src.staff.models import Department

from .models import WorkflowStepTemplate, WorkflowTemplate
from .schemas import (
    WorkflowConfigurationInput,
    WorkflowConfigurationPublic,
    WorkflowStepTemplatePublic,
    WorkflowTemplatePublic,
)


async def read(session: AsyncSession, actor: User) -> list[WorkflowConfigurationPublic]:
    """Active templates of the caller's organisations (a superuser sees every one)."""
    statement = (
        select(WorkflowTemplate)
        .where(WorkflowTemplate.is_active.is_(True))
        .order_by(WorkflowTemplate.department_id, WorkflowTemplate.workflow_type)
    )
    if not actor.is_superuser:
        allowed = [org.id for org in await organisation_choices(session, actor)]
        statement = statement.join(
            Department, Department.id == WorkflowTemplate.department_id
        ).where(Department.organisation_id.in_(allowed))
    templates = (await session.execute(statement)).scalars().all()
    output = []
    for template in templates:
        steps = (
            (
                await session.execute(
                    select(WorkflowStepTemplate)
                    .where(WorkflowStepTemplate.workflow_template_id == template.id)
                    .order_by(WorkflowStepTemplate.step_order)
                )
            )
            .scalars()
            .all()
        )
        policy = await session.get(
            ApprovalPolicy,
            f"hr:{template.department_id}:{template.workflow_type.value}",
        )
        output.append(
            WorkflowConfigurationPublic(
                template=WorkflowTemplatePublic.model_validate(
                    template, from_attributes=True
                ),
                allow_self_approval=policy.allow_self_approval if policy else False,
                require_distinct_approvers=policy.require_distinct_approvers
                if policy
                else True,
                steps=[
                    WorkflowStepTemplatePublic.model_validate(s, from_attributes=True)
                    for s in steps
                ],
            )
        )
    return output


async def save(
    session: AsyncSession,
    actor: User,
    template_id: uuid.UUID,
    body: WorkflowConfigurationInput,
    token: str,
) -> WorkflowConfigurationPublic:
    await session.execute(text("SELECT pg_advisory_xact_lock(73190506)"))
    template = await session.get(WorkflowTemplate, template_id)
    if not template or not template.is_active:
        raise AppException("Active workflow template not found", 404)
    if not actor.is_superuser:
        owner = await session.get(Department, template.department_id)
        allowed = {org.id for org in await organisation_choices(session, actor)}
        if owner is None or owner.organisation_id not in allowed:
            raise AppException("Organisation access denied", 403)
    for step in body.steps:
        if (
            step.required_role_id
            and await session.get(Role, step.required_role_id) is None
        ):
            raise AppException("Selected role does not exist", 422)
        if step.required_user_id:
            user = await session.get(User, step.required_user_id)
            if not user or not user.is_active:
                raise AppException("Selected person must be an active user", 422)
    before = next(
        item for item in await read(session, actor) if item.template.id == template_id
    )
    await session.execute(
        delete(WorkflowStepTemplate).where(
            WorkflowStepTemplate.workflow_template_id == template_id
        )
    )
    for step in body.steps:
        session.add(
            WorkflowStepTemplate(
                **{
                    **step.model_dump(),
                    "scope_enforced": True,
                    "workflow_template_id": template_id,
                }
            )
        )
    template.name = body.name
    department = await session.get(Department, template.department_id)
    key = f"hr:{template.department_id}:{template.workflow_type.value}"
    policy = await session.get(ApprovalPolicy, key)
    flags = {
        "before_self": policy.allow_self_approval if policy else False,
        "before_distinct": policy.require_distinct_approvers if policy else True,
        "after_self": body.allow_self_approval,
        "after_distinct": body.require_distinct_approvers,
    }
    organisation_id = department.organisation_id if department else None
    await policy_guard.require_to_weaken(
        session, actor, token, organisation_id, **flags
    )
    if policy is None:
        policy = ApprovalPolicy(key=key)
        session.add(policy)
    policy.allow_self_approval = body.allow_self_approval
    policy.require_distinct_approvers = body.require_distinct_approvers
    if flags["before_self"] != flags["after_self"] or (
        flags["before_distinct"] != flags["after_distinct"]
    ):
        stage_setup_entry(
            session,
            actor_id=actor.id,
            organisation_id=organisation_id,
            action="approval.policy",
            details=policy_guard.audit_details(key, **flags),
        )
    stage_setup_entry(
        session,
        actor_id=actor.id,
        organisation_id=department.organisation_id if department else None,
        action="workflow.configure",
        details={
            "template_id": str(template_id),
            "before": before.model_dump(mode="json"),
            "after": body.model_dump(mode="json"),
        },
    )
    await session.commit()
    logging.getLogger(__name__).info(
        "workflow.configure", extra={"actor_id": str(actor.id)}
    )
    return next(
        item for item in await read(session, actor) if item.template.id == template_id
    )
