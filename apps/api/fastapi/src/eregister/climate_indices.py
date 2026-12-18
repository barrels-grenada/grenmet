"""Core ETCCDI / Climpact indices from daily station values (#992, pure functions).

No I/O. A day is a ``DailyValue``; any element may be ``None`` (not reported).
Definitions follow the ETCCDI list used by Climpact:

- TXx: highest daily maximum temperature (degC).
- TNn: lowest daily minimum temperature (degC).
- Rx1day: highest 1-day rainfall total (mm).
- R10mm: days with at least 10 mm.
- CDD / CWD: longest run of consecutive dry (under 1 mm) / wet (1 mm or more)
  days. A day with no rainfall total, or a gap in the calendar, ends a run: the
  register cannot say it was dry or wet.

An index with no usable input is ``None``, never zero.
"""

from dataclasses import dataclass
from datetime import date, timedelta
from typing import Literal

WET_DAY_MM = 1.0
HEAVY_RAIN_MM = 10.0

IndexName = Literal["txx", "tnn", "rx1day", "r10mm", "cdd", "cwd"]


@dataclass(frozen=True)
class DailyValue:
    day: date
    tx: float | None = None
    tn: float | None = None
    rain_mm: float | None = None


@dataclass(frozen=True)
class Indices:
    txx: float | None
    txx_on: date | None
    tnn: float | None
    tnn_on: date | None
    rx1day: float | None
    rx1day_on: date | None
    r10mm: int | None
    cdd: int | None
    cwd: int | None
    tx_days: int
    tn_days: int
    rain_days_reported: int


def txx(days: list[DailyValue]) -> tuple[float | None, date | None]:
    valid = [(d.tx, d.day) for d in days if d.tx is not None]
    if not valid:
        return None, None
    top = max(value for value, _ in valid)
    return top, min(day for value, day in valid if value == top)


def tnn(days: list[DailyValue]) -> tuple[float | None, date | None]:
    valid = [(d.tn, d.day) for d in days if d.tn is not None]
    if not valid:
        return None, None
    low = min(value for value, _ in valid)
    return low, min(day for value, day in valid if value == low)


def rx1day(days: list[DailyValue]) -> tuple[float | None, date | None]:
    valid = [(d.rain_mm, d.day) for d in days if d.rain_mm is not None]
    if not valid:
        return None, None
    top = max(value for value, _ in valid)
    return top, min(day for value, day in valid if value == top)


def r10mm(days: list[DailyValue]) -> int | None:
    valid = [d.rain_mm for d in days if d.rain_mm is not None]
    if not valid:
        return None
    return sum(1 for value in valid if value >= HEAVY_RAIN_MM)


def _longest_run(days: list[DailyValue], *, wet: bool) -> int | None:
    ordered = sorted(
        ((d.day, d.rain_mm) for d in days if d.rain_mm is not None),
        key=lambda item: item[0],
    )
    if not ordered:
        return None
    best = run = 0
    previous: date | None = None
    for day, rain in ordered:
        hit = rain >= WET_DAY_MM if wet else rain < WET_DAY_MM
        consecutive = previous is not None and day == previous + timedelta(days=1)
        run = run + 1 if hit and run and consecutive else (1 if hit else 0)
        best = max(best, run)
        previous = day
    return best


def cdd(days: list[DailyValue]) -> int | None:
    return _longest_run(days, wet=False)


def cwd(days: list[DailyValue]) -> int | None:
    return _longest_run(days, wet=True)


def compute(days: list[DailyValue]) -> Indices:
    """All indices for one period (the caller picks the days: a month or a year)."""
    hot, hot_on = txx(days)
    cold, cold_on = tnn(days)
    wettest, wettest_on = rx1day(days)
    return Indices(
        txx=hot,
        txx_on=hot_on,
        tnn=cold,
        tnn_on=cold_on,
        rx1day=wettest,
        rx1day_on=wettest_on,
        r10mm=r10mm(days),
        cdd=cdd(days),
        cwd=cwd(days),
        tx_days=sum(1 for d in days if d.tx is not None),
        tn_days=sum(1 for d in days if d.tn is not None),
        rain_days_reported=sum(1 for d in days if d.rain_mm is not None),
    )
