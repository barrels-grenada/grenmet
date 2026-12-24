"""The TAF in force against a report (``src/iwxxm/taf_watch.py``, #4102). Pure."""

from datetime import UTC, datetime
from typing import Any

import pytest

from src.iwxxm import taf as taf_reader
from src.iwxxm import taf_watch

pytestmark = pytest.mark.no_db_reset

ISSUED = datetime(2026, 12, 18, 4, tzinfo=UTC)
TAF = (
    "TAF TGPY 180400Z 1806/1906 09012KT 9999 FEW018 "
    "TEMPO 1810/1814 4000 SHRA BKN014 "
    "BECMG 1816/1818 12022G34KT PROB30 1820/1822 3000 TSRA FEW018CB "
    "FM190000 09008KT CAVOK="
)


def _compare(
    hour: int, body: str, *, taf: str = TAF, day: int = 18, station: str = "TGPY"
) -> taf_watch.Comparison:
    read = taf_reader.parse(taf, ISSUED, any_weather=True)
    at = datetime(2026, 12, day, hour, tzinfo=UTC)
    report = f"METAR {station} {at:%d%H%M}Z {body} 28/24 Q1013 NOSIG="
    return taf_watch.compare(read, report, at)


def _found(hour: int, body: str, **more: Any) -> dict[str, str]:
    return {
        d.element: f"{d.forecast} | {d.observed}"
        for d in _compare(hour, body, **more).differences
    }


@pytest.mark.parametrize(
    ("hour", "body"),
    [
        (7, "11015KT 9999 FEW018"),
        (7, "09012KT 7000 -SHRA FEW015 BKN020"),  # light rain, and no limit passed
        (7, "09012KT 9999 FEW018CB"),  # the cloud of a storm is not on the list
        (11, "09012KT 9999 FEW018"),  # a TEMPO need not be there at every moment
        (11, "09012KT 4000 SHRA BKN014"),
        (11, "09012KT 9999 SHRA FEW018"),  # each element on its own
        (17, "09012KT 9999 FEW018"),  # while it is becoming, before or after is right
        (17, "12022G34KT 9999 FEW018"),
        (21, "12022G34KT 3000 TSRA FEW018CB"),
    ],
)
def test_a_report_the_taf_allows(hour: int, body: str) -> None:
    assert _found(hour, body) == {}


def test_what_the_taf_did_not_say() -> None:
    assert _found(7, "09024KT 9999 FEW018") == {"wind": "090° 12 kt | 090° 24 kt"}
    assert _found(7, "16012KT 9999 FEW018") == {"wind": "090° 12 kt | 160° 12 kt"}
    assert _found(7, "09012KT 2000 +TSRA BKN009") == {
        "visibility": "10 km or more | 2000 m",
        "weather": "no significant weather | heavy precipitation, thunderstorm",
        "cloud": "no BKN or OVC | BKN or OVC at 900 ft",
    }
    # The same shower after the TEMPO has ended.
    assert set(_found(15, "09012KT 4000 SHRA BKN014")) == {
        "visibility",
        "weather",
        "cloud",
    }


@pytest.mark.parametrize("group", ["TEMPO", "PROB30", "PROB40 TEMPO"])
@pytest.mark.parametrize(
    ("weather", "explained"),
    [
        ("VCSH", False),
        ("VCTS", False),
        ("SQ", False),
        ("FC", False),
        ("DZ", False),
        ("VCSH -SHRA", True),
        ("-DZ", True),
        ("NSW", True),
    ],
)
def test_what_explains_that_the_prevailing_rain_is_missing(
    group: str, weather: str, explained: bool
) -> None:
    """Showers near by are not at the aerodrome, so they explain nothing there."""
    taf = (
        "TAF TGPY 180400Z 1806/1906 09012KT 9999 RA FEW018 "
        f"{group} 1808/1812 {weather}="
    )
    found = _found(9, "09012KT 9999 FEW018", taf=taf)
    assert found == (
        {}
        if explained
        else {"weather": "moderate precipitation | no significant weather"}
    )


def test_becoming_showers_near_by_ends_the_rain() -> None:
    taf = "TAF TGPY 180400Z 1806/1906 09012KT 9999 RA FEW018 BECMG 1808/1810 VCSH="
    for hour in (9, 11):  # while it is becoming, and after
        assert _found(hour, "09012KT 9999 FEW018", taf=taf) == {}


