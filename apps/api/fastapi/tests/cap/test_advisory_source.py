from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import cast

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src import advisory_sources
from src.cap import advisory_source, public_queries

SENT = datetime(2026, 10, 28, 15, 0, tzinfo=UTC)
SESSION = cast("AsyncSession", SimpleNamespace())


async def active(until=None, at=None):
    found = await advisory_source.active_warnings(SESSION, datetime.now(UTC), until, at)
    assert found.complete
    return found.warnings


def _info(
    language,
    event,
    parameters=(),
    *,
    sequence=0,
    severity="Severe",
    onset=None,
    expires=None,
    response_types=(),
):
    return SimpleNamespace(
        id=event,
        sequence=sequence,
        language=language,
        event=event,
        certainty="Likely",
        severity=severity,
        description="d",
        instruction="i",
        onset=onset,
        effective=None,
        expires=expires,
        response_types=list(response_types),
        areas=[SimpleNamespace(area_desc="St. George")],
        parameters=[
            SimpleNamespace(value_name=name, value=value) for name, value in parameters
        ],
    )


async def test_prefers_the_english_info_and_keeps_the_first_parameter(monkeypatch):
    alert = SimpleNamespace(
        identifier="gms-1",
        sent=SENT,
        info=[
            _info("fr", "Pluie"),
            _info("en-GB", "Heavy rain", [("a", "1"), ("a", "2"), ("b", "3")]),
        ],
    )

    async def latest(**_):
        return SimpleNamespace(data=[alert, SimpleNamespace(info=[])])

    monkeypatch.setattr(public_queries, "public_latest_active", latest)
    [warning] = await active()
    assert warning.event == "Heavy rain"
    assert warning.identifier == "gms-1"
    assert warning.parameters == {"a": "1", "b": "3"}
    assert warning.areas == ("St. George",)


async def test_gives_the_most_severe_block_of_a_warning(monkeypatch):
    blocks = [
        _info("en", "Yellow part", severity="Moderate"),
        _info("en", "Red part", sequence=1, severity="Extreme"),
    ]

    async def latest(**_):
        return SimpleNamespace(
            data=[SimpleNamespace(identifier="gms-1", sent=SENT, info=blocks)]
        )

    monkeypatch.setattr(public_queries, "public_latest_active", latest)
    [warning] = await active()
    assert (warning.event, warning.severity) == ("Red part", "Extreme")


async def test_a_part_beyond_the_days_asked_for_hides_none_within_them(monkeypatch):
    blocks = [
        _info("en", "Yellow today", severity="Moderate"),
        _info(
            "en", "Red next week", severity="Extreme", onset=SENT + timedelta(days=7)
        ),
    ]

    async def latest(**_):
        return SimpleNamespace(
            data=[SimpleNamespace(identifier="gms-1", sent=SENT, info=blocks)]
        )

    monkeypatch.setattr(public_queries, "public_latest_active", latest)

    async def first(until):
        [warning] = await active(until)
        return warning.event

    assert await first(SENT + timedelta(days=1)) == "Yellow today"
    assert await first(SENT + timedelta(days=7)) == "Red next week"
    assert await first(None) == "Red next week"


@pytest.mark.parametrize(
    "past",
    [
        _info("en", "Red, over", severity="Extreme", expires=SENT),
        _info("en", "Safe again", severity="Extreme", response_types=["AllClear"]),
    ],
    ids=lambda info: info.event,
)
async def test_a_part_that_warns_no_more_never_stands_for_the_warning(
    monkeypatch, past
):
    """Yellow comes next week: no item for the days before it, never the other part."""
    later = _info("en", "Yellow", severity="Moderate", onset=SENT + timedelta(days=7))

    async def latest(**_):
        return SimpleNamespace(
            data=[SimpleNamespace(identifier="gms-1", sent=SENT, info=[past, later])]
        )

    monkeypatch.setattr(public_queries, "public_latest_active", latest)
    until = SENT + timedelta(days=1)
    assert await active(until) == []
    [warning] = await active()
    assert warning.event == "Yellow"


def test_register_installs_the_source(monkeypatch):
    monkeypatch.setattr(advisory_sources, "_source", None)
    advisory_source.register()
    assert advisory_sources._source is advisory_source.active_warnings
    advisory_source.register()


async def test_no_source_means_no_warnings(monkeypatch):
    monkeypatch.setattr(advisory_sources, "_source", None)
    found = await advisory_sources.active_warnings(SESSION, SENT)
    assert (found.warnings, found.complete) == ([], True)


