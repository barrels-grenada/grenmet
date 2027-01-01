import uuid
from collections.abc import Awaitable, Callable

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.organisations.members import apply_role_change
from src.organisations.models import MembershipRole
from tests.factories import make_user
from tests.organisations.support import headers_for, make_org
from tests.organisations.test_grants import _membership

from .support import API, KEY, ROLES, UNIT, active, grant, post, world

MfaAdmin = Callable[[], Awaitable[tuple[User, dict[str, str]]]]

pytestmark = pytest.mark.asyncio


async def test_only_explicit_roles_and_enabled_product(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    users = [await make_user(db_async) for _ in range(3)]
    org = await make_org(
        db_async,
        f"Airport {uuid.uuid4().hex[:6]}",
        members=tuple(zip(users, MembershipRole, strict=True)),
        apps=("tenancies",),
    )
    for user in users:
        headers = headers_for(user, org.id)
        result = await async_client.get(API + "/units", headers=headers)
        assert result.status_code == 403
    disabled = await make_org(
        db_async, "Disabled", members=((users[0], MembershipRole.OWNER),)
    )
    await grant(db_async, disabled.id, users[0], *ROLES)
    response = await async_client.get(
        API + "/units", headers=headers_for(users[0], disabled.id)
    )
    assert response.status_code == 403


async def test_only_an_owner_with_two_step_sign_in_gives_the_first_role(
    async_client: httpx.AsyncClient, db_async: AsyncSession, mfa_admin: MfaAdmin
) -> None:
    owner, strong = await mfa_admin()
    second, admin, manager, target = [await make_user(db_async) for _ in range(4)]
    org = await make_org(
        db_async,
        "Property roles",
        members=(
            (owner, MembershipRole.OWNER),
            (second, MembershipRole.OWNER),
            (admin, MembershipRole.ADMIN),
            (manager, MembershipRole.MEMBER),
            (target, MembershipRole.MEMBER),
        ),
        apps=("tenancies",),
    )
    strong["X-Barrels-Organisation"] = org.id
    await grant(db_async, org.id, manager, *ROLES)
    member = await _membership(db_async, org.id, target)
    url = f"/api/v1/organisations/org/members/{member.id}/grants"
    body = {"role_key": "tenancies-viewer"}
    # An owner without the second step, an admin and a property manager are refused.
    for user in (owner, admin, manager):
        refused = await async_client.post(
            url, headers=headers_for(user, org.id), json=body
        )
        assert refused.status_code == 403, refused.text
    given = await async_client.post(url, headers=strong, json=body)
    assert given.status_code == 201, given.text
    units = API + "/units"
    reader = headers_for(target, org.id)
    assert (await async_client.get(units, headers=reader)).status_code == 200
    # Giving the role opens nothing for the owner.
    assert (await async_client.get(units, headers=strong)).status_code == 403
    # The owner's grants end when the owner becomes an admin.
    await apply_role_change(
        db_async,
        org.id,
        (await _membership(db_async, org.id, owner)).id,
        MembershipRole.ADMIN,
        actor_id=second.id,
        actor_membership_id=(await _membership(db_async, org.id, second)).id,
    )
    await db_async.commit()
    assert (await async_client.get(units, headers=reader)).status_code == 403


async def test_isolation_even_by_code_count_search_and_foreign_reference(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    a, b = await world(db_async), await world(db_async)
    lease_id = await active(async_client, a)
    for path in (
        "/units",
        "/units?q=K1",
        "/tenants",
        "/leases",
        "/leases?uninsured=true",
    ):
        page = (await async_client.get(API + path, headers=b)).json()
        assert page["count"] == 0
        assert page["data"] == []
    path = API + "/leases/"
    foreign = await async_client.get(path + lease_id, headers=b)
    unknown = await async_client.get(path + str(uuid.uuid4()), headers=b)
    assert foreign.status_code == unknown.status_code == 404
    assert foreign.json() == unknown.json()
    lease = (await async_client.get(path + lease_id, headers=a)).json()
    unit = await post(async_client, b, "/units", UNIT)
    duplicate = await async_client.post(API + "/units", headers=b, json=UNIT)
    assert duplicate.status_code == 409
    body = {key: lease[key] for key in ("tenant_id", "start_date", "end_date")}
    refused = await async_client.post(
        API + "/leases", headers=b, json={**body, "unit_id": unit["id"]}
    )
    assert refused.status_code == 404


async def test_register_id_filters_find_only_the_selected_local_record(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    a, b = await world(db_async), await world(db_async)
    lease_id = await active(async_client, a)
    lease = (await async_client.get(f"{API}/leases/{lease_id}", headers=a)).json()
    for path, field, extra in (
        ("/units", "unit_id", UNIT | {"code": "A"}),
        ("/tenants", "tenant_id", {"company_name": "A", "activity": "Food"}),
    ):
        for headers in (a, b):
            await post(async_client, headers, path, extra)
        query = {field: lease[field], "size": 1}
        found = await async_client.get(API + path, headers=a, params=query)
        assert found.status_code == 200, found.text
        assert found.json()["count"] == 1
        assert [row["id"] for row in found.json()["data"]] == [lease[field]]
        foreign = await async_client.get(API + path, headers=b, params=query)
        assert foreign.status_code == 200, foreign.text
        assert foreign.json()["count"] == 0
        assert foreign.json()["data"] == []


async def test_another_organisations_list_starts_no_check(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    a, b = await world(db_async), await world(db_async)
    line = {"area": "Hall", "item": "Door"}
    foreign = await post(
        async_client, a, "/templates", {"name": "Private list", "lines": [line]}
    )
    lease_id = await active(async_client, b)
    answers = []
    for template_id in (foreign["id"], str(uuid.uuid4())):
        body = {"tenancy_id": lease_id, "kind": "move-in", "template_id": template_id}
        answer = await async_client.post(API + "/handovers", headers=b, json=body)
        assert answer.status_code == 404
        answers.append(answer.json())
    assert answers[0] == answers[1]
    listed = await async_client.get(API + "/templates", headers=b)
    assert listed.json()["count"] == 0
    checks = await async_client.get(API + f"/leases/{lease_id}/handovers", headers=b)
    assert checks.json() == []


async def test_a_key_number_out_elsewhere_is_no_hint(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    a, b = await world(db_async), await world(db_async)
    mine, theirs = await active(async_client, a), await active(async_client, b)
    item = await post(async_client, a, "/items", {**KEY, "tenancy_id": mine})
    # The same number in another organisation is free, and says nothing about ours.
    await post(async_client, b, "/items", {**KEY, "tenancy_id": theirs})
    for path in (f"/items/{item['id']}/return", f"/items/{uuid.uuid4()}/return"):
        hidden = await async_client.post(API + path, headers=b)
        assert hidden.status_code == 404
    for path in (f"/leases/{mine}/items", f"/leases/{uuid.uuid4()}/items"):
        assert (await async_client.get(API + path, headers=b)).status_code == 404
    foreign = await async_client.post(
        API + "/items", headers=b, json={**KEY, "number": "K-9", "tenancy_id": mine}
    )
    assert foreign.status_code == 404
