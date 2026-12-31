"""TAF verification: reading reports, the timeline, TEMPO and PROB, and the counts.

Pure: no database and no network. The TEMPO and PROB cases are the worked examples of
the Aviation Verify manual; the last tests run on real TGPY messages.
"""

import json
import random
from collections.abc import Iterable
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest

from src.forecast_verification import taf_service
from src.forecast_verification.taf import conditions, score, timeline
from src.forecast_verification.taf.accuracy import AccuracyElement
from src.forecast_verification.taf.conditions import TafPhenomenon, read_report
from src.forecast_verification.taf.groups import (
    CEILING_TIES,
    VISIBILITY_TIES,
    TafGroupElement,
    TempoTally,
    closer_category,
)
from src.forecast_verification.taf.timeline import Element
from src.verification_sources import IssuedTaf, ReportText

pytestmark = pytest.mark.no_db_reset

CORPUS = Path(__file__).parents[1] / "fixtures" / "aviation_corpus"
#: Validity of every made-up TAF here: 00Z on the 10th to 00Z on the 11th.
START = datetime(2026, 6, 10, tzinfo=UTC)
FAIR = "09010KT 9999 FEW018"
LOW = "09010KT 9999 BKN008"
HOUR = timeline.SLOTS_PER_HOUR
HOURS_3 = timedelta(hours=3)


def _taf(body: str) -> IssuedTaf:
    return IssuedTaf(START - timedelta(hours=2), f"TAF TGPY 092200Z 1000/1024 {body}")


def _reports(
    changes: Iterable[tuple[float, str]], *, hours: int = 25
) -> list[tuple[datetime, conditions.Conditions]]:
    """Hourly reports from 23Z the day before, each repeating the latest change, and
    one at each change. Of two changes at one time the later given wins."""
    steps = sorted(dict(changes).items())
    times = sorted({*range(-1, hours), *(at for at, _ in steps)})
    found = []
    for at in times:
        body = next(text for since, text in reversed(steps) if since <= at)
        moment = START + timedelta(hours=at)
        read = read_report(f"METAR TGPY {moment:%d%H%M}Z {body} 28/24 Q1013 NOSIG")
        assert read is not None
        found.append((moment, read))
    return found


def _run(taf: str | IssuedTaf, changes: Iterable[tuple[float, str]]) -> score.Result:
    issued = _taf(taf) if isinstance(taf, str) else taf
    return score.score(
        [issued],
        timeline.build(_reports([(-1, FAIR), *changes])),
        until=START + timedelta(days=2),
    )


# --- categories -------------------------------------------------------------


@pytest.mark.parametrize(
    ("feet", "category"),
    [
        (100, 1),
        (200, 2),
        (400, 2),
        (500, 3),
        (900, 3),
        (1000, 4),
        (1900, 4),
        (2000, 5),
        (3000, 5),
        (3100, 6),
        (6500, 6),
        (6600, 7),
        (12000, 7),
        (12100, 8),
        (None, 8),
    ],
)
def test_ceiling_categories(feet: int | None, category: int) -> None:
    assert conditions.ceiling_category(feet) == category


@pytest.mark.parametrize(
    ("metres", "category"),
    [
        (800, 1),
        (900, 2),
        (1600, 2),
        (1700, 3),
        (3200, 3),
        (3300, 4),
        (4800, 4),
        (4900, 5),
        (5000, 5),
        (8000, 5),
        (9000, 6),
        (9999, 6),
    ],
)
def test_visibility_categories(metres: int, category: int) -> None:
    assert conditions.visibility_category(metres) == category


def test_flight_category_is_the_worse_of_the_two() -> None:
    names = {
        (8, 6): "VFR",
        (5, 6): "MVFR",
        (8, 5): "MVFR",
        (3, 6): "IFR",
        (8, 3): "IFR",
        (2, 6): "LIFR",
        (6, 2): "LIFR",
    }
    for (ceiling, visibility), name in names.items():
        found = conditions.flight_category(ceiling, visibility)
        assert conditions.FLIGHT_LABELS[found - 1] == name


# --- reading a report -------------------------------------------------------


def test_a_report_is_read_up_to_the_trend_and_the_remarks() -> None:
    read = read_report(
        "SPECI TGPY 191811Z 12015G27KT 3000 +TSRA BR FEW010CB BKN016 OVC040 24/23 "
        "Q1012 TEMPO 0500 BKN001 RMK OVC002"
    )
    assert read == conditions.Conditions(
        wind=conditions.Wind(120, 15, 27),
        visibility=3,
        ceiling=4,
        weather=frozenset(TafPhenomenon),
    )


def test_what_a_report_leaves_out_is_unknown_not_fair() -> None:
    speci = read_report("SPECI TGPY 191811Z 3000 SHRA BKN016 30/25 Q1012")
    assert speci is not None
    assert speci.wind is None
    slashes = read_report("METAR TGPY 191800Z AUTO /////KT //// // ////// 30/25 Q1012")
    assert slashes == conditions.Conditions()
    high_unknown = read_report("METAR TGPY 191800Z 09010KT 9999 BKN/// 30/25 Q1012")
    assert high_unknown is not None
    assert high_unknown.ceiling is None
    cut_short = read_report("METAR TGPY 191800Z 09010KT 9999")
    assert cut_short is not None
    assert cut_short.visibility == 6
    assert cut_short.weather is None
    assert read_report("METAR TGPY 191800Z NIL=") is None
    assert read_report("METAR TGPY 191800Z XX?? 28/24 Q1013") is None
    assert read_report("  ") is None


