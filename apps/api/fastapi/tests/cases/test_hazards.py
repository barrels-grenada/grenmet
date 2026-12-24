"""Hazard register: hazards, classes, risk over time and retiring (ADR-0069 decision 7)."""

import uuid

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.cases import hazards as hazard_service
from src.cases.exceptions import CaseNotFoundError
from src.cases.hazard_models import Hazard
from src.cases.models import Programme
from src.utils.datetime import utc_now
from src.utils.timezones import local_today
from tests.cases.hazard_support import (
    HAZARDS,
    Crew,
    in_days,
    make_crew,
    new_hazard,
)
from tests.cases.test_cases_safety import API
from tests.factories import make_user
from tests.organisations.support import headers_for

pytestmark = pytest.mark.asyncio

GRID = {
    "likelihoods": [{"value": 3, "label": "Sometimes"}, {"value": 2, "label": "Rare"}],
    "severities": [{"code": "C", "label": "Serious"}, {"code": "D", "label": "Small"}],
    "cells": {
        "3C": "intolerable",
        "3D": "tolerable",
        "2C": "tolerable",
        "2D": "acceptable",
    },
}


async def test_the_hazard_roles_split_reading_writing_and_retiring(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    crew = await make_crew(db_async)
    hazard = await new_hazard(async_client, crew)
    one = f"{HAZARDS}/{hazard['id']}"
    body = {"reason": "No longer present"}

    assert (
        await async_client.get(HAZARDS, headers=crew.h(crew.reader))
    ).status_code == 200
    denied = await async_client.post(
        HAZARDS,
        headers=crew.h(crew.reader),
        json={
            "title": "x",
            "owner_user_id": str(crew.reader.id),
            "review_date": in_days(5),
        },
    )
    assert denied.status_code == 403
    # Without any grant a plain member reads nothing, writes nothing.
    assert (
        await async_client.get(HAZARDS, headers=crew.h(crew.plain))
    ).status_code == 403
    assert (await async_client.get(one, headers=crew.h(crew.plain))).status_code == 403
    # An officer works hazards but cannot retire them.
    assert (
        await async_client.post(
            f"{one}/retire", headers=crew.h(crew.officer), json=body
        )
    ).status_code == 403
    retired = await async_client.post(
        f"{one}/retire", headers=crew.h(crew.manager), json=body
    )
    assert retired.status_code == 200, retired.text
    assert retired.json()["status"] == "retired"
    # The organisation's owner holds every key without a grant.
    assert (
        await async_client.post(
            f"{one}/reopen", headers=crew.h(crew.owner), json={"reason": "Back again"}
        )
    ).status_code == 200


async def test_references_run_per_year_and_the_owner_must_be_an_active_member(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    crew = await make_crew(db_async)
    first = await new_hazard(async_client, crew)
    second = await new_hazard(async_client, crew, title="Fuel smell")
    year = utc_now().year
    assert first["reference"] == f"HAZ-{year}-0001"
    assert second["reference"] == f"HAZ-{year}-0002"

    outsider = await make_user(db_async)
    refused = await async_client.post(
        HAZARDS,
        headers=crew.h(crew.officer),
        json={
            "title": "Cracked apron",
            "owner_user_id": str(outsider.id),
            "review_date": in_days(10),
        },
    )
    assert refused.status_code == 422

    # Another organisation counts from one again.
    other = await make_crew(db_async)
    assert (await new_hazard(async_client, other))["reference"] == f"HAZ-{year}-0001"


async def test_a_review_date_in_the_past_is_refused_but_a_late_entry_is_fine(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    crew = await make_crew(db_async)
    refused = await async_client.post(
        HAZARDS,
        headers=crew.h(crew.officer),
        json={
            "title": "Old hazard",
            "owner_user_id": str(crew.officer.id),
            "review_date": in_days(-1),
        },
    )
    assert refused.status_code == 422
    # Today is allowed.
    today = await new_hazard(async_client, crew, review_date=in_days(0))
    assert today["review_overdue"] is False
    changed = await async_client.patch(
        f"{HAZARDS}/{today['id']}",
        headers=crew.h(crew.officer),
        json={"review_date": in_days(-3)},
    )
    assert changed.status_code == 422


async def test_classes_are_suggestions_until_the_first_write_seeds_the_list(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    crew = await make_crew(db_async)
    listed = (
        await async_client.get(f"{API}/hazard-classes", headers=crew.h(crew.reader))
    ).json()
    assert [c["name"] for c in listed] == [
        "Natural",
        "Technical",
        "Human",
        "Organisational",
        "Environmental",
        "Physical",
        "Chemical",
        "Ergonomic",
        "Biological",
    ]
    assert all(c["id"] is None and c["is_default_suggestion"] for c in listed)
    # A suggestion cannot be chosen.
    refused = await async_client.post(
        HAZARDS,
        headers=crew.h(crew.officer),
        json={
            "title": "x",
            "owner_user_id": str(crew.officer.id),
            "review_date": in_days(5),
            "class_id": "hzc_0000000000000000",
        },
    )
    assert refused.status_code == 422

    # The first hazard written stores the starting list.
    await new_hazard(async_client, crew)
    stored = (
        await async_client.get(f"{API}/hazard-classes", headers=crew.h(crew.reader))
    ).json()
    assert len(stored) == 9
    assert all(c["id"] and not c["is_default_suggestion"] for c in stored)

    technical = next(c for c in stored if c["name"] == "Technical")
    hazard = await new_hazard(async_client, crew, class_id=technical["id"])
    assert hazard["class_name"] == "Technical"

    # Settings managers own the list: an officer may not change it.
    denied = await async_client.post(
        f"{API}/hazard-classes",
        headers=crew.h(crew.officer),
        json={"name": "Radiation"},
    )
    assert denied.status_code == 403
    made = await async_client.post(
        f"{API}/hazard-classes", headers=crew.h(crew.owner), json={"name": "radiation"}
    )
    assert made.status_code == 201
    again = await async_client.post(
        f"{API}/hazard-classes", headers=crew.h(crew.owner), json={"name": "Radiation"}
    )
    assert again.status_code == 409

    # A retired class stays on its hazards but cannot be chosen again.
    retired = await async_client.patch(
        f"{API}/hazard-classes/{technical['id']}",
        headers=crew.h(crew.owner),
        json={"is_active": False},
    )
    assert retired.status_code == 200
    still = await async_client.get(
        f"{HAZARDS}/{hazard['id']}", headers=crew.h(crew.reader)
    )
    assert still.json()["class_name"] == "Technical"
    refused = await new_hazard_refused(async_client, crew, technical["id"])
    assert refused.status_code == 422


async def new_hazard_refused(
    client: httpx.AsyncClient, crew: Crew, class_id: str
) -> httpx.Response:
    return await client.post(
        HAZARDS,
        headers=crew.h(crew.officer),
        json={
            "title": "y",
            "owner_user_id": str(crew.officer.id),
            "review_date": in_days(5),
            "class_id": class_id,
        },
    )


async def test_a_review_copies_the_assessment_forward_and_never_rewrites_one(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    crew = await make_crew(db_async)
    hazard = await new_hazard(
        async_client, crew, risk={"likelihood": 3, "severity": "C"}
    )
    assert hazard["latest_band"] == "tolerable"
    assert hazard["latest_index"] == "3C"
    one = f"{HAZARDS}/{hazard['id']}"

    # The organisation changes its grid; the old assessment keeps its words.
    put = await async_client.put(
        f"{API}/risk-grid", headers=crew.h(crew.owner), json=GRID
    )
    assert put.status_code == 200, put.text

    reviewed = await async_client.post(
        f"{one}/reviews",
        headers=crew.h(crew.officer),
        json={"remark": "Still there", "next_review_date": in_days(90)},
    )
    assert reviewed.status_code == 201, reviewed.text
    detail = reviewed.json()
    assert detail["review_date"] == in_days(90)
    first, second = detail["assessments"]
    assert (first["likelihood_label"], first["band"]) == ("Remote", "tolerable")
    assert (first["kind"], first["copied_forward"]) == ("initial", False)
    assert (second["likelihood_label"], second["band"]) == ("Sometimes", "intolerable")
    assert (second["kind"], second["copied_forward"]) == ("review", True)
    assert second["remark"] == "Still there"
    assert detail["latest_band"] == "intolerable"

    # New values are taken as given, on the present grid.
    new = await async_client.post(
        f"{one}/reviews",
        headers=crew.h(crew.officer),
        json={
            "risk": {"likelihood": 2, "severity": "D"},
            "next_review_date": in_days(180),
        },
    )
    assert new.status_code == 201
    assert new.json()["latest_band"] == "acceptable"
    assert len(new.json()["assessments"]) == 3

    # A level the grid no longer has cannot be copied forward.
    await async_client.put(
        f"{API}/risk-grid",
        headers=crew.h(crew.owner),
        json={
            "likelihoods": [
                {"value": 5, "label": "Often"},
                {"value": 4, "label": "Some"},
            ],
            "severities": [
                {"code": "A", "label": "Big"},
                {"code": "B", "label": "Small"},
            ],
            "cells": {
                "5A": "intolerable",
                "5B": "tolerable",
                "4A": "tolerable",
                "4B": "acceptable",
            },
        },
    )
    stuck = await async_client.post(
        f"{one}/reviews",
        headers=crew.h(crew.officer),
        json={"next_review_date": in_days(200)},
    )
    assert stuck.status_code == 422


async def test_a_hazard_with_no_assessment_needs_new_values_and_a_future_date(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    crew = await make_crew(db_async)
    hazard = await new_hazard(async_client, crew)
    assert hazard["latest_band"] is None
    one = f"{HAZARDS}/{hazard['id']}"
    nothing = await async_client.post(
        f"{one}/reviews",
        headers=crew.h(crew.officer),
        json={"next_review_date": in_days(5)},
    )
    assert nothing.status_code == 422
    past = await async_client.post(
        f"{one}/reviews",
        headers=crew.h(crew.officer),
        json={
            "risk": {"likelihood": 3, "severity": "C"},
            "next_review_date": in_days(-1),
        },
    )
    assert past.status_code == 422
    off_grid = await async_client.post(
        f"{one}/reviews",
        headers=crew.h(crew.officer),
        json={
            "risk": {"likelihood": 9, "severity": "Z"},
            "next_review_date": in_days(5),
        },
    )
    assert off_grid.status_code == 422
    assert (await async_client.get(one, headers=crew.h(crew.reader))).json()[
        "assessments"
    ] == []


async def test_retiring_needs_a_reason_and_locks_the_hazard_until_it_is_reopened(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    crew = await make_crew(db_async)
    hazard = await new_hazard(
        async_client, crew, risk={"likelihood": 2, "severity": "E"}
    )
    one = f"{HAZARDS}/{hazard['id']}"
    manager = crew.h(crew.manager)

    assert (
        await async_client.post(f"{one}/retire", headers=manager, json={"reason": " "})
    ).status_code == 422
    assert (
        await async_client.post(
            f"{one}/reopen", headers=manager, json={"reason": "Why not"}
        )
    ).status_code == 409
    assert (
        await async_client.post(
            f"{one}/retire", headers=manager, json={"reason": "Fenced off"}
        )
    ).status_code == 200
    assert (
        await async_client.post(
            f"{one}/retire", headers=manager, json={"reason": "Again"}
        )
    ).status_code == 409

    officer = crew.h(crew.officer)
    assert (
        await async_client.patch(one, headers=officer, json={"title": "New"})
    ).status_code == 409
    assert (
        await async_client.post(
            f"{one}/reviews", headers=officer, json={"next_review_date": in_days(9)}
        )
    ).status_code == 409
    shown = (await async_client.get(one, headers=officer)).json()
    assert (shown["status"], shown["status_reason"]) == ("retired", "Fenced off")

    assert (
        await async_client.post(f"{one}/reopen", headers=manager, json={"reason": ""})
    ).status_code == 422
    assert (
        await async_client.post(
            f"{one}/reopen", headers=manager, json={"reason": "It came back"}
        )
    ).status_code == 200
    changed = await async_client.patch(one, headers=officer, json={"title": "New"})
    assert changed.status_code == 200
    assert changed.json()["status_reason"] == "It came back"


async def test_the_list_filters_and_pages_in_the_database(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    crew = await make_crew(db_async)
    red = await new_hazard(
        async_client, crew, title="Birds", risk={"likelihood": 5, "severity": "A"}
    )
    await new_hazard(
        async_client, crew, title="Puddle", risk={"likelihood": 1, "severity": "E"}
    )
    await new_hazard(async_client, crew, title="Unrated 100%_ sign")
    reader = crew.h(crew.reader)

    everything = (await async_client.get(HAZARDS, headers=reader)).json()
    assert everything["count"] == 3
    bands = {h["title"]: h["latest_band"] for h in everything["data"]}
    assert bands == {
        "Birds": "intolerable",
        "Puddle": "acceptable",
        "Unrated 100%_ sign": None,
    }

    by_band = (
        await async_client.get(HAZARDS, params={"band": "intolerable"}, headers=reader)
    ).json()
    assert [h["id"] for h in by_band["data"]] == [red["id"]]
    by_text = (
        await async_client.get(HAZARDS, params={"q": "100%_"}, headers=reader)
    ).json()
    assert by_text["count"] == 1
    paged = (
        await async_client.get(HAZARDS, params={"size": 2, "page": 2}, headers=reader)
    ).json()
    assert (paged["count"], len(paged["data"]), paged["total_pages"]) == (3, 1, 2)

    await async_client.post(
        f"{HAZARDS}/{red['id']}/retire",
        headers=crew.h(crew.manager),
        json={"reason": "Gone"},
    )
    open_only = (
        await async_client.get(HAZARDS, params={"status": "open"}, headers=reader)
    ).json()
    assert open_only["count"] == 2
    retired = (
        await async_client.get(HAZARDS, params={"status": "retired"}, headers=reader)
    ).json()
    assert [h["id"] for h in retired["data"]] == [red["id"]]


async def test_another_organisation_learns_nothing_about_a_hazard(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    crew = await make_crew(db_async)
    other = await make_crew(db_async)
    hazard = await new_hazard(async_client, crew)
    missing = f"{HAZARDS}/haz_{'0' * 16}"
    foreign = f"{HAZARDS}/{hazard['id']}"

    for method, suffix, body in (
        ("GET", "", None),
        ("PATCH", "", {"title": "Mine"}),
        ("POST", "/reviews", {"next_review_date": in_days(5)}),
        ("POST", "/retire", {"reason": "Mine"}),
    ):
        answers = []
        for url in (missing + suffix, foreign + suffix):
            sent = await async_client.request(
                method, url, headers=other.h(other.owner), json=body
            )
            answers.append((sent.status_code, sent.json()))
        assert answers[0] == answers[1]
        assert answers[0][0] == 404
    # Nor does the other organisation's list show it.
    listed = (await async_client.get(HAZARDS, headers=other.h(other.owner))).json()
    assert listed["count"] == 0
    # A user of the other organisation naming this organisation is not a member.
    wrong = await async_client.get(
        foreign, headers=headers_for(other.owner, crew.org_id)
    )
    assert wrong.status_code == 404


async def test_another_programme_learns_nothing_about_a_hazard(
    db_async: AsyncSession,
) -> None:
    crew = await make_crew(db_async)
    row = Hazard(
        organisation_id=crew.org_id,
        programme=Programme.AVIATION_SECURITY.value,
        reference="HAZ-2027-0001",
        title="Gate left open",
        owner_user_id=crew.owner.id,
        review_date=local_today(),
        created_by=crew.owner.id,
    )
    db_async.add(row)
    await db_async.flush()
    hazard_id = row.id
    with pytest.raises(CaseNotFoundError):
        await hazard_service.get_hazard(
            db_async,
            organisation_id=crew.org_id,
            programme=Programme.SAFETY,
            hazard_id=hazard_id,
        )
    found = await hazard_service.get_hazard(
        db_async,
        organisation_id=crew.org_id,
        programme=Programme.AVIATION_SECURITY,
        hazard_id=hazard_id,
    )
    assert found.id == hazard_id
    assert uuid.UUID(str(crew.owner.id))


async def test_a_hazard_keeps_what_the_paper_form_asks(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    crew = await make_crew(db_async)
    hazard = await new_hazard(
        async_client,
        crew,
        activity="  Refuelling at stand 4 ",
        equipment="Fuel bowser",
        suggested_remedy="  Fit a drip tray under the hose.  ",
    )
    assert hazard["activity"] == "Refuelling at stand 4"
    assert hazard["equipment"] == "Fuel bowser"
    assert hazard["suggested_remedy"] == "Fit a drip tray under the hose."
    plain = await new_hazard(async_client, crew, title="Plain")
    assert (plain["activity"], plain["equipment"], plain["suggested_remedy"]) == (
        None,
        None,
        None,
    )
    one = f"{HAZARDS}/{hazard['id']}"
    changed = await async_client.patch(
        one,
        headers=crew.h(crew.officer),
        json={"equipment": "  ", "activity": "Towing"},
    )
    assert changed.status_code == 200
    assert (changed.json()["activity"], changed.json()["equipment"]) == ("Towing", None)
    # The fields are bounded.
    for field, size in (
        ("activity", 201),
        ("equipment", 201),
        ("suggested_remedy", 5001),
    ):
        refused = await async_client.patch(
            one, headers=crew.h(crew.officer), json={field: "x" * size}
        )
        assert refused.status_code == 422, field
