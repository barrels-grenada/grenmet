import uuid
from datetime import timedelta
from typing import Any

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.organisations.models import (
    Membership,
    MembershipGrant,
    MembershipRole,
    new_grant_id,
)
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
Headers = dict[str, str]


async def grant(db: AsyncSession, org_id: str, user: User, role: str) -> None:
    membership = await db.scalar(
        select(Membership).where(
            Membership.organisation_id == org_id, Membership.user_id == user.id
        )
    )
    assert membership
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
    user = await make_user(db)
    org = await make_org(
        db,
        f"Airport {uuid.uuid4().hex[:6]}",
        members=((user, MembershipRole.MEMBER),),
        apps=("tenancies",),
    )
    await grant(db, org.id, user, "manager")
    return headers_for(user, org.id)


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