def test_vicinity_and_recent_weather_are_not_weather_at_the_aerodrome() -> None:
    read = read_report("METAR TGPY 191800Z 09010KT 9999 VCSH VCTS FEW018 28/24 RETSRA")
    assert read is not None
    assert read.weather == frozenset()


@pytest.mark.parametrize("weather", ["MIRA", "VCRA", "FZSN", "RA BRRA"])
def test_weather_the_coding_rules_forbid_is_unknown_in_a_report(weather: str) -> None:
    read = read_report(f"METAR TGPY 191800Z 09010KT 4000 {weather} BKN018 28/24 Q1012")
    assert read is not None
    assert (read.weather, read.exact.precipitation) == (None, None)
    assert (read.visibility, read.ceiling) == (4, 4)
    assert read.wind == conditions.Wind(90, 10, None)


def test_a_station_called_like_a_weather_group_is_no_weather() -> None:
    read = read_report("METAR SASA 191800Z 09010KT 9999 FEW018 28/24 Q1012")
    assert read is not None
    assert read.weather == frozenset()


def test_cavok_variable_wind_and_a_small_gust() -> None:
    read = read_report("METAR TGPY 191800Z VRB03G15KT CAVOK 28/24 Q1012")
    assert read == conditions.Conditions(
        wind=conditions.Wind(None, 3, None),
        visibility=6,
        ceiling=8,
        weather=frozenset(),
    )


@pytest.mark.parametrize(
    ("weather", "visibility", "counts"),
    [
        ({TafPhenomenon.OBSCURATION}, 6, False),  # haze in good visibility
        ({TafPhenomenon.OBSCURATION}, 5, True),
        (
            {TafPhenomenon.OBSCURATION, TafPhenomenon.RAIN},
            5,
            False,
        ),  # the rain explains it
        ({TafPhenomenon.OBSCURATION, TafPhenomenon.RAIN}, 4, True),
        ({TafPhenomenon.OBSCURATION}, None, False),
    ],
)
def test_mist_and_haze_count_only_when_they_matter(
    weather: set[TafPhenomenon], visibility: int | None, counts: bool
) -> None:
    kept = conditions.scored_weather(frozenset(weather), visibility)
    assert (TafPhenomenon.OBSCURATION in kept) is counts
    assert kept - {TafPhenomenon.OBSCURATION} == weather - {TafPhenomenon.OBSCURATION}


# --- timeline ---------------------------------------------------------------


def _at(minutes: int) -> datetime:
    return START + timedelta(minutes=minutes)


def test_report_times_round_to_five_minutes_and_hold_until_the_next() -> None:
    a, b = conditions.Conditions(ceiling=8), conditions.Conditions(ceiling=4)
    first = timeline.slot_of(START)
    line = timeline.build([(_at(2), a), (_at(63), b)])
    assert line.observed[first] is a
    assert line.observed[first + 12] is a
    assert line.observed[first + 13] is b  # 63 minutes is nearest 65
    assert max(line.observed) == first + 13 + timeline.HOLD - 1


def test_a_correction_replaces_the_report_of_the_same_time() -> None:
    wrong, right = conditions.Conditions(ceiling=1), conditions.Conditions(ceiling=8)
    line = timeline.build([(START, wrong), (START, right)])
    assert all(seen is right for seen in line.observed.values())


def test_a_report_of_slashes_ends_the_one_before_and_is_not_an_observation() -> None:
    fair = conditions.Conditions(ceiling=8)
    slashes = read_report("METAR TGPY 100100Z AUTO /////KT //// // ////// 30/25 Q1012")
    assert slashes == conditions.NOTHING
    line = timeline.build([(_at(0), fair), (_at(60), slashes), (_at(120), fair)])
    first = timeline.slot_of(START)
    assert first + 11 in line.observed
    assert not {*range(first + 12, first + 24)} & line.observed.keys()
    assert first + 24 in line.observed
    assert all(not slots for slots in line.varied.values())


def test_a_gap_is_shared_by_its_sides_and_a_long_one_leaves_a_hole() -> None:
    a, b = conditions.Conditions(ceiling=8), conditions.Conditions(ceiling=4)
    first = timeline.slot_of(START)
    two_hours = timeline.build([(START, a), (_at(120), b)]).observed
    assert two_hours[first + 11] is a
    assert two_hours[first + 12] is b
    six_hours = timeline.build([(START, a), (_at(360), b)]).observed
    assert six_hours[first + timeline.REACH - 1] is a
    assert first + timeline.REACH not in six_hours
    assert six_hours[first + 72 - timeline.REACH] is b


def test_two_changes_within_three_hours_are_variability_and_one_is_not() -> None:
    low = "09010KT 9999 BKN008"
    once = timeline.build(_reports([(-1, FAIR), (5, low)]))
    assert once.varied[Element.CEILING] == frozenset()
    back = timeline.build(_reports([(-1, FAIR), (5, low), (7, FAIR)]))
    first = timeline.slot_of(START) + 5 * HOUR
    # Two hours apart, widened by one hour on each side.
    assert back.varied[Element.CEILING] == frozenset(
        range(first - HOUR, first + 3 * HOUR)
    )
    assert back.varied[Element.VISIBILITY] == frozenset()
    slow = timeline.build(_reports([(-1, FAIR), (5, low), (9, FAIR)]))
    assert slow.varied[Element.CEILING] == frozenset()


