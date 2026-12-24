import uuid
from datetime import timedelta
from typing import Any

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.organisations import service as organisations
from src.organisations.models import (
    Membership,
    MembershipGrant,
    MembershipRole,
    new_grant_id,
)
from src.organisations.role_bundles import ROLE_BUNDLES
from src.utils.datetime import utc_now
from src.utils.timezones import local_today
from tests.factories import make_user
from tests.organisations.support import headers_for, make_org

API = "/api/v1/tenancies/org"
UNIT = {"code": "K1", "name": "Kiosk", "kind": "shop", "site": "Main", "place": "Hall"}
TENANT = {"company_name": "Test company", "activity": "Retail"}
KEY = {
    "kind": "key",
    "number": "K-1",
    "description": "Front door",
    "issued_to": "Key holder",
}
NAMES = {"officer": "Officer one", "representative": "Representative two"}
#: Every role of the product. No single role opens everything.
ROLES = tuple(
    role.removeprefix("tenancies-")
    for role in ROLE_BUNDLES
    if role.startswith("tenancies-")
)
Headers = dict[str, str]


async def grant(db: AsyncSession, org_id: str, user: User, *roles: str) -> None:
    membership = await db.scalar(
        select(Membership).where(
            Membership.organisation_id == org_id, Membership.user_id == user.id
        )
    )
    assert membership
    for role in roles:
        db.add(
            MembershipGrant(
                id=new_grant_id(),
                membership_id=membership.id,
                organisation_id=org_id,
                role_key=f"tenancies-{role}",
                granted_at=utc_now(),
            )
        )
    await db.commit()


async def world(db: AsyncSession) -> Headers:
    """An organisation and one member who holds every role."""
    user = await make_user(db)
    org = await make_org(
        db,
        f"Airport {uuid.uuid4().hex[:6]}",
        members=((user, MembershipRole.MEMBER),),
        apps=("tenancies",),
    )
    await grant(db, org.id, user, *ROLES)
    return headers_for(user, org.id)


async def colleague(db: AsyncSession, headers: Headers, *roles: str) -> Headers:
    """Another member of the same organisation, with only the roles named."""
    org_id = headers["X-Barrels-Organisation"]
    user = await make_user(db)
    await organisations.add_member(
        db, organisation_id=org_id, user_id=user.id, role=MembershipRole.MEMBER
    )
    await grant(db, org_id, user, *roles)
    return headers_for(user, org_id)


async def post(
    client: httpx.AsyncClient,
    headers: Headers,
    path: str,
    body: dict[str, Any] | None = None,
) -> dict[str, Any]:
    result = await client.post(API + path, headers=headers, json=body)
    assert result.status_code in {200, 201}, result.text
    row: dict[str, Any] = result.json()
    return row


async def put(
    client: httpx.AsyncClient, headers: Headers, path: str, body: dict[str, Any]
) -> dict[str, Any]:
    result = await client.put(API + path, headers=headers, json=body)
    assert result.status_code == 200, result.text
    row: dict[str, Any] = result.json()
    return row


async def draft(client: httpx.AsyncClient, headers: Headers) -> dict[str, Any]:
    unit = await post(client, headers, "/units", UNIT)
    tenant = await post(client, headers, "/tenants", TENANT)
    return {
        "unit_id": unit["id"],
        "tenant_id": tenant["id"],
        "start_date": str(local_today() - timedelta(days=10)),
        "end_date": str(local_today() + timedelta(days=65)),
        "notice_days": 30,
    }


async def active(client: httpx.AsyncClient, headers: Headers) -> str:
    lease = await post(client, headers, "/leases", await draft(client, headers))
    await post(client, headers, f"/leases/{lease['id']}/activate")
    return str(lease["id"])


async def recorded(
    client: httpx.AsyncClient,
    headers: Headers,
    lease_id: str,
    lines: list[dict[str, Any]],
) -> dict[str, Any]:
    """A move-in check with the conditions in ``lines`` saved once."""
    listed = [{"area": line["area"], "item": line["item"]} for line in lines]
    template = await post(
        client, headers, "/templates", {"name": "Shop", "lines": listed}
    )
    check = await post(
        client,
        headers,
        "/handovers",
        {"tenancy_id": lease_id, "kind": "move-in", "template_id": template["id"]},
    )
    return await put(
        client, headers, f"/handovers/{check['id']}", {"revision": 0, "lines": lines}
    )
