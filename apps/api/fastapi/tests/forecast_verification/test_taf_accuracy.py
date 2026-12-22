"""ICAO accuracy, moderate rain and persistence in TAF verification (#4102).

Pure: no database and no network. The precipitation case is the worked example of the
Hong Kong Observatory's Technical Note 105, Appendix D.
"""

from collections.abc import Iterable
from datetime import UTC, date, datetime, timedelta

import pytest

from src.forecast_verification import taf_service
from src.forecast_verification.schemas_taf import TafSkill, TafVerification
from src.forecast_verification.taf.accuracy import AccuracyElement, visibility_range
from src.forecast_verification.taf.conditions import Exact, read_report
from src.verification_sources import IssuedTaf, ReportText

pytestmark = pytest.mark.no_db_reset

START = datetime(2026, 6, 18, tzinfo=UTC)
FAIR = "09010KT 9999 FEW018"


def _verify(
    taf: str,
    changes: Iterable[tuple[float, str]] = (),
    *,
    hours: int = 24,
    use_groups: bool = True,
    before: str = FAIR,
) -> TafVerification:
    """Score one TAF valid from ``START`` against half-hourly reports. ``changes`` are
    ``(hour, report)`` from which each report holds; ``before`` holds until the first."""
    end = START + timedelta(hours=hours)
    period = f"1800/{end - timedelta(hours=1):%d}{(end.hour or 24):02d}"
    issued = IssuedTaf(START - timedelta(hours=2), f"TAF TGPY 172200Z {period} {taf}")
    steps = sorted({-3.0: before, **dict(changes)}.items())
    times = sorted({*(h / 2 for h in range(-6, hours * 2)), *(at for at, _ in steps)})
    reports = []
    for at in times:
        body = next(text for since, text in reversed(steps) if since <= at)
        moment = START + timedelta(hours=at)
        reports.append(
            ReportText(moment, f"METAR TGPY {moment:%d%H%M}Z {body} 28/24 Q1013")
        )
    result = taf_service.score_texts(
        [issued], reports, until=end, use_groups=use_groups
    )
    return taf_service.summarise(
        result,
        aerodrome="TGPY",
        start=date(2026, 6, 18),
        end=date(2026, 6, 18),
        start_hour=None,
        use_groups=use_groups,
    )


def _within(found: TafVerification, element: AccuracyElement) -> tuple[float, float]:
    row = next(r for r in found.icao_accuracy if r.element is element)
    assert row.within_rate is not None
    return row.hours, row.within_rate


def test_the_worked_example_of_the_hong_kong_observatory() -> None:
    """1500 of 1800 minutes: a TEMPO that never came, a BECMG under way, an early end."""
    found = _verify(
        "09010KT 8000 FEW010 SCT020 BKN040 TEMPO 1803/1806 4000 RA "
        "BECMG 1809/1811 4000 RA FM181800 36010KT 9999 FEW010",
        [
            (8.75, "09010KT 4000 RA SCT010"),
            (10.5, FAIR),
            (12, "09010KT 4000 RA SCT010"),
            (20.25, FAIR),
        ],
        hours=30,
    )
    hours, rate = _within(found, AccuracyElement.PRECIPITATION)
    assert hours == 30
    assert rate == round(1500 / 1800, 3)


@pytest.mark.parametrize(
    ("called", "lowest", "highest"),
    [
        (300, 100, 500),
        (800, 600, 1000),
        (2200, 1500, 2900),  # the note's own example
        (3000, 2100, 3900),
        (5000, 3500, 7000),
        (10_000, 7000, 13_000),
    ],
)
def test_the_range_of_a_forecast_visibility(
    called: int, lowest: int, highest: int
) -> None:
    assert visibility_range(called) == (lowest, highest)


