"""What the inspection screens read: rights, names, places and what waits for a check."""

from datetime import time
from typing import Any

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.shown_names import name_of
from tests.inspections.test_inspections import Org, _asked, _hear, _local

pytestmark = pytest.mark.asyncio


@pytest.fixture
async def org(async_client: httpx.AsyncClient, db_async: AsyncSession) -> Org:
    made = await Org(async_client, db_async).make()
    for number, user in enumerate((made.owner, made.inspector)):
        user.first_name, user.last_name = "Test", f"Person{number}"
    await db_async.commit()
    return made


async def test_me_lists_the_keys_held(org: Org) -> None:
    mine = await org.call("GET", "/me", by=org.inspector)
    assert mine["user_id"] == str(org.inspector.id)
    assert "inspections.inspections.finish" in mine["can"]
    assert "inspections.findings.accept" not in mine["can"]
    assert all(key.startswith("inspections.") for key in mine["can"])
    await org.call("GET", "/me", by=org.plain, status=403)


async def test_names_stand_beside_the_account_ids(org: Org) -> None:
    owner, inspector = name_of(org.owner), name_of(org.inspector)
    assert None not in (owner, inspector)
    assert owner != inspector
    template = await org.template()
    await org.call(
        "POST",
        "/plans",
        {
            "template_id": template,
            "name": "Night round",
            "location": "Runway 10",
            "assignee_user_id": str(org.inspector.id),
            "frequency": "daily",
            "times": ["23:59"],
        },
    )
    inspection = await org.start(template, location="Apron")
    today = await org.call("GET", "/today", by=org.viewer)
    (planned,) = today["occurrences"]
    assert (planned["assignee_name"], planned["template_name"]) == (
        inspector,
        "Airfield",
    )
    (ad_hoc,) = today["ad_hoc"]
    assert (ad_hoc["template_name"], ad_hoc["location"], ad_hoc["started_by_name"]) == (
        "Airfield",
        "Apron",
        inspector,
    )
    day = _local(0, time(12)).date()
    listed = await org.call("GET", f"/occurrences?date_from={day}&date_to={day}")
    assert listed["occurrences"][0]["assignee_name"] == inspector

    photos = [await org.photo()]
    sent = await org.answer(inspection, "surface", result="fail", photo_ids=photos)
    assert sent["answered_by_name"] == inspector
    await org.answer(inspection, "depth", number=1)
    done = await org.finish(inspection)
    assert (done["started_by_name"], done["finished_by_name"]) == (inspector, inspector)
    assert {a["answered_by_name"] for a in done["answers"]} == {inspector}
    (finding,) = done["findings"]
    assert (finding["raised_by_name"], finding["closed_by_name"]) == (inspector, None)
    (row,) = (await org.call("GET", "/inspections"))["data"]
    assert row["started_by_name"] == inspector
    added = await org.call(
        "POST",
        f"/inspections/{inspection}/corrections",
        {"client_key": "c", "text": "It was taxiway B"},
    )
    assert added["created_by_name"] == owner
    solved = await org.call(
        "POST", f"/findings/{finding['id']}/solve", {"note": "Swept"}
    )
    assert solved["closed_by_name"] == owner


async def test_findings_that_wait_for_a_check(org: Org) -> None:
    async def waiting() -> list[dict[str, Any]]:
        found = await org.call("GET", "/findings?awaiting_check=true")
        assert found["count"] == len(found["data"])
        return list(found["data"])

    finding, _ = await _asked(org)
    await _hear(org, finding, "open", 1)
    assert await waiting() == []
    await _hear(org, finding, "done", 2, repaired_by=org.inspector.id)
    (row,) = await waiting()
    assert (row["id"], row["awaiting_check"]) == (finding, True)
    assert row["work_order_repaired_by_name"] == name_of(org.inspector)


async def test_places_to_suggest(org: Org) -> None:
    template = await org.template()
    plan = {
        "template_id": template,
        "name": "Round",
        "location": "Runway 10",
        "frequency": "daily",
        "times": ["06:00"],
    }
    await org.call("POST", "/plans", plan)
    for place in ("Apron", "Taxiway B", "taxiway b", "Taxiway B", "runway 10"):
        await org.start(template, location=place)
    await org.start(template, location="Desk 4", subject={"kind": "person_work"})
    await org.start(template)
    places = (await org.call("GET", "/places", by=org.viewer))["data"]
    assert places == ["Runway 10", "Taxiway B", "Apron"]
    await org.call("GET", "/places", by=org.plain, status=403)
