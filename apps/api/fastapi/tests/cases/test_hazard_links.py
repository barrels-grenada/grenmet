"""Links between hazards and cases, and the overdue list (ADR-0069 decision 7)."""

import uuid
from datetime import timedelta

import httpx
import pytest
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from src.cases.hazard_models import Hazard, HazardControl
from src.cases.models import Case
from tests.cases.hazard_support import (
    HAZARDS,
    Crew,
    in_days,
    make_crew,
    new_hazard,
    today,
)
from tests.cases.test_cases_safety import API, _grant

pytestmark = pytest.mark.asyncio


async def _case(
    client: httpx.AsyncClient, crew: Crew, title: str = "Bird strike"
) -> str:
    made = await client.post(
        f"{API}/cases", headers=crew.h(crew.owner), json={"title": title}
    )
    assert made.status_code == 201, made.text
    return str(made.json()["id"])


async def _link(
    client: httpx.AsyncClient, crew: Crew, hazard_id: object, case_id: str
) -> httpx.Response:
    return await client.post(
        f"{HAZARDS}/{hazard_id}/cases",
        headers=crew.h(crew.officer),
        json={"case_id": case_id},
    )


async def test_a_hazard_and_a_case_are_linked_and_seen_from_both_sides(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    crew = await make_crew(db_async)
    hazard = await new_hazard(async_client, crew)
    other_hazard = await new_hazard(async_client, crew, title="Fuel smell")
    case_id = await _case(async_client, crew)
    second_case = await _case(async_client, crew, "Near miss")

    made = await _link(async_client, crew, hazard["id"], case_id)
    assert made.status_code == 201, made.text
    # Several cases for a hazard, several hazards for a case.
    assert (
        await _link(async_client, crew, hazard["id"], second_case)
    ).status_code == 201
    assert (
        await _link(async_client, crew, other_hazard["id"], case_id)
    ).status_code == 201
    assert (await _link(async_client, crew, hazard["id"], case_id)).status_code == 409

    owner = crew.h(crew.owner)
    seen = (await async_client.get(f"{HAZARDS}/{hazard['id']}", headers=owner)).json()
    assert {c["id"] for c in seen["cases"]} == {case_id, second_case}
    assert {c["title"] for c in seen["cases"]} == {"Bird strike", "Near miss"}
    case = (await async_client.get(f"{API}/cases/{case_id}", headers=owner)).json()
    assert {h["id"] for h in case["hazards"]} == {hazard["id"], other_hazard["id"]}
    assert {h["reference"] for h in case["hazards"]} == {
        hazard["reference"],
        other_hazard["reference"],
    }


async def test_each_side_is_shown_only_to_a_reader_of_that_side(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    crew = await make_crew(db_async)
    hazard = await new_hazard(async_client, crew)
    case_id = await _case(async_client, crew)
    assert (await _link(async_client, crew, hazard["id"], case_id)).status_code == 201

    # A hazard reader without case access sees no cases on the hazard (null, not empty).
    as_reader = (
        await async_client.get(f"{HAZARDS}/{hazard['id']}", headers=crew.h(crew.reader))
    ).json()
    assert as_reader["cases"] is None
    # A case officer without hazard access sees no hazards on the case.
    await _grant(db_async, crew.org_id, crew.plain, "safety-officer")
    as_officer = (
        await async_client.get(f"{API}/cases/{case_id}", headers=crew.h(crew.plain))
    ).json()
    assert as_officer["hazards"] is None
    # Someone who holds both sees both.
    await _grant(db_async, crew.org_id, crew.plain, "safety-hazard-reader")
    both = (
        await async_client.get(f"{API}/cases/{case_id}", headers=crew.h(crew.plain))
    ).json()
    assert [h["id"] for h in both["hazards"]] == [hazard["id"]]


async def test_a_link_never_crosses_an_organisation_a_programme_or_a_retired_hazard(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    crew = await make_crew(db_async)
    other = await make_crew(db_async)
    hazard = await new_hazard(async_client, crew)
    foreign_case = await _case(async_client, other)
    # A case of the organisation's other programme.
    row = Case(
        organisation_id=crew.org_id,
        programme="aviation_security",
        reference="SEC-2027-0001",
        title="Gate left open",
        reported_by=crew.owner.id,
    )
    db_async.add(row)
    await db_async.flush()
    security_case = row.id
    await db_async.commit()

    answers = []
    for case_id in (foreign_case, security_case, "cas_" + "0" * 16):
        sent = await _link(async_client, crew, hazard["id"], case_id)
        answers.append((sent.status_code, sent.json()))
    assert answers[0] == answers[1] == answers[2]
    assert answers[0][0] == 404

    # Naming another organisation's hazard from this organisation.
    mine = await _case(async_client, crew)
    theirs = await new_hazard(async_client, other)
    sent = await _link(async_client, crew, theirs["id"], mine)
    assert sent.status_code == 404

    await async_client.post(
        f"{HAZARDS}/{hazard['id']}/retire",
        headers=crew.h(crew.manager),
        json={"reason": "Gone"},
    )
    assert (await _link(async_client, crew, hazard["id"], mine)).status_code == 409


async def test_only_a_writer_links(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    crew = await make_crew(db_async)
    hazard = await new_hazard(async_client, crew)
    case_id = await _case(async_client, crew)
    sent = await async_client.post(
        f"{HAZARDS}/{hazard['id']}/cases",
        headers=crew.h(crew.reader),
        json={"case_id": case_id},
    )
    assert sent.status_code == 403


async def _make_overdue(
    db: AsyncSession, hazard_id: str, days: int, control_id: str | None = None
) -> None:
    """Move a date into the past, as time passing would (the API refuses past dates)."""
    when = today() - timedelta(days=days)
    if control_id is None:
        await db.execute(
            update(Hazard).where(Hazard.id == hazard_id).values(review_date=when)
        )
    else:
        await db.execute(
            update(HazardControl)
            .where(HazardControl.id == control_id)
            .values(next_check_date=when)
        )
    await db.commit()


async def test_overdue_lists_reviews_and_checks_oldest_first_and_pages(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    crew = await make_crew(db_async)
    late_review = await new_hazard(async_client, crew, title="Late review")
    fresh = await new_hazard(async_client, crew, title="Fresh")
    checked = await new_hazard(async_client, crew, title="Late check")
    control = (
        await async_client.post(
            f"{HAZARDS}/{checked['id']}/controls",
            headers=crew.h(crew.officer),
            json={
                "description": "Patrol",
                "owner_user_id": str(crew.manager.id),
                "next_check_date": in_days(5),
            },
        )
    ).json()
    await _make_overdue(db_async, str(late_review["id"]), 3)
    await _make_overdue(db_async, str(checked["id"]), 0, str(control["id"]))
    await _make_overdue(db_async, str(checked["id"]), 8, str(control["id"]))

    reader = crew.h(crew.reader)
    listed = (await async_client.get(f"{HAZARDS}/overdue", headers=reader)).json()
    assert listed["count"] == 2
    first, second = listed["data"]
    assert (first["kind"], first["days_overdue"], first["hazard_id"]) == (
        "check",
        8,
        checked["id"],
    )
    assert first["control_id"] == control["id"]
    assert first["owner_user_id"] == str(crew.manager.id)
    assert first["owner_name"] is not None
    assert (second["kind"], second["days_overdue"], second["hazard_id"]) == (
        "review",
        3,
        late_review["id"],
    )
    assert second["control_id"] is None
    assert second["owner_user_id"] == str(crew.officer.id)
    assert fresh["id"] not in {item["hazard_id"] for item in listed["data"]}

    paged = (
        await async_client.get(
            f"{HAZARDS}/overdue", params={"size": 1, "page": 2}, headers=reader
        )
    ).json()
    assert (paged["count"], paged["total_pages"], len(paged["data"])) == (2, 2, 1)
    assert paged["data"][0]["kind"] == "review"


async def test_overdue_skips_retired_hazards_and_ended_controls_and_other_organisations(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    crew = await make_crew(db_async)
    other = await make_crew(db_async)
    retired = await new_hazard(async_client, crew, title="Retired")
    ended = await new_hazard(async_client, crew, title="Ended control")
    control = (
        await async_client.post(
            f"{HAZARDS}/{ended['id']}/controls",
            headers=crew.h(crew.officer),
            json={
                "description": "Patrol",
                "owner_user_id": str(crew.officer.id),
                "next_check_date": in_days(5),
            },
        )
    ).json()
    await async_client.post(
        f"{HAZARDS}/{ended['id']}/controls/{control['id']}/end",
        headers=crew.h(crew.manager),
        json={"reason": "Replaced"},
    )
    await _make_overdue(db_async, str(ended["id"]), 5, str(control["id"]))
    await _make_overdue(db_async, str(retired["id"]), 5)
    await async_client.post(
        f"{HAZARDS}/{retired['id']}/retire",
        headers=crew.h(crew.manager),
        json={"reason": "Gone"},
    )
    # The same organisation's hazard that is overdue, and another organisation's.
    mine = await new_hazard(async_client, crew, title="Mine")
    theirs = await new_hazard(async_client, other, title="Theirs")
    await _make_overdue(db_async, str(mine["id"]), 2)
    await _make_overdue(db_async, str(theirs["id"]), 9)

    listed = (
        await async_client.get(f"{HAZARDS}/overdue", headers=crew.h(crew.reader))
    ).json()
    assert [item["hazard_id"] for item in listed["data"]] == [mine["id"]]
    assert (
        await async_client.get(f"{HAZARDS}/overdue", headers=crew.h(crew.plain))
    ).status_code == 403
    assert uuid.UUID(listed["data"][0]["owner_user_id"]) == crew.officer.id
