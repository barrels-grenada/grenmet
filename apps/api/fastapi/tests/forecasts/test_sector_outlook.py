from dataclasses import replace
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import cast
from uuid import uuid4

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src import advisory_sources
from src.advisory_sources import ActiveWarning, ActiveWarnings
from src.forecasts import advisories

NOW = datetime(2026, 10, 28, 15, 0, tzinfo=UTC)  # 11:00 in Grenada


def _alert(
    identifier, *, sectors=None, colour="3; orange; Severe", onset=None, expires=None
):
    parameters = {"awareness_level": colour, "GMS:product": "Warning"}
    if sectors is not None:
        parameters["GMS:sectors"] = sectors
    return ActiveWarning(
        identifier=identifier,
        sent=NOW,
        event="Heavy rain",
        certainty="Likely",
        severity="Severe",
        description="Flash flooding possible.",
        instruction="Avoid flooded roads.",
        onset=onset,
        effective=None,
        expires=expires,
        parameters=parameters,
    )


def _bulletin(
    kind="marine",
    *,
    sectors="",
    valid_from="2026-10-28T06:00",
    valid_to="2026-10-29T18:00",
    notice="Information",
):
    values = {
        "level": "Green",
        "likelihood": "Low",
        "impact": "Minor",
        "impacts": "Choppy seas.",
        "response": "Use caution.",
        "validFrom": valid_from,
        "validTo": valid_to,
        "sectors": sectors,
    }
    if notice is not None:
        values["notice"] = notice
    return SimpleNamespace(id=uuid4(), kind=kind, revision=1, values=values)


def _sources(monkeypatch, alerts, bulletins):
    async def active(*_):
        return ActiveWarnings(alerts)

    async def published(*_, **__):
        return bulletins

    monkeypatch.setattr(advisory_sources, "active_warnings", active)
    monkeypatch.setattr(advisories.published_products, "list_current", published)


SESSION = SimpleNamespace(in_transaction=lambda: False)
SESSION_DB = cast("AsyncSession", SESSION)


async def _outlook(days=7):
    return await advisories.sector_outlook(SESSION_DB, SESSION_DB, now=NOW, days=days)


async def test_tags_and_untagged_items(monkeypatch):
    _sources(
        monkeypatch,
        [_alert("GMS-1", sectors="health, marine"), _alert("GMS-2")],
        [_bulletin(sectors="aviation")],
    )
    outlook = await _outlook()
    assert outlook.complete is True
    by_id = {item.identifier or item.source: item for item in outlook.items}
    tagged = by_id["GMS-1"]
    assert tagged.sectors == ["marine", "health"]
    assert tagged.affects_everyone is False
    assert tagged.colour == "orange"
    assert tagged.source == "CAP"
    untagged = by_id["GMS-2"]
    assert untagged.sectors == []
    assert untagged.affects_everyone is True
    bulletin = by_id["Bulletin"]
    assert bulletin.sectors == ["aviation"]
    assert bulletin.product_id is not None
    assert bulletin.colour == "green"
    # Strongest colour first.
    assert [item.colour for item in outlook.items] == ["orange", "orange", "green"]


async def test_window_covers_today_through_the_requested_days(monkeypatch):
    soon = (NOW + timedelta(days=3)).isoformat()
    later = (NOW + timedelta(days=9)).isoformat()
    ended = (NOW - timedelta(days=2)).isoformat()
    _sources(
        monkeypatch,
        [
            SimpleNamespace(**_alert("NOW").__dict__),
            _alert("SOON", onset=datetime.fromisoformat(soon)),
            _alert("LATER", onset=datetime.fromisoformat(later)),
            _alert("ENDED", expires=datetime.fromisoformat(ended)),
        ],
        [
            _bulletin(valid_from="2026-11-20T06:00", valid_to="2026-11-21T06:00"),
            _bulletin("heat", valid_from="2026-10-27T06:00", valid_to=""),
        ],
    )
    outlook = await _outlook(days=7)
    ids = {item.identifier for item in outlook.items if item.identifier}
    assert ids == {"NOW", "SOON"}
    # A bulletin with no end still applies; one starting next month does not.
    assert [item.title for item in outlook.items if item.source == "Bulletin"] == [
        "Heat"
    ]
    assert outlook.window_end - outlook.window_start == timedelta(days=7)
    # The window starts at the beginning of today in Grenada.
    assert outlook.window_start.astimezone(UTC).hour == 4  # 00:00 AST
    assert len((await _outlook(days=14)).items) == 4