def test_a_second_source_is_refused(monkeypatch):
    monkeypatch.setattr(advisory_sources, "_source", None)
    advisory_sources.register_source(advisory_source.active_warnings)

    async def other(*_):
        return []

    with pytest.raises(ValueError, match="already"):
        advisory_sources.register_source(other)


#: Captured at 15:00 in Grenada, issued at 18:00.
NOW = datetime(2026, 12, 24, 19, 0, tzinfo=UTC)
ISSUE = NOW + timedelta(hours=3)


def _hour(hours: float | None) -> datetime | None:
    return None if hours is None else NOW + timedelta(hours=hours)


def _part(name, sequence, begins, ends):
    severity = {"Red": "Extreme", "Orange": "Severe", "Yellow": "Moderate"}
    return _info(
        "en",
        name,
        sequence=sequence,
        severity=severity[name.split()[0]],
        onset=_hour(begins),
        expires=_hour(ends),
    )


@pytest.mark.parametrize(
    ("parts", "expected", "more"),
    [
        ([("Red", -1, 2), ("Yellow", -1, 20)], ["Red", "Yellow"], False),
        ([("Red", -1, 2), ("Yellow", 2, 20)], ["Red", "Yellow"], False),
        ([("Yellow", -1, 20), ("Red", 9, 20)], ["Red", "Yellow"], False),
        ([("Red", 1, 2)], ["Red"], False),
        ([("Red", -1, 2)], ["Red"], False),
        ([("Red", -1, 2), ("Yellow", 9, 20)], ["Red"], True),
        (
            [("Yellow", -1, 2), ("Orange", 2, 20), ("Red", 9, 20)],
            ["Red", "Yellow", "Orange"],
            False,
        ),
        (
            [("Yellow", -1, 2), ("Orange", 2, 20), ("Red", 9, 20), ("Yellow 2", 9, 20)],
            ["Red", "Yellow", "Orange"],
            True,
        ),
        ([("Red", -3, 0), ("Yellow", -1, 20)], ["Yellow"], False),
    ],
    ids=[
        "red now and over before the issue, yellow now",
        "red now and over before the issue, yellow starts before it",
        "yellow now, red after the issue",
        "only between capture and issue",
        "only until before the issue",
        "a weaker part after the issue",
        "a part for each moment",
        "more parts than three",
        "over at the capture",
    ],
)
async def test_no_part_of_a_warning_hides_another_moment(
    monkeypatch, parts, expected, more
):
    blocks = [_part(name, n, *times) for n, (name, *times) in enumerate(parts)]

    async def latest(**asked):
        assert asked["now"] == NOW.replace(tzinfo=None)
        return SimpleNamespace(
            data=[SimpleNamespace(identifier="gms-1", sent=SENT, info=blocks)]
        )

    monkeypatch.setattr(public_queries, "public_latest_active", latest)
    found = await advisory_source.active_warnings(SESSION, NOW, None, ISSUE)
    assert [warning.event for warning in found.warnings] == expected
    # Said once for the warning, not on every entry.
    assert [w.more_parts for w in found.warnings] == [more] + [False] * (
        len(expected) - 1
    )
    # The sector outlook keeps one entry for each warning.
    one = await advisory_source.active_warnings(
        SESSION, NOW, NOW + timedelta(days=7), None
    )
    assert [warning.event for warning in one.warnings] == expected[:1]


async def test_a_warning_of_one_part_has_no_more_parts(monkeypatch):
    async def latest(**_):
        return SimpleNamespace(
            data=[
                SimpleNamespace(identifier="gms-1", sent=SENT, info=[_info("en", "A")])
            ]
        )

    monkeypatch.setattr(public_queries, "public_latest_active", latest)
    [warning] = await active()
    assert warning.more_parts is False


@pytest.mark.parametrize(("count", "complete"), [(100, True), (101, False)])
async def test_a_list_that_was_cut_is_not_complete(monkeypatch, count, complete):
    alerts = [
        SimpleNamespace(
            identifier=f"gms-{number}",
            sent=SENT,
            info=[_info("en", "Safe", response_types=["AllClear"])],
        )
        for number in range(count)
    ]

    async def latest(*, limit, **_):
        return SimpleNamespace(data=alerts[:limit])

    monkeypatch.setattr(public_queries, "public_latest_active", latest)
    found = await advisory_source.active_warnings(SESSION, NOW)
    assert (found.warnings, found.complete) == ([], complete)
