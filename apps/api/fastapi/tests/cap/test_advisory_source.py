from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import cast

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src import advisory_sources
from src.cap import advisory_source, public_queries

SENT = datetime(2026, 10, 28, 15, 0, tzinfo=UTC)
SESSION = cast("AsyncSession", SimpleNamespace())


async def active(until=None):
    found = await advisory_source.active_warnings(SESSION, datetime.now(UTC), until)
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


async def test_puts_the_english_info_first_and_keeps_the_first_parameter(monkeypatch):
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
    [warning, other] = await active()
    assert (warning.event, other.event) == ("Heavy rain", "Pluie")
    assert warning.identifier == "gms-1"
    assert warning.parameters == {"a": "1", "b": "3"}
    assert warning.areas == ("St. George",)


async def test_gives_every_block_of_a_warning_the_most_severe_first(monkeypatch):
    blocks = [
        _info("en", "Yellow part", severity="Moderate"),
        _info("en", "Red part", sequence=1, severity="Extreme"),
    ]

    async def latest(**_):
        return SimpleNamespace(
            data=[SimpleNamespace(identifier="gms-1", sent=SENT, info=blocks)]
        )

    monkeypatch.setattr(public_queries, "public_latest_active", latest)
    assert [(w.event, w.severity) for w in await active()] == [
        ("Red part", "Extreme"),
        ("Yellow part", "Moderate"),
    ]
    # The sector outlook has one entry for each warning.
    [warning] = await active(SENT)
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
    assert [w.event for w in await active()] == ["Red next week", "Yellow today"]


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


