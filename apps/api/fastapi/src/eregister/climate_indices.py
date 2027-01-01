"""Core ETCCDI / Climpact indices from daily station values (#992, pure functions).

No I/O. A day is a ``DailyValue``; any element may be ``None`` (not reported).
Definitions and units follow the Climpact user guide, appendix A (table A1;
the missing-data limits are appendix E, question 3):
https://github.com/ARCCSS-extremes/climpact/blob/master/www/user_guide/Climpact_user_guide.md
Appendix A lists CDD, CWD and SDII as annual only; they are also given per month
here with the same formula, inside that month.

- TXx: highest daily maximum temperature (degC).
- TNn: lowest daily minimum temperature (degC).
- Rx1day: highest 1-day rainfall total (mm).
- R10mm: days with at least 10 mm.
- R20mm: days with at least 20 mm.
- PRCPTOT: total rain on wet days (1 mm or more); SDII: PRCPTOT divided by the
  number of wet days (None with no wet day).
- Rx5day: highest 5-day rain total over windows ENDING on a day of the period
  (ETCCDI RR_kj); the first four days may lie in the previous month or year,
  so the caller passes those days too. A window with a missing day or calendar
  gap has no total; the largest complete window is the value. The annual value
  therefore equals the highest monthly value.
- TXge30 / TXge35: days with daily maximum of at least 30 / 35 degC.
- TMm: mean of the daily mean temperature (TX + TN) / 2, on days with both.
- CDD / CWD: longest run of consecutive dry (under 1 mm) / wet (1 mm or more)
  days. The annual value counts a run in the year it ends (appendix E, question
  5); a monthly value looks only inside the month. A day with no rainfall total, or a gap in the calendar, ends a run: the
  register cannot say it was dry or wet.

An index with no usable input is ``None``, never zero.

Completeness (Climpact appendix E missing-data rule, applied to all thirteen): a
monthly value is missing when more than 3 days of the variable it needs are
missing in the month; an annual value when more than 15 days are missing in the
year or any month is missing for that variable. Variables: ``rain`` (all rain
indices), ``tx`` (TXx, TXge30, TXge35), ``tn`` (TNn), ``tm`` (TMm, days with
both). A withheld value is ``None`` and the variable is named in ``incomplete``.
"""

from calendar import monthrange
from collections.abc import Callable
from dataclasses import dataclass
from datetime import date, timedelta
from typing import Literal

WET_DAY_MM = 1.0
HEAVY_RAIN_MM = 10.0
VERY_HEAVY_RAIN_MM = 20.0
HOT_DAY_C = 30.0
VERY_HOT_DAY_C = 35.0
RX_WINDOW_DAYS = 5
MAX_MISSING_MONTH = 3
MAX_MISSING_YEAR = 15
ROUND_DIGITS = 2

IndexName = Literal[
    "txx",
    "tnn",
    "rx1day",
    "r10mm",
    "cdd",
    "cwd",
    "r20mm",
    "prcptot",
    "sdii",
    "rx5day",
    "txge30",
    "txge35",
    "tmm",
]


Variable = Literal["rain", "tx", "tn", "tm"]


@dataclass(frozen=True)
class DailyValue:
    day: date
    tx: float | None = None
    tn: float | None = None
    rain_mm: float | None = None


@dataclass(frozen=True)
class SeasonMetric:
    value: float | None
    days_counted: int
    days_expected: int
    incomplete_months: list[str]
    reason: str | None


def season_start(last_month: date) -> date:
    previous = (last_month.replace(day=1) - timedelta(days=1)).replace(day=1)
    return (previous - timedelta(days=1)).replace(day=1)


# The bulletin's completeness limits are our choice, pending GMS confirmation.
BULLETIN_MISSING_RAIN_DAYS_PER_MONTH = 0
BULLETIN_MISSING_TEMP_DAYS_PER_MONTH = 3