def test_what_does_not_count_as_a_change() -> None:
    quiet = [
        ("09010KT 9999 FEW018", "09010KT 9999 BKN040"),  # both ceilings VFR
        ("09010KT 9999 FEW018", "09017KT 9999 FEW018"),  # 7 kt
        ("02004KT 9999 FEW018", "18005KT 9999 FEW018"),  # shifts in a light wind
        ("09010KT 9999 FEW018", "12010KT 9999 FEW018"),  # 30 degrees
        ("09012G22KT 9999 FEW018", "09012G31KT 9999 FEW018"),  # 9 kt of gust
    ]
    for before, after in quiet:
        line = timeline.build(_reports([(-1, before), (5, after), (6, before)]))
        assert not any(line.varied.values()), (before, after)
    gusty = timeline.build(
        _reports([(-1, FAIR), (5, "14020G30KT 9999 FEW018"), (6, FAIR)])
    )
    assert gusty.varied[Element.GUST]
    assert gusty.varied[Element.WIND_SPEED]
    assert gusty.varied[Element.WIND_DIRECTION]


# --- the manual's worked examples -------------------------------------------


def _tempo(result: score.Result, element: TafGroupElement) -> TempoTally:
    tally = result.groups.tempo[element]
    assert (
        tally.justified + tally.should_be_prevailing + tally.benign + tally.hurt
        == tally.slots
    )
    assert tally.hits + tally.improved <= tally.justified
    return tally


def _shares(low: str, high: str, share: float) -> list[tuple[float, str]]:
    """``low`` for the first ``share`` of every hour from 05Z to 11Z, else ``high``."""
    steps = [(-1.0, high)]
    for hour in range(5, 11):
        steps += [(float(hour), low), (hour + share, high)]
    return steps


def test_good_tempo_hit() -> None:
    """Prevailing 800 ft, TEMPO 300 ft, below 500 ft observed 40 % of the time."""
    result = _run(
        "09010KT 9999 BKN008 TEMPO 1005/1011 BKN003",
        _shares("09010KT 9999 BKN003", "09010KT 9999 BKN008", 0.41),
    )
    tally = _tempo(result, TafGroupElement.CEILING)
    assert tally.justified == tally.slots == 6 * HOUR
    assert tally.hits / tally.justified == pytest.approx(0.4, abs=0.03)
    assert tally.improved == 0
    # Whichever is closer counts, so the TAF is right throughout.
    table = result.overall().ceiling
    assert all(seen == forecast for seen, forecast in table)


def test_good_tempo_improved() -> None:
    """Prevailing 1200 ft, TEMPO 700 ft, below 500 ft observed 40 % of the time."""
    result = _run(
        "09010KT 9999 BKN012 TEMPO 1005/1011 BKN007",
        _shares("09010KT 9999 BKN003", "09010KT 9999 BKN012", 0.41),
    )
    tally = _tempo(result, TafGroupElement.CEILING)
    assert tally.hits == 0
    assert tally.improved / tally.justified == pytest.approx(0.4, abs=0.03)


def test_tempo_should_have_been_prevailing() -> None:
    """Prevailing 1200 ft, TEMPO 800 ft, below 500 ft observed all the time."""
    result = _run(
        "09010KT 9999 BKN012 TEMPO 1005/1011 BKN008", [(-1, "09010KT 9999 BKN003")]
    )
    tally = _tempo(result, TafGroupElement.CEILING)
    assert tally.should_be_prevailing == tally.slots == 6 * HOUR
    # Not justified, so the worse forecast counts.
    assert result.overall().ceiling[2, 3] == 6 * HOUR


def test_tempo_benign_and_hurt() -> None:
    """The needless TEMPO promised better, then worse, than what was right."""
    better = _tempo(
        _run(
            "09010KT 9999 BKN007 TEMPO 1005/1011 BKN012",
            [(-1, "09010KT 9999 BKN007")],
        ),
        TafGroupElement.CEILING,
    )
    assert better.benign == better.slots == 6 * HOUR
    worse = _run(
        "09010KT 9999 BKN014 TEMPO 1005/1011 BKN006", [(-1, "09010KT 9999 BKN014")]
    )
    tally = _tempo(worse, TafGroupElement.CEILING)
    assert tally.hurt == tally.slots == 6 * HOUR
    assert worse.overall().ceiling[4, 3] == 6 * HOUR


def test_prob_rain_seen_two_hours_of_three() -> None:
    """The manual's 24 of 36 slots: 66 %."""
    rain = "09010KT 5000 -SHRA FEW018"
    result = _run(
        "09010KT 9999 FEW018 PROB30 1005/1008 5000 SHRA", [(5, rain), (7, FAIR)]
    )
    tally = result.groups.prob_weather[TafPhenomenon.RAIN]
    assert (tally.verified, tally.slots) == (24, 36)
    visibility = result.groups.prob[TafGroupElement.VISIBILITY]
    assert visibility.slots == 36
    assert visibility.verified == visibility.verified_with_weather == 24
    assert visibility.with_weather == 24
    assert (visibility.improved, visibility.hurt) == (24, 12)
    # The worse forecast always counts: an hour of rain that did not come.
    assert result.overall().weather[TafPhenomenon.RAIN].false_alarms == 12


