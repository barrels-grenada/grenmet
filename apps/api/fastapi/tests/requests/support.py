"""An organisation with a site, open forms and members holding request roles."""

import uuid
from dataclasses import dataclass
from datetime import timedelta
from typing import Any

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import service as auth_service
from src.auth.models import User
from src.organisations.models import (
    Membership,
    MembershipGrant,
    MembershipRole,
    PublicSite,
    TurnstileMode,
    new_grant_id,
    new_membership_id,
    new_public_site_id,
)
from src.requests.models import RequestKind, RequestSettings
from src.utils.datetime import utc_now
from src.utils.secret_box import ENCRYPTED_PREFIX
from src.utils.timezones import local_today
from tests.factories import make_user
from tests.organisations.support import headers_for, make_org

API = "/api/v1/requests"
PAST = (local_today() - timedelta(days=2)).isoformat()
COMING = (local_today() + timedelta(days=20)).isoformat()

DETAILS: dict[str, dict[str, Any]] = {
    "lost_property": {
        "category": "bag",
        "description": "Blue backpack with a red tag",
        "lost_on": PAST,
        "lost_where": "Check-in hall",
    },
    "assistance": {
        "needs": ["wheelchair"],
        "direction": "departing",
        "travel_date": COMING,
        "flight_number": "XX 123",
    },
    "noise": {
        "occurred_on": PAST,
        "heard_at": "08:10",
        "place": "Example Hill",
        "sound": "A low rumble",
        "frequency": "Twice today",
    },
    "footage": {
        "occurred_on": PAST,
        "from_time": "08:45",
        "to_time": "09:45",
        "place": "Example Square",
        "reason": "Find a missing case",
        "in_footage": "no",
    },
    "feedback": {"type": "compliment", "message": "The staff were very kind."},
    "filming": {
        "project": "A short travel film",
        "places": "Terminal front",
        "start_date": COMING,
        "end_date": COMING,
        "people": 4,
    },
    "late_opening": {
        "airline": "Example Air",
        "flight_number": "XX 9",
        "direction": "arriving",
        "flight_date": COMING,
        "expected_time": "23:40",
        "reason": "Late inbound aircraft",
    },
    "cold_storage": {
        "company": "Example Foods",
        "goods": "Chilled fish",
        "pieces": 10,
        "weight_kg": 400,
        "min_temperature_c": 0,
        "max_temperature_c": 4,
        "start_date": COMING,
        "end_date": COMING,
    },
}

ITEM = {
    "category": "bag",
    "description": "Blue backpack",
    "found_on": PAST,
    "place_found": "Gate 2",
    "storage_place": "Shelf 4",
}

EVERY_KIND = tuple(kind.value for kind in RequestKind)


@dataclass
class Desk:
    org_id: str
    site_key: str
    owner: User
    client: httpx.AsyncClient
    db: AsyncSession

    async def member(self, *roles: str) -> dict[str, str]:
        """Headers of a new plain member holding ``roles``."""
        user = await make_user(self.db)
        await self.join(user, *roles)
        return headers_for(user, self.org_id)

    async def keeper(self, *roles: str) -> dict[str, str]:
        """Headers of a member who may export and erase one person's data, signed in
        to an account session with two steps; ``roles`` come on top."""
        user = await make_user(self.db)
        user.totp_secret = f"{ENCRYPTED_PREFIX}never-opened-here"
        user.totp_enabled = True
        await self.join(user, "requests-privacy", *roles)
        stored, _ = await auth_service.create_session(
            session=self.db,
            user=user,
            app_name=None,
            enforce_approval=False,
            mfa_verified_at=utc_now(),
        )
        token, _ = auth_service.issue_access_token_for_user(
            user=user, db_session=stored
        )
        return {
            "Authorization": f"Bearer {token}",
            "X-Barrels-Organisation": self.org_id,
        }

    async def join(self, user: User, *roles: str) -> None:
        membership = Membership(
            id=new_membership_id(),
            organisation_id=self.org_id,
            user_id=user.id,
            role=MembershipRole.MEMBER.value,
        )
        self.db.add(membership)
        await self.db.flush()
        for role in roles:
            self.db.add(
                MembershipGrant(
                    id=new_grant_id(),
                    membership_id=membership.id,
                    organisation_id=self.org_id,
                    role_key=role,
                    granted_at=utc_now(),
                )
            )
        await self.db.commit()

    async def send(
        self, kind: str = "lost_property", **overrides: Any
    ) -> httpx.Response:
        return await self.client.post(
            f"{API}/public/{self.site_key}/requests", json=form(kind, **overrides)
        )

    async def request_id(
        self,
        kind: str = "lost_property",
        *,
        reader: dict[str, str] | None = None,
        **overrides: Any,
    ) -> str:
        """Send a request and find its id as a reader with access."""
        sent = await self.send(kind, **overrides)
        assert sent.status_code == 201, sent.text
        listed = await self.client.get(
            f"{API}/org/requests", headers=reader or self.owner_headers
        )
        return next(
            str(row["id"])
            for row in listed.json()["data"]
            if row["reference"] == sent.json()["reference"]
        )

    async def item_id(self) -> str:
        """Record a found item as the owner."""
        made = await self.post("/found-items", self.owner_headers, ITEM)
        assert made.status_code == 201, made.text
        return str(made.json()["id"])

    @property
    def owner_headers(self) -> dict[str, str]:
        return headers_for(self.owner, self.org_id)

    async def post(
        self, path: str, headers: dict[str, str], body: dict[str, Any] | None = None
    ) -> httpx.Response:
        return await self.client.post(f"{API}/org{path}", headers=headers, json=body)


def form(kind: str = "lost_property", **overrides: Any) -> dict[str, Any]:
    return {
        "request_key": str(uuid.uuid4()),
        "name": "Jane Reader",
        "email": f"jane-{uuid.uuid4().hex[:10]}@example.com",
        "phone": "+1 473 555 0100",
        "details": {"kind": kind, **DETAILS[kind]},
        "retention_days": 180,
        **overrides,
    }


async def open_desk(
    db: AsyncSession,
    client: httpx.AsyncClient,
    *,
    apps: tuple[str, ...] = ("requests",),
    open_kinds: tuple[str, ...] = EVERY_KIND,
    airports: tuple[str, ...] = (),
    retention_days: int = 180,
    accepts_contact: bool = True,
) -> Desk:
    owner = await make_user(db)
    org = await make_org(
        db,
        f"Requests {uuid.uuid4().hex[:8]}",
        members=((owner, MembershipRole.OWNER),),
        apps=apps,
    )
    site_key = f"site-{uuid.uuid4().hex[:10]}"
    db.add(
        PublicSite(
            id=new_public_site_id(),
            organisation_id=org.id,
            key=site_key,
            name="Example Airport",
            contact_recipient=f"desk-{uuid.uuid4().hex[:8]}@example.com",
            accepts_contact=accepts_contact,
            accepts_subscriptions=False,
            turnstile_mode=TurnstileMode.INHERIT.value,
        )
    )
    db.add(
        RequestSettings(
            organisation_id=org.id,
            open_kinds=list(open_kinds),
            airports=list(airports),
            teams=["Terminal desk"],
            retention_days=retention_days,
        )
    )
    await db.commit()
    return Desk(org.id, site_key, owner, client, db)


async def site_of(db: AsyncSession, key: str) -> PublicSite:
    site: PublicSite | None = await db.scalar(
        select(PublicSite).where(PublicSite.key == key)
    )
    assert site is not None
    return site
