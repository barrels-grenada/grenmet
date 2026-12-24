"""The daily report (#1873): gathered, completed, sent, and changed with a reason."""

import asyncio
from datetime import date, datetime, time, timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src import aerodrome_reports
from src.audit.models import AuditEntry
from src.auth.models import User
from src.aviationmet.models import AviationWarning
from src.opslog import daily_report_pdf
from src.opslog.models import OpsLogDailyReport, OpsLogEntry, OpsLogProject
from src.opslog.report_schemas import OpsLogReportPublic
from src.organisations import day_sections
from src.organisations.day_sections import DayLine, DayPart, DaySection
from src.utils.timezones import GRENADA, local_to_utc, local_today
from tests.opslog.test_opslog_routes import API, World, _entry, _grant, _log, _world

pytestmark = pytest.mark.asyncio

#: A day that is over: 04:00 UTC on it to 04:00 UTC on the next.
DAY = "2026-11-24"
NOON = "2026-11-24T16:00:00Z"
REPORTS = f"{API}/daily-reports"
INCIDENTS = "/api/v1/incidents/org/incidents"


async def _start(
    client: httpx.AsyncClient,
    world: World,
    *,
    day: str = DAY,
    airport: str | None = None,
    user: User | None = None,
) -> dict[str, Any]:
    response = await client.post(
        REPORTS,
        headers=world.h(user or world.owner),
        json={"day": day, "airport": airport},
    )
    assert response.status_code == 200, response.text
    draft: dict[str, Any] = response.json()
    return draft


async def _send(
    client: httpx.AsyncClient, world: World, draft: dict[str, Any], **body: object
) -> httpx.Response:
    return await client.post(
        f"{REPORTS}/{draft['id']}/submit",
        headers=world.h(world.owner),
        json={"revision": draft["revision"], **body},
    )


def _part(body: dict[str, Any], key: str) -> dict[str, Any]:
    [part] = [p for p in body["content"]["parts"] if p["key"] == key]
    return dict(part)


def _keys(body: dict[str, Any]) -> list[str]:
    return [p["key"] for p in body["content"]["parts"]]