@pytest.mark.parametrize(
    ("ties", "observed", "closer", "other"),
    [
        (CEILING_TIES, 2, 1, 3),  # 300 ft: LIFR with below 200 ft, not IFR
        (CEILING_TIES, 3, 2, 4),  # 700 ft: neither is IFR, the lower one
        (CEILING_TIES, 4, 5, 3),  # 1500 ft: MVFR with 2500 ft
        (CEILING_TIES, 5, 4, 6),
        (CEILING_TIES, 6, 7, 5),  # 5000 ft: VFR with 9000 ft
        (CEILING_TIES, 7, 6, 8),
        (VISIBILITY_TIES, 2, 1, 3),  # half a mile: LIFR
        (VISIBILITY_TIES, 3, 4, 2),  # a mile and a half: IFR with 2 miles
        (VISIBILITY_TIES, 4, 3, 5),
        (VISIBILITY_TIES, 5, 6, 4),  # 4 miles: neither is MVFR, the higher one
    ],
)
def test_a_miss_by_one_on_either_side(
    ties: dict[int, int], observed: int, closer: int, other: int
) -> None:
    assert closer_category(observed, closer, other, ties) == 1
    assert closer_category(observed, other, closer, ties) == -1


def test_a_miss_by_two_on_either_side_is_even() -> None:
    assert closer_category(4, 2, 6, CEILING_TIES) == 0


# --- TEMPO for the other elements -------------------------------------------


def test_tempo_shower_that_never_came_hurts_and_leaves_the_rest_alone() -> None:
    result = _run("09010KT 9999 FEW018 TEMPO 1005/1011 5000 SHRA BKN016", [])
    for element in (
        TafGroupElement.CEILING,
        TafGroupElement.VISIBILITY,
        TafGroupElement.WEATHER,
    ):
        tally = _tempo(result, element)
        assert tally.hurt == tally.slots == 6 * HOUR
    assert result.groups.tempo[TafGroupElement.WIND].slots == 0
    assert result.overall().flight[4, 3] == 6 * HOUR


def test_nsw_in_a_tempo_group_pauses_the_rain() -> None:
    rain = "09010KT 9999 -RA FEW018"
    dry_spell = _run(
        "09010KT 9999 RA FEW018 TEMPO 1005/1011 NSW",
        [(-1, rain), (7, FAIR), (8, rain)],
    )
    tally = _tempo(dry_spell, TafGroupElement.WEATHER)
    assert tally.hits == HOUR
    assert dry_spell.overall().weather[TafPhenomenon.RAIN].false_alarms == 0
    wet = _tempo(
        _run("09010KT 9999 RA FEW018 TEMPO 1005/1011 NSW", [(-1, rain)]),
        TafGroupElement.WEATHER,
    )
    assert wet.benign == wet.slots == 6 * HOUR


def test_tempo_wind_and_gust_are_judged_apart() -> None:
    result = _run(
        "09010KT 9999 FEW018 TEMPO 1005/1011 09020G32KT",
        [(5, "09021KT 9999 FEW018"), (7, FAIR)],
    )
    wind = _tempo(result, TafGroupElement.WIND)
    assert wind.hits == 2 * HOUR
    gust = _tempo(result, TafGroupElement.GUST)
    assert gust.hurt == gust.slots == 6 * HOUR
    assert result.overall().gust.false_alarms == 6 * HOUR


def test_a_tempo_wind_without_gusts_pauses_them() -> None:
    gusty, plain = "09015G27KT 9999 FEW018", "09015KT 9999 FEW018"
    lull = _run(
        "09015G27KT 9999 FEW018 TEMPO 1005/1011 09015KT",
        [(-1, gusty), (7, plain), (8, gusty)],
    )
    tally = _tempo(lull, TafGroupElement.GUST)
    assert tally.slots == 6 * HOUR
    assert tally.hits == HOUR
    assert lull.overall().gust.false_alarms == 0
    assert lull.overall().gust.misses == 0
    steady = _tempo(
        _run("09015G27KT 9999 FEW018 TEMPO 1005/1011 09015KT", [(-1, gusty)]),
        TafGroupElement.GUST,
    )
    assert steady.benign == steady.slots == 6 * HOUR
    # A PROB group never promises better, so it says nothing about the gusts.
    prob = _run("09015G27KT 9999 FEW018 PROB30 1005/1011 09015KT", [(-1, gusty)])
    assert prob.groups.prob[TafGroupElement.GUST].slots == 0
    assert prob.overall().gust.hits == 24 * HOUR


def test_a_tempo_that_names_only_the_rain_pauses_the_thunder() -> None:
    storm, rain = "09010KT 9999 TSRA FEW018CB", "09010KT 9999 RA FEW018"
    lull = _run(
        "09010KT 9999 TSRA FEW018CB TEMPO 1005/1011 RA",
        [(-1, storm), (7, rain), (8, storm)],
    )
    tally = _tempo(lull, TafGroupElement.WEATHER)
    assert tally.slots == 6 * HOUR  # the thunder alone; the rain goes on
    assert tally.hits == HOUR
    weather = lull.overall().weather
    assert weather[TafPhenomenon.THUNDERSTORM].false_alarms == 0
    assert weather[TafPhenomenon.THUNDERSTORM].misses == 0
    assert weather[TafPhenomenon.RAIN].hits == 24 * HOUR


@pytest.mark.parametrize("group", ["TEMPO", "PROB30", "PROB40 TEMPO"])
@pytest.mark.parametrize(
    "other", ["VCSH", "VCTS", "DZ", "-DZ", "SQ", "FC", "SQ FC", "VCSH DZ"]
)
def test_weather_that_is_not_scored_does_not_stop_the_prevailing_rain(
    group: str, other: str
) -> None:
    taf = f"09010KT 9999 RA FEW018 {group} 1005/1011 {other}"
    wet = _run(taf, [(-1, "09010KT 9999 RA FEW018")])
    dry = _run(taf, [])
    for result in (wet, dry):
        assert _tempo(result, TafGroupElement.WEATHER).slots == 0
        assert all(w.slots == 0 for w in result.groups.prob_weather.values())
    assert wet.overall().weather[TafPhenomenon.RAIN].hits == 24 * HOUR
    assert dry.overall().weather[TafPhenomenon.RAIN].false_alarms == 24 * HOUR


