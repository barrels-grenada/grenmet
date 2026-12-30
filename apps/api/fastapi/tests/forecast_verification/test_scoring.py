"""Forecast verification scoring (#4102): errors, rain contingency and the rates."""

from datetime import UTC, date, datetime
from decimal import Decimal

import pytest

from src.forecast_verification import scoring
from src.forecast_verification.models import RainOutcome
from src.verification_sources import ForecastDay, ObservedDay

DAY = date(2026, 12, 10)


def forecast(
    max_c: str | None = "31", min_c: str | None = "24", rain: bool | None = True
) -> ForecastDay:
    return ForecastDay(
        day=DAY,
        product_id="00000000-0000-0000-0000-000000000001",
        revision=2,
        published_at=datetime(2026, 12, 9, 22, 0, tzinfo=UTC),
        max_c=None if max_c is None else Decimal(max_c),
        min_c=None if min_c is None else Decimal(min_c),
        rain_expected=rain,
    )


def observed(
    max_c: str | None = "30.2", min_c: str | None = "22.0", rain: str | None = "1.4"
) -> ObservedDay:
    return ObservedDay(
        day=DAY,
        max_c=None if max_c is None else Decimal(max_c),
        min_c=None if min_c is None else Decimal(min_c),
        rain_mm=None if rain is None else Decimal(rain),
        day_min_c=Decimal("25.5"),
    )


def test_errors_are_absolute_and_in_tenths() -> None:
    scored = scoring.score_day(forecast(), observed())
    assert scored.max_abs_error_c == Decimal("0.8")
    # Against the lowest of the day's own 24 hours, never the night before it.
    assert scored.min_abs_error_c == Decimal("1.5")
    assert scored.rain_outcome is RainOutcome.HIT


@pytest.mark.parametrize(
    ("expected", "rain_mm", "outcome"),
    [
        (True, "0.2", RainOutcome.HIT),
        (True, "0.1", RainOutcome.FALSE_ALARM),
        (True, "0", RainOutcome.FALSE_ALARM),
        (False, "0.2", RainOutcome.MISS),
        (False, "0", RainOutcome.CORRECT_NEGATIVE),
    ],
)
def test_rain_contingency_cells(
    expected: bool, rain_mm: str, outcome: RainOutcome
) -> None:
    assert scoring.rain_outcome(expected, Decimal(rain_mm)) is outcome


def test_an_unknown_side_is_not_scored() -> None:
    # No reported total is not a dry day; no forecast call is not a "no".
    assert scoring.rain_outcome(True, None) is None
    assert scoring.rain_outcome(None, Decimal("5")) is None
    gap = scoring.score_day(forecast(max_c=None), None)
    assert gap == scoring.DayScore(None, None, None)


def test_no_observation_scores_nothing() -> None:
    none = scoring.DayScore(None, None, None)
    assert scoring.score_day(forecast(), None) == none


def test_rates_and_their_empty_denominators() -> None:
    counts = scoring.Counts(hits=6, misses=2, false_alarms=3, correct_negatives=9)
    assert scoring.hit_rate(counts) == 0.75
    assert scoring.false_alarm_ratio(counts) == pytest.approx(3 / 9)
    assert scoring.csi(counts) == pytest.approx(6 / 11)
    empty = scoring.Counts(correct_negatives=4)
    assert scoring.hit_rate(empty) is None
    assert scoring.false_alarm_ratio(empty) is None
    assert scoring.csi(empty) is None


def test_the_rain_measures_of_the_joint_working_group() -> None:
    # Finley's tornado forecasts, the worked example of the WMO joint working group.
    counts = scoring.Counts(hits=28, misses=23, false_alarms=72, correct_negatives=2680)
    assert scoring.frequency_bias(counts) == pytest.approx(100 / 51)
    assert scoring.false_alarm_rate(counts) == pytest.approx(72 / 2752)
    assert scoring.peirce(counts) == pytest.approx(0.523, abs=0.001)
    assert scoring.csi(counts) == pytest.approx(0.228, abs=0.001)
    # Never a dry day: nothing to be wrong about, so no score.
    wet = scoring.Counts(hits=3, misses=1)
    assert scoring.false_alarm_rate(wet) is None
    assert scoring.peirce(wet) is None
    assert scoring.frequency_bias(scoring.Counts(false_alarms=2)) is None


def test_the_measures_of_a_value() -> None:
    errors = [2.0, -1.0, 0.0, 3.0]
    assert scoring.mean(errors) == 1.0
    assert scoring.mean_absolute(errors) == 1.5
    assert scoring.rmse(errors) == pytest.approx(3.5**0.5)
    assert scoring.share_within(errors, 2.0) == 0.75
    assert scoring.skill(1.5, 2.0) == 0.25
    assert scoring.skill(3.0, 2.0) == -0.5
    assert scoring.skill(1.0, 0.0) is None
    assert scoring.mean([]) is scoring.rmse([]) is scoring.share_within([], 2) is None


@pytest.mark.parametrize(
    ("ends", "observed_deg", "mean_kt", "right"),
    [
        ((90, None), 110, "10", True),
        ((90, None), 111, "10", False),
        ((45, 113), 80, "10", True),  # inside
        ((45, 113), 25, "10", True),
        ((45, 113), 24, "10", False),
        ((338, 23), 5, "10", True),  # over the north
        ((338, 23), 180, "10", False),
        ((90, 270), 180, "10", None),  # half the compass says nothing
        ((90, None), 200, "5", None),  # light
        ((None, None), 90, "10", None),  # variable
        ((90, None), None, "10", None),
        ((90, None), 90, None, None),
    ],
)
def test_the_direction_is_right_in_the_sector_or_twenty_degrees_from_it(
    ends: tuple[int | None, int | None],
    observed_deg: int | None,
    mean_kt: str | None,
    right: bool | None,
) -> None:
    mean = None if mean_kt is None else Decimal(mean_kt)
    assert scoring.direction_right(ends, observed_deg, mean) is right


def test_the_upper_end_of_the_range_is_the_forecast_wind() -> None:
    assert scoring.forecast_wind(Decimal(10), Decimal(15)) == 15
    assert scoring.forecast_wind(Decimal(10), None) == 10
    assert scoring.forecast_wind(None, None) is None
    assert scoring.whole_wind(18)
    assert not scoring.whole_wind(17)
    assert not scoring.whole_wind(None)
