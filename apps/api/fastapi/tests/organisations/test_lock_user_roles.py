"""``lock_user`` re-reads the account; it must not widen its roles (#2598).

The re-read (``populate_existing``) resets ``user.roles`` to the raw ``user_role``
links. Those can include a role the account does not effectively hold (a
department-authority role with no assignment), so the effective roles must be put
back before anyone checks a permission on the same object.
"""

from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import access
from src.auth.delegation import DEPARTMENT_AUTHORITY_ROLES
from src.auth.models import UserRoleLink
from src.auth.policy import has_permission
from src.organisations import grants
from tests.factories import make_role_with_permission, make_user

KEY = "cap.alert.escalate"


async def test_lock_user_never_treats_a_raw_link_as_effective(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async)
    role, _ = await make_role_with_permission(
        db_async, KEY, role_name=sorted(DEPARTMENT_AUTHORITY_ROLES)[0]
    )
    db_async.add(UserRoleLink(user_id=user.id, role_id=role.id))
    await db_async.commit()

    await access.load_effective_roles(db_async, user)
    assert not has_permission(current_user=user, permission_key=KEY)

    locked = await grants.lock_user(db_async, user.id)

    assert locked is user
    assert not has_permission(current_user=locked, permission_key=KEY)
    assert role.id not in {r.id for r in locked.roles}