@pytest.mark.parametrize("other", ["VCSH", "DZ", "SQ", "FC"])
def test_becoming_weather_that_is_not_scored_ends_the_rain(other: str) -> None:
    result = _run(f"09010KT 9999 RA FEW018 BECMG 1004/1006 {other}", [])
    assert result.overall().weather[TafPhenomenon.RAIN].false_alarms == 6 * HOUR


@pytest.mark.parametrize("weather", ["VCSH -SHRA", "-SHRA VCSH", "SQ -SHRA"])
def test_rain_beside_weather_that_is_not_scored_is_rain(weather: str) -> None:
    taf = f"{FAIR} TEMPO 1005/1011 {weather}"
    result = _run(taf, [(7, "09010KT 9999 -SHRA FEW018"), (8, FAIR)])
    tally = _tempo(result, TafGroupElement.WEATHER)
    assert (tally.slots, tally.hits) == (6 * HOUR, HOUR)
    assert result.overall().weather[TafPhenomenon.RAIN].hits == HOUR


@pytest.mark.parametrize(
    ("weather", "false_alarms"),
    [("VCSH", 6), ("DZ", 6), ("SQ", 6), ("VCSH -SHRA", 24)],
)
def test_from_states_its_weather_in_full(weather: str, false_alarms: int) -> None:
    """After FM only the rain it names goes on; showers near by are none."""
    result = _run(f"09010KT 9999 RA FEW018 FM100600 09010KT 9999 {weather} FEW018", [])
    rain = result.overall().weather[TafPhenomenon.RAIN]
    assert rain.false_alarms == false_alarms * HOUR


@pytest.mark.parametrize(
    ("weather", "slots"), [("-SHRA", 6), ("-RA VCSH", 6), ("-DZ", 0), ("SQ", 0)]
)
def test_light_rain_for_a_time_interrupts_the_moderate_rain(
    weather: str, slots: int
) -> None:
    """In the score of moderate rain, light rain is read as none, but it is stated."""
    result = score.score(
        [_taf(f"09010KT 9999 RA FEW018 TEMPO 1005/1011 {weather}")],
        timeline.build(_reports([(-1, "09010KT 9999 RA FEW018")])),
        until=START + timedelta(days=2),
        light_rain=False,
    )
    assert _tempo(result, TafGroupElement.WEATHER).slots == slots * HOUR


def test_mist_hidden_by_the_rain_goes_with_it() -> None:
    wet, dry = "09010KT 6000 RA BR FEW018", "09010KT 6000 FEW018"
    lull = _run(
        "09010KT 6000 RA BR FEW018 TEMPO 1005/1011 NSW",
        [(-1, wet), (7, dry), (8, wet)],
    )
    tally = _tempo(lull, TafGroupElement.WEATHER)
    assert tally.slots == 6 * HOUR  # the rain; the mist was not scored
    assert lull.overall().weather[TafPhenomenon.OBSCURATION].false_alarms == 0


def test_tempo_direction_alone_is_never_the_worse_forecast() -> None:
    """No direction is worse than another, so a needless one does no harm."""
    result = _run("09012KT 9999 FEW018 TEMPO 1005/1011 15012KT", [])
    wind = _tempo(result, TafGroupElement.WIND)
    assert wind.benign == wind.slots == 6 * HOUR
    assert result.overall().direction.hits == 24 * HOUR


def test_two_vfr_ceilings_are_not_a_tempo_result() -> None:
    result = _run(
        "09010KT 9999 BKN040 TEMPO 1005/1011 BKN080", [(-1, "09010KT 9999 BKN080")]
    )
    assert result.groups.tempo[TafGroupElement.CEILING].slots == 0
    assert result.overall().ceiling[7, 7] == 6 * HOUR


# --- weather that the coding rules forbid -----------------------------------


@pytest.mark.parametrize("weather", ["MIRA", "VCRA", "SHRA FZSN"])
@pytest.mark.parametrize("seen", [FAIR, "09010KT 9999 SHRA FEW018"])
@pytest.mark.parametrize(
    ("taf", "judged"),
    [
        ("09010KT 9999 {} FEW018", 0),
        ("09010KT 9999 {} FEW018 FM100600 09010KT 9999 FEW018", 18),
        ("09010KT 9999 FEW018 FM100600 09010KT 9999 {} FEW018", 6),
        # A change is part of the forecast once its period has ended.
        ("09010KT 9999 FEW018 BECMG 1004/1006 {}", 6),
        ("09010KT 9999 {} FEW018 BECMG 1004/1006 NSW", 18),
        ("09010KT 9999 {} FEW018 BECMG 1004/1006 BKN018", 0),
        ("09010KT 9999 FEW018 TEMPO 1005/1011 {}", 18),
        ("09010KT 9999 FEW018 PROB30 1005/1011 {}", 18),
    ],
)
def test_weather_the_coding_rules_forbid_is_never_scored(
    taf: str, judged: int, seen: str, weather: str
) -> None:
    """MIRA is no rain and VCRA is no dry weather: what was meant nobody can tell."""
    result = _run(taf.format(weather), [(-1, seen)])
    assert (result.tafs_scored, result.tafs_unreadable) == (1, 0)
    overall = result.overall()
    assert overall.weather_slots == judged * HOUR
    assert overall.ceiling.total() == overall.visibility.total() == 24 * HOUR
    assert overall.wind.total == 24 * HOUR
    assert _tempo(result, TafGroupElement.WEATHER).slots == 0
    assert all(w.slots == 0 for w in result.groups.prob_weather.values())
    # In the ICAO score a BECMG counts from the start of its period.
    if "BECMG" not in taf:
        rain = result.accuracy.elements[AccuracyElement.PRECIPITATION]
        assert rain.slots == judged * HOUR


