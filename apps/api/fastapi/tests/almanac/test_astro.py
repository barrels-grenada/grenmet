"""Pure almanac calculations against UTC instants and exact Grenada dates."""

import itertools
import json
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest

from src.almanac import astro
from src.almanac.locations import LOCATIONS
from src.models_guidance.config import DEFAULT_POINTS

GRENADA = ZoneInfo("America/Grenada")

MBIA = LOCATIONS["mbia"]


def _local(value: datetime) -> datetime:
    return value.astimezone(GRENADA)


@pytest.mark.parametrize(
    ("quarter", "phase_key", "instant_utc"),
    [
        (0, "new", datetime(2000, 1, 6, 18, 14, tzinfo=UTC)),
        (2, "full", datetime(2000, 1, 21, 4, 40, tzinfo=UTC)),
        (1200, "new", datetime(2024, 4, 8, 18, 21, tzinfo=UTC)),
        (1206, "full", datetime(2024, 5, 23, 13, 53, tzinfo=UTC)),
        (1286, "full", datetime(2026, 1, 3, 10, 3, tzinfo=UTC)),
        (1287, "last_quarter", datetime(2026, 1, 10, 15, 48, tzinfo=UTC)),
        (1289, "first_quarter", datetime(2026, 1, 26, 4, 47, tzinfo=UTC)),
        # 00:18 on 28 August and 23:27 on 10 September in Grenada.
        (1318, "full", datetime(2026, 8, 28, 4, 18, tzinfo=UTC)),
        (1320, "new", datetime(2026, 9, 11, 3, 27, tzinfo=UTC)),
        (1334, "full", datetime(2026, 12, 24, 1, 28, tzinfo=UTC)),
    ],
)
def test_principal_phase_dates_match_published_instants(
    quarter: int, phase_key: str, instant_utc: datetime
) -> None:
    instant = astro.principal_phase_utc(quarter)
    assert instant.tzinfo is UTC
    assert abs(instant - instant_utc) <= timedelta(minutes=2)
    expected = _local(instant_utc).date()
    found = astro.principal_phase_dates(expected.year, expected.year)
    assert (phase_key, expected) in found


def test_principal_phases_are_complete_and_in_order_across_new_year() -> None:
    found = astro.principal_phase_dates(2026, 2027)
    first = astro.principal_phase_dates(2026, 2026)
    second = astro.principal_phase_dates(2027, 2027)
    assert found == first + second
    assert first[-1] == ("last_quarter", date(2026, 12, 30))
    assert second[0] == ("new", date(2027, 1, 7))
    assert len(found) == 99
    cycle = ("full", "last_quarter", "new", "first_quarter")
    assert [key for key, _ in found] == [cycle[i % 4] for i in range(99)]
    days = [day for _, day in found]
    gaps = [(b - a).days for a, b in itertools.pairwise(days)]
    assert all(5 <= gap <= 9 for gap in gaps), gaps


def test_daily_names_follow_the_principal_dates() -> None:
    names = {
        "new": ("New Moon", "Waxing Crescent"),
        "first_quarter": ("First Quarter", "Waxing Gibbous"),
        "full": ("Full Moon", "Waning Gibbous"),
        "last_quarter": ("Last Quarter", "Waning Crescent"),
    }
    events = {day: key for key, day in astro.principal_phase_dates(2026, 2027)}
    between = "Waxing Gibbous"  # Before the full moon on 3 January.
    for day in astro.year_days(2026) + astro.year_days(2027):
        if day in events:
            expected, between = names[events[day]]
        else:
            expected = between
        assert astro.phase_name(day) == expected, day
        computed = astro.compute_day(MBIA.latitude, MBIA.longitude, day)
        assert computed.moon_phase == expected, day


def test_compute_day_sun_times_are_ordered_and_plausible_for_grenada() -> None:
    day = astro.compute_day(MBIA.latitude, MBIA.longitude, date(2026, 11, 9))
    assert day.civil_dawn_utc < day.sunrise_utc < day.sunset_utc < day.civil_dusk_utc
    sunrise = _local(day.sunrise_utc)
    sunset = _local(day.sunset_utc)
    assert sunrise.date() == date(2026, 11, 9)
    assert sunset.date() == date(2026, 11, 9)
    assert 5 <= sunrise.hour <= 6
    assert 17 <= sunset.hour <= 18
    assert day.sunrise_utc.tzinfo is UTC