def compute_season(
    days: list[DailyValue], start: date, stop: date, *, ended: bool = True
) -> dict[str, SeasonMetric]:
    """Summarize observed rain and temperatures over three full months."""
    expected = (stop - start).days

    def metric(
        field: Literal["rain_mm", "tx", "tn"],
        label: str,
        limit: int,
        aggregate: Callable[[list[float]], float],
    ) -> SeasonMetric:
        if not ended:
            return SeasonMetric(
                None, 0, expected, [], "The review month has not ended."
            )
        values: list[float] = []
        incomplete = []
        missing = 0
        month = start
        while month < stop:
            length = monthrange(month.year, month.month)[1]
            after = month + timedelta(days=length)
            seen = [
                value
                for day in days
                if month <= day.day < after
                and (value := getattr(day, field)) is not None
            ]
            values.extend(seen)
            if length - len(seen) > limit:
                incomplete.append(month.isoformat()[:7])
                missing += length - len(seen)
            month = after
        reason = (
            f"{label} is missing on {missing} {'day' if missing == 1 else 'days'}."
            if incomplete
            else None
        )
        return SeasonMetric(
            None if incomplete else aggregate(values),
            len(values),
            expected,
            incomplete,
            reason,
        )

    return {
        "rainfall": metric(
            "rain_mm",
            "Rain",
            BULLETIN_MISSING_RAIN_DAYS_PER_MONTH,
            lambda rain: round(sum(rain), ROUND_DIGITS),
        ),
        "wet_days": metric(
            "rain_mm",
            "Rain",
            BULLETIN_MISSING_RAIN_DAYS_PER_MONTH,
            lambda rain: sum(v >= WET_DAY_MM for v in rain),
        ),
        "tmax": metric(
            "tx",
            "Tmax",
            BULLETIN_MISSING_TEMP_DAYS_PER_MONTH,
            lambda v: round(sum(v) / len(v), 1),
        ),
        "tmin": metric(
            "tn",
            "Tmin",
            BULLETIN_MISSING_TEMP_DAYS_PER_MONTH,
            lambda v: round(sum(v) / len(v), 1),
        ),
    }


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
    r20mm: int | None
    prcptot: float | None
    sdii: float | None
    rx5day: float | None
    txge30: int | None
    txge35: int | None
    tmm: float | None
    tx_days: int
    tn_days: int
    rain_days_reported: int
    tmm_days: int
    expected_days: int
    incomplete: list[Variable]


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


def r20mm(days: list[DailyValue]) -> int | None:
    valid = [d.rain_mm for d in days if d.rain_mm is not None]
    if not valid:
        return None
    return sum(1 for value in valid if value >= VERY_HEAVY_RAIN_MM)


def prcptot(days: list[DailyValue]) -> float | None:
    valid = [d.rain_mm for d in days if d.rain_mm is not None]
    if not valid:
        return None
    return round(sum(value for value in valid if value >= WET_DAY_MM), ROUND_DIGITS)


def sdii(days: list[DailyValue]) -> float | None:
    wet = [d.rain_mm for d in days if d.rain_mm is not None and d.rain_mm >= WET_DAY_MM]
    if not wet:
        return None
    return round(sum(wet) / len(wet), ROUND_DIGITS)


def rx5day(days: list[DailyValue], start: date, end: date) -> float | None:
    """Highest 5-day total over windows ending in [start, end] (days may reach back)."""
    by_day = {d.day: d.rain_mm for d in days if d.rain_mm is not None}
    best: float | None = None
    last = start
    while last <= end:
        window = [
            by_day.get(last - timedelta(days=offset))
            for offset in range(RX_WINDOW_DAYS)
        ]
        last += timedelta(days=1)
        if any(value is None for value in window):
            continue
        total = sum(value for value in window if value is not None)
        best = total if best is None else max(best, total)
    return None if best is None else round(best, ROUND_DIGITS)


def _tx_days_at_least(days: list[DailyValue], limit: float) -> int | None:
    valid = [d.tx for d in days if d.tx is not None]
    if not valid:
        return None
    return sum(1 for value in valid if value >= limit)


def txge30(days: list[DailyValue]) -> int | None:
    return _tx_days_at_least(days, HOT_DAY_C)


def txge35(days: list[DailyValue]) -> int | None:
    return _tx_days_at_least(days, VERY_HOT_DAY_C)


def tmm(days: list[DailyValue]) -> float | None:
    means = [(d.tx + d.tn) / 2 for d in days if d.tx is not None and d.tn is not None]
    if not means:
        return None
    return round(sum(means) / len(means), ROUND_DIGITS)