def test_a_change_to_forbidden_weather_is_unknown_from_its_start() -> None:
    result = _run("09010KT 9999 FEW018 BECMG 1004/1006 MIRA", [])
    rain = result.accuracy.elements[AccuracyElement.PRECIPITATION]
    assert rain.slots == rain.right == 4 * HOUR


# --- the prevailing forecast ------------------------------------------------


def test_becoming_takes_effect_when_its_period_ends_and_keeps_the_rest() -> None:
    result = _run("09010KT 9999 SCT018 BECMG 1005/1007 BKN008", [])
    table = result.overall().ceiling
    assert table[8, 8] == 7 * HOUR
    assert table[8, 3] == 17 * HOUR
    assert result.overall().visibility == {(6, 6): 24 * HOUR}


def test_from_replaces_everything() -> None:
    result = _run("09010KT 5000 RA BKN008 FM100600 09012KT 9999 FEW020", [])
    assert result.overall().weather[TafPhenomenon.RAIN].false_alarms == 6 * HOUR
    assert result.overall().flight[4, 4] == 18 * HOUR


def test_scores_fall_in_the_right_projection() -> None:
    result = _run("09010KT 9999 FEW018", [(4, "09010KT 9999 BKN008"), (5, FAIR)])
    missed = {p: t.ceiling[3, 8] for p, t in result.projections.items()}
    assert missed == {
        (0, 3): 0,
        (3, 6): HOUR,
        (6, 12): 0,
        (12, 18): 0,
        (18, 24): 0,
        (24, 30): 0,
    }
    assert sum(t.ceiling.total() for t in result.projections.values()) == 24 * HOUR


def test_a_bust_is_two_categories_out_and_never_between_vfr_ceilings() -> None:
    table = _run("09010KT 9999 BKN040", []).overall().ceiling
    assert table == {(8, 6): 24 * HOUR}
    assert score.busts(table, ceiling=True) == 0
    low = _run("09010KT 9999 BKN025", []).overall().ceiling
    assert score.busts(low, ceiling=True) == 24 * HOUR


# --- wind and gust ----------------------------------------------------------


@pytest.mark.parametrize(
    ("forecast", "observed", "direction", "speed", "both"),
    [
        ("09010KT", "12017KT", True, True, True),  # 30 degrees and 7 kt
        ("09010KT", "13010KT", False, True, False),
        ("09010KT", "09018KT", True, False, False),  # 8 kt is a miss
        ("35010KT", "01012KT", True, True, True),  # across north
        ("09010KT", "VRB12KT", None, True, True),
        ("VRB04KT", "09005KT", None, None, True),  # both light
        ("09010KT", "09006KT", True, None, False),  # light was not forecast
    ],
)
def test_wind_hits(
    forecast: str,
    observed: str,
    direction: bool | None,
    speed: bool | None,
    both: bool,
) -> None:
    result = _run(f"{forecast} 9999 FEW018", [(-1, f"{observed} 9999 FEW018")])
    total = result.overall()
    for hits, right in (
        (total.direction, direction),
        (total.speed, speed),
        (total.wind, both),
    ):
        slots = 0 if right is None else 24 * HOUR
        assert (hits.total, hits.hits) == (slots, slots if right else 0)


def test_gusts() -> None:
    result = _run(
        "09015G25KT 9999 FEW018",
        [
            (-1, "09015G34KT 9999 FEW018"),  # hit, and within 10 kt
            (6, "09015G35KT 9999 FEW018"),  # hit, speed 10 kt out
            (12, "09015KT 9999 FEW018"),
        ],
    )
    total = result.overall()
    assert (total.gust.hits, total.gust.false_alarms) == (12 * HOUR, 12 * HOUR)
    assert total.gust_speed.hits == 6 * HOUR


# --- which TAFs and which hours ---------------------------------------------


def test_a_late_taf_is_scored_only_from_its_issue() -> None:
    late = IssuedTaf(START + timedelta(hours=3, minutes=1), _taf(FAIR).text)
    result = _run(late, [])
    assert result.slots == 21 * HOUR - 1
    assert result.projections[(0, 3)].ceiling.total() == 0


def test_only_original_tafs_and_the_newest_issued_in_time() -> None:
    first = _taf(FAIR)
    corrected = IssuedTaf(
        first.issued_at + timedelta(minutes=30),
        "TAF COR TGPY 092230Z 1000/1024 09010KT 9999 BKN008",
    )
    after = IssuedTaf(START + timedelta(hours=1), first.text)
    amended = IssuedTaf(
        START + timedelta(hours=2),
        "TAF AMD TGPY 100200Z 1002/1024 09010KT 9999 BKN001",
    )
    # A correction of the amendment is no more a routine TAF than the amendment.
    again = IssuedTaf(
        START + timedelta(hours=2, minutes=5), amended.text.replace("AMD", "AMD CCA")
    )
    cancelled = IssuedTaf(
        START + timedelta(hours=3), "TAF AMD TGPY 100300Z 1000/1024 CNL"
    )
    broken = IssuedTaf(START, "TAF TGPY 1000/1024 09010KT 9999")
    line = timeline.build(_reports([(-1, FAIR)]))
    result = score.score(
        [amended, again, after, first, broken, corrected, cancelled],
        line,
        until=START + timedelta(days=2),
    )
    assert (result.tafs_scored, result.tafs_unreadable) == (1, 1)
    assert result.overall().ceiling == {(8, 3): 24 * HOUR}


