"""Sorting the reports sent without sign-in (#1878)."""

import asyncio
from typing import Any

import httpx
import pytest
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.auth.models import User
from src.cases import report_public_router
from src.cases.hazard_models import PublicReport
from src.organisations import service as organisation_service
from src.organisations.models import MembershipRole
from src.organisations.service import add_member
from tests.cases.hazard_support import Crew, make_crew
from tests.cases.test_cases_safety import API, _grant
from tests.cases.test_public_reports import good, open_place, send
from tests.factories import make_user

pytestmark = pytest.mark.asyncio

REPORTS = f"{API}/reports"


@pytest.fixture(autouse=True)
def no_turnstile(monkeypatch: pytest.MonkeyPatch) -> None:
    async def fake(*_a: Any, **_k: Any) -> None:
        return None

    monkeypatch.setattr(report_public_router, "require_turnstile", fake)


async def member(db: AsyncSession, crew: Crew, *bundles: str) -> User:
    user = await make_user(db)
    await add_member(
        db, organisation_id=crew.org_id, user_id=user.id, role=MembershipRole.MEMBER
    )
    for bundle in bundles:
        await _grant(db, crew.org_id, user, bundle)
    await db.commit()
    return user


async def waiting(
    client: httpx.AsyncClient, crew: Crew, *, anonymous: bool = False, **extra: str
) -> tuple[str, dict[str, Any]]:
    code = await open_place(client, crew, anonymous=anonymous)
    sent = await send(client, code, good(words="A bird strike near the gate", **extra))
    assert sent.status_code == 202, sent.text
    listed = await client.get(
        REPORTS, headers=crew.h(crew.owner), params={"status": "to_sort"}
    )
    (report,) = listed.json()["data"]
    return code, report