@pytest.mark.parametrize(
    ("element", "taf", "seen", "right"),
    [
        (AccuracyElement.WIND_DIRECTION, FAIR, "11010KT 9999 FEW018", True),
        (AccuracyElement.WIND_DIRECTION, FAIR, "12010KT 9999 FEW018", False),
        (
            AccuracyElement.WIND_DIRECTION,
            "35010KT 9999 FEW018",
            "01010KT 9999 FEW018",
            True,
        ),
        (AccuracyElement.WIND_SPEED, FAIR, "09015KT 9999 FEW018", True),
        (AccuracyElement.WIND_SPEED, FAIR, "09016KT 9999 FEW018", False),
        (AccuracyElement.VISIBILITY, FAIR, "09010KT 7000 FEW018", True),
        (AccuracyElement.VISIBILITY, FAIR, "09010KT 6000 FEW018", False),
        (AccuracyElement.VISIBILITY, "09010KT CAVOK", FAIR, True),
        # Light rain is not asked for; a thunderstorm always counts.
        (AccuracyElement.PRECIPITATION, FAIR, "09010KT 9999 -SHRA FEW018", True),
        (AccuracyElement.PRECIPITATION, FAIR, "09010KT 9999 SHRA FEW018", False),
        (AccuracyElement.PRECIPITATION, FAIR, "09010KT 9999 -TSRA FEW018CB", False),
        (AccuracyElement.PRECIPITATION, FAIR, "09010KT 9999 VCTS FEW018CB", True),
        # Below 1500 ft one category apart, above it BKN or OVC on both sides or none.
        (AccuracyElement.CLOUD_AMOUNT, FAIR, "09010KT 9999 FEW014 SCT020", True),
        (AccuracyElement.CLOUD_AMOUNT, FAIR, "09010KT 9999 SCT014", False),
        (AccuracyElement.CLOUD_AMOUNT, FAIR, "09010KT 9999 BKN018", False),
        (AccuracyElement.CLOUD_AMOUNT, FAIR, "09010KT 9999 FEW018 BKN050", True),
        (AccuracyElement.CLOUD_AMOUNT, FAIR, "09010KT 0400 FG VV001", False),
        (
            AccuracyElement.CLOUD_HEIGHT,
            "09010KT 9999 BKN008",
            "09010KT 9999 BKN009",
            True,
        ),
        (
            AccuracyElement.CLOUD_HEIGHT,
            "09010KT 9999 BKN008",
            "09010KT 9999 BKN010",
            False,
        ),
        (
            AccuracyElement.CLOUD_HEIGHT,
            "09010KT 9999 BKN020",
            "09010KT 9999 FEW010 BKN026",
            True,
        ),
        (
            AccuracyElement.CLOUD_HEIGHT,
            "09010KT 9999 BKN020",
            "09010KT 9999 BKN013",
            False,
        ),
    ],
)
def test_one_value_in_or_out_of_range(
    element: AccuracyElement, taf: str, seen: str, right: bool
) -> None:
    assert _within(_verify(taf, before=seen), element) == (24, float(right))


@pytest.mark.parametrize(
    ("element", "taf", "seen"),
    [
        # Light or variable wind has no direction to verify.
        (AccuracyElement.WIND_DIRECTION, FAIR, "20005KT 9999 FEW018"),
        (AccuracyElement.WIND_DIRECTION, FAIR, "VRB08KT 9999 FEW018"),
        (AccuracyElement.WIND_DIRECTION, "VRB03KT 9999 FEW018", FAIR),
        # A height needs BKN or OVC on both sides, and one of them below 5000 ft.
        (AccuracyElement.CLOUD_HEIGHT, "09010KT 9999 BKN020", FAIR),
        (AccuracyElement.CLOUD_HEIGHT, FAIR, "09010KT 9999 BKN020"),
        (AccuracyElement.CLOUD_HEIGHT, "09010KT 9999 BKN060", "09010KT 9999 OVC090"),
        # What the report does not say is not verified.
        (AccuracyElement.VISIBILITY, FAIR, "09010KT //// FEW018"),
        (AccuracyElement.CLOUD_AMOUNT, FAIR, "09010KT 9999 BKN///"),
    ],
)
def test_what_is_not_verified(element: AccuracyElement, taf: str, seen: str) -> None:
    found = _verify(taf, before=seen)
    row = next(r for r in found.icao_accuracy if r.element is element)
    assert (row.hours, row.within_rate) == (0, None)


def test_a_temporary_group_earns_at_most_half_its_period() -> None:
    taf = f"{FAIR} TEMPO 1806/1812 4000 SHRA"
    wet = "09010KT 4000 SHRA FEW018"
    # Two hours of the six: all right. All six: only half, it was not temporary.
    for wet_hours, wrong in ((2, 0), (6, 3)):
        found = _verify(taf, [(6, wet), (6 + wet_hours, FAIR)])
        for element in (AccuracyElement.PRECIPITATION, AccuracyElement.VISIBILITY):
            assert _within(found, element) == (24, round((24 - wrong) / 24, 3))
    # Never: a third of the period is lost, unless the groups are left out.
    assert _within(_verify(taf), AccuracyElement.PRECIPITATION) == (
        24,
        round(22 / 24, 3),
    )
    assert _within(_verify(taf, use_groups=False), AccuracyElement.PRECIPITATION) == (
        24,
        1,
    )
    # The group says nothing about the wind, which stays right throughout.
    assert _within(_verify(taf), AccuracyElement.WIND_SPEED) == (24, 1)