async def test_nothing_in_the_system_reads_not_reported(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    await _log(async_client, world)
    draft = await _start(async_client, world)
    parts = draft["content"]["parts"]
    assert {p["state"] for p in parts} == {"not_reported"}
    assert all(p["note"] for p in parts)
    # Modules that are off still say so; the report never reads as a quiet day.
    assert "switched on" in _part(draft, "incidents")["note"]
    assert draft["content"]["own"] == {
        "staffing": None,
        "equipment": None,
        "works": None,
        "remark": None,
    }
    sent = await _send(async_client, world, draft)
    html = daily_report_pdf.render_report_html(
        OpsLogReportPublic.model_validate(sent.json()), "Example Airport"
    )
    # Four own fields and every part.
    assert html.count("Not reported") == 4 + len(parts)


async def test_the_log_is_gathered_by_category_without_private_entries(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    log_id = (await _log(async_client, world))["id"]
    category = await async_client.post(
        f"{API}/logs/{log_id}/categories",
        headers=world.h(world.owner),
        json={"name": "Runway"},
    )
    await _entry(
        async_client,
        world,
        log_id,
        world.writer,
        text="Runway inspected",
        occurred_at=NOON,
        category_id=category.json()["id"],
    )
    # 23:30 in Grenada is already the next day in UTC.
    await _entry(
        async_client,
        world,
        log_id,
        world.writer,
        text="Lights off",
        occurred_at="2026-11-25T03:30:00Z",
    )
    await _entry(
        async_client,
        world,
        log_id,
        world.writer,
        text="Next morning",
        occurred_at="2026-11-25T04:00:00Z",
    )
    await _entry(
        async_client,
        world,
        log_id,
        world.owner,
        text="Private matter",
        occurred_at=NOON,
        private=True,
    )
    draft = await _start(async_client, world)
    log = _part(draft, "log")
    assert [(ln["group"], ln["text"]) for ln in log["lines"]] == [
        ("Runway", "Runway inspected"),
        ("No category", "Lights off"),
    ]
    assert log["total"] == 2
    assert "Private matter" not in str(draft)


async def test_a_second_airport_has_its_own_report(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    for airport in ("TGPY", "TGPZ"):
        log_id = (await _log(async_client, world, airport=airport))["id"]
        await _entry(
            async_client,
            world,
            log_id,
            world.writer,
            text=f"Opened {airport}",
            occurred_at=NOON,
        )
    first = await _start(async_client, world, airport="TGPY")
    second = await _start(async_client, world, airport="TGPZ")
    assert first["id"] != second["id"]
    assert [ln["text"] for ln in _part(second, "log")["lines"]] == ["Opened TGPZ"]

    listed = await async_client.get(REPORTS, headers=world.h(world.owner))
    assert listed.json()["airports"] == ["TGPY", "TGPZ"]
    assert listed.json()["today"] == local_today().isoformat()
    assert [r["airport"] for r in listed.json()["data"]] == ["TGPY", "TGPZ"]

    unknown = await async_client.post(
        REPORTS, headers=world.h(world.owner), json={"day": DAY, "airport": "TAPA"}
    )
    assert unknown.status_code == 422


async def test_one_report_for_each_day(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    await _log(async_client, world)
    answers = await asyncio.gather(
        *(_start(async_client, world) for _ in range(3)), _start(async_client, world)
    )
    assert len({a["id"] for a in answers}) == 1
    assert (
        await db_async.scalar(
            select(func.count())
            .select_from(OpsLogDailyReport)
            .where(OpsLogDailyReport.organisation_id == world.org_id)
        )
        == 1
    )
    tomorrow = await async_client.post(
        REPORTS,
        headers=world.h(world.owner),
        json={"day": (local_today() + timedelta(days=1)).isoformat()},
    )
    assert tomorrow.status_code == 422


async def test_two_duty_managers_do_not_overwrite_each_other(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    await _log(async_client, world)
    draft = await _start(async_client, world)
    url = f"{REPORTS}/{draft['id']}"
    saved = await async_client.patch(
        url,
        headers=world.h(world.owner),
        json={"revision": draft["revision"], "staffing": " Two short in the tower "},
    )
    assert saved.status_code == 200, saved.text
    assert saved.json()["content"]["own"]["staffing"] == "Two short in the tower"
    stale = await async_client.patch(
        url,
        headers=world.h(world.owner),
        json={"revision": draft["revision"], "works": "Painting"},
    )
    assert stale.status_code == 409
    assert (await _send(async_client, world, draft)).status_code == 409
    # Saving the same words again is not a change.
    same = await async_client.patch(
        url,
        headers=world.h(world.owner),
        json={
            "revision": saved.json()["revision"],
            "staffing": "Two short in the tower",
        },
    )
    assert same.json()["revision"] == saved.json()["revision"]


async def test_a_sent_report_stays_and_a_change_is_a_new_version(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    log_id = (await _log(async_client, world))["id"]
    await _entry(
        async_client, world, log_id, world.writer, text="First", occurred_at=NOON
    )
    draft = await _start(async_client, world)
    url = f"{REPORTS}/{draft['id']}"
    unsent = await async_client.get(url, headers=world.h(world.owner))
    assert (unsent.json()["version"], unsent.json()["content"]) == (None, None)
    pdf = await async_client.get(f"{url}/pdf", headers=world.h(world.owner))
    assert pdf.status_code == 409

    first = await _send(async_client, world, draft)
    assert first.status_code == 200, first.text
    assert first.json()["version"]["number"] == 1
    assert first.json()["content"]["whole_day"] is True
    assert first.json()["entries_since"] == 0

    await _entry(
        async_client, world, log_id, world.writer, text="Forgotten", occurred_at=NOON
    )
    read = (await async_client.get(url, headers=world.h(world.owner))).json()
    assert [ln["text"] for ln in _part(read, "log")["lines"]] == ["First"]
    assert read["entries_since"] == 1

    fresh = (
        await async_client.get(f"{url}/draft", headers=world.h(world.owner))
    ).json()
    refused = await _send(async_client, world, fresh)
    assert refused.status_code == 422
    second = await _send(async_client, world, fresh, reason="An entry was forgotten")
    assert second.status_code == 200, second.text
    body = second.json()
    assert [v["number"] for v in body["versions"]] == [2, 1]
    assert body["version"]["reason"] == "An entry was forgotten"
    assert _part(body, "log")["total"] == 2

    old = await async_client.get(
        url, headers=world.h(world.owner), params={"version": 1}
    )
    assert _part(old.json(), "log")["total"] == 1
    html = daily_report_pdf.render_report_html(
        OpsLogReportPublic.model_validate(old.json()), "Example Airport"
    )
    assert "Replaced by version 2" in html
    missing = await async_client.get(
        url, headers=world.h(world.owner), params={"version": 9}
    )
    assert missing.status_code == 404
    made = await async_client.get(f"{url}/pdf", headers=world.h(world.owner))
    assert made.status_code == 200
    assert made.content.startswith(b"%PDF")
    assert f"daily-report-{DAY}-v2.pdf" in made.headers["content-disposition"]


async def test_a_report_of_today_says_until_when_it_goes(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    await _log(async_client, world)
    draft = await _start(async_client, world, day=local_today().isoformat())
    assert draft["content"]["whole_day"] is False
    sent = (await _send(async_client, world, draft)).json()
    html = daily_report_pdf.render_report_html(
        OpsLogReportPublic.model_validate(sent), "Example Airport"
    )
    assert "Sent before the day was over" in html


async def test_actions_handovers_and_projects_stand_in_the_report(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    log_id = (await _log(async_client, world))["id"]
    owner = world.h(world.owner)
    made = await async_client.post(
        f"{API}/logs/{log_id}/actions",
        headers=owner,
        json={
            "text": "Renew the light",
            "owner_id": str(world.writer.id),
            "due_on": "2026-11-23",
        },
    )
    assert made.status_code == 201, made.text
    await db_async.execute(
        update(OpsLogEntry)
        .where(OpsLogEntry.id == made.json()["id"])
        .values(follow_up_at=local_to_utc(date(2026, 11, 20), time(8), GRENADA))
    )
    await db_async.commit()
    shift = await async_client.post(
        f"{API}/logs/{log_id}/handovers",
        headers=owner,
        json={
            "period_from": "2026-11-24T10:00:00Z",
            "period_to": "2026-11-24T18:00:00Z",
            "note": "Quiet morning",
        },
    )
    assert shift.status_code == 201, shift.text
    project = await async_client.post(
        f"{API}/projects", headers=owner, json={"name": "New apron lights"}
    )
    silent = await async_client.post(
        f"{API}/projects", headers=owner, json={"name": "Roof repair"}
    )
    assert silent.status_code == 201
    await db_async.execute(
        update(OpsLogProject)
        .where(OpsLogProject.organisation_id == world.org_id)
        .values(created_at=local_to_utc(date(2026, 11, 20), time(8), GRENADA))
    )
    await db_async.commit()
    note = await async_client.post(
        f"{API}/projects/{project.json()['id']}/notes",
        headers=owner,
        json={
            "week_of": DAY,
            "state": "at_risk",
            "percent": 40,
            "next_step": "Pour the base",
            "risk": "Rain",
        },
    )
    assert note.status_code == 201, note.text
    assert note.json()["latest"]["week_of"] == "2026-11-23"

    draft = await _start(async_client, world)
    [action] = _part(draft, "actions")["lines"]
    assert action["late"] is True
    assert action["person_name"]
    [handover] = _part(draft, "handovers")["lines"]
    assert "06:00 to 14:00" in handover["text"]
    assert "Not taken over yet" in handover["details"]
    lines = {ln["text"]: ln["details"] for ln in _part(draft, "projects")["lines"]}
    assert lines["New apron lights"][:3] == [
        "At risk, 40%",
        "Next: Pour the base",
        "Risk: Rain",
    ]
    assert lines["Roof repair"] == ["Not reported yet"]

    later = await _start(async_client, world, day="2026-12-08")
    lines = {ln["text"]: ln["details"] for ln in _part(later, "projects")["lines"]}
    assert lines["New apron lights"] == ["Not reported since the week of 23 Nov 2026"]


async def test_incidents_are_hidden_from_a_reader_without_their_key(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async, apps=("opslog", "incidents"))
    await _log(async_client, world, airport="TGPY")
    owner = world.h(world.owner)
    for title, airport in (("Fuel spill", None), ("Elsewhere", "TGPZ")):
        made = await async_client.post(
            INCIDENTS,
            headers=owner,
            json={"title": title, "airport": airport, "occurred_at": NOON},
        )
        assert made.status_code == 201, made.text
        assert made.json()["airport"] == airport
    draft = await _start(async_client, world, airport="TGPY")
    [line] = _part(draft, "incidents")["lines"]
    assert "Fuel spill" in line["text"]
    assert "Airport not stated" in line["details"]
    await _send(async_client, world, draft)

    await _grant(db_async, world.org_id, world.plain, "opslog-report-reader")
    url = f"{REPORTS}/{draft['id']}"
    read = await async_client.get(url, headers=world.h(world.plain))
    assert read.status_code == 200, read.text
    part = _part(read.json(), "incidents")
    assert (part["state"], part["lines"], part["total"]) == ("hidden", [], 0)
    assert "Fuel spill" not in read.text
    # The reader reads only.
    assert (
        await async_client.get(f"{url}/draft", headers=world.h(world.plain))
    ).status_code == 403
    assert (
        await async_client.post(
            f"{url}/submit", headers=world.h(world.plain), json={"revision": 1}
        )
    ).status_code == 403


async def test_the_sender_cannot_vouch_for_a_part_they_may_not_read(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async, apps=("opslog", "incidents"))
    await _log(async_client, world)
    await _grant(db_async, world.org_id, world.plain, "opslog-report-writer")
    await async_client.post(
        INCIDENTS,
        headers=world.h(world.owner),
        json={"title": "Fuel spill", "occurred_at": NOON},
    )
    draft = await _start(async_client, world, user=world.plain)
    part = _part(draft, "incidents")
    assert part["state"] == "not_reported"
    assert "may not read" in part["note"]
    assert "Fuel spill" not in str(draft)


async def test_the_weather_of_the_day(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def nearest(
        station: str, at: datetime
    ) -> aerodrome_reports.AerodromeReport | None:
        if at.hour == 22:  # 18:00 in Grenada
            return None
        return aerodrome_reports.AerodromeReport(
            station=station, observed_at=at, text=f"METAR {station} {at:%H}"
        )

    monkeypatch.setattr(aerodrome_reports, "nearest", nearest)
    world = await _world(db_async, apps=("opslog", "aviationmet"))
    await _log(async_client, world, airport="TGPY")
    day = date.fromisoformat(DAY)
    db_async.add(
        AviationWarning(
            organisation_id=world.org_id,
            kind="aerodrome",
            aerodrome="TGPY",
            sequence=1,
            phenomenon="thunderstorm",
            valid_from=local_to_utc(day, time(8), GRENADA),
            valid_to=local_to_utc(day, time(10), GRENADA),
            issued_at=local_to_utc(day, time(7), GRENADA),
            issue_day=day,
            issued_text="TGPY AD WRNG 1 TS",
            status="issued",
            drafted_by=world.owner.id,
        )
    )
    await db_async.commit()
    draft = await _start(async_client, world, airport="TGPY")
    texts = [ln["text"] for ln in _part(draft, "weather")["lines"]]
    assert texts == [
        "METAR TGPY 10",
        "METAR TGPY 16",
        "No report found or read for 18:00",
    ]
    [warning] = _part(draft, "aviationmet")["lines"]
    assert warning["text"] == "TGPY AD WRNG 1 TS"

    async def unreadable(
        _station: str, _at: datetime
    ) -> aerodrome_reports.AerodromeReport | None:
        return None

    monkeypatch.setattr(aerodrome_reports, "nearest", unreadable)
    without = await _start(async_client, world, airport="TGPY")
    # Never that there was none: the lookup also answers so when it could not read.
    assert "could be found or read" in _part(without, "weather")["note"]


async def test_a_later_module_shows_only_when_it_is_switched_on(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def source(
        _session: AsyncSession,
        _organisation_id: str,
        _airport: str | None,
        _start_at: datetime,
        _stop: datetime,
    ) -> DayPart:
        return DayPart(1, [DayLine(text="Work order done")])

    # Any product the first organisation lacks and the second holds.
    monkeypatch.setitem(
        day_sections._SECTIONS,
        "safety",
        DaySection(product="safety", title="Work orders", read_key=None, source=source),
    )
    without = await _world(db_async)
    await _log(async_client, without)
    assert "safety" not in _keys(await _start(async_client, without))
    having = await _world(db_async, apps=("opslog", "safety"))
    await _log(async_client, having)
    part = _part(await _start(async_client, having), "safety")
    assert [ln["text"] for ln in part["lines"]] == ["Work order done"]


async def test_own_words_are_not_written_to_the_history(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    await _log(async_client, world)
    draft = await _start(async_client, world)
    saved = await async_client.patch(
        f"{REPORTS}/{draft['id']}",
        headers=world.h(world.owner),
        json={"revision": draft["revision"], "remark": "Somebody by name was ill"},
    )
    await _send(async_client, world, saved.json())
    rows = (
        await db_async.scalars(
            select(AuditEntry).where(AuditEntry.entity_id == world.org_id)
        )
    ).all()
    kinds = {row.record_type for row in rows}
    assert {"opslog_daily_report", "opslog_daily_report_version"} <= kinds
    assert all("Somebody by name" not in str(row.changes) for row in rows)


async def test_projects_are_archived_and_refuse_a_week_to_come(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    owner = world.h(world.owner)
    made = await async_client.post(
        f"{API}/projects", headers=owner, json={"name": "New apron lights"}
    )
    url = f"{API}/projects/{made.json()['id']}"
    note = {"state": "on_track", "percent": 10, "next_step": "Order the parts"}
    ahead = local_today() + timedelta(days=14)
    refused = await async_client.post(
        f"{url}/notes", headers=owner, json={**note, "week_of": ahead.isoformat()}
    )
    assert refused.status_code == 422
    assert (
        await async_client.post(f"{url}/notes", headers=owner, json=note)
    ).status_code == 201
    second = await async_client.post(
        f"{url}/notes", headers=owner, json={**note, "percent": 20}
    )
    assert second.json()["latest"]["percent"] == 20
    assert (
        await async_client.patch(url, headers=owner, json={"archived": True})
    ).json()["archived_at"]
    listed = await async_client.get(f"{API}/projects", headers=owner)
    assert listed.json()["data"] == []
    closed = await async_client.post(f"{url}/notes", headers=owner, json=note)
    assert closed.status_code == 409


async def test_an_airport_only_an_incident_names_has_a_report(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async, apps=("opslog", "incidents"))
    await _log(async_client, world, airport="TGPY")
    made = await async_client.post(
        INCIDENTS,
        headers=world.h(world.owner),
        json={"title": "Fuel spill", "airport": "TGPZ", "occurred_at": NOON},
    )
    assert made.status_code == 201, made.text
    listed = await async_client.get(REPORTS, headers=world.h(world.owner))
    assert listed.json()["airports"] == ["TGPY", "TGPZ"]
    draft = await _start(async_client, world, airport="TGPZ")
    [line] = _part(draft, "incidents")["lines"]
    assert "Fuel spill" in line["text"]


async def test_an_entry_moved_to_another_day_asks_for_a_new_version(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    log_id = (await _log(async_client, world))["id"]
    made = await _entry(
        async_client, world, log_id, world.writer, text="First", occurred_at=NOON
    )
    draft = await _start(async_client, world)
    await _send(async_client, world, draft)
    await db_async.execute(
        update(OpsLogEntry)
        .where(OpsLogEntry.id == made.json()["id"])
        .values(occurred_at=OpsLogEntry.occurred_at + timedelta(days=1))
    )
    await db_async.commit()
    read = await async_client.get(
        f"{REPORTS}/{draft['id']}", headers=world.h(world.owner)
    )
    assert read.json()["entries_since"] == 1
