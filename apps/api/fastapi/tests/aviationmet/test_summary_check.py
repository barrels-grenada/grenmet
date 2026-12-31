"""The light checks between the model's words and the public (no I/O)."""

import json
from datetime import UTC, datetime
from pathlib import Path

import pytest

from src.aviationmet import summary_check
from src.aviationmet.schemas_summary import SummaryText

FIXTURES = Path(__file__).resolve().parents[1] / "fixtures" / "tgpy_reports.json"
METAR = "METAR TGPY 191600Z 06012KT 9999 FEW018 SCT100 28/23 Q1013 NOSIG="
TAF = (
    "TAF TGPY 191100Z 1912/2012 07010KT 9999 FEW020 SCT250 "
    "BECMG 1922/2000 05006KT TEMPO 2006/2010 SHRA SCT018="
)


def _fields(**changes: object) -> dict[str, object]:
    fields: dict[str, object] = {
        "headline": "Fine, with a steady breeze",
        "now": (
            "Wind from 060 degrees at 12 knots, visibility 10 km or more, few clouds "
            "at 1800 feet and scattered at 10000 feet, 28 degrees Celsius, pressure "
            "1013 hPa."
        ),
        "next_hours": [
            "From 22:00 UTC wind easing to 6 knots from 050 degrees.",
            "Occasional showers with scattered cloud at 1800 feet at times.",
        ],
        "hazards": [],
    }
    fields.update(changes)
    return fields


def _summary(**changes: object) -> SummaryText:
    return SummaryText.model_validate(_fields(**changes))


def test_a_faithful_summary_passes() -> None:
    assert summary_check.rejection_reason(_summary(), taf=TAF, metar=METAR) is None


@pytest.mark.parametrize(
    ("changes", "reason"),
    [
        ({"now": "Wind from 060 degrees at 18 knots."}, "number not in report"),
        ({"now": "Visibility 4 km under cloud at 1800 feet."}, "number not in report"),
        ({"now": "Cloud at 2500 feet, 28 degrees."}, "number not in report"),
        ({"headline": "Fine, 30 degrees"}, "number not in report"),
        ({"next_hours": ["Wind of 25 knots at 14:00 UTC."]}, "number not in report"),
        ({"hazards": ["Gusts to 35 knots"]}, "number not in report"),
        ({"headline": "Fine, but you should avoid the tarmac"}, "advice"),
        ({"hazards": ["It is safe to fly"]}, "advice"),
        ({"now": "  "}, "empty field"),
    ],
)
def test_an_invented_value_or_advice_is_rejected(
    changes: dict[str, object], reason: str
) -> None:
    # model_construct: the limits of SummaryText are not what is under test here.
    summary = SummaryText.model_construct(**_fields(**changes))
    assert summary_check.rejection_reason(summary, taf=TAF, metar=METAR) == reason


@pytest.mark.parametrize(
    ("period", "ends", "until", "right"),
    [
        ("1900/1924", "2026-12-20", "00:00 UTC on day 20", True),
        ("1900/1924", "2026-12-20", "00:00 UTC on Day 20", True),
        ("1900/1924", "2026-12-20", "00:00 UTC on day 21", False),
        # The 20 is a day and nothing else.
        ("1900/1924", "2026-12-20", "20:00 UTC", False),
        ("1900/1924", "2026-12-20", "20 UTC on day 19", False),
        ("1900/1924", "2026-12-20", "the next day 20:00 UTC", False),
        ("1900/1924", "2026-12-20", "the next day 20 UTC", False),
        ("1900/1924", "2026-12-20", "day 20 at 00:00 UTC", True),
        ("1900/1924", "2026-12-20", "Friday 20", False),
        # The end as stored names the month, which the text does not.
        ("3000/3024", "2026-12-31", "00:00 UTC on day 31", True),
        ("3000/3024", "2026-12-31", "00:00 UTC on day 1", False),
        ("3000/3024", "2026-12-01", "00:00 UTC on day 1", True),
        ("3000/3024", "2026-12-01", "00:00 UTC on day 31", False),
        ("2800/2824", "2027-03-01", "00:00 UTC on day 1", True),
        ("2800/2824", "2028-02-29", "00:00 UTC on day 29", True),
        # Without the stored end the day is not known.
        ("1900/1924", None, "00:00 UTC on day 20", False),
    ],
)
def test_a_period_that_ends_at_midnight_may_name_the_next_day(
    period: str, ends: str | None, until: str, right: bool
) -> None:
    taf = f"TAF TGPY 191100Z {period} 07010KT 9999 FEW020="
    # model_construct: the limits of SummaryText are not what is under test here.
    summary = SummaryText.model_construct(
        headline="Fine",
        now="Fine",
        next_hours=[f"Wind of 10 knots until {until}."],
        hazards=[],
    )
    taf_ends = (
        None if ends is None else datetime.fromisoformat(ends).replace(tzinfo=UTC)
    )
    reason = summary_check.rejection_reason(
        summary, taf=taf, metar=METAR, taf_ends=taf_ends
    )
    assert reason == (None if right else "number not in report")


