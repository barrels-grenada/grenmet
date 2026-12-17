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
    max_c: str | None = "30.2", min_c: str | None = "25.5", rain: str | None = "1.4"
) -> ObservedDay:
    return ObservedDay(
        day=DAY,
        max_c=None if max_c is None else Decimal(max_c),
        min_c=None if min_c is None else Decimal(min_c),
        rain_mm=None if rain is None else Decimal(rain),
    )


def test_errors_are_absolute_and_in_tenths() -> None:
    scored = scoring.score_day(forecast(), observed())
    assert scored.max_abs_error_c == Decimal("0.8")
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
    gap = scoring.score_day(forecast(max_c=None), observed(min_c=None, rain=None))
    assert gap == scoring.DayScore(None, None, None)


def test_no_observation_scores_nothing() -> None:
    assert scoring.score_day(forecast(), None) == scoring.DayScore(None, None, None)


def test_rates_and_their_empty_denominators() -> None:
    counts = scoring.Counts(hits=6, misses=2, false_alarms=3, correct_negatives=9)
    assert scoring.hit_rate(counts) == 0.75
    assert scoring.false_alarm_ratio(counts) == pytest.approx(3 / 9)
    assert scoring.csi(counts) == pytest.approx(6 / 11)
    empty = scoring.Counts(correct_negatives=4)
    assert scoring.hit_rate(empty) is None
    assert scoring.false_alarm_ratio(empty) is None
    assert scoring.csi(empty) is None
