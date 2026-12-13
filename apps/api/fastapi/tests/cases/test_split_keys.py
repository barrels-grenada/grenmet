"""The approve key is split by action (#3424): accept risk, approve investigation,
close or reopen, verify an action. Each route needs its own key; default bundles
keep every holder of the old key."""

import uuid
from datetime import UTC, datetime, timedelta
from types import MappingProxyType

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.organisations import role_bundles
from src.organisations.models import MembershipRole
from tests.cases.test_cases_safety import API, _grant
from tests.factories import make_user
from tests.organisations.support import headers_for, make_org

pytestmark = pytest.mark.asyncio

OLD = "safety.cases.approve"
NEW_KEYS = {
    "risk": "safety.risk.accept",
    "investigation": "safety.investigation.approve",
    "close": "safety.cases.close",
    "verify": "safety.actions.verify",
}
BASE_KEYS = {"safety.cases.read", "safety.cases.write"}


def _bundles(monkeypatch: pytest.MonkeyPatch) -> None:
    extra = {f"test-only-{name}": BASE_KEYS | {key} for name, key in NEW_KEYS.items()}
    extra["test-only-old"] = BASE_KEYS | {OLD}
    monkeypatch.setattr(
        role_bundles,
        "ROLE_BUNDLES",
        MappingProxyType(
            {**role_bundles.ROLE_BUNDLES, **{k: frozenset(v) for k, v in extra.items()}}
        ),
    )


class Crew:
    """An owner plus one member per test bundle (``old`` holds only the old key)."""

    def __init__(self, org_id: str, owner: User, people: dict[str, User]) -> None:
        self.org_id = org_id
        self.owner = owner
        self.people = people

    def h(self, who: str) -> dict[str, str]:
        user = self.owner if who == "owner" else self.people[who]
        return headers_for(user, self.org_id)


async def _crew(db: AsyncSession) -> Crew:
    names = ["old", *NEW_KEYS]
    users = [await make_user(db) for _ in range(len(names) + 1)]
    org = await make_org(
        db,
        f"Airport {uuid.uuid4().hex[:6]}",
        members=(
            (users[0], MembershipRole.OWNER),
            *((u, MembershipRole.MEMBER) for u in users[1:]),
        ),
        apps=("safety",),
    )
    people: dict[str, User] = {}
    for name, user in zip(names, users[1:], strict=True):
        await _grant(db, org.id, user, f"test-only-{name}")
        people[name] = user
    return Crew(org.id, users[0], people)


async def _post(
    client: httpx.AsyncClient, crew: Crew, who: str, path: str, body: dict[str, object]
) -> int:
    response = await client.post(f"{API}{path}", headers=crew.h(who), json=body)
    return response.status_code


async def test_risk_and_investigation_routes_need_their_own_key(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _bundles(monkeypatch)
    crew = await _crew(db_async)
    # A missing record answers 404 only after the key check, so 403 against 404
    # shows which key the gate wants.
    risk = "/cases/CASE/risk-assessments/ASSESS/acceptance"
    for who, expected in (("old", 403), ("investigation", 403), ("risk", 404)):
        assert await _post(async_client, crew, who, risk, {"note": "ok"}) == expected
    for step in ("approve", "return", "waiver"):
        path = f"/cases/CASE/investigation/{step}"
        body: dict[str, object] = {} if step == "approve" else {"reason": "r"}
        for who, expected in (("old", 403), ("risk", 403), ("investigation", 404)):
            assert await _post(async_client, crew, who, path, body) == expected, (
                step,
                who,
            )


async def test_closing_and_verifying_need_their_own_keys(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _bundles(monkeypatch)
    crew = await _crew(db_async)
    made = await async_client.post(
        f"{API}/cases",
        headers=crew.h("owner"),
        json={"title": "Loose pavement", "location": "Taxiway B"},
    )
    assert made.status_code == 201, made.text
    case_id = made.json()["id"]
    # The close key reaches the state check (a reported case cannot close: 409).
    for who, expected in (("old", 403), ("verify", 403), ("close", 409)):
        resp = await async_client.post(
            f"{API}/cases/{case_id}/status",
            headers=crew.h(who),
            json={"status": "closed"},
        )
        assert resp.status_code == expected, (who, resp.text)

    action = await async_client.post(
        f"{API}/cases/{case_id}/actions",
        headers=crew.h("owner"),
        json={
            "title": "Repair",
            "owner_user_id": str(crew.people["old"].id),
            "due_date": (datetime.now(UTC).date() + timedelta(days=30)).isoformat(),
        },
    )
    assert action.status_code == 201, action.text
    path = f"{API}/cases/{case_id}/actions/{action.json()['id']}/status"
    for who, expected in (("old", 403), ("close", 403), ("verify", 409)):
        resp = await async_client.post(
            path, headers=crew.h(who), json={"status": "verified"}
        )
        assert resp.status_code == expected, (who, resp.text)


async def test_default_bundles_keep_every_holder_of_the_old_key() -> None:
    holders = [k for k, v in role_bundles.ROLE_BUNDLES.items() if OLD in v]
    assert holders == ["safety-manager"]
    for key in holders:
        assert set(NEW_KEYS.values()) <= role_bundles.ROLE_BUNDLES[key], key
