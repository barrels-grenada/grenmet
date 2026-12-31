"""Shared set-up for the hazard register and public report tests: an organisation,
people with the new roles, and small request helpers."""

import uuid
from datetime import date, timedelta

import httpx
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.organisations.models import MembershipRole
from src.utils.timezones import local_today
from tests.cases.test_cases_safety import API, _grant
from tests.factories import make_user
from tests.organisations.support import headers_for, make_org

HAZARDS = f"{API}/hazards"


def today() -> date:
    return local_today()


def in_days(days: int) -> str:
    return (today() + timedelta(days=days)).isoformat()


class Crew:
    """One organisation: an owner (holds every key), a reader, an officer, a manager
    (each through a hazard role), a plain member with no grant, and a place manager
    (through the report place role)."""

    def __init__(self, org_id: str, users: list[User]) -> None:
        self.org_id = org_id
        (
            self.owner,
            self.reader,
            self.officer,
            self.manager,
            self.plain,
            self.placer,
        ) = users[:6]
        self.extra = users[6:]

    def h(self, user: User) -> dict[str, str]:
        return headers_for(user, self.org_id)


async def make_crew(db: AsyncSession) -> Crew:
    users = [await make_user(db) for _ in range(6)]
    org = await make_org(
        db,
        f"Airport {uuid.uuid4().hex[:6]}",
        members=(
            (users[0], MembershipRole.OWNER),
            *((user, MembershipRole.MEMBER) for user in users[1:]),
        ),
        apps=("safety",),
    )
    await _grant(db, org.id, users[1], "safety-hazard-reader")
    await _grant(db, org.id, users[2], "safety-hazard-officer")
    await _grant(db, org.id, users[3], "safety-hazard-manager")
    await _grant(db, org.id, users[5], "safety-report-places")
    return Crew(org.id, users)


async def new_hazard(
    client: httpx.AsyncClient, crew: Crew, **fields: object
) -> dict[str, object]:
    body: dict[str, object] = {
        "title": "Birds on the approach",
        "owner_user_id": str(crew.officer.id),
        "review_date": in_days(30),
    }
    body.update(fields)
    made = await client.post(HAZARDS, headers=crew.h(crew.officer), json=body)
    assert made.status_code == 201, made.text
    result: dict[str, object] = made.json()
    return result
