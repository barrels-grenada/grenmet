"""Score one day, and the measures over many: pure functions, no I/O.

The measures are those of WMO/TD-No. 1023, sections 4.3.1 and 4.3.2 (mean error, mean
absolute error, root mean square error, share within a range, the rain table and its
rates) and of the WMO joint working group on forecast verification research
(false alarm rate, Peirce score). The mean absolute error skill score against
persistence is that of ECMWF's Recommendations on the verification of local weather
forecasts (Nurmi, 2003). ``docs/operations/forecast-quality.md`` names them one by one.
"""

import math
from collections.abc import Sequence
from dataclasses import dataclass
from decimal import ROUND_HALF_UP, Decimal

from src.verification_sources import ForecastDay, ObservedDay

from .models import RainOutcome
from .taf.timeline import direction_gap

#: WMO Guide to Climatological Practices (WMO-No. 100): a rain day has 0.2 mm or more.
RAIN_DAY_MM = Decimal("0.2")
#: Number of the rules a row is scored with. Raise it when what is compared changes:
#: the nightly job then scores every older day again. 1: rain counted for the day it
#: was read, and the minimum was that of the night before the day. 2: rain counted for
#: the 24 hours before the reading, the minimum is the lowest of the day's own 24
#: hours, the night before it scored by itself; wind and persistence stored.
METHOD = 2
#: Temperature within this of the observation counts as right (WMO/TD-No. 1023, 4.3.1).
TEMPERATURE_WITHIN_C = 2.0
# ICAO Annex 3, Attachment B, as for the TAF scores. Written for aviation; for the
# public forecast they are this office's choice.
WIND_WITHIN_KT = 5.0
DIRECTION_WITHIN_DEG = 20
#: The direction counts only when the mean wind is above this.
DIRECTION_ABOVE_KT = 5
#: Hours of the day that must have an approved wind (this office's choice).
WIND_HOURS_MIN = 18
#: Fewer days than this say little about the forecast.
SMALL_SAMPLE_DAYS = 30
#: Hours the rain total (08:00 to 08:00) shares with the forecast day (07:00 to 07:00).
RAIN_SHARED_HOURS = 23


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
    if forecast is None or observed is None:
        return None
    # Match the stored temperatures: PostgreSQL numeric(4, 1) rounds ties away from zero.
    tenth = Decimal("0.1")
    return abs(
        forecast.quantize(tenth, rounding=ROUND_HALF_UP)
        - observed.quantize(tenth, rounding=ROUND_HALF_UP)
    )


def score_day(forecast: ForecastDay, observed: ObservedDay | None) -> DayScore:
    return DayScore(
        max_abs_error_c=_error(forecast.max_c, observed.max_c if observed else None),
        min_abs_error_c=_error(
            forecast.min_c, observed.day_min_c if observed else None
        ),
        rain_outcome=rain_outcome(
            forecast.rain_expected, observed.rain_mm if observed else None
        ),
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


def frequency_bias(counts: Counts) -> float | None:
    """Days rain was forecast over days it rained: above 1 is forecast too often."""
    total = counts.hits + counts.misses
    return None if total == 0 else (counts.hits + counts.false_alarms) / total


def false_alarm_rate(counts: Counts) -> float | None:
    """Probability of false detection: false alarms over days it stayed dry."""
    total = counts.false_alarms + counts.correct_negatives
    return None if total == 0 else counts.false_alarms / total


def peirce(counts: Counts) -> float | None:
    """Peirce skill score (Hanssen and Kuipers): hit rate minus false alarm rate."""
    hits, false = hit_rate(counts), false_alarm_rate(counts)
    return None if hits is None or false is None else hits - false


def count(outcomes: Sequence[RainOutcome | None]) -> Counts:
    return Counts(
        hits=outcomes.count(RainOutcome.HIT),
        misses=outcomes.count(RainOutcome.MISS),
        false_alarms=outcomes.count(RainOutcome.FALSE_ALARM),
        correct_negatives=outcomes.count(RainOutcome.CORRECT_NEGATIVE),
    )


def mean(values: Sequence[float]) -> float | None:
    return sum(values) / len(values) if values else None


def mean_absolute(errors: Sequence[float]) -> float | None:
    return mean([abs(error) for error in errors])


def rmse(errors: Sequence[float]) -> float | None:
    square = mean([error * error for error in errors])
    return None if square is None else math.sqrt(square)


def share_within(errors: Sequence[float], limit: float) -> float | None:
    return mean([float(abs(error) <= limit) for error in errors])


def skill(ours: float | None, reference: float | None) -> float | None:
    """1 is perfect, 0 no better than the reference; ``None`` when that had no error."""
    return None if ours is None or not reference else 1 - ours / reference


def signed(forecast: Decimal | None, observed: Decimal | None) -> float | None:
    """Forecast minus observed: positive is too high."""
    if forecast is None or observed is None:
        return None
    return float(forecast - observed)


def whole_wind(hours: int | None) -> bool:
    """Whether enough hours of the day have an approved wind to score it."""
    return hours is not None and hours >= WIND_HOURS_MIN


def forecast_wind(low: Decimal | None, high: Decimal | None) -> Decimal | None:
    """The upper end of the forecast range, or its single value. It is compared with
    the highest hourly wind: the range describes the stronger wind of the day."""
    return high if high is not None else low


def direction_right(
    ends: tuple[int | None, int | None],
    observed: int | None,
    mean_kt: Decimal | None,
) -> bool | None:
    """Whether the mean direction is in the forecast sector or within 20 degrees of
    it. ``None`` when it does not count: variable, light, not observed, or a sector of
    half the compass, which says nothing."""
    known = [end for end in ends if end is not None]
    if not known or observed is None or mean_kt is None:
        return None
    if mean_kt <= DIRECTION_ABOVE_KT:
        return None
    width = direction_gap(known[0], known[-1])
    if width >= 180:
        return None
    gaps = [direction_gap(end, observed) for end in known]
    inside = len(known) > 1 and sum(gaps) == width
    return inside or min(gaps) <= DIRECTION_WITHIN_DEG
