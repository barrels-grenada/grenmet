"""Score one day: pure functions, no I/O."""

from dataclasses import dataclass
from decimal import Decimal

from src.verification_sources import ForecastDay, ObservedDay

from .models import RainOutcome

#: WMO Guide to Climatological Practices (WMO-No. 100): a rain day has 0.2 mm or more.
RAIN_DAY_MM = Decimal("0.2")


@dataclass(frozen=True)
class DayScore:
    max_abs_error_c: Decimal | None
    min_abs_error_c: Decimal | None
    rain_outcome: RainOutcome | None


def rain_outcome(expected: bool | None, rain_mm: Decimal | None) -> RainOutcome | None:
    """Hit, miss, false alarm or correct negative; ``None`` when either is unknown.

    A day without a reported total is not a dry day."""
    if expected is None or rain_mm is None:
        return None
    rained = rain_mm >= RAIN_DAY_MM
    if expected:
        return RainOutcome.HIT if rained else RainOutcome.FALSE_ALARM
    return RainOutcome.MISS if rained else RainOutcome.CORRECT_NEGATIVE


def _error(forecast: Decimal | None, observed: Decimal | None) -> Decimal | None:
    return None if forecast is None or observed is None else abs(forecast - observed)


def score_day(forecast: ForecastDay, observed: ObservedDay | None) -> DayScore:
    if observed is None:
        return DayScore(None, None, None)
    return DayScore(
        max_abs_error_c=_error(forecast.max_c, observed.max_c),
        min_abs_error_c=_error(forecast.min_c, observed.min_c),
        rain_outcome=rain_outcome(forecast.rain_expected, observed.rain_mm),
    )


@dataclass(frozen=True)
class Counts:
    hits: int = 0
    misses: int = 0
    false_alarms: int = 0
    correct_negatives: int = 0


def hit_rate(counts: Counts) -> float | None:
    """Probability of detection: hits over days it rained."""
    total = counts.hits + counts.misses
    return None if total == 0 else counts.hits / total


def false_alarm_ratio(counts: Counts) -> float | None:
    """False alarms over days rain was forecast."""
    total = counts.hits + counts.false_alarms
    return None if total == 0 else counts.false_alarms / total


def csi(counts: Counts) -> float | None:
    """Critical success index: hits over every day rain was forecast or fell."""
    total = counts.hits + counts.misses + counts.false_alarms
    return None if total == 0 else counts.hits / total
