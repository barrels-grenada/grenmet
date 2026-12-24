import json
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import cast
from uuid import uuid4

from sqlalchemy.ext.asyncio import AsyncSession

from src import advisory_snapshot, advisory_sources
from src.advisory_sources import ActiveWarning
from src.forecasts import advisories


async def test_snapshot_maps_cap_and_bulletins(monkeypatch):
    warning = ActiveWarning(
        identifier="gms-1",
        sent=datetime(2026, 9, 24, 9, tzinfo=UTC),
        areas=("St. George", "Carriacou"),
        event="Heavy rain",
        certainty="Likely",
        severity="Moderate",
        description="Flash flooding possible.",
        instruction="Avoid flooded roads.",
        onset=None,
        effective=None,
        expires=None,
        parameters={"awareness_level": "3; orange; Severe", "GMS:product": "Watch"},
    )

    async def active(*_):
        return [warning]

    async def published(*_, **__):
        return [
            SimpleNamespace(
                id=uuid4(),
                kind="marine",
                revision=2,
                values={
                    "level": "Yellow",
                    "area": "Grenada",
                    "issuedAt": "2026-09-24T05:00",
                    "likelihood": "Medium",
                    "impact": "Minor",
                    "impacts": "Choppy seas.",
                    "response": "Use caution.",
                },
            ),
            SimpleNamespace(kind="morning", revision=1, values={}),
        ]

    monkeypatch.setattr(advisory_sources, "active_warnings", active)
    monkeypatch.setattr(advisories.published_products, "list_current", published)
    session = SimpleNamespace(in_transaction=lambda: False)
    data = json.loads(await advisories.snapshot(session, session))  # type: ignore[arg-type]
    assert data["complete"] is True
    assert [item["colour"] for item in data["items"]] == ["orange", "yellow"]
    cap, bulletin = data["items"]
    assert cap | {"validFrom": ""} == cap | {
        "title": "Heavy rain",
        "product": "Watch",
        "likelihood": "Medium",
        "impact": "Significant",
        "reference": "CAP gms-1",
        "validFrom": "",
    }
    assert bulletin["reference"] == "GMS Marine bulletin r2"
    assert (cap["areas"], cap["issuedAt"]) == (
        "St. George, Carriacou",
        "2026-09-24T09:00:00+00:00",
    )
    assert (bulletin["areas"], bulletin["issuedAt"]) == ("Grenada", "2026-09-24T05:00")


async def test_snapshot_keeps_all_clear_out_of_the_advisory_limit(monkeypatch):
    def bulletin(kind, notice):
        return SimpleNamespace(
            id=uuid4(),
            kind=kind,
            revision=1,
            values={"level": "Green", "notice": notice, "likelihood": "Low"},
        )

    kinds = list(advisories.BULLETIN_TITLES)
    in_force = [
        bulletin(kind, "Advisory") for kind in kinds[: advisory_snapshot.ITEM_LIMIT]
    ]
    cleared = bulletin(kinds[advisory_snapshot.ITEM_LIMIT], " All clear ")

    async def active(*_):
        return []

    async def published(*_, **__):
        return [cleared, *in_force]

    monkeypatch.setattr(advisory_sources, "active_warnings", active)
    monkeypatch.setattr(advisories.published_products, "list_current", published)
    session = cast("AsyncSession", SimpleNamespace(in_transaction=lambda: False))
    data = json.loads(await advisories.snapshot(session, session))
    items = data["items"]
    assert len(items) == advisory_snapshot.ITEM_LIMIT + 1
    assert [item["noticeType"] for item in items[: advisory_snapshot.ITEM_LIMIT]] == [
        "Advisory"
    ] * advisory_snapshot.ITEM_LIMIT
    assert items[-1]["noticeType"] == "All clear"
    assert advisory_snapshot.is_all_clear(items[-1])


async def test_snapshot_marks_missing_sources_incomplete():
    data = json.loads(await advisories.snapshot(None, None))
    assert data == data | {"complete": False, "items": []}


async def test_snapshot_counts_what_it_leaves_out(monkeypatch):
    def warning(number):
        return ActiveWarning(
            identifier=f"gms-{number}",
            sent=datetime(2026, 9, 24, 9, tzinfo=UTC),
            event="Heavy rain",
            certainty="Likely",
            severity="Moderate",
            description=None,
            instruction=None,
            onset=None,
            effective=None,
            expires=None,
            other_parts="later",
        )

    asked = []

    async def active(*args):
        asked.append(args[2])
        return [warning(n) for n in range(advisory_snapshot.ITEM_LIMIT + 2)]

    async def published(*_, **__):
        return []

    monkeypatch.setattr(advisory_sources, "active_warnings", active)
    monkeypatch.setattr(advisories.published_products, "list_current", published)
    session = cast("AsyncSession", SimpleNamespace(in_transaction=lambda: False))
    issue = datetime(2026, 9, 24, 11, tzinfo=UTC)
    stored = await advisories.snapshot(session, session, issue)
    data = json.loads(stored)
    assert asked == [issue]
    assert (len(data["items"]), data["omitted"]) == (advisory_snapshot.ITEM_LIMIT, 2)
    assert data["items"][0]["otherParts"] == "later"
    public = json.loads(advisory_snapshot.public(stored))
    assert "omitted" not in public
    assert "otherParts" not in public["items"][0]
