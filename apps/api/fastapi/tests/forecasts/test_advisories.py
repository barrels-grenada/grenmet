import json
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import cast
from uuid import uuid4

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src import advisory_snapshot, advisory_sources
from src.advisory_sources import ActiveWarning, ActiveWarnings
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
        return ActiveWarnings([warning])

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
            SimpleNamespace(id=uuid4(), kind="morning", revision=1, values={}),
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
        return ActiveWarnings([])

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
            more_parts=True,
        )

    asked = []

    async def active(*args):
        asked.append(args[1:])
        return ActiveWarnings(
            [warning(n) for n in range(advisory_snapshot.ITEM_LIMIT + 2)]
        )

    async def published(*_, **__):
        return []

    monkeypatch.setattr(advisory_sources, "active_warnings", active)
    monkeypatch.setattr(advisories.published_products, "list_current", published)
    session = cast("AsyncSession", SimpleNamespace(in_transaction=lambda: False))
    issue = datetime(2026, 9, 24, 11, tzinfo=UTC)
    stored = await advisories.snapshot(session, session, issue)
    data = json.loads(stored)
    # The time of the choice is the time of the capture.
    captured = datetime.fromisoformat(data["capturedAt"])
    assert asked == [(captured, None, issue)]
    assert data["complete"] is True
    assert (len(data["items"]), data["omitted"]) == (advisory_snapshot.ITEM_LIMIT, 2)
    assert data["items"][0]["otherParts"] == "yes"
    public = json.loads(advisory_snapshot.public(stored))
    assert "omitted" not in public
    assert public["complete"] is False
    assert "otherParts" not in public["items"][0]


async def test_one_moment_decides_for_both_reads(monkeypatch):
    """However long the first read takes, the second and the stamp use its time."""
    clock = iter(datetime(2026, 9, 24, 11, minute, tzinfo=UTC) for minute in range(60))

    class Moving(datetime):
        @classmethod
        def now(cls, tz=None):
            return next(clock).astimezone(tz)

    asked = []

    async def active(_session, now, *_):
        asked.append(now)
        return ActiveWarnings([], complete=False)

    async def published(_session, *, now):
        asked.append(now)
        return []

    monkeypatch.setattr(advisories, "datetime", Moving)
    monkeypatch.setattr(advisory_sources, "active_warnings", active)
    monkeypatch.setattr(advisories.published_products, "list_current", published)
    session = cast("AsyncSession", SimpleNamespace(in_transaction=lambda: False))
    data = json.loads(await advisories.snapshot(session, session))
    assert len(asked) == 2
    assert {time.isoformat() for time in asked} == {data["capturedAt"]}
    # A list that was cut is not complete.
    assert data["complete"] is False


NOW = datetime(2026, 12, 24, 19, tzinfo=UTC)


class Fixed(datetime):
    @classmethod
    def now(cls, tz=None):
        return NOW.astimezone(tz)


@pytest.mark.parametrize(
    ("valid_from", "kept"),
    [
        ("2026-12-24T18:00", False),
        ("2026-12-24T14:00", True),
        ("", True),
        ("0001-01-01T00:00", False),
        ("soon", False),
    ],
)
async def test_an_all_clear_never_looks_valid_before_its_start(
    monkeypatch, valid_from, kept
):
    """Captured at 15:00 for the 18:00 issue, which can be public at once."""
    values = {"level": "Green", "notice": "All clear", "validFrom": valid_from}
    cleared = SimpleNamespace(id=uuid4(), kind="marine", revision=1, values=values)

    async def active(*_):
        return ActiveWarnings([])

    async def published(_session, *, now):
        return [cleared] if now > NOW or kept else []

    monkeypatch.setattr(advisories, "datetime", Fixed)
    monkeypatch.setattr(advisory_sources, "active_warnings", active)
    monkeypatch.setattr(advisories.published_products, "list_current", published)
    session = cast("AsyncSession", SimpleNamespace(in_transaction=lambda: False))
    issue = datetime(2026, 12, 24, 22, tzinfo=UTC)
    data = json.loads(await advisories.snapshot(session, session, issue))
    assert [item["title"] for item in data["items"]] == (["Marine"] if kept else [])
    assert data["complete"] is True


@pytest.mark.parametrize("value", ["0001-01-01T00:00", "9999-12-31T23:00:00+00:00"])
def test_a_time_at_the_end_of_the_calendar_is_unreadable(value):
    assert advisories._moment(value) is None