def test_better_weather_than_forecast_counts_too() -> None:
    # The BECMG is complete at 18Z: gusts of 34 kt that never came.
    assert _found(19, "09012KT 9999 FEW018") == {
        "wind": "120° 22 kt, gusts 34 kt | 090° 12 kt"
    }


def test_from_replaces_everything() -> None:
    assert _found(1, "09008KT CAVOK", day=19) == {}
    assert set(_found(1, "12022G34KT 9999 FEW018", day=19)) == {"wind"}


ALL = ["wind", "visibility", "weather", "cloud"]


@pytest.mark.parametrize(
    "group",
    [
        "TEMPO 1812/1818 4000 SHRA BKN014",
        "PROB40 1812/1818 4000 SHRA BKN014",
        "PROB30 TEMPO 1812/1818 4000 SHRA BKN014",
        "BECMG 1812/1818 4000 SHRA BKN014",
    ],
)
def test_an_fm_ends_every_group_before_it(group: str) -> None:
    taf = (
        "TAF TGPY 180400Z 1806/1906 09012KT 9999 FEW018 "
        f"{group} FM181500 09012KT 9999 FEW018="
    )
    shower = "09012KT 4000 SHRA BKN014"
    assert _found(14, shower, taf=taf) == {}
    for hour in (15, 16):
        assert set(_found(hour, shower, taf=taf)) == {"visibility", "weather", "cloud"}
    # A group written after the FM explains the shower again.
    again = taf.replace("=", " TEMPO 1816/1818 4000 SHRA BKN014=")
    assert _found(16, shower, taf=again) == {}


@pytest.mark.parametrize(
    ("body", "left"),
    [
        ("09012KT 9999 FEW018", []),
        ("CAVOK", ["wind"]),
        ("///12KT 9999 FEW018", ["wind"]),
        ("///12G25KT 9999 FEW018", ["wind"]),
        ("VRB05KT 9999 FEW018", []),
        # Cut off before the cloud: nobody can tell whether weather was left out.
        ("09012KT 9999", ["weather", "cloud"]),
        ("09012KT 9999 -SHRA", ["cloud"]),
        ("09012KT 9999 BKN///", ["cloud"]),
        ("09012KT 9999 //////TCU", ["cloud"]),  # an automatic station
        ("09012KT 9999 NSC", []),
        ("09012KT //// FEW018", ["visibility"]),
        ("09012KT 9999 // FEW018", ["weather"]),
        ("09012KT 9999 MIRA FEW018", ["weather"]),
        ("09012KT //// // BKN///", ["visibility", "weather", "cloud"]),
        ("/////KT //// // //////", ALL),
        ("NIL", ALL),
    ],
)
def test_what_was_not_compared_is_named(body: str, left: list[str]) -> None:
    found = _compare(7, body)
    assert found.differences == []
    assert found.not_compared == left


def test_a_report_that_is_cut_off_does_not_end_the_rain() -> None:
    rainy = "TAF TGPY 180400Z 1806/1906 09012KT 9999 RA FEW018="
    assert _found(7, "09012KT 9999", taf=rainy) == {}
    assert _found(7, "09012KT 9999 FEW018", taf=rainy) == RAIN


def test_a_group_nobody_can_read_leaves_its_weather_open() -> None:
    taf = "TAF TGPY 180400Z 1806/1906 09012KT 9999 RA FEW018 TEMPO 1808/1812 VCRA="
    assert _compare(9, "09012KT 9999 FEW018", taf=taf).not_compared == ["weather"]
    # The rain that the TAF forecast is there: no group is needed to explain it.
    assert _compare(9, "09012KT 9999 RA FEW018", taf=taf).not_compared == []


def test_a_known_low_ceiling_counts_below_an_unknown_layer() -> None:
    low = {"cloud": "no BKN or OVC | BKN or OVC at 400 ft"}
    assert _found(7, "09012KT 9999 BKN004 OVC///") == low
    assert _compare(7, "09012KT 9999 BKN/// OVC020").not_compared == ["cloud"]


