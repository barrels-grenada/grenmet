"""Small roles: what each holds, which route each opens, and whose history it reads."""

import uuid
from collections.abc import Awaitable, Callable
from itertools import permutations

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.main import app
from src.organisations import service as organisations
from src.organisations.models import MembershipRole
from src.organisations.role_bundles import BUNDLE_COPY, ROLE_BUNDLES
from src.tenancies.audit import READ_KEYS
from src.tenancies.register import DOMAIN

from .support import API, ROLES, active, colleague, grant, post, put, recorded, world

MfaAdmin = Callable[[], Awaitable[tuple[User, dict[str, str]]]]

EXPECTED = {
    "viewer": "units.read tenants.read leases.read",
    "register": "units.read units.create units.update units.delete "
    "tenants.read tenants.create tenants.update",
    "contacts": "tenants.read contacts.read contacts.update",
    "drafter": "units.read tenants.read leases.create",
    "decider": "leases.read leases.activate leases.notice leases.end",
    "documents": "leases.read documents.read documents.attach",
    "document-withdrawal": "leases.read documents.read documents.withdraw",
    "handovers": "leases.read templates.read handovers.read handovers.create "
    "handovers.update",
    "handover-confirmer": "leases.read handovers.read handovers.confirm",
    "handover-lists": "templates.read templates.create",
    "key-desk": "leases.read items.read items.issue items.return items.lost",
    "reminders": "leases.read reminders.receive",
    "person-export": "people.export",
}
OPENS = {
    ("GET", "/units"): "units.read",
    ("POST", "/units"): "units.create",
    ("PUT", "/units/{unit_id}"): "units.update",
    ("DELETE", "/units/{unit_id}"): "units.delete",
    ("GET", "/tenants"): "tenants.read",
    ("POST", "/tenants"): "tenants.create",
    ("PUT", "/tenants/{tenant_id}"): "tenants.update",
    ("GET", "/tenants/{tenant_id}/contacts"): "contacts.read",
    ("PUT", "/tenants/{tenant_id}/contacts"): "contacts.update",
    ("GET", "/leases"): "leases.read",
    ("POST", "/leases"): "leases.create",
    ("GET", "/leases/{tenancy_id}"): "leases.read",
    ("POST", "/leases/{tenancy_id}/activate"): "leases.activate",
    ("POST", "/leases/{tenancy_id}/notice"): "leases.notice",
    ("POST", "/leases/{tenancy_id}/end"): "leases.end",
    ("GET", "/leases/{tenancy_id}/attachments"): "documents.read",
    ("POST", "/leases/{tenancy_id}/attachments"): "documents.attach",
    (
        "POST",
        "/leases/{tenancy_id}/attachments/{document_id}/withdraw",
    ): "documents.withdraw",
    ("GET", "/templates"): "templates.read",
    ("POST", "/templates"): "templates.create",
    ("GET", "/leases/{tenancy_id}/handovers"): "handovers.read",
    ("POST", "/handovers"): "handovers.create",
    ("PUT", "/handovers/{check_id}"): "handovers.update",
    ("POST", "/handovers/{check_id}/confirm"): "handovers.confirm",
    ("GET", "/leases/{tenancy_id}/items"): "items.read",
    ("POST", "/items"): "items.issue",
    ("POST", "/items/{item_id}/return"): "items.return",
    ("POST", "/items/{item_id}/lost"): "items.lost",
    ("POST", "/people/export"): "people.export",
}


def test_every_role_with_its_exact_keys() -> None:
    held = {role: ROLE_BUNDLES[f"tenancies-{role}"] for role in ROLES}
    assert held == {
        role: {f"tenancies.{key}" for key in keys.split()}
        for role, keys in EXPECTED.items()
    }
    for one, other in permutations(held.values(), 2):
        assert not one <= other
    declared = {p.key for p in DOMAIN.permissions if p.grant_only}
    assert set().union(*held.values()) == declared


def test_every_role_and_key_has_a_plain_label() -> None:
    for role in ROLES:
        label, text = BUNDLE_COPY[f"tenancies-{role}"]
        assert label
        assert text.endswith(".")
    labels = [p.description for p in DOMAIN.permissions]
    assert len(set(labels)) == len(labels)
    assert all(label.startswith(("Can ", "Gets ")) for label in labels)


def test_every_route_names_one_key() -> None:
    known = {
        (method.upper(), path.removeprefix(API))
        for path, item in app.openapi()["paths"].items()
        if path.startswith(API)
        for method in item
    }
    assert known == {*OPENS, ("GET", "/me")}