#: Captured at 15:00 in Grenada, for the 18:00 issue.
NOW = datetime(2026, 12, 24, 19, 0, tzinfo=UTC)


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
    ("parts", "expected"),
    [
        ([("Red", -1, 2), ("Yellow", -1, 20)], ["Red", "Yellow"]),
        ([("Red", -1, 2), ("Yellow", 2, 20)], ["Red", "Yellow"]),
        ([("Yellow", -1, 20), ("Red", 9, 20)], ["Red", "Yellow"]),
        ([("Red", 1, 2)], ["Red"]),
        ([("Red", -1, 2)], ["Red"]),
        ([("Red", -1, 2), ("Yellow", 9, 20)], ["Red", "Yellow"]),
        (
            [("Yellow", -1, 2), ("Orange", 2, 20), ("Red", 9, 20)],
            ["Red", "Orange", "Yellow"],
        ),
        (
            [("Yellow", -1, 2), ("Orange", 2, 20), ("Red", 9, 20), ("Yellow 2", 9, 20)],
            ["Red", "Orange", "Yellow", "Yellow 2"],
        ),
        ([("Red", -3, 0), ("Yellow", -1, 20)], ["Yellow"]),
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
async def test_no_part_of_a_warning_hides_another_moment(monkeypatch, parts, expected):
    blocks = [_part(name, n, *times) for n, (name, *times) in enumerate(parts)]

    async def latest(**asked):
        assert asked["now"] == NOW.replace(tzinfo=None)
        return SimpleNamespace(
            data=[SimpleNamespace(identifier="gms-1", sent=SENT, info=blocks)]
        )

    monkeypatch.setattr(public_queries, "public_latest_active", latest)
    found = await advisory_source.active_warnings(SESSION, NOW)
    assert [warning.event for warning in found.warnings] == expected
    # The sector outlook keeps one entry for each warning.
    one = await advisory_source.active_warnings(SESSION, NOW, NOW + timedelta(days=7))
    assert [warning.event for warning in one.warnings] == expected[:1]


def _block(event="Flood", language="en", severity="Extreme", **changes):
    """A part from now until 20 hours on, for St. George, unless ``changes`` say so."""
    times = {"onset": NOW, "expires": _hour(20)}
    areas = changes.pop("areas", None)
    effective = changes.pop("effective", None)
    level = changes.pop("level", None)
    texts = {
        key: changes.pop(key)
        for key in ("description", "instruction")
        if key in changes
    }
    parameters = [("awareness_level", level)] if level else []
    info = _info(language, event, parameters, severity=severity, **times | changes)
    info.effective = effective
    for key, text in texts.items():
        setattr(info, key, text)
    if areas:
        info.areas = [SimpleNamespace(area_desc=area) for area in areas]
    return info


@pytest.mark.parametrize(
    ("blocks", "expected"),
    [
        ([_block(), _block(areas=["Carriacou"])], 2),
        ([_block(), _block(expires=NOW + timedelta(hours=9))], 2),
        ([_block(), _block(onset=NOW + timedelta(hours=9))], 2),
        ([_block(), _block(severity="Severe")], 2),
        (
            [_block(level="3; orange; Severe"), _block(level="4; red; Extreme")],
            2,
        ),
        ([_block(), _block("Wind")], 2),
        ([_block(), _block("Hurricane wind", "en-US")], 2),
        ([_block(), _block(description="The river is over its banks.")], 2),
        ([_block(), _block(instruction="Move to high ground.")], 2),
        ([_block(), _block()], 1),
        ([_block(), _block(language="en-US")], 1),
        ([_block("Inondation", "fr"), _block()], 2),
        ([_block(), _block("Inondation", "fr"), _block("Vent", "fr")], 3),
        ([_block("Vent", "fr"), _block("Inondation", "fr"), _block()], 3),
        ([_block(), _block(language="fr")], 2),
        (
            [
                _block(areas=["St. George", "Carriacou"]),
                _block(areas=["carriacou ", "St. George"]),
            ],
            1,
        ),
        (
            [
                _block("Inondation", "fr", onset=NOW + timedelta(hours=9)),
                _block(),
            ],
            2,
        ),
    ],
    ids=[
        "red for another area",
        "another end",
        "another start",
        "another severity",
        "another level",
        "another danger",
        "another danger in another kind of English",
        "the same danger with another text",
        "the same danger with other advice",
        "the same part twice",
        "the same part in another kind of English",
        "a part in another language",
        "another danger in another language, last",
        "another danger in another language, first",
        "the same words in another language",
        "the same areas in another order",
        "another language and another start",
    ],
)
async def test_parts_are_one_entry_only_when_everything_they_say_is_the_same(
    monkeypatch, blocks, expected
):
    async def latest(**_):
        return SimpleNamespace(
            data=[SimpleNamespace(identifier="gms-1", sent=SENT, info=blocks)]
        )

    monkeypatch.setattr(public_queries, "public_latest_active", latest)
    found = await advisory_source.active_warnings(SESSION, NOW)
    assert len(found.warnings) == expected
    assert {w.event for w in found.warnings} == {b.event for b in blocks}
    # English is what the sheets print.
    assert found.warnings[0].event == "Flood"


@pytest.mark.parametrize(
    ("certainty", "product", "expected"),
    [
        ("Likely", "Watch", [("Likely", "Watch")]),
        ("Observed", "Watch", [("Likely", "Watch"), ("Observed", "Watch")]),
        ("Likely", "Warning", [("Likely", "Watch"), ("Likely", "Warning")]),
    ],
    ids=["the same", "another certainty", "another product"],
)
async def test_parts_with_another_certainty_or_product_are_two_entries(
    monkeypatch, certainty, product, expected
):
    first, second = _block(), _block()
    first.parameters = [SimpleNamespace(value_name="GMS:product", value="Watch")]
    second.parameters = [SimpleNamespace(value_name="GMS:product", value=product)]
    second.certainty = certainty

    async def latest(**_):
        return SimpleNamespace(
            data=[SimpleNamespace(identifier="gms-1", sent=SENT, info=[first, second])]
        )

    monkeypatch.setattr(public_queries, "public_latest_active", latest)
    found = await advisory_source.active_warnings(SESSION, NOW)
    told = [(w.certainty, w.parameters["GMS:product"]) for w in found.warnings]
    assert told == expected


async def test_a_part_in_effect_whose_weather_starts_later_is_an_entry(monkeypatch):
    blocks = [
        _block(expires=NOW + timedelta(hours=1)),
        _block(
            severity="Moderate",
            effective=NOW - timedelta(hours=1),
            onset=NOW + timedelta(hours=9),
        ),
        _block(severity="Severe", onset=NOW + timedelta(hours=2)),
    ]

    async def latest(**_):
        return SimpleNamespace(
            data=[SimpleNamespace(identifier="gms-1", sent=SENT, info=blocks)]
        )

    monkeypatch.setattr(public_queries, "public_latest_active", latest)
    found = await advisory_source.active_warnings(SESSION, NOW)
    assert [w.severity for w in found.warnings] == ["Extreme", "Severe", "Moderate"]
    # The sheets say "Starts later" from its own start.
    assert found.warnings[-1].onset == NOW + timedelta(hours=9)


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
