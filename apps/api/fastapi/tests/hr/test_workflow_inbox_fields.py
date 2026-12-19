"""Inbox items carry organisation, department and leave details (#4446, #4459)."""

from datetime import date, timedelta
from decimal import Decimal
from uuid import uuid4

import httpx
import pytest
from sqlalchemy import event
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import RoleAssignmentScope
from src.auth.utils import create_access_token
from src.database import async_engine
from src.hr.leave.models import LeaveRequest, LeaveType
from src.hr.models import Organisation
from src.hr.workflow import service
from src.hr.workflow.models import (
    WorkflowInstance,
    WorkflowStatus,
    WorkflowStepInstance,
    WorkflowTemplate,
    WorkflowType,
)
from src.utils.datetime import utc_now
from tests.factories import (
    assign_role,
    make_department,
    make_employee,
    make_role_with_permission,
    make_user,
)

INBOX = "/api/v1/hr/workflows/instances/inbox"


async def _instance(
    session: AsyncSession, *, department_id, requester, role, workflow_type, entity_type
):
    template = WorkflowTemplate(
        department_id=department_id, workflow_type=workflow_type, name="Synthetic"
    )
    session.add(template)
    await session.flush()
    instance = WorkflowInstance(
        workflow_template_id=template.id,
        department_id=department_id,
        workflow_type=workflow_type,
        entity_type=entity_type,
        entity_id=uuid4(),
        requested_by_user_id=requester.id,
        status=WorkflowStatus.PENDING,
        current_step_order=1,
        submitted_at=utc_now(),
    )
    session.add(instance)
    await session.flush()
    session.add(
        WorkflowStepInstance(
            workflow_instance_id=instance.id,
            step_order=1,
            required_role_id=role.id,
            required_scope=RoleAssignmentScope.ALL,
            scope_enforced=True,
        )
    )
    return instance


async def _leave_for(session: AsyncSession, instance, requester, department_id):
    leave = LeaveRequest(
        id=instance.entity_id,
        user_id=requester.id,
        department_id=department_id,
        leave_type=LeaveType.SICK,
        start_date=date(2027, 3, 1),
        end_date=date(2027, 3, 3),
        days_requested=Decimal("3.00"),
        workflow_instance_id=instance.id,
    )
    session.add(leave)
    return leave


async def _world(session: AsyncSession):
    session.add(Organisation(id="other", code="OTHER", name="Synthetic employer"))
    await session.commit()
    home = await make_department(session, "gaa-team")
    away = await make_department(session, "other-team", organisation_id="other")
    actor = await make_user(session)
    owner = await make_user(session)
    outsider = await make_user(session)
    await make_employee(session, user=actor, department_id=home.id)
    await make_employee(session, user=owner, department_id=home.id)
    await make_employee(session, user=outsider, department_id=away.id)
    role, _ = await make_role_with_permission(
        session,
        "workflow.instance.action",
        "workflow.instance.view",
        "roster.view",
    )
    await assign_role(session, user=actor, role=role, scope=RoleAssignmentScope.ALL)
    return actor, owner, outsider, home, away, role


@pytest.mark.asyncio
async def test_inbox_items_carry_context_and_scoping_is_unchanged(
    db_async: AsyncSession, async_client: httpx.AsyncClient
):
    actor, owner, outsider, home, away, role = await _world(db_async)
    leave_inst = await _instance(
        db_async,
        department_id=home.id,
        requester=owner,
        role=role,
        workflow_type=WorkflowType.LEAVE_REQUEST,
        entity_type="leave_request",
    )
    await _leave_for(db_async, leave_inst, owner, home.id)
    other_inst = await _instance(
        db_async,
        department_id=home.id,
        requester=owner,
        role=role,
        workflow_type=WorkflowType.TIMESHEET,
        entity_type="timesheet",
    )
    away_inst = await _instance(
        db_async,
        department_id=away.id,
        requester=outsider,
        role=role,
        workflow_type=WorkflowType.LEAVE_REQUEST,
        entity_type="leave_request",
    )
    await _leave_for(db_async, away_inst, outsider, away.id)
    await db_async.commit()

    headers = {
        "Authorization": f"Bearer {create_access_token(actor.id, timedelta(minutes=5))}"
    }
    response = await async_client.get(INBOX, headers=headers)
    assert response.status_code == 200, response.text
    rows = {row["instance_id"]: row for row in response.json()["data"]}
    # Scoping: the same rows as before (the other organisation stays out).
    assert set(rows) == {str(leave_inst.id), str(other_inst.id)}
    assert str(away_inst.id) not in rows

    leave = rows[str(leave_inst.id)]
    assert leave["organisation_id"] == home.organisation_id
    assert leave["department_name"] == home.name
    assert leave["leave_type"] == "SICK"
    assert leave["starts_on"] == "2027-03-01"
    assert leave["ends_on"] == "2027-03-03"
    assert Decimal(str(leave["days"])) == Decimal("3")

    other = rows[str(other_inst.id)]
    assert other["organisation_id"] == home.organisation_id
    assert other["department_name"] == home.name
    for key in ("leave_type", "starts_on", "ends_on", "days"):
        assert other[key] is None


@pytest.mark.asyncio
async def test_inbox_context_query_count_does_not_grow_with_rows(
    db_async: AsyncSession,
):
    _actor, owner, _outsider, home, _away, role = await _world(db_async)
    instances = []
    for _ in range(5):
        inst = await _instance(
            db_async,
            department_id=home.id,
            requester=owner,
            role=role,
            workflow_type=WorkflowType.LEAVE_REQUEST,
            entity_type="leave_request",
        )
        await _leave_for(db_async, inst, owner, home.id)
        instances.append(inst)
    await db_async.commit()

    statements: list[str] = []

    def record(_c: object, _cur: object, statement: str, *_rest: object) -> None:
        statements.append(statement)

    engine = async_engine.sync_engine
    event.listen(engine, "before_cursor_execute", record)
    try:
        context = await service.inbox_context(session=db_async, instances=instances)
    finally:
        event.remove(engine, "before_cursor_execute", record)
    assert len(statements) == 2
    assert all(context[i.id]["leave_type"] == "SICK" for i in instances)