def test_two_groups_at_once_never_count_an_hour_twice() -> None:
    found = _verify(
        f"{FAIR} TEMPO 1806/1812 4000 SHRA PROB30 1808/1810 3000 +TSRA",
        [(8, "09010KT 4000 SHRA FEW018"), (9, FAIR)],
    )
    assert _within(found, AccuracyElement.PRECIPITATION) == (24, 1)


def test_the_exact_values_of_a_report() -> None:
    def exact(body: str) -> Exact:
        read = read_report(f"METAR TGPY 181200Z {body} 28/24 Q1013")
        assert read is not None
        return read.exact

    assert exact("09010KT 9999 SHRA FEW018CB BKN040") == Exact(
        10_000, precipitation=True, layers=((1, 1800), (3, 4000))
    )
    assert exact("09010KT CAVOK") == Exact(10_000, precipitation=False, layers=())
    assert exact("09010KT 0300 FG VV001") == Exact(
        300, precipitation=False, layers=((4, 100),)
    )
    assert exact("09010KT //// // //////") == Exact()


# --- moderate and heavy rain --------------------------------------------------------


def test_light_rain_is_rain_in_one_score_and_not_in_the_other() -> None:
    found = _verify(
        "09010KT 9999 SHRA FEW018",
        [(6, "09010KT 9999 -SHRA FEW018"), (12, "09010KT 6000 SHRA FEW018")],
        before="09010KT 9999 SHRA FEW018",
    )
    rain = next(w for w in found.overall.weather if w.phenomenon.value == "rain")
    assert (rain.hours_observed, rain.hours_hit, rain.false_alarm_hours) == (24, 24, 0)
    heavy = found.overall.moderate_rain
    assert (heavy.hours_observed, heavy.hours_hit, heavy.false_alarm_hours) == (
        18,
        18,
        6,
    )
    spans = {(p.from_hour, p.to_hour): p.score.moderate_rain for p in found.projections}
    assert spans[6, 12].false_alarm_hours == 6
    assert spans[12, 18].hours_hit == 6


def test_light_rain_that_was_forecast_is_no_forecast_of_moderate_rain() -> None:
    found = _verify("09010KT 9999 -SHRA FEW018", before="09010KT 9999 SHRA FEW018")
    heavy = found.overall.moderate_rain
    assert (heavy.hours_hit, heavy.hours_observed) == (0, 24)


# --- against persistence ------------------------------------------------------------


def _skill(found: TafVerification, element: str) -> TafSkill:
    return next(row for row in found.skill if row.element == element)


def test_a_taf_is_compared_with_the_report_known_at_its_issue() -> None:
    low = "09010KT 9999 BKN008"
    # Low cloud until 12Z. The TAF clears it at 06Z, the last report never does.
    found = _verify(
        "09010KT 9999 BKN008 FM180600 09010KT 9999 FEW018", [(12, FAIR)], before=low
    )
    row = _skill(found, "ceiling")
    assert (row.taf_rate, row.persistence_rate, row.skill) == (0.75, 0.5, 0.5)
    # Nothing left to gain where the last report was right all the time.
    assert _skill(found, "visibility").skill is None


def test_a_report_at_or_after_the_issue_is_not_known_yet() -> None:
    # The cloud lowers in the report of 22Z, the very minute of issue.
    found = _verify(FAIR, [(-2, "09010KT 9999 BKN008")])
    row = _skill(found, "ceiling")
    assert (row.taf_rate, row.persistence_rate) == (0, 0)


def test_without_a_report_before_the_issue_there_is_no_comparison() -> None:
    issued = IssuedTaf(START - timedelta(hours=2), f"TAF TGPY 172200Z 1800/1824 {FAIR}")
    reports = [
        ReportText(START + timedelta(hours=h), f"METAR TGPY 18{h:02d}00Z {FAIR}")
        for h in range(24)
    ]
    result = taf_service.score_texts(
        [issued], reports, until=START + timedelta(hours=24)
    )
    assert result.persistence.ceiling.total() == 0
    assert result.overall().ceiling.total() == 24 * 12