def test_outside_the_validity_nothing_is_compared() -> None:
    poor = "09040KT 0300 FG VV001"
    assert _found(5, poor) == {}
    assert _found(6, poor, day=19) == {}
    assert len(_found(6, poor)) == 3
    assert _compare(5, poor).not_compared == ALL


@pytest.mark.parametrize(
    "body",
    ["/////KT //// // //////", "/////KT 9999 // FEW018", "09012KT //// // BKN///"],
)
def test_what_a_report_leaves_out_is_unknown(body: str) -> None:
    rainy = "TAF TGPY 180400Z 1806/1906 09012KT 4000 SHRA BKN014="
    found = _found(7, body, taf=rainy)
    assert "weather" not in found
    assert set(found) <= {"visibility", "cloud"}
    if "BKN///" in body:
        assert found == {}


RAIN = {"weather": "moderate precipitation | no significant weather"}


@pytest.mark.parametrize("weather", ["MIRA", "VCRA", "-FG", "MIRA RA"])
def test_weather_that_the_rules_forbid_is_unknown(weather: str) -> None:
    """Nobody can tell what it means, so it makes no difference, in a report or in a TAF."""
    head = "TAF TGPY 180400Z 1806/1906 09012KT 9999"
    rainy, dry = f"{head} RA FEW018=", f"{head} FEW018="
    assert _found(7, "09012KT 9999 FEW018", taf=rainy) == RAIN
    assert _found(7, f"09012KT 9999 {weather} FEW018", taf=rainy) == {}
    assert _found(7, "09012KT 9999 RA FEW018", taf=dry) != {}
    assert _found(7, "09012KT 9999 RA FEW018", taf=f"{head} {weather} FEW018=") == {}
    # The rest of the group and of the report is compared all the same.
    windy = _found(7, f"09030KT 9999 {weather} FEW018", taf=rainy)
    assert set(windy) == {"wind"}


@pytest.mark.parametrize(
    ("groups", "hour", "found"),
    [
        ("TEMPO 1808/1812 VCRA", 9, {}),  # it may say why the rain is missing
        ("TEMPO 1808/1812 VCRA", 13, RAIN),
        ("BECMG 1808/1810 MIRA", 9, {}),
        ("BECMG 1808/1810 MIRA", 11, {}),
        ("BECMG 1808/1810 MIRA BECMG 1812/1814 RA", 15, RAIN),
        ("BECMG 1808/1810 MIRA TEMPO 1812/1816 SHRA", 13, {}),
        ("FM181000 09012KT 9999 MIRA FEW018", 11, {}),
        ("FM181000 09012KT 9999 MIRA FEW018 FM181200 09012KT 9999 RA FEW018", 13, RAIN),
    ],
)
def test_forbidden_weather_is_unknown_for_as_long_as_it_holds(
    groups: str, hour: int, found: dict[str, str]
) -> None:
    taf = f"TAF TGPY 180400Z 1806/1906 09012KT 9999 RA FEW018 {groups}="
    assert _found(hour, "09012KT 9999 FEW018", taf=taf) == found


def test_the_name_of_a_station_is_no_weather() -> None:
    """FZRA can be an aerodrome (FZ is the Congo), and it is freezing rain."""
    dry = "TAF FZRA 180400Z 1806/1906 09012KT 9999 FEW018="
    assert _found(7, "09012KT 9999 FEW018", taf=dry, station="FZRA") == {}
    rainy = dry.replace("9999", "9999 RA")
    assert _found(7, "09012KT 9999 FEW018", taf=rainy, station="FZRA") == RAIN


def test_a_missing_report_and_a_cancellation_compare_with_nothing() -> None:
    at = datetime(2026, 12, 18, 7, tzinfo=UTC)
    rainy = taf_reader.parse(
        "TAF TGPY 180400Z 1806/1906 09012KT 4000 SHRA BKN014=", ISSUED
    )
    nothing = taf_watch.Comparison([], ["wind", "visibility", "weather", "cloud"])
    assert taf_watch.compare(rainy, "METAR TGPY 180700Z NIL=", at) == nothing
    cancelled = taf_reader.parse("TAF AMD TGPY 180500Z 1806/1906 CNL=", ISSUED)
    fair = "METAR TGPY 180700Z 09012KT 9999 FEW018="
    assert taf_watch.compare(cancelled, fair, at) == nothing