async def test_only_those_with_the_read_key_see_reports_and_never_the_contact(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    crew = await make_crew(db_async)
    _code, report = await waiting(async_client, crew)
    sorter = await member(db_async, crew, "safety-report-sorter")
    for user in (crew.plain, crew.reader, crew.placer):
        denied = await async_client.get(REPORTS, headers=crew.h(user))
        assert denied.status_code == 403
    seen = await async_client.get(REPORTS, headers=crew.h(sorter))
    assert seen.status_code == 200
    assert "Test Person" not in seen.text
    assert "person@example.com" not in seen.text
    one = await async_client.get(f"{REPORTS}/{report['id']}", headers=crew.h(sorter))
    assert one.status_code == 200
    assert one.json()["words"] == "A bird strike near the gate"
    assert one.json()["has_contact"] is True
    assert "Test Person" not in one.text
    forbidden = await async_client.get(
        f"{REPORTS}/{report['id']}/contact", headers=crew.h(sorter)
    )
    assert forbidden.status_code == 403
    other = await make_crew(db_async)
    foreign = await async_client.get(
        f"{REPORTS}/{report['id']}", headers=other.h(other.owner)
    )
    assert foreign.status_code == 404


async def test_the_contact_is_shown_only_with_its_key_and_every_reading_is_recorded(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    crew = await make_crew(db_async)
    _code, report = await waiting(async_client, crew)
    reader = await member(db_async, crew, "safety-report-contacts")
    reader_id = reader.id
    url = f"{REPORTS}/{report['id']}/contact"
    for _ in range(2):
        got = await async_client.get(url, headers=crew.h(reader))
        assert got.status_code == 200, got.text
        assert got.json() == {"name": "Test Person", "contact": "person@example.com"}
    db_async.expire_all()
    entries = (
        await db_async.scalars(
            select(AuditEntry).where(
                AuditEntry.record_id == report["id"],
                AuditEntry.action == "view_contact",
            )
        )
    ).all()
    assert len(entries) == 2
    assert {e.actor_user_id for e in entries} == {reader_id}
    assert all("Test Person" not in str(e.changes) for e in entries)


async def test_an_anonymous_report_has_no_contact_to_read(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    crew = await make_crew(db_async)
    _code, report = await waiting(async_client, crew, anonymous=True)
    assert report["has_contact"] is True  # this one was sent with a name
    code = await open_place(async_client, crew, anonymous=True)
    sent = await send(async_client, code, good(anonymous="true"))
    assert sent.status_code == 202
    listed = (await async_client.get(REPORTS, headers=crew.h(crew.owner))).json()[
        "data"
    ]
    assert sorted(r["has_contact"] for r in listed) == [False, True]


async def test_a_report_becomes_a_case_with_its_words_and_place(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    crew = await make_crew(db_async)
    _code, report = await waiting(
        async_client, crew, where="Near gate 4", when="2026-12-01T10:00:00Z"
    )
    sorter = await member(db_async, crew, "safety-report-sorter")
    made = await async_client.post(
        f"{REPORTS}/{report['id']}/sort",
        headers=crew.h(sorter),
        json={"outcome": "case", "title": "Bird strike risk"},
    )
    assert made.status_code == 200, made.text
    body = made.json()
    assert body["status"] == "made_case"
    assert body["case_reference"].startswith("SAF-")
    case = await async_client.get(
        f"{API}/cases/{body['case_id']}", headers=crew.h(crew.owner)
    )
    assert case.status_code == 200, case.text
    detail = case.json()
    assert detail["title"] == "Bird strike risk"
    assert detail["description"] == "A bird strike near the gate"
    # The place of the label first, then what the person added to it.
    assert report["place_name"]
    assert detail["location"] == f"{report['place_name']}, Near gate 4"
    assert detail["source"]["kind"] == "cases.public_report"
    assert detail["source"]["id"] == report["id"]
    assert detail["source"]["available"] is True
    assert detail["source"]["title"] == "Report without sign-in"
    again = await async_client.post(
        f"{REPORTS}/{report['id']}/sort",
        headers=crew.h(sorter),
        json={"outcome": "close", "reason": "duplicate"},
    )
    assert again.status_code == 409
    row = await db_async.get(PublicReport, report["id"])
    assert row is not None
    await db_async.refresh(row)
    assert row.sorted_by == sorter.id
    assert row.sorted_at is not None


async def test_a_report_is_closed_with_a_reason_and_only_by_a_sorter(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    crew = await make_crew(db_async)
    _code, report = await waiting(async_client, crew)
    url = f"{REPORTS}/{report['id']}/sort"
    reader = await member(db_async, crew, "safety-report-contacts")
    assert (
        await async_client.post(
            url, headers=crew.h(reader), json={"outcome": "close", "reason": "x"}
        )
    ).status_code == 403
    sorter = await member(db_async, crew, "safety-report-sorter")
    for bad in ({"outcome": "close"}, {"outcome": "close", "reason": "<b>no</b>"}):
        assert (
            await async_client.post(url, headers=crew.h(sorter), json=bad)
        ).status_code == 422
    closed = await async_client.post(
        url,
        headers=crew.h(sorter),
        json={"outcome": "close", "reason": "Seen and handled on the day"},
    )
    assert closed.status_code == 200, closed.text
    assert closed.json()["status"] == "closed"
    assert closed.json()["close_reason"] == "Seen and handled on the day"
    queue = await async_client.get(
        REPORTS, headers=crew.h(sorter), params={"status": "to_sort"}
    )
    assert queue.json()["data"] == []


async def test_a_case_needs_a_title(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    crew = await make_crew(db_async)
    _code, report = await waiting(async_client, crew)
    sent = await async_client.post(
        f"{REPORTS}/{report['id']}/sort",
        headers=crew.h(crew.owner),
        json={"outcome": "case", "title": "  "},
    )
    assert sent.status_code == 422
    still = await async_client.get(
        f"{REPORTS}/{report['id']}", headers=crew.h(crew.owner)
    )
    assert still.json()["status"] == "to_sort"


async def test_an_incident_is_linked_only_if_the_sorter_may_see_it(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    crew = await make_crew(db_async)
    await organisation_service.set_app_enabled(
        db_async, organisation_id=crew.org_id, app_key="incidents", enabled=True
    )
    await db_async.commit()
    _code, report = await waiting(async_client, crew)
    incident = (
        await async_client.post(
            "/api/v1/incidents/org/incidents",
            headers=crew.h(crew.owner),
            json={"title": "Tug struck stand"},
        )
    ).json()
    sorter = await member(db_async, crew, "safety-report-sorter")
    url = f"{REPORTS}/{report['id']}/sort"
    body = {"outcome": "incident", "incident_id": incident["id"]}
    assert (
        await async_client.post(url, headers=crew.h(sorter), json=body)
    ).status_code == 422  # no incidents key: not available to this sorter
    assert (
        await async_client.post(
            url,
            headers=crew.h(crew.owner),
            json={"outcome": "incident", "incident_id": "inc_0000000000000000"},
        )
    ).status_code == 422
    linked = await async_client.post(url, headers=crew.h(crew.owner), json=body)
    assert linked.status_code == 200, linked.text
    assert linked.json()["status"] == "linked_incident"
    assert linked.json()["incident_id"] == incident["id"]


async def test_two_sorters_at_once_one_wins_and_one_gets_409(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    crew = await make_crew(db_async)
    _code, report = await waiting(async_client, crew)
    first = await member(db_async, crew, "safety-report-sorter")
    second = await member(db_async, crew, "safety-report-sorter")
    url = f"{REPORTS}/{report['id']}/sort"

    async def sort(user: User) -> httpx.Response:
        return await async_client.post(
            url,
            headers=crew.h(user),
            json={"outcome": "case", "title": f"From {user.id}"},
        )

    results = await asyncio.gather(sort(first), sort(second))
    assert sorted(r.status_code for r in results) == [200, 409]
    count = (
        await db_async.execute(
            text('SELECT count(*) FROM cases."case" WHERE organisation_id = :o'),
            {"o": crew.org_id},
        )
    ).scalar_one()
    assert count == 1


async def test_a_sorted_report_stays_with_the_time_it_was_sorted(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    crew = await make_crew(db_async)
    _code, report = await waiting(async_client, crew)
    closed = await async_client.post(
        f"{REPORTS}/{report['id']}/sort",
        headers=crew.h(crew.owner),
        json={"outcome": "close", "reason": "Not for us"},
    )
    assert closed.json()["sorted_at"] is not None
    listed = await async_client.get(
        REPORTS, headers=crew.h(crew.owner), params={"status": "closed"}
    )
    assert [r["id"] for r in listed.json()["data"]] == [report["id"]]
    assert listed.json()["count"] == 1