def test_a_converted_unit_is_not_a_number_of_the_report() -> None:
    # 12 knots is about 14 mph; the model must not convert.
    summary = _summary(now="Wind 14 mph from 060 degrees.")
    assert (
        summary_check.rejection_reason(summary, taf=TAF, metar=METAR)
        == "number not in report"
    )


def test_visibility_in_metres_or_kilometres_is_allowed() -> None:
    taf = "TAF TGPY 191100Z 1912/2012 4000 SHRA="
    metar = "METAR TGPY 191600Z 3000 BR="
    for text in ("visibility 4 km", "visibility 4000 metres", "visibility 3 km"):
        summary = _summary(now=text, next_hours=[], headline="Mist")
        assert summary_check.rejection_reason(summary, taf=taf, metar=metar) is None


def test_thousands_separator_does_not_invent_a_number() -> None:
    summary = _summary(now="Scattered cloud at 10,000 feet, few at 1,800 feet.")
    assert summary_check.rejection_reason(summary, taf=TAF, metar=METAR) is None


def test_fingerprint_ignores_case_spacing_and_the_end_sign() -> None:
    same = summary_check.fingerprint(TAF.lower().replace(" ", "  "), METAR.rstrip("="))
    assert same == summary_check.fingerprint(TAF, METAR)
    assert same != summary_check.fingerprint(TAF, METAR.replace("06012", "06013"))


def test_every_fixture_report_yields_numbers_of_its_own() -> None:
    cases = json.loads(FIXTURES.read_text())
    assert len(cases) >= 10
    for case in cases:
        numbers = summary_check.allowed_numbers(case["taf"], case["metar"])
        assert len(numbers) > 3, case["name"]


def _reason(now: str, *, taf: str = TAF, metar: str = METAR) -> str | None:
    return summary_check.rejection_reason(_summary(now=now), taf=taf, metar=metar)


def test_cavok_allows_ten_kilometres() -> None:
    metar = "METAR TGPY 191600Z 06012KT CAVOK 28/23 Q1013 NOSIG="
    assert (
        _reason("Visibility 10 km or more, no significant cloud.", metar=metar) is None
    )
    assert _reason("Visibility 8 km.", metar=metar) == "number not in report"


def test_a_temperature_keeps_its_sign() -> None:
    metar = "METAR TGPY 191600Z 06012KT CAVOK M02/M05 Q1013="
    for text in (
        "-2 degrees Celsius",
        "minus 2 degrees Celsius",
        "Dew point -5 degrees Celsius",
    ):
        assert _reason(text, metar=metar) is None, text
    assert _reason("2 degrees Celsius", metar=metar) == "number not in report"
    assert _reason("28 degrees Celsius", metar=METAR) is None
    assert _reason("-28 degrees Celsius", metar=METAR) == "number not in report"


def test_a_number_must_belong_to_its_unit() -> None:
    metar = "METAR TGPY 191600Z 18012KT 9999 FEW018 28/23 Q1013="
    assert _reason("Wind from 180 degrees at 12 knots.", metar=metar) is None
    # 180 is the direction, not a speed; 12 is the speed, not a direction.
    assert _reason("Wind at 180 knots.", metar=metar) == "number not in report"
    assert _reason("Wind from 12 degrees.", metar=metar) == "number not in report"
    # 18 is a cloud code (hundreds of feet): neither a speed nor a height in feet.
    assert _reason("Wind at 18 knots.", metar=metar) == "number not in report"
    assert _reason("Cloud at 18 feet.", metar=metar) == "number not in report"
    assert _reason("Cloud at 1800 feet.", metar=metar) is None
    assert _reason("Pressure 28 hPa.", metar=metar) == "number not in report"
    assert _reason("Pressure 1013 hPa.", metar=metar) is None


def test_a_wind_of_100_kt_or_more_may_be_named() -> None:
    taf = TAF.replace("07010KT", "070P99GP99KT")
    fact = "Wind from 070 degrees at more than 99 knots."
    check = summary_check.rejection_reason
    assert check(_summary(now=fact), taf=taf, metar=METAR) is None
    assert check(_summary(now="Wind of 120 knots."), taf=taf, metar=METAR) is not None
