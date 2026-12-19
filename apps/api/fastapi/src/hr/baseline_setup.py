"""HR defaults for the production bootstrap (#2873).

Baseline defines the hooks (``src.baseline.setup_hooks``) and imports no HR
code; HR installs these at startup (``registrations`` in ``src/hr/register.py``):
the GAA pay items when the installation organisation is seeded, the
default approval workflows of a department, and the approval roles Add Staff
must not widen to organisation-wide scope (#4255).
"""

import uuid
from collections.abc import Sequence

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import Role
from src.baseline import setup_hooks
from src.hr.payroll.catalogue import seed_gaa_pay_items, seed_gaa_pay_items_async
from src.hr.workflow import department_defaults
from src.hr.workflow.models import WorkflowStepInstance, WorkflowStepTemplate

GAA_PAY_ITEMS = setup_hooks.OrganisationSeed(
    name="hr.gaa_pay_items",
    sync=seed_gaa_pay_items,
    async_=seed_gaa_pay_items_async,
)

DEPARTMENT_WORKFLOWS = setup_hooks.DepartmentWorkflows(
    kinds=department_defaults.KINDS,
    preview=department_defaults.preview,
    apply=department_defaults.apply,
    seed=department_defaults.seed,
)


async def approval_role_ids(
    session: AsyncSession, roles: Sequence[Role]
) -> set[uuid.UUID]:
    """Approval roles of a workflow template step or a pending step instance: the
    assignment scope bounds whom they approve (``can_act_on_user_for_role``)."""
    ids = [role.id for role in roles]
    blocked: set[uuid.UUID] = set()
    for column, extra in (
        (WorkflowStepTemplate.required_role_id, None),
        (
            WorkflowStepInstance.required_role_id,
            WorkflowStepInstance.action.is_(None),
        ),
    ):
        statement = select(column).where(column.in_(ids))
        if extra is not None:
            statement = statement.where(extra)
        blocked.update(r for r in (await session.scalars(statement)).all() if r)
    return blocked


def register() -> None:
    setup_hooks.register_organisation_seed(GAA_PAY_ITEMS)
    setup_hooks.set_department_workflows(DEPARTMENT_WORKFLOWS)
    setup_hooks.register_scope_bound_roles("hr.workflow_approval", approval_role_ids)
