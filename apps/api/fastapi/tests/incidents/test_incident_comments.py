"""The two comments of an incident report (#1878): department and safety office."""

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.organisations.role_bundles import ROLE_BUNDLES
from tests.incidents.support import API, People, people
from tests.organisations.support import headers_for

pytestmark = pytest.mark.asyncio

DEPARTMENT_KEY = "incidents.department.comment"
SAFETY_KEY = "incidents.safety.comment"


async def _incident(client: httpx.AsyncClient, team: People) -> str:
    made = await client.post(
        f"{API}/incidents",
        headers=headers_for(team.responder, team.org_id),
        json={"title": "Bird strike"},
    )
    return f"{API}/incidents/{made.json()['id']}"


async def test_each_comment_has_its_own_key_and_the_latest_stands_above(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    team = await people(db_async)
    base = await _incident(async_client, team)
    dept = headers_for(team.department, team.org_id)
    safety = headers_for(team.safety, team.org_id)

    first = await async_client.post(
        f"{base}/department/comments", headers=dept, json={"text": "Ramp view"}
    )
    assert first.status_code == 201, first.text
    assert first.json()["kind"] == "department"
    assert first.json()["private"] is False
    await async_client.post(
        f"{base}/department/comments", headers=dept, json={"text": "Ramp view, revised"}
    )
    await async_client.post(
        f"{base}/safety/comments", headers=safety, json={"text": "Safety view"}
    )

    detail = (await async_client.get(base, headers=safety)).json()
    assert detail["department_comment"]["text"] == "Ramp view, revised"
    assert detail["department_comment"]["author_id"] == str(team.department.id)
    assert detail["department_comment"]["created_at"]
    assert detail["safety_comment"]["text"] == "Safety view"
    assert detail["safety_comment"]["author_id"] == str(team.safety.id)
    # Both department comments stay readable.
    texts = [n["text"] for n in detail["notes"] if n["kind"] == "department"]
    assert texts == ["Ramp view", "Ramp view, revised"]


async def test_one_key_never_writes_the_other_comment(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    team = await people(db_async)
    base = await _incident(async_client, team)
    dept = headers_for(team.department, team.org_id)
    safety = headers_for(team.safety, team.org_id)
    for headers, path in ((dept, "safety"), (safety, "department")):
        refused = await async_client.post(
            f"{base}/{path}/comments", headers=headers, json={"text": "x"}
        )
        assert refused.status_code == 403, path
    # Writing and managing an incident does not grant either comment.
    for person in (team.responder, team.manager):
        for path in ("department", "safety"):
            refused = await async_client.post(
                f"{base}/{path}/comments",
                headers=headers_for(person, team.org_id),
                json={"text": "x"},
            )
            assert refused.status_code == 403, path


async def test_a_closed_incident_refuses_a_comment(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    team = await people(db_async)
    base = await _incident(async_client, team)
    owner = headers_for(team.owner, team.org_id)
    await async_client.post(f"{base}/open", headers=owner)
    await async_client.post(f"{base}/close", headers=owner)
    for path, person in (("department", team.department), ("safety", team.safety)):
        refused = await async_client.post(
            f"{base}/{path}/comments",
            headers=headers_for(person, team.org_id),
            json={"text": "late"},
        )
        assert refused.status_code == 409, path


async def test_the_owner_holds_both_keys_and_another_organisation_gets_404(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    team = await people(db_async)
    other = await people(db_async)
    base = await _incident(async_client, team)
    owner = headers_for(team.owner, team.org_id)
    for path in ("department", "safety"):
        made = await async_client.post(
            f"{base}/{path}/comments", headers=owner, json={"text": "Owner view"}
        )
        assert made.status_code == 201, path
    foreign = await async_client.post(
        f"{base}/department/comments",
        headers=headers_for(other.owner, other.org_id),
        json={"text": "Intruder"},
    )
    assert foreign.status_code == 404
    assert "Intruder" not in (await async_client.get(base, headers=owner)).text


async def test_a_private_note_stays_private_and_ordinary_notes_stay_notes(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    team = await people(db_async)
    base = await _incident(async_client, team)
    manager = headers_for(team.manager, team.org_id)
    responder = headers_for(team.responder, team.org_id)
    note = await async_client.post(
        f"{base}/notes", headers=manager, json={"text": "Secret", "private": True}
    )
    assert note.status_code == 201
    assert note.json()["kind"] == "note"
    assert note.json()["private"] is True
    seen = (await async_client.get(base, headers=responder)).json()
    assert [n["text"] for n in seen["notes"]] == []
    assert seen["department_comment"] is None
    assert seen["safety_comment"] is None
    # The notes route cannot make a comment.
    forged = await async_client.post(
        f"{base}/notes", headers=manager, json={"text": "x", "kind": "safety"}
    )
    assert forged.status_code == 201
    assert forged.json()["kind"] == "note"


async def test_no_bundle_that_existed_gains_a_comment_key() -> None:
    holders = {
        role
        for role, keys in ROLE_BUNDLES.items()
        if keys & {DEPARTMENT_KEY, SAFETY_KEY}
    }
    assert holders == {"incidents-department-commenter", "incidents-safety-office"}
    assert ROLE_BUNDLES["incidents-department-commenter"] == {
        "incidents.incidents.read",
        DEPARTMENT_KEY,
    }
    assert ROLE_BUNDLES["incidents-safety-office"] == {
        "incidents.incidents.read",
        SAFETY_KEY,
    }


async def test_a_blank_comment_never_stands_above_a_real_one(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    team = await people(db_async)
    base = await _incident(async_client, team)
    for route, person in (("department", team.department), ("safety", team.safety)):
        headers = headers_for(person, team.org_id)
        said = await async_client.post(
            f"{base}/{route}/comments", headers=headers, json={"text": "  A view\n"}
        )
        assert said.json()["text"] == "A view"
        blank = await async_client.post(
            f"{base}/{route}/comments", headers=headers, json={"text": " \n "}
        )
        assert blank.status_code == 422
        detail = (await async_client.get(base, headers=headers)).json()
        assert detail[f"{route}_comment"]["text"] == "A view"
