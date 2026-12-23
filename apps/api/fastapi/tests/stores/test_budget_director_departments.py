"""A director over several departments is appointed through the ordinary grant route.

The roles that may be granted for a department other than the person's own are a
short named list (``OTHER_DEPARTMENT_ROLES``); everything else the grant needs still
holds. These cases go through the routes, not through rows put in by hand.
"""

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import Role, RoleAssignmentScope, User
from src.auth.permissions import seed_permissions_and_roles_async
from src.hr.models import Organisation
from tests.factories import (
    assign_role,
    make_department,
    make_employee,
    make_role_with_permission,
    make_user,
)
from tests.stores.budget_support import (
    API,
    act,
    asked,
    auth,
    manager,
    read,
    requester,
)

GRANTS = "/api/v1/auth/role-assignments"
ADMIN_GRANTS = "/api/v1/auth/admin/role-assignments"


async def _role(db: AsyncSession, name: str) -> Role:
    await seed_permissions_and_roles_async(db)
    role = await db.scalar(select(Role).where(Role.name == name))
    assert role is not None
    return role


async def _superuser(db: AsyncSession) -> User:
    return await make_user(db, superuser=True)


async def _employee(db: AsyncSession, department: str) -> User:
    await make_department(db, department)
    user = await make_user(db)
    await make_employee(db, user=user, department_id=department)
    return user


def _body(user: User, role: Role, department: str, **extra: object) -> dict:
    return {
        "user_id": str(user.id),
        "role_id": str(role.id),
        "scope": RoleAssignmentScope.DEPARTMENT.value,
        "department_id": department,
        **extra,
    }


async def test_a_director_gets_a_grant_for_each_other_department_and_nothing_more(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    role = await _role(db_async, "stores-budget-director")
    admin = await _superuser(db_async)
    head = await _employee(db_async, "dept_a")
    for dept in ("dept_b", "dept_c", "dept_d"):
        await make_department(db_async, dept)

    granted = []
    for dept in ("dept_b", "dept_c"):
        response = await async_client.post(
            GRANTS, headers=auth(admin), json=_body(head, role, dept)
        )
        assert response.status_code == 201, response.text
        granted.append(response.json()["id"])

    # One request in each of three departments, each passed by its manager.
    ids = {}
    for dept in ("dept_b", "dept_c", "dept_d"):
        created = await asked(
            async_client, await requester(db_async, dept), submit=True
        )
        await act(async_client, await manager(db_async, dept), created["id"], "approve")
        ids[dept] = created["id"]

    for dept in ("dept_b", "dept_c"):
        assert (await read(async_client, head, ids[dept])).status_code == 200
    assert (await read(async_client, head, ids["dept_d"])).status_code == 404
    waiting = await async_client.get(
        f"{API}/budget-requests?waiting_for_me=true", headers=auth(head)
    )
    assert {row["id"] for row in waiting.json()["data"]} == {
        ids["dept_b"],
        ids["dept_c"],
    }
    assert (await act(async_client, head, ids["dept_d"], "approve")).status_code == 404
    signed = await act(async_client, head, ids["dept_b"], "approve")
    assert signed.status_code == 200, signed.text

    # A revoked grant takes its department away.
    revoked = await async_client.delete(f"{GRANTS}/{granted[1]}", headers=auth(admin))
    assert revoked.status_code == 204, revoked.text
    assert (await read(async_client, head, ids["dept_c"])).status_code == 404
    assert (await read(async_client, head, ids["dept_b"])).status_code == 200


@pytest.mark.parametrize(
    "name", ["stores-budget-manager", "stores-budget-general-manager"]
)
async def test_another_role_is_still_refused_for_a_department_that_is_not_theirs(
    db_async: AsyncSession, async_client: httpx.AsyncClient, name: str
) -> None:
    role = await _role(db_async, name)
    admin = await _superuser(db_async)
    person = await _employee(db_async, "dept_a")
    await make_department(db_async, "dept_b")
    refused = await async_client.post(
        GRANTS, headers=auth(admin), json=_body(person, role, "dept_b")
    )
    assert refused.status_code == 400
    assert "appointed department" in refused.json()["detail"]


async def test_somebody_who_may_only_hand_out_staff_access_cannot_give_it(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    role = await _role(db_async, "stores-budget-director")
    grantor = await _employee(db_async, "dept_a")
    held, _ = await make_role_with_permission(db_async, "user.roles.assign")
    await assign_role(
        db_async,
        user=grantor,
        role=held,
        scope=RoleAssignmentScope.ALL,
        organisation_id="gaa",
    )
    head = await _employee(db_async, "dept_a")
    await make_department(db_async, "dept_b")
    for department in ("dept_a", "dept_b"):
        refused = await async_client.post(
            GRANTS, headers=auth(grantor), json=_body(head, role, department)
        )
        assert refused.status_code == 403, refused.text


async def test_a_department_of_another_organisation_is_refused_on_both_routes(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    role = await _role(db_async, "stores-budget-director")
    admin = await _superuser(db_async)
    head = await _employee(db_async, "dept_a")
    db_async.add(Organisation(id="other_org", code="OTHER", name="Other employer"))
    await db_async.commit()
    await make_department(db_async, "dept_far", organisation_id="other_org")

    for route in (GRANTS, ADMIN_GRANTS):
        refused = await async_client.post(
            route, headers=auth(admin), json=_body(head, role, "dept_far")
        )
        assert refused.status_code == 400, (route, refused.text)


async def test_a_person_with_no_employment_record_is_refused_on_both_routes(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    role = await _role(db_async, "stores-budget-director")
    admin = await _superuser(db_async)
    await make_department(db_async, "dept_b")
    nobody = await make_user(db_async)  # an account, no employment anywhere
    for route in (GRANTS, ADMIN_GRANTS):
        refused = await async_client.post(
            route,
            headers=auth(admin),
            json=_body(nobody, role, "dept_b", organisation_id="gaa"),
        )
        assert refused.status_code == 400, (route, refused.text)