def test_compute_day_moon_events_are_optional_and_utc() -> None:
    day = astro.compute_day(MBIA.latitude, MBIA.longitude, date(2026, 11, 9))
    for event in (day.moonrise_utc, day.moonset_utc):
        if event is not None:
            assert event.tzinfo is UTC
            # The event falls on the Grenada calendar day it is stored against.
            assert _local(event).date() == date(2026, 11, 9)
    assert day.moon_phase in astro.PHASE_NAMES


def test_moonrise_is_about_a_lunar_day_after_the_previous_one() -> None:
    """Sanity check: a moonrise recurs about 24 h 50 min later (not a published value)."""
    first = astro.compute_day(MBIA.latitude, MBIA.longitude, date(2026, 11, 9))
    second = astro.compute_day(MBIA.latitude, MBIA.longitude, date(2026, 11, 10))
    if first.moonrise_utc and second.moonrise_utc:
        gap = second.moonrise_utc - first.moonrise_utc
        assert timedelta(hours=24, minutes=30) <= gap <= timedelta(hours=25, minutes=30)


def test_year_covers_every_local_date_once() -> None:
    days = astro.year_days(2027)
    assert len(days) == 365
    assert days[0] == date(2027, 1, 1)
    assert days[-1] == date(2027, 12, 31)


def test_a_whole_year_computes_and_missing_moon_events_are_none() -> None:
    days = [
        astro.compute_day(MBIA.latitude, MBIA.longitude, day)
        for day in astro.year_days(2027)
    ]
    assert len(days) == 365
    for name in ("moonrise_utc", "moonset_utc"):
        events = [getattr(day, name) for day in days]
        missing = sum(1 for event in events if event is None)
        # About one day in a lunar month has no event here (13 a year in 2027).
        assert 5 <= missing <= 25, name
        present = [event for event in events if event is not None]
        gaps = [later - earlier for earlier, later in itertools.pairwise(present)]
        # One event a lunar day apart (~24 h 50 min), or two when a day is skipped.
        for gap in gaps:
            assert timedelta(hours=22) <= gap <= timedelta(hours=28) or (
                timedelta(hours=46) <= gap <= timedelta(hours=54)
            ), (name, gap)


def test_locations_are_the_documented_grenada_points() -> None:
    assert set(LOCATIONS) == {"mbia", "lauriston"}
    assert LOCATIONS["mbia"].latitude == pytest.approx(12.0042, abs=1e-4)
    assert LOCATIONS["lauriston"].longitude == pytest.approx(-61.472, abs=1e-3)


def test_the_key_lauriston_shows_the_new_name_of_the_airport() -> None:
    guidance = {point.key: point.name for point in DEFAULT_POINTS}
    name = "Herbert A. Blaize Airport (Carriacou)"
    assert LOCATIONS["lauriston"].name == name
    assert guidance["lauriston"] == name


#: Reference values from an independent ephemeris (Skyfield with JPL DE421, upper
#: limb, horizon -0.8333 degrees) at 12.00,-61.79, tz -4, committed as a fixture.
#: The USNO API was unreachable from our hosts. Regenerate with
#: ``scripts/almanac/make_reference_fixture.py``. Never fetch from the network in tests.
REFERENCE_FIXTURE = Path(__file__).parent / "fixtures" / "reference_grenada_de421.json"


def test_sun_and_moon_match_reference_ephemeris_within_tolerance() -> None:
    reference = json.loads(REFERENCE_FIXTURE.read_text(encoding="utf-8"))
    for case in reference["days"]:
        day = date.fromisoformat(case["date"])
        computed = astro.compute_day(12.00, -61.79, day)
        for field in ("sunrise", "sunset"):
            expected = datetime.fromisoformat(case[field]).astimezone(UTC)
            actual = getattr(computed, f"{field}_utc")
            assert abs((actual - expected).total_seconds()) <= 120, (day, field)
        expected_phase_date = date.fromisoformat(case["phase_date"])
        phases = astro.principal_phase_dates(day.year, day.year)
        assert (case["phase"], expected_phase_date) in phases, day