def test_unobserved_hours_and_the_future_are_not_scored() -> None:
    line = timeline.build(_reports([(-1, FAIR)], hours=6))
    until = START + timedelta(hours=12)
    result = score.score([_taf(FAIR)], line, until=until)
    assert result.slots == 12 * HOUR
    # The 05Z report holds for one more HOLD.
    assert result.slots_observed == 5 * HOUR + timeline.HOLD
    nothing = score.score([_taf(FAIR)], timeline.build([]), until=until)
    assert (nothing.tafs_scored, nothing.slots_observed) == (0, 0)


def test_the_start_hour_and_the_groups_can_be_left_out() -> None:
    taf = _taf("09010KT 9999 FEW018 TEMPO 1005/1011 BKN003")
    line = timeline.build(_reports([(-1, FAIR)]))
    until = START + timedelta(days=2)
    assert score.score([taf], line, until=until, start_hour=6).slots == 0
    plain = score.score([taf], line, until=until, start_hour=0, use_groups=False)
    assert plain.overall().ceiling == {(8, 8): 24 * HOUR}
    assert plain.groups.tempo[TafGroupElement.CEILING].slots == 0


# --- real messages ----------------------------------------------------------


def _corpus(name: str) -> list[dict[str, Any]]:
    found: list[dict[str, Any]] = json.loads(
        (CORPUS / name).read_text(encoding="utf-8")
    )["messages"]
    return [m for m in found if m["station"] == "TGPY"]


def _when(stamp: str) -> datetime:
    return datetime.fromisoformat(stamp.replace("Z", "+00:00"))


def test_flight_categories_match_the_aviation_weather_center() -> None:
    """An independent decode of every real METAR gives the same flight category."""
    compared = 0
    for message in _corpus("metars_tgpy.json"):
        expected = message["decoded"]["fltCat"]
        read = read_report(message["raw"])
        if expected is None or read is None:
            continue
        assert read.ceiling is not None, message["raw"]
        assert read.visibility is not None, message["raw"]
        found = conditions.flight_category(read.ceiling, read.visibility)
        assert conditions.FLIGHT_LABELS[found - 1] == expected, message["raw"]
        compared += 1
    assert compared >= 300


def test_real_tafs_score_against_real_metars() -> None:
    reports = [
        (_when(m["observed"]), read)
        for m in _corpus("metars_tgpy.json")
        if (read := read_report(m["raw"])) is not None
    ]
    tafs = [IssuedTaf(_when(m["issued"]), m["raw"]) for m in _corpus("tafs.json")]
    result = score.score(
        tafs, timeline.build(reports), until=_when("2026-12-19T22:00:00Z")
    )
    assert result.tafs_scored >= 40
    assert result.tafs_scored + result.tafs_unreadable <= len(tafs)
    total = result.overall()
    # A few reports leave out the cloud, so they have no flight category.
    assert total.flight.total() == total.ceiling.total() > 13_000
    assert total.ceiling.total() <= total.visibility.total() <= result.slots_observed
    # The shower of 19 December, IFR for under an hour, that no TAF had.
    assert total.flight[2, 4] > 0
    assert total.weather[TafPhenomenon.RAIN].misses > 0
    for element in TafGroupElement:
        _tempo(result, element)


def test_counts_add_up_for_any_weather() -> None:
    """Made-up weather under made-up groups: every slot is counted once."""
    rng = random.Random(4102)
    skies = ("NSC", "BKN001", "BKN003", "BKN007", "BKN015", "BKN025", "BKN045")
    sights = ("0400", "1200", "2500", "4000", "6000", "9999")
    winds = ("00000KT", "09008KT", "12018G30KT", "20012KT", "VRB03KT")
    weathers = ("", "RA ", "TSRA ", "BR ")

    def body(*, wind: bool = True) -> str:
        start = f"{rng.choice(winds)} " if wind else ""
        return f"{start}{rng.choice(sights)} {rng.choice(weathers)}{rng.choice(skies)}"

    for _ in range(150):
        first = rng.randint(0, 18)
        kind = rng.choice(("TEMPO", "PROB30", "PROB40 TEMPO"))
        taf = (
            f"{body()} {kind} 10{first:02d}/10{first + 5:02d} "
            f"{body(wind=rng.random() < 0.5)}"
        )
        weather = [(float(h), body()) for h in range(-1, 25) if rng.random() < 0.4]
        result = _run(taf, weather)
        assert result.slots == result.slots_observed == 24 * HOUR, taf
        total = result.overall()
        for table in (total.ceiling, total.visibility, total.flight):
            assert table.total() == 24 * HOUR
        assert total.wind.total == 24 * HOUR
        for element in TafGroupElement:
            # Weather is counted per phenomenon: thunder, rain and mist.
            each = len(TafPhenomenon) if element is TafGroupElement.WEATHER else 1
            assert _tempo(result, element).slots <= each * 5 * HOUR
        for prob in result.groups.prob.values():
            assert prob.verified <= prob.slots <= 5 * HOUR
            assert prob.improved + prob.hurt <= prob.slots


# --- what a report without measurements and a full change say -----------------------


