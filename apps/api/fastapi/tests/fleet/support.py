import uuid
from dataclasses import dataclass
from typing import Any

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.fleet import schemas as s
from src.organisations.models import Membership
from src.utils.datetime import utc_now
from tests.organisations.support import headers_for

API = "/api/v1/fleet/org"
KEY = {"number": "Key 12", "opens": "Private place"}
VEHICLE = {
    "number": "Vehicle 3",
    "name": "Vehicle 3",
    "kind": "car",
    "home_place": "Depot",
}
GUEST = {"holder_name": "Visitor", "holder_company": "Example"}


def phone(**fields: object) -> dict[str, Any]:
    return {
        "client_key": str(uuid.uuid4()),
        "client_time": utc_now().isoformat(),
        **fields,
    }


@dataclass
class World:
    db: AsyncSession
    client: httpx.AsyncClient
    org: str
    owner: User
    driver: User
    manager: User

    async def grant(self, user: User, role: str) -> None:
        member = await self.db.scalar(
            select(Membership.id).where(
                Membership.organisation_id == self.org, Membership.user_id == user.id
            )
        )
        result = await self.client.post(
            f"/api/v1/organisations/org/members/{member}/grants",
            headers=headers_for(self.owner, self.org),
            json={"role_key": "fleet-" + role},
        )
        assert result.status_code == 201, result.text

    async def call(
        self,
        path: str,
        body: dict[str, Any] | None = None,
        *,
        by: User | None = None,
        code: int = 200,
        method: str | None = None,
    ) -> dict[str, Any]:
        if method == "PATCH" and body is not None and "seen" not in body:
            # As a page that was opened a moment ago sends it.
            now = await self.call(path)
            seen = {
                name: now[name]
                for name in body
                if name in s.KeySeen.model_fields | s.VehicleSeen.model_fields
            }
            body = body | {"seen": seen}
        result = await self.client.request(
            method or ("GET" if body is None else "POST"),
            API + path,
            json=body,
            headers=headers_for(by or self.owner, self.org),
        )
        assert result.status_code == code, result.text
        data: dict[str, Any] = result.json()
        return data

    async def key(self) -> str:
        return f"/keys/{(await self.call('/keys', KEY, code=201))['id']}"

    async def loan(self, path: str, **fields: object) -> dict[str, Any]:
        """A step on the key as the page shows it now."""
        return phone(custody_id=(await self.call(path))["custody_id"], **fields)

    async def custody(self, path: str, **fields: object) -> dict[str, Any]:
        """A return at the desk, from the person the page shows now."""
        key = await self.call(path)
        return phone(loan_id=key["loan_id"], custody_id=key["custody_id"], **fields)

    async def offer(self, path: str) -> dict[str, Any]:
        """An answer to the offer the page shows now (any id when it shows none)."""
        key = await self.call(path)
        return phone(
            loan_id=key["loan_id"], offer_id=key["offer_id"] or str(uuid.uuid4())
        )

    async def release(self, path: str) -> dict[str, Any]:
        return phone(block_id=(await self.call(path))["block_id"])

    async def vehicle(self, **changes: object) -> str:
        return f"/vehicles/{(await self.call('/vehicles', VEHICLE | changes, code=201))['id']}"

    async def check(self, path: str, **changes: object) -> dict[str, Any]:
        points = await self.call(path + "/check-list")
        return (
            phone(
                list_version=points["version"],
                release_id=(await self.call(path))["release_id"],
                answers=[{"key": p["key"], "answer": "ok"} for p in points["points"]],
            )
            | changes
        )
