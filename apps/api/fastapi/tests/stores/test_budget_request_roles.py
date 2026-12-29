"""The budget roles are not in use yet: no other role may carry a budget permission.

Budget requests stay off as long as nobody holds one of these roles, except for
superusers of Barrels: one with an active employment record at the organisation can use
them, and only superusers can give these roles. A budget key in any other role would
switch them on for everyone who already holds that role.
"""

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from src.auth.models import Role, UserRoleAssignment
from src.auth.permissions import (
    DEFAULT_ROLES,
    PERMISSIONS,
    seed_permissions_and_roles_async,
)

BUDGET_ROLES = frozenset(
    {
        "stores-budget-requester",
        "stores-budget-manager",
        "stores-budget-director",
        "stores-budget-general-manager",
        "stores-budget-accounts",
        "stores-budget-deputy",
        "stores-budget-deputy-admin",
    }
)
BUDGET_KEYS = frozenset(
    p.key for p in PERMISSIONS if p.key.startswith("stores.budget_")
)


async def test_only_the_budget_roles_hold_a_budget_permission(
    db_async: AsyncSession,
) -> None:
    """Read from the database, so roles made by a migration count as well."""
    await seed_permissions_and_roles_async(db_async)
    roles = (
        await db_async.scalars(select(Role).options(selectinload(Role.permissions)))
    ).all()
    holding = {
        role.name for role in roles if BUDGET_KEYS & {p.key for p in role.permissions}
    }
    assert len(BUDGET_KEYS) == 9
    assert holding == BUDGET_ROLES


async def test_the_seed_gives_nobody_a_budget_role(db_async: AsyncSession) -> None:
    await seed_permissions_and_roles_async(db_async)
    held = await db_async.scalars(
        select(Role.name)
        .join(UserRoleAssignment, UserRoleAssignment.role_id == Role.id)
        .where(Role.name.in_(BUDGET_ROLES))
    )
    assert held.all() == []


def test_the_role_picker_says_what_each_budget_role_does() -> None:
    for name in BUDGET_ROLES:
        assert DEFAULT_ROLES[name][0], name
        assert "not in use" not in DEFAULT_ROLES[name][0].lower(), name
