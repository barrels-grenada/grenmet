"""The TAF in force against a report (``src/iwxxm/taf_watch.py``, #4102). Pure."""

from datetime import UTC, datetime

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


def _found(hour: int, body: str, *, taf: str = TAF, day: int = 18) -> dict[str, str]:
    read = taf_reader.parse(taf, ISSUED)
    at = datetime(2026, 12, day, hour, tzinfo=UTC)
    report = f"METAR TGPY {at:%d%H%M}Z {body} 28/24 Q1013 NOSIG="
    return {
        d.element: f"{d.forecast} | {d.observed}"
        for d in taf_watch.differences(read, report, at)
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


def test_outside_the_validity_nothing_is_compared() -> None:
    poor = "09040KT 0300 FG VV001"
    assert _found(5, poor) == {}
    assert _found(6, poor, day=19) == {}
    assert len(_found(6, poor)) == 3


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


def test_a_missing_report_and_a_cancellation_compare_with_nothing() -> None:
    at = datetime(2026, 12, 18, 7, tzinfo=UTC)
    rainy = taf_reader.parse(
        "TAF TGPY 180400Z 1806/1906 09012KT 4000 SHRA BKN014=", ISSUED
    )
    assert taf_watch.differences(rainy, "METAR TGPY 180700Z NIL=", at) == []
    cancelled = taf_reader.parse("TAF AMD TGPY 180500Z 1806/1906 CNL=", ISSUED)
    assert (
        taf_watch.differences(cancelled, "METAR TGPY 180700Z 09012KT 9999 FEW018=", at)
        == []
    )