async def test_the_outlook_asks_only_for_what_begins_within_its_days(monkeypatch):
    asked = []

    async def active(_session, now, until, at):
        assert at is None
        assert now == NOW
        asked.append(until)
        return ActiveWarnings([])

    _sources(monkeypatch, [], [])
    monkeypatch.setattr(advisory_sources, "active_warnings", active)
    outlook = await _outlook(days=7)
    assert asked == [outlook.window_end]


async def test_a_source_that_cannot_be_read_marks_the_result_incomplete(monkeypatch):
    _sources(monkeypatch, [_alert("GMS-1")], [])
    partial = await advisories.sector_outlook(SESSION_DB, None, now=NOW, days=7)
    assert partial.complete is False
    assert [item.identifier for item in partial.items] == ["GMS-1"]
    nothing = await advisories.sector_outlook(None, None, now=NOW, days=7)
    assert nothing.complete is False
    assert nothing.items == []


@pytest.mark.no_db_reset
async def test_public_endpoint_is_open_and_validates_days(async_client, monkeypatch):
    async def fake(_cap, _weather, *, now, days):
        return advisories.SectorOutlook(
            as_of=now,
            window_start=now,
            window_end=now + timedelta(days=days),
            complete=True,
            items=[],
        )

    monkeypatch.setattr(advisories, "sector_outlook", fake)
    ok = await async_client.get("/api/v1/wxproducts/public/sector-outlook?days=3")
    assert ok.status_code == 200
    assert ok.headers["cache-control"] == "no-store"
    assert ok.json()["complete"] is True
    assert ok.json()["items"] == []
    assert (
        await async_client.get("/api/v1/wxproducts/public/sector-outlook")
    ).status_code == 200
    for bad in ("0", "15", "x"):
        response = await async_client.get(
            f"/api/v1/wxproducts/public/sector-outlook?days={bad}"
        )
        assert response.status_code == 422


async def test_bulletin_carries_its_notice_type_and_cap_items_do_not(monkeypatch):
    _sources(
        monkeypatch,
        [_alert("GMS-1")],
        [
            _bulletin("marine", notice="All clear", valid_to="2026-10-31T06:00"),
            _bulletin("heat", notice="Advisory"),
            _bulletin("wind", notice="Information"),
        ],
    )
    outlook = await _outlook()
    by_title = {item.title: item for item in outlook.items}
    assert by_title["Marine"].notice_type == "All clear"
    assert by_title["Heat"].notice_type == "Advisory"
    assert by_title["Wind"].notice_type == "Information"
    cap = next(item for item in outlook.items if item.source == "CAP")
    assert cap.notice_type is None


async def test_notice_type_is_read_without_surrounding_spaces(monkeypatch):
    _sources(monkeypatch, [], [_bulletin("marine", notice=" All clear ")])
    outlook = await _outlook()
    assert [item.notice_type for item in outlook.items] == ["All clear"]


async def test_notice_type_is_null_when_missing_or_not_a_form_value(monkeypatch):
    # Saved older revisions may carry notice values the form no longer offers
    # (for example Watch or Warning); they are never read as an All clear.
    _sources(
        monkeypatch,
        [],
        [
            _bulletin("marine", notice=None),
            _bulletin("heat", notice="Watch"),
            _bulletin("wind", notice="all clear"),
        ],
    )
    outlook = await _outlook()
    assert [item.notice_type for item in outlook.items] == [None, None, None]


@pytest.mark.no_db_reset
async def test_notice_type_is_serialised_on_the_public_endpoint(
    async_client, monkeypatch
):
    async def fake(_cap, _weather, *, now, days):
        item = advisories.SectorOutlookItem(
            source="Bulletin",
            title="Marine",
            product="Bulletin",
            colour="green",
            impacts="",
            response="",
            reference="GMS Marine bulletin r1",
            sectors=[],
            affects_everyone=True,
            notice_type="All clear",
        )
        return advisories.SectorOutlook(
            as_of=now,
            window_start=now,
            window_end=now + timedelta(days=days),
            complete=True,
            items=[item],
        )

    monkeypatch.setattr(advisories, "sector_outlook", fake)
    response = await async_client.get("/api/v1/wxproducts/public/sector-outlook?days=3")
    assert response.status_code == 200
    assert response.json()["items"][0]["notice_type"] == "All clear"


async def test_the_outlook_gives_a_long_event_name_in_full(monkeypatch):
    """Only the snapshot, which has a fixed room, shortens names."""
    event = "Heavy rain and strong wind " * 5
    _sources(monkeypatch, [replace(_alert("LONG"), event=event)], [])
    [item] = (await _outlook()).items
    assert item.title == event