@pytest.mark.parametrize("body", ["/////KT //// //////", "/////KT //// // //////"])
def test_a_report_without_one_measurement_says_nothing(body: str) -> None:
    """An automatic station without its sensors did not see dry weather."""
    assert read_report(f"METAR TGPY 100000Z {body} ///// Q////") == conditions.NOTHING


@pytest.mark.parametrize(
    ("body", "weather"),
    [
        ("09010KT //// //////", None),
        ("09010KT 9999 //////", frozenset()),
        ("09010KT //// FEW018", frozenset()),
        ("09010KT //// -RA //////", frozenset({TafPhenomenon.RAIN})),
    ],
)
def test_no_weather_is_read_only_beside_a_measured_visibility_or_sky(
    body: str, weather: frozenset[TafPhenomenon] | None
) -> None:
    read = read_report(f"METAR TGPY 100000Z {body}")
    assert read is not None
    assert read.weather == weather
    if weather is None:
        assert read.exact.precipitation is None


def test_a_nil_report_ends_the_one_before_it() -> None:
    reports = [
        ReportText(at := _at(0), f"METAR TGPY 100000Z {FAIR}", issued_at=at),
        ReportText(at := _at(60), "METAR TGPY 100100Z NIL", issued_at=at),
        ReportText(
            at := _at(120), "METAR TGPY 100200Z 09010KT 9999 BKN008", issued_at=at
        ),
    ]
    found = taf_service.score_texts([_taf(FAIR)], reports, until=_at(180))
    assert (found.slots, found.slots_observed) == (3 * HOUR, 2 * HOUR)
    assert found.reports_unreadable == 1


@pytest.mark.parametrize(
    "earlier", ["BECMG 1004/1008 4000 HZ", "TEMPO 1004/1008 4000 SHRA BKN008"]
)
def test_an_fm_group_ends_the_groups_written_before_it(earlier: str) -> None:
    """All that stands before an FM group is replaced at its time (MET.TR.220)."""
    found = _run(f"{FAIR} {earlier} FM100600 09010KT CAVOK", [])
    visibility = found.overall().visibility
    # Until 06Z the temporary group can cost something, never after it.
    assert visibility[6, 6] >= 22 * HOUR
    assert visibility.total() == 24 * HOUR
    after = [found.projections[span].visibility for span in ((6, 12), (12, 18))]
    assert all(table == {(6, 6): 6 * HOUR} for table in after)
    if earlier.startswith("TEMPO"):
        assert found.groups.tempo[TafGroupElement.VISIBILITY].slots == 2 * HOUR
    # It never came, which costs a third of its period: of two hours, not of four.
    within = found.accuracy.elements[AccuracyElement.VISIBILITY]
    assert within.right == 24 * HOUR - 2 * HOUR / 3


def test_reports_further_away_than_the_margin_change_nothing() -> None:
    """A TEMPO of the first hour is judged with changes of the evening before."""
    rng = random.Random(4102)
    first = timeline.slot_of(START)

    def seen_there(line: timeline.Timeline) -> list[object]:
        return [
            (line.observed.get(slot), slot in line.varied[Element.CEILING])
            for slot in range(first, first + 3 * HOUR)
        ]

    differed = 0
    for _ in range(300):
        at, reports = START - timedelta(hours=14), []
        while at < START + timedelta(hours=14):
            reports.append(
                (at, conditions.read_report(f"METAR TGPY {rng.choice([FAIR, LOW])}"))
            )
            at += timedelta(minutes=rng.choice([10, 30, 60, 60, 65, 100, 180]))
        whole, near, nearer = (
            timeline.build(
                (moment, seen)
                for moment, seen in reports
                if seen and START - margin <= moment < START + HOURS_3 + margin
            )
            for margin in (timedelta(days=1), taf_service.MARGIN, HOURS_3)
        )
        assert seen_there(near) == seen_there(whole)
        differed += seen_there(nearer) != seen_there(whole)
    # Three hours, as it was, were not enough.
    assert differed


def test_a_becmg_that_an_fm_overtakes_never_takes_effect() -> None:
    found = _run(f"{FAIR} BECMG 1004/1008 4000 HZ FM100600 09010KT CAVOK", [])
    assert found.overall().visibility == {(6, 6): 24 * HOUR}


def test_a_group_written_after_an_fm_keeps_its_period() -> None:
    found = _run(f"{FAIR} FM100600 09010KT CAVOK TEMPO 1008/1010 4000 SHRA", [])
    assert found.groups.tempo[TafGroupElement.VISIBILITY].slots == 2 * HOUR


def test_a_part_of_a_second_after_the_start_costs_the_first_slot() -> None:
    late = IssuedTaf(
        START + timedelta(milliseconds=500), f"TAF TGPY 100000Z 1000/1024 {FAIR}"
    )
    line = timeline.build(_reports([(-1, FAIR)]))
    assert score.score([late], line, until=_at(60)).slots == HOUR - 1


def test_the_weather_the_desk_accepts_can_be_scored() -> None:
    """The same list as in ``test_taf.py``: a TAF that was issued is never left out for
    a weather group the coding rules allow."""
    codes = "-RA SHRA +TSRA -TSRAGR TS VCSH VCTS BR HZ FG BCFG MIFG DZ RADZ NSW SQ FC"
    for code in codes.split():
        found = _run(f"09010KT 4000 {code} BKN010CB", [])
        assert (found.tafs_scored, found.tafs_unreadable) == (1, 0), code
    # What the coding rules refuse is still counted as unreadable.
    assert _run("09010KT 4000 RAIN BKN010", []).tafs_unreadable == 1
    assert _run("09010KT 4000 VC BKN010", []).tafs_unreadable == 1
