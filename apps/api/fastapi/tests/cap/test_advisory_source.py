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


@pytest.mark.parametrize(
    ("second_start", "expected"), [(None, "now"), (10, "later")], ids=["now", "later"]
)
async def test_a_part_that_outlasts_the_strongest_keeps_the_warning_listed(
    monkeypatch, second_start, expected
):
    """Saved before the issue hour: the strongest part is over by the issue."""
    now = datetime.now(UTC)
    issue = now + timedelta(hours=2)
    red = _info("en", "Red part", severity="Extreme", expires=now + timedelta(hours=1))
    yellow = _info(
        "en",
        "Yellow part",
        sequence=1,
        severity="Moderate",
        expires=now + timedelta(hours=20),
    )
    other = _info(
        "en",
        "Third part",
        sequence=2,
        severity="Minor",
        onset=now + timedelta(hours=second_start) if second_start else None,
        expires=now + timedelta(hours=20),
    )
    # CAP's effective is when the message counts; the onset is when the weather
    # begins, and may be later.
    other.effective = now - timedelta(hours=1) if second_start else other.onset

    async def latest(**_):
        return SimpleNamespace(
            data=[
                SimpleNamespace(
                    identifier="gms-1", sent=SENT, info=[red, yellow, other]
                )
            ]
        )

    monkeypatch.setattr(public_queries, "public_latest_active", latest)
    [warning] = await active(None, issue)
    assert warning.event == "Yellow part"
    assert warning.other_parts == expected
    [sooner] = await active()
    assert sooner.event == "Red part"


async def test_a_warning_of_one_part_has_no_other_parts(monkeypatch):
    async def latest(**_):
        return SimpleNamespace(
            data=[
                SimpleNamespace(identifier="gms-1", sent=SENT, info=[_info("en", "A")])
            ]
        )

    monkeypatch.setattr(public_queries, "public_latest_active", latest)
    [warning] = await active()
    assert warning.other_parts == ""


NOW = datetime(2026, 12, 24, 19, 0, tzinfo=UTC)
ISSUE = NOW + timedelta(hours=3)


@pytest.mark.parametrize(
    ("second", "expected"),
    [
        ({"expires": ISSUE + timedelta(hours=9)}, "Second part"),
        ({"onset": ISSUE + timedelta(hours=9)}, "First part"),
        (None, "First part"),
    ],
    ids=["runs at the issue", "starts after the issue", "only part"],
)
async def test_a_warning_over_by_the_issue_hour_is_still_given(
    monkeypatch, second, expected
):
    """The product can be public before its hour, while this part is in force."""
    parts = [
        _info("en", "First part", severity="Extreme", expires=NOW + timedelta(hours=2))
    ]
    if second:
        parts.append(_info("en", "Second part", sequence=1, **second))

    async def latest(**asked):
        assert asked["now"] == NOW.replace(tzinfo=None)
        return SimpleNamespace(
            data=[SimpleNamespace(identifier="gms-1", sent=SENT, info=parts)]
        )

    monkeypatch.setattr(public_queries, "public_latest_active", latest)
    found = await advisory_source.active_warnings(SESSION, NOW, None, ISSUE)
    assert [warning.event for warning in found.warnings] == [expected]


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
