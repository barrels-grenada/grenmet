"""The batched key holder lookup agrees with the route's own check (has_permission)."""

from datetime import timedelta

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import access, policy
from src.auth.models import RoleAssignmentScope, User, UserRoleAssignment, UserRoleLink
from src.staff.models import EmploymentRecord, EmploymentStatus
from src.utils.datetime import utc_now
from tests.factories import (
    assign_role,
    make_department,
    make_employee,
    make_role_with_permission,
    make_user,
)

KEY = "wxproducts.products.publish"


async def _route_accepts(db: AsyncSession, user: User) -> bool:
    await access.load_effective_roles(db, user)
    return policy.has_permission(current_user=user, permission_key=KEY)


async def test_the_batched_lookup_agrees_with_the_route_check(
    db_async: AsyncSession,
) -> None:
    await make_department(db_async, "gms")
    role, _ = await make_role_with_permission(db_async, KEY)
    people: dict[str, User] = {}
    for name in (
        "org_wide",
        "department_only",
        "old_link",
        "expired",
        "revoked_link_history",
        "nothing",
        "superuser",
        "inactive",
        "self_only",
        "employment_ended",
        "employment_ended_link",
    ):
        people[name] = await make_user(db_async)
        await make_employee(db_async, user=people[name], department_id="gms")

    await assign_role(
        db_async, user=people["org_wide"], role=role, scope=RoleAssignmentScope.ALL
    )
    await assign_role(
        db_async,
        user=people["department_only"],
        role=role,
        scope=RoleAssignmentScope.DEPARTMENT,
        department_id="gms",
    )
    db_async.add(UserRoleLink(user_id=people["old_link"].id, role_id=role.id))
    expired = await assign_role(
        db_async, user=people["expired"], role=role, scope=RoleAssignmentScope.ALL
    )
    expired.effective_to = utc_now() - timedelta(days=1)
    db_async.add(expired)
    # An old link beside an assignment that no longer holds gives nothing.
    db_async.add(
        UserRoleLink(user_id=people["revoked_link_history"].id, role_id=role.id)
    )
    ended = UserRoleAssignment(
        organisation_id="gaa",
        user_id=people["revoked_link_history"].id,
        role_id=role.id,
        scope=RoleAssignmentScope.ALL,
        effective_to=utc_now() - timedelta(days=1),
    )
    db_async.add(ended)
    inactive = await assign_role(
        db_async, user=people["inactive"], role=role, scope=RoleAssignmentScope.ALL
    )
    assert inactive.scope == RoleAssignmentScope.ALL
    people["inactive"].is_active = False
    db_async.add(people["inactive"])
    await assign_role(
        db_async, user=people["self_only"], role=role, scope=RoleAssignmentScope.SELF
    )
    await assign_role(
        db_async,
        user=people["employment_ended"],
        role=role,
        scope=RoleAssignmentScope.ALL,
    )
    db_async.add(
        UserRoleLink(user_id=people["employment_ended_link"].id, role_id=role.id)
    )
    for name in ("employment_ended", "employment_ended_link"):
        record = (
            await db_async.execute(
                select(EmploymentRecord).where(
                    EmploymentRecord.user_id == people[name].id
                )
            )
        ).scalar_one()
        record.status = EmploymentStatus.TERMINATED
        db_async.add(record)
    people["superuser"].is_superuser = True
    db_async.add(people["superuser"])
    await db_async.commit()

    ids = [user.id for user in people.values()]
    batched = await access.users_holding_org_wide_key(db_async, ids, KEY)

    for name, user in people.items():
        accepted = await _route_accepts(db_async, user)
        # The helper leaves superusers to the caller; the route passes them. An
        # inactive account is refused earlier, at sign-in, not by has_permission.
        expected = accepted and name not in ("superuser", "inactive")
        assert (user.id in batched) == expected, name
    assert people["org_wide"].id in batched
    assert people["old_link"].id in batched
    assert people["department_only"].id not in batched
    assert people["expired"].id not in batched
    assert people["revoked_link_history"].id not in batched
    assert people["nothing"].id not in batched
    assert people["inactive"].id not in batched
    assert people["self_only"].id not in batched
    assert people["employment_ended"].id not in batched
    assert people["employment_ended_link"].id not in batched
