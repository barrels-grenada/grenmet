"""Which permission keys each role bundle grants: the superuser review and edit (#2873).

Moved from baseline. The HR Setup screen calls these through
``/hr/setup/roles``; every edit is logged in the change history (``audit_entry``, entity ``setup``).
"""

import uuid

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from src.audit.service import stage_setup_entry
from src.auth.access import require_admin
from src.auth.models import Permission, Role, User
from src.auth.permissions import ORGANISATION_BOUND_KEYS
from src.auth.schemas import RoleConfiguration, RolePermissionsInput


async def read_role_configuration(
    *, session: AsyncSession, current_user: User
) -> list[RoleConfiguration]:
    require_admin(current_user)
    roles = (
        (await session.execute(select(Role).options(selectinload(Role.permissions))))
        .scalars()
        .all()
    )
    return [
        RoleConfiguration(
            id=role.id,
            name=role.name,
            permission_keys=[p.key for p in role.permissions if p.key],
        )
        for role in roles
    ]


async def update_role_configuration(
    *,
    session: AsyncSession,
    current_user: User,
    role_id: uuid.UUID,
    body: RolePermissionsInput,
) -> RoleConfiguration:
    from src.exceptions import AppException

    role = (
        (
            await session.execute(
                select(Role)
                .where(Role.id == role_id)
                .options(selectinload(Role.permissions))
                .with_for_update()
            )
        )
        .scalars()
        .first()
    )
    if not role:
        raise AppException("Role not found", 404)
    held = {p.key for p in role.permissions}
    if (set(body.permission_keys) - held) & ORGANISATION_BOUND_KEYS:
        raise AppException("Organisation permissions cannot be granted to a role", 400)
    permissions = (await session.execute(select(Permission))).scalars().all()
    selected = [p for p in permissions if p.key in body.permission_keys]
    if {p.key for p in selected} != set(body.permission_keys):
        raise AppException("Unknown permission key", 400)
    role.permissions = selected
    session.add(role)
    stage_setup_entry(
        session,
        actor_id=current_user.id,
        action="role.permissions",
        details={"role_id": str(role_id), **body.model_dump()},
    )
    await session.commit()
    return RoleConfiguration(
        id=role.id, name=role.name, permission_keys=body.permission_keys
    )
