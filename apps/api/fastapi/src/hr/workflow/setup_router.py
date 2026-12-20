"""HR workflow settings routes (moved from ``src/baseline/governance_router.py``, #2873).

Same tag, error responses, paths and function names as before, so the API
contract is unchanged; mounted between ``baseline.governance`` and
``baseline.governance_catalogue`` so the OpenAPI path order is unchanged too.
"""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends

from src.auth.models import User
from src.baseline.governance_router import RESPONSES
from src.dependencies import (
    SessionDep,
    TokenDep,
    require_global_permission,
)
from src.hr.workflow import configuration
from src.hr.workflow.schemas import (
    WorkflowConfigurationInput,
    WorkflowConfigurationPublic,
)

router = APIRouter(tags=["governance"], responses=RESPONSES)


@router.get(
    "/hr/setup/workflows",
    response_model=list[WorkflowConfigurationPublic],
    status_code=200,
    summary="Read workflow configuration",
    description="Read active department templates with stage assignees and approval restrictions, for the caller's own organisations (a superuser sees all). Needs `hr.workflows.read`.",
)
async def read_workflow_configuration(
    *,
    session: SessionDep,
    current_user: Annotated[
        User, Depends(require_global_permission("hr.workflows.read"))
    ],
) -> list[WorkflowConfigurationPublic]:
    return await configuration.read(session, current_user)


@router.put(
    "/hr/setup/workflows/{template_id}",
    response_model=WorkflowConfigurationPublic,
    status_code=200,
    summary="Configure future workflows",
    description="Needs `hr.workflows.manage` and membership of the template's organisation (a superuser is not limited). Replace template stages and approval restrictions atomically. Existing instance snapshots are preserved. Turning self-approval on, or distinct approvers off, also needs hr.approval_policy.weaken and a fresh step-up (403 step_up_required); the safe direction needs neither. Changes to those flags are audited with the old and new values.",
)
async def save_workflow_configuration(
    *,
    session: SessionDep,
    current_user: Annotated[
        User, Depends(require_global_permission("hr.workflows.manage"))
    ],
    token: TokenDep,
    template_id: uuid.UUID,
    body: WorkflowConfigurationInput,
) -> WorkflowConfigurationPublic:
    return await configuration.save(session, current_user, template_id, body, token)
