"""The generic workflow route cannot submit a DRAFT form-backed instance (#3878)."""

import uuid
from datetime import date
from decimal import Decimal

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.exceptions import AppException
from src.hr.leave.models import LeaveType
from src.hr.leave.schemas import LeaveRequestCreate
from src.hr.leave.service import create_leave_request
from src.hr.workflow.models import (
    WorkflowAction,
    WorkflowInstance,
    WorkflowStatus,
    WorkflowTemplate,
    WorkflowType,
)
from src.hr.workflow.schemas import WorkflowActionRequest
from src.hr.workflow.service import (
    FORM_BACKED_ENTITY_TYPES,
    apply_workflow_action,
    submit_draft_workflow,
)
from tests.factories import (
    assign_role,
    make_department,
    make_ready_staff,
    make_role_with_permission,
    make_user,
)
from tests.hr.test_workflow import _setup_leave_template

FORM_TYPES = sorted(FORM_BACKED_ENTITY_TYPES - {"pay_period"})


@pytest.mark.parametrize("entity_type", FORM_TYPES)
async def test_generic_submit_refuses_a_draft_of_every_form_type(
    db_async: AsyncSession, entity_type: str
):
    user = await make_user(db_async)
    dept = await make_department(db_async, f"dept_dg_{entity_type}"[:30])
    await _setup_leave_template(db_async, dept.id)
    template = await db_async.scalar(
        select(WorkflowTemplate).where(WorkflowTemplate.department_id == dept.id)
    )
    assert template is not None
    role, _ = await make_role_with_permission(
        db_async, "workflow.instance.action", "workflow.instance.view"
    )
    await assign_role(db_async, user=user, role=role)
    instance = WorkflowInstance(
        workflow_template_id=template.id,
        department_id=dept.id,
        workflow_type=WorkflowType.LEAVE_REQUEST,
        entity_type=entity_type,
        entity_id=uuid.uuid4(),
        requested_by_user_id=user.id,
        status=WorkflowStatus.DRAFT,
    )
    db_async.add(instance)
    await db_async.commit()

    with pytest.raises(AppException, match="Submit through the form"):
        await apply_workflow_action(
            session=db_async,
            current_user=user,
            workflow_instance_id=instance.id,
            action_in=WorkflowActionRequest(action=WorkflowAction.SUBMIT),
        )

    await db_async.refresh(instance)
    assert instance.status == WorkflowStatus.DRAFT


async def test_internal_submit_of_a_draft_still_works(db_async: AsyncSession):
    user = await make_user(db_async)
    dept = await make_department(db_async, "dept_dg_internal")
    await make_ready_staff(db_async, user, dept.id)
    await _setup_leave_template(db_async, dept.id)
    role, _ = await make_role_with_permission(db_async, "leave.request.create.self")
    await assign_role(db_async, user=user, role=role)
    draft = await create_leave_request(
        session=db_async,
        current_user=user,
        payload=LeaveRequestCreate(
            department_id=dept.id,
            leave_type=LeaveType.VACATION,
            start_date=date(2026, 8, 3),
            end_date=date(2026, 8, 4),
            days_requested=Decimal("1"),
            as_draft=True,
        ),
    )
    assert draft.workflow_instance_id is not None

    instance = await submit_draft_workflow(
        session=db_async,
        current_user=user,
        workflow_instance_id=draft.workflow_instance_id,
    )

    assert instance.status == WorkflowStatus.PENDING
