import json
import time
from datetime import UTC, datetime, timedelta, timezone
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


@pytest.fixture
def host_in_grenada(monkeypatch):
    with monkeypatch.context() as patch:
        patch.setenv("TZ", "America/Grenada")
        time.tzset()
        yield
    time.tzset()


@pytest.mark.usefixtures("host_in_grenada")
async def test_warning_times_without_a_zone_are_utc_on_any_host(monkeypatch):
    warning = ActiveWarning(
        identifier="gms-1",
        sent=datetime(2026, 9, 24, 9, tzinfo=UTC).replace(tzinfo=None),
        areas=("Carriacou",),
        event="Heavy rain",
        certainty="Likely",
        severity="Moderate",
        description="d",
        instruction="i",
        onset=datetime(2026, 9, 24, 10, tzinfo=UTC).replace(tzinfo=None),
        effective=None,
        expires=datetime(2026, 9, 24, 18, tzinfo=timezone(timedelta(hours=-4))),
        parameters={},
    )

    async def active(*_):
        return ActiveWarnings([warning])

    async def published(*_, **__):
        return []

    monkeypatch.setattr(advisory_sources, "active_warnings", active)
    monkeypatch.setattr(advisories.published_products, "list_current", published)
    session = cast("AsyncSession", SimpleNamespace(in_transaction=lambda: False))
    [item] = json.loads(await advisories.snapshot(session, session))["items"]
    assert (item["issuedAt"], item["validFrom"], item["validTo"]) == (
        "2026-09-24T09:00:00+00:00",
        "2026-09-24T10:00:00+00:00",
        "2026-09-24T22:00:00+00:00",
    )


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
    assert asked == [(captured, None)]
    assert data["complete"] is True
    assert (len(data["items"]), data["omitted"]) == (advisory_snapshot.ITEM_LIMIT, 2)
    public = json.loads(advisory_snapshot.public(stored))
    assert "omitted" not in public
    assert public["complete"] is False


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

    async def published(_session, *, now, **_):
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

    async def published(_session, *, also_at, **_):
        return [cleared] if issue in also_at or kept else []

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


def _warning(identifier, level, hours=0, words=""):
    """An entry of a warning; ``level`` is a word of `awareness_level`."""
    return ActiveWarning(
        identifier=identifier,
        sent=NOW,
        event=f"{level} {identifier}",
        certainty="Likely",
        severity="Severe",
        description=words,
        instruction=words,
        onset=NOW + timedelta(hours=hours),
        effective=None,
        expires=None,
        parameters={"awareness_level": f"3; {level}; Severe"},
    )


async def _taken(monkeypatch, warnings, *, published=()):
    async def active(*_):
        return ActiveWarnings(warnings)

    async def bulletins(*_, **__):
        return list(published)

    monkeypatch.setattr(advisories, "datetime", Fixed)
    monkeypatch.setattr(advisory_sources, "active_warnings", active)
    monkeypatch.setattr(advisories.published_products, "list_current", bulletins)
    session = cast("AsyncSession", SimpleNamespace(in_transaction=lambda: False))
    stored = await advisories.snapshot(session, session)
    data = json.loads(stored)
    assert len(data["items"]) + data.get("omitted", 0) == len(warnings) + len(published)
    # What does not fit is counted, and then the public list is not complete.
    public = json.loads(advisory_snapshot.public(stored))
    assert public["complete"] is ("omitted" not in data)
    return [(item["colour"], item["identifier"]) for item in data["items"]]


async def test_the_strongest_is_first_and_then_the_earliest(monkeypatch):
    warnings = [
        _warning("a", "yellow"),
        _warning("b", "red", 9),
        _warning("c", "amber", 3),
        _warning("d", "red", 2),
        _warning("e", "orange", 1),
    ]
    assert await _taken(monkeypatch, warnings) == [
        ("red", "d"),
        ("red", "b"),
        ("orange", "e"),
        ("orange", "c"),
        ("yellow", "a"),
    ]


async def test_a_red_entry_at_the_end_of_ten_is_first(monkeypatch):
    warnings = [_warning(f"y{n}", "yellow", n) for n in range(9)]
    taken = await _taken(monkeypatch, [*warnings, _warning("r", "red", 30)])
    assert taken == [("red", "r")] + [("yellow", f"y{n}") for n in range(7)]


async def test_a_warning_of_many_parts_drives_no_other_out(monkeypatch):
    parts = [_warning("many", "orange", n) for n in range(9)]
    others = [_warning(name, "yellow", 5) for name in ("b", "c")]
    taken = await _taken(monkeypatch, [*parts, *others])
    assert taken == [("orange", "many")] * 6 + [("yellow", "b"), ("yellow", "c")]


async def test_a_second_red_part_stays_before_the_only_part_of_a_weaker_warning(
    monkeypatch,
):
    warnings = [
        *(_warning(f"y{n}", "yellow", n) for n in range(8)),
        _warning("r", "red", 1),
        _warning("r", "red", 20),
        _warning("r", "yellow", 0),
    ]
    taken = await _taken(monkeypatch, warnings)
    assert taken == [("red", "r"), ("red", "r")] + [
        ("yellow", f"y{n}") for n in range(6)
    ]


async def test_what_is_too_long_drops_the_weakest_and_never_a_red_entry(monkeypatch):
    # Every character is stored as six, so eight entries do not fit.
    odd = "\x01" * 400
    warnings = [
        *(_warning(f"y{n}" + "\x01" * 250, "yellow", n) for n in range(3)),
        *(_warning("r" + "\x01" * 250, "red", 20 + n, odd) for n in range(5)),
    ]
    taken = await _taken(monkeypatch, warnings)
    assert 0 < len(taken) < len(warnings)
    reds = [colour for colour, _ in taken].count("red")
    assert reds == min(len(taken), 5)


async def test_the_bulletins_are_read_once_for_both_times(monkeypatch):
    """Between two reads a bulletin can be replaced, and neither would show one."""
    reads = []

    async def active(*_):
        return ActiveWarnings([])

    async def published(_session, *, now, also_at, at_the_read):
        reads.append((now, also_at, at_the_read))
        return []

    monkeypatch.setattr(advisories, "datetime", Fixed)
    monkeypatch.setattr(advisory_sources, "active_warnings", active)
    monkeypatch.setattr(advisories.published_products, "list_current", published)
    session = cast("AsyncSession", SimpleNamespace(in_transaction=lambda: False))
    issue = datetime(2026, 12, 24, 22, tzinfo=UTC)
    await advisories.snapshot(session, session, issue)
    [(now, also_at, at_the_read)] = reads
    assert now == NOW
    assert also_at == [issue]
    assert at_the_read