def _longest_run(
    days: list[DailyValue], *, wet: bool, period: tuple[date, date] | None = None
) -> int | None:
    """Longest run that ENDS inside ``period`` (all of ``days`` without one).

    Climpact counts a spell in the year it ends: days before the period belong
    to the run, and a run going on past its end counts later. None when the only
    spell days inside the period belong to such a later run.
    """
    ordered = sorted(
        ((d.day, d.rain_mm) for d in days if d.rain_mm is not None),
        key=lambda item: item[0],
    )
    if not ordered:
        return None
    start, end = period or (ordered[0][0], ordered[-1][0])
    if not any(start <= day <= end for day, _ in ordered):
        return None
    hits = [
        (day, rain >= WET_DAY_MM if wet else rain < WET_DAY_MM) for day, rain in ordered
    ]
    best = run = 0
    for index, (day, hit) in enumerate(hits):
        if not hit:
            run = 0
            continue
        previous = hits[index - 1] if index else None
        run = run + 1 if previous == (day - timedelta(days=1), True) else 1
        goes_on = index + 1 < len(hits) and hits[index + 1] == (
            day + timedelta(days=1),
            True,
        )
        if not goes_on and start <= day <= end:
            best = max(best, run)
    if best == 0 and any(hit and start <= day <= end for day, hit in hits):
        return None
    return best


def cdd(days: list[DailyValue], period: tuple[date, date] | None = None) -> int | None:
    return _longest_run(days, wet=False, period=period)


def cwd(days: list[DailyValue], period: tuple[date, date] | None = None) -> int | None:
    return _longest_run(days, wet=True, period=period)


def _has_both(day: DailyValue) -> bool:
    return day.tx is not None and day.tn is not None


def compute(
    days: list[DailyValue],
    start: date,
    end: date,
    *,
    max_missing: int,
    withheld: frozenset[Variable] = frozenset(),
    carry_spells: bool = False,
) -> Indices:
    """All indices for [start, end] (a month or a year).

    ``days`` may hold days before ``start`` (Rx5day windows reach back four
    days); every other index and every count uses only days inside the period.
    A variable with more than ``max_missing`` missing days, or named in
    ``withheld`` (an incomplete month for the annual value), publishes nothing.
    With ``carry_spells`` (the annual value) CDD and CWD count the spells ending
    in the period, using the days of ``days`` around it.
    """
    inside = [d for d in days if start <= d.day <= end]
    expected = (end - start).days + 1
    reported: dict[Variable, int] = {
        "rain": sum(1 for d in inside if d.rain_mm is not None),
        "tx": sum(1 for d in inside if d.tx is not None),
        "tn": sum(1 for d in inside if d.tn is not None),
        "tm": sum(1 for d in inside if _has_both(d)),
    }
    incomplete: list[Variable] = [
        variable
        for variable, seen in reported.items()
        if variable in withheld or expected - seen > max_missing
    ]
    rain_ok = "rain" not in incomplete
    tx_ok = "tx" not in incomplete
    tn_ok = "tn" not in incomplete
    tm_ok = "tm" not in incomplete
    hot, hot_on = txx(inside) if tx_ok else (None, None)
    cold, cold_on = tnn(inside) if tn_ok else (None, None)
    wettest, wettest_on = rx1day(inside) if rain_ok else (None, None)
    return Indices(
        txx=hot,
        txx_on=hot_on,
        tnn=cold,
        tnn_on=cold_on,
        rx1day=wettest,
        rx1day_on=wettest_on,
        r10mm=r10mm(inside) if rain_ok else None,
        cdd=cdd(days if carry_spells else inside, (start, end)) if rain_ok else None,
        cwd=cwd(days if carry_spells else inside, (start, end)) if rain_ok else None,
        r20mm=r20mm(inside) if rain_ok else None,
        prcptot=prcptot(inside) if rain_ok else None,
        sdii=sdii(inside) if rain_ok else None,
        rx5day=rx5day(days, start, end) if rain_ok else None,
        txge30=txge30(inside) if tx_ok else None,
        txge35=txge35(inside) if tx_ok else None,
        tmm=tmm(inside) if tm_ok else None,
        tx_days=reported["tx"],
        tn_days=reported["tn"],
        rain_days_reported=reported["rain"],
        tmm_days=reported["tm"],
        expected_days=expected,
        incomplete=incomplete,
    )
