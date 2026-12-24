"""Report places and the settings of reports without sign-in (#1878)."""

import re

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.cases.hazard_models import ReportPlace
from tests.cases.hazard_support import make_crew
from tests.cases.test_cases_safety import API

pytestmark = pytest.mark.asyncio

PLACES = f"{API}/report-places"
SETTINGS = f"{API}/report-settings"


async def test_only_a_place_manager_or_the_owner_reaches_places_and_settings(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    crew = await make_crew(db_async)
    for user in (crew.plain, crew.reader, crew.officer, crew.manager):
        assert (await async_client.get(PLACES, headers=crew.h(user))).status_code == 403
        assert (
            await async_client.get(SETTINGS, headers=crew.h(user))
        ).status_code == 403
    for user in (crew.placer, crew.owner):
        assert (await async_client.get(PLACES, headers=crew.h(user))).status_code == 200
        assert (
            await async_client.get(SETTINGS, headers=crew.h(user))
        ).status_code == 200


async def test_reports_without_sign_in_are_off_until_the_organisation_turns_them_on(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    crew = await make_crew(db_async)
    placer = crew.h(crew.placer)
    first = (await async_client.get(SETTINGS, headers=placer)).json()
    assert (first["allow_public"], first["allow_anonymous"]) == (False, False)
    put = await async_client.put(
        SETTINGS, headers=placer, json={"allow_public": True, "allow_anonymous": False}
    )
    assert put.status_code == 200, put.text
    assert (put.json()["allow_public"], put.json()["allow_anonymous"]) == (True, False)
    again = (await async_client.get(SETTINGS, headers=placer)).json()
    assert (again["allow_public"], again["allow_anonymous"]) == (True, False)
    both = await async_client.put(
        SETTINGS, headers=placer, json={"allow_public": True, "allow_anonymous": True}
    )
    assert both.json()["allow_anonymous"] is True
    # Another organisation is unaffected.
    other = await make_crew(db_async)
    theirs = (await async_client.get(SETTINGS, headers=other.h(other.placer))).json()
    assert (theirs["allow_public"], theirs["allow_anonymous"]) == (False, False)


async def test_a_place_gets_a_long_random_code_that_can_be_switched_off_and_replaced(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    crew = await make_crew(db_async)
    placer = crew.h(crew.placer)
    made = await async_client.post(PLACES, headers=placer, json={"name": "  Gate 1 "})
    assert made.status_code == 201, made.text
    place = made.json()
    # 128 bits of randomness, URL safe: at least 22 characters (80 bits would be 14).
    assert re.fullmatch(r"[A-Za-z0-9_-]{22,}", place["code"])
    assert place["name"] == "Gate 1"
    assert place["is_active"] is True
    second = (
        await async_client.post(PLACES, headers=placer, json={"name": "Gate 2"})
    ).json()
    assert second["code"] != place["code"]

    listed = (await async_client.get(PLACES, headers=placer)).json()
    assert {p["id"] for p in listed} == {place["id"], second["id"]}

    url = f"{PLACES}/{place['id']}"
    off = await async_client.patch(
        url, headers=placer, json={"is_active": False, "name": "Gate One"}
    )
    assert off.status_code == 200
    assert (off.json()["is_active"], off.json()["name"]) == (False, "Gate One")
    assert off.json()["code"] == place["code"]

    renewed = await async_client.post(f"{url}/new-code", headers=placer)
    assert renewed.status_code == 200
    assert renewed.json()["code"] != place["code"]
    assert renewed.json()["id"] == place["id"]
    assert renewed.json()["is_active"] is False
    assert re.fullmatch(r"[A-Za-z0-9_-]{22,}", renewed.json()["code"])
    assert (
        await async_client.post(PLACES, headers=placer, json={"name": " "})
    ).status_code == 422


async def test_another_organisation_learns_nothing_about_a_place(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    crew = await make_crew(db_async)
    other = await make_crew(db_async)
    place = (
        await async_client.post(
            PLACES, headers=crew.h(crew.placer), json={"name": "Gate 1"}
        )
    ).json()
    theirs = other.h(other.placer)
    answers = []
    for place_id in (place["id"], "rpl_" + "0" * 16):
        patched = await async_client.patch(
            f"{PLACES}/{place_id}", headers=theirs, json={"name": "Mine"}
        )
        renewed = await async_client.post(
            f"{PLACES}/{place_id}/new-code", headers=theirs
        )
        answers.append(
            (
                (patched.status_code, patched.json()),
                (renewed.status_code, renewed.json()),
            )
        )
    assert answers[0] == answers[1]
    assert answers[0][0][0] == 404
    assert (await async_client.get(PLACES, headers=theirs)).json() == []


async def test_a_programme_holds_a_bounded_number_of_places(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    crew = await make_crew(db_async)
    for number in range(200):
        db_async.add(
            ReportPlace(
                organisation_id=crew.org_id,
                programme="safety",
                name=f"Place {number}",
                created_by=crew.owner.id,
            )
        )
    await db_async.commit()
    refused = await async_client.post(
        PLACES, headers=crew.h(crew.placer), json={"name": "One too many"}
    )
    assert refused.status_code == 409
    assert refused.json()["detail"] == (
        "A programme holds at most 200 places, switched-off ones included. "
        "Rename one that is not used any more."
    )


async def test_a_place_code_never_enters_the_history(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    """The history says that the code was replaced, and never what it was or is."""
    crew = await make_crew(db_async)
    placer = crew.h(crew.placer)
    place = (
        await async_client.post(PLACES, headers=placer, json={"name": "Gate 1"})
    ).json()
    renewed = await async_client.post(
        f"{PLACES}/{place['id']}/new-code", headers=placer
    )
    assert renewed.status_code == 200, renewed.text
    entries = (
        await db_async.scalars(
            select(AuditEntry.changes).where(AuditEntry.record_id == place["id"])
        )
    ).all()
    fields = [change["field"] for changes in entries for change in changes]
    assert fields.count("code") == 2  # made, then replaced
    stored = str(entries)
    assert place["code"] not in stored
    assert renewed.json()["code"] not in stored