@pytest.mark.asyncio
@pytest.mark.parametrize("role", ROLES)
async def test_a_role_opens_its_own_routes_only(
    async_client: httpx.AsyncClient, db_async: AsyncSession, role: str
) -> None:
    h = await colleague(db_async, await world(db_async), role)
    keys = set(EXPECTED[role].split())
    for (method, path), key in OPENS.items():
        # A record that does not exist and an empty body: only access is decided.
        url = "/".join(
            str(uuid.uuid4()) if part.startswith("{") else part
            for part in path.split("/")
        )
        answer = await async_client.request(
            method, API + url, headers=h, json=None if method == "GET" else {}
        )
        if role == "person-export" and key == "people.export":
            # The key alone is not enough, see the next case.
            assert answer.status_code == 403
            assert "two-step" in answer.text
        elif key in keys:
            assert answer.status_code in {200, 404, 422}, (method, path, answer.text)
        else:
            assert answer.status_code == 403, (method, path, answer.text)
            assert "two-step" not in answer.text


@pytest.mark.asyncio
async def test_each_role_sees_its_own_keys_and_nobody_else_anything(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    h = await world(db_async)
    for role in ROLES:
        who = await colleague(db_async, h, role)
        answer = await async_client.get(API + "/me", headers=who)
        assert answer.status_code == 200, (role, answer.text)
        assert answer.json()["can"] == sorted(
            f"tenancies.{key}" for key in EXPECTED[role].split()
        )
    nobody = await colleague(db_async, h)
    assert (await async_client.get(API + "/me", headers=nobody)).status_code == 403


@pytest.mark.asyncio
async def test_the_export_needs_two_step_sign_in(
    async_client: httpx.AsyncClient, db_async: AsyncSession, mfa_admin: MfaAdmin
) -> None:
    org_id = (await world(db_async))["X-Barrels-Organisation"]
    user, strong = await mfa_admin()
    await organisations.add_member(
        db_async, organisation_id=org_id, user_id=user.id, role=MembershipRole.MEMBER
    )
    await db_async.commit()
    strong["X-Barrels-Organisation"] = org_id
    body = {"email": "nobody@example.org"}
    path = API + "/people/export"
    # Two-step sign-in without the role is not enough either.
    refused = await async_client.post(path, headers=strong, json=body)
    assert refused.status_code == 403
    await grant(db_async, org_id, user, "person-export")
    assert await post(async_client, strong, "/people/export", body) == {"records": []}


@pytest.mark.asyncio
async def test_history_needs_the_key_of_that_kind_of_record(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    h = await world(db_async)
    org_id = h["X-Barrels-Organisation"]
    lease_id = await active(async_client, h)
    line = {"area": "Hall", "item": "Door", "condition": "Good"}
    await recorded(async_client, h, lease_id, [line])
    tenants = (await async_client.get(API + "/tenants", headers=h)).json()["data"]
    contact = {"name": "Pat One", "role": "Director"}
    await put(
        async_client,
        h,
        f"/tenants/{tenants[0]['id']}/contacts",
        {"revision": 1, "contacts": [contact]},
    )

    async def readable(headers: dict[str, str]) -> set[str]:
        found = set()
        for subject in READ_KEYS:
            url = f"/api/v1/audit/{subject}/{org_id}"
            answer = await async_client.get(url, headers=headers)
            assert answer.status_code in {200, 403}
            if answer.status_code == 200:
                found.add(subject)
                kinds = {row["record_type"] for row in answer.json()["data"]}
                assert kinds <= {subject}
        return found

    assert await readable(h) == set(READ_KEYS)
    desk = await colleague(db_async, h, "key-desk")
    assert await readable(desk) == {"tenancy_tenancy", "tenancy_issued_item"}
    register = await colleague(db_async, h, "register")
    assert await readable(register) == {"tenancy_unit", "tenancy_tenant"}
    assert await readable(await world(db_async)) == set()
    # A change of contacts shows in the history of contacts only, as a counter.
    contacts = await async_client.get(
        f"/api/v1/audit/tenancy_contacts/{org_id}", headers=h
    )
    changes = [row["changes"] for row in contacts.json()["data"]]
    assert [[c["field"] for c in row] for row in changes] == [["contact_revision"]]
    company = await async_client.get(
        f"/api/v1/audit/tenancy_tenant/{org_id}", headers=register
    )
    assert "contact" not in str([row["changes"] for row in company.json()["data"]])
