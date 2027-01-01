from dataclasses import dataclass
from typing import Any

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.guarding.models import Workplace
from src.organisations.models import (
    Membership,
    MembershipGrant,
    MembershipRole,
    new_grant_id,
)
from src.utils.datetime import utc_now
from tests.factories import make_user
from tests.organisations.support import headers_for, make_org

API = "/api/v1/guarding/org"
HERE = "TGPY"
THERE = "TGPZ"
#: What a guard would type. None of it may reach a log, a reference or the audit trail.
REPORT: dict[str, Any] = {
    "airport": HERE,
    "kind": "unattended_item",
    "happened_at": "2020-12-01T12:00:00Z",
    "place": "Private place",
    "text": "Private text",
}
ALONE = {"alone_reason": "Nobody else is on duty"}


@dataclass
class World:
    db: AsyncSession
    client: httpx.AsyncClient
    org: str
    owner: User
    officer: User
    other: User
    supervisor: User
    second: User
    manager: User
    plain: User

    async def send(
        self,
        method: str,
        path: str,
        body: dict[str, Any] | None = None,
        *,
        by: User,
        org: str | None = None,
        key: str | None = None,
    ) -> httpx.Response:
        headers = headers_for(by, org or self.org)
        if key is not None:
            headers["Idempotency-Key"] = key
        return await self.client.request(method, API + path, json=body, headers=headers)

    async def call(
        self,
        path: str,
        body: dict[str, Any] | None = None,
        *,
        by: User,
        code: int = 200,
        method: str | None = None,
        key: str | None = None,
    ) -> dict[str, Any]:
        verb = method or ("GET" if body is None else "POST")
        response = await self.send(verb, path, body, by=by, key=key)
        assert response.status_code == code, response.text
        data: dict[str, Any] = response.json()
        return data

    async def post(self, name: str = "Post A", airport: str = HERE) -> str:
        made = await self.call(
            "/posts", {"airport": airport, "name": name}, by=self.manager, code=201
        )
        return str(made["id"])

    async def patrol(self, name: str = "Patrol A", airport: str = HERE) -> str:
        body = {
            "airport": airport,
            "name": name,
            "points": ["Point 1", "Point 2"],
            "per_shift": 2,
        }
        made = await self.call("/patrols", body, by=self.manager, code=201)
        return str(made["id"])

    async def take(self, post: str, by: User, code: int = 201, **more: object) -> Any:
        return await self.call("/duties", {"post_id": post, **more}, by=by, code=code)

    async def board(self, by: User | None = None, airport: str = HERE) -> Any:
        return await self.call(f"/board?airport={airport}", by=by or self.officer)


async def grant(db: AsyncSession, org: str, user: User, role: str) -> None:
    """The role as a row: only an owner with two-step sign-in can give it."""
    member = (
        await db.scalars(
            select(Membership).where(
                Membership.organisation_id == org, Membership.user_id == user.id
            )
        )
    ).one()
    db.add(
        MembershipGrant(
            id=new_grant_id(),
            membership_id=member.id,
            organisation_id=org,
            role_key=f"guarding-{role}",
            granted_at=utc_now(),
        )
    )
    await db.commit()


async def works_at(db: AsyncSession, org: str, user: User, *airports: str) -> None:
    db.add_all(
        Workplace(organisation_id=org, user_id=user.id, airport=a, chosen_by=user.id)
        for a in airports
    )
    await db.commit()


async def make_world(db: AsyncSession, client: httpx.AsyncClient) -> World:
    users = [await make_user(db) for _ in range(7)]
    owner, *staff = users
    organisation = await make_org(
        db,
        "Example airport",
        members=(
            (owner, MembershipRole.OWNER),
            *((user, MembershipRole.MEMBER) for user in staff),
        ),
        apps=("guarding", "incidents"),
    )
    await db.commit()
    roles = ("officer", "officer", "supervisor", "supervisor", "manager")
    for user, role in zip(staff, roles, strict=False):
        await grant(db, organisation.id, user, role)
        if role != "manager":
            await works_at(db, organisation.id, user, HERE, THERE)
    return World(db, client, organisation.id, *users)
