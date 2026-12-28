"""An organisation with Barrels Parking, a public site and members with roles."""

from dataclasses import dataclass, field
from typing import Any

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.organisations.models import (
    Membership,
    MembershipGrant,
    MembershipRole,
    PublicSite,
    TurnstileMode,
    new_grant_id,
    new_public_site_id,
)
from tests.factories import make_user
from tests.organisations.support import headers_for, make_org

API = "/api/v1/carpark"
CAR_PARKS = f"{API}/org/car-parks"
MAIN: dict[str, Any] = {
    "name": "Main car park",
    "place": "North-east of the terminal",
    "space_count": 200,
}


async def grant(
    db: AsyncSession, organisation_id: str, user: User, *roles: str
) -> None:
    membership_id = await db.scalar(
        select(Membership.id).where(
            Membership.organisation_id == organisation_id,
            Membership.user_id == user.id,
        )
    )
    for role in roles:
        db.add(
            MembershipGrant(
                id=new_grant_id(),
                membership_id=membership_id,
                organisation_id=organisation_id,
                role_key=role,
            )
        )
    await db.commit()


@dataclass
class Lot:
    org_id: str
    site_key: str
    owner: User
    users: dict[str, User] = field(default_factory=dict)

    def headers(self, who: str = "owner") -> dict[str, str]:
        return headers_for(self.users.get(who, self.owner), self.org_id)

    @property
    def public(self) -> str:
        return f"{API}/public/{self.site_key}/car-parks"


async def make_lot(
    db: AsyncSession, site_key: str, *, apps: tuple[str, ...] = ("carpark",)
) -> Lot:
    """The people are named by their role: owner, attendant, manager and member."""
    owner = await make_user(db)
    users = {who: await make_user(db) for who in ("attendant", "manager", "member")}
    org = await make_org(
        db,
        f"Airport {site_key}",
        members=(
            (owner, MembershipRole.OWNER),
            *((user, MembershipRole.MEMBER) for user in users.values()),
        ),
        apps=apps,
    )
    db.add(
        PublicSite(
            id=new_public_site_id(),
            organisation_id=org.id,
            key=site_key,
            name="Airport website",
            accepts_contact=False,
            accepts_subscriptions=False,
            turnstile_mode=TurnstileMode.OFF.value,
        )
    )
    await db.commit()
    await grant(db, org.id, users["attendant"], "carpark-attendant")
    await grant(db, org.id, users["manager"], "carpark-manager")
    return Lot(org.id, site_key, owner, users)


async def add(client: httpx.AsyncClient, lot: Lot, **changes: Any) -> dict[str, Any]:
    answer = await client.post(CAR_PARKS, headers=lot.headers(), json=MAIN | changes)
    assert answer.status_code == 201, answer.text
    return answer.json()


async def record(
    client: httpx.AsyncClient,
    lot: Lot,
    car_park_id: str,
    level: str,
    who: str = "owner",
    *,
    revision: int = 1,
) -> httpx.Response:
    return await client.post(
        f"{CAR_PARKS}/{car_park_id}/fullness",
        headers=lot.headers(who),
        json={"level": level, "revision": revision},
    )
