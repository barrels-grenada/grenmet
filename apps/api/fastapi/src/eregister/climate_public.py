"""Public climate indices for MBIA (78958) from the register (#992, first slice).

Daily values follow the month summary: one UTC date per reading, the 24 h
rainfall total of the section 3 report (highest of the day), Tx and Tn as keyed
in section 3 (highest and lowest of the day). Spot air temperatures are not
used: they would understate TXx and overstate TNn. Which hours count is the
rule of ``public.PUBLIC_ROW`` (#3041): accepted hours and historical archive
records, plus imported hours not yet accepted (the year is then provisional); a
keyed draft, a rejected hour and a correction not yet accepted do not count.
"""

from bisect import bisect_left, bisect_right
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

from . import climate_cache, database, public
from .cl1_import import IMPORT_NOTE_PREFIX
from .climate_indices import (
    MAX_MISSING_MONTH,
    MAX_MISSING_YEAR,
    RX_WINDOW_DAYS,
    WET_DAY_MM,
    DailyValue,
    Indices,
    compute,
    compute_season,
    season_start,
)
from .schemas import (
    ClimateIndices,
    ClimateIndicesRecordYear,
    ClimateIndicesYear,
    ClimateSeasonMetric,
    ClimateSeasonSummary,
)

_ROWS_TEMPLATE = """
    SELECT DISTINCT
           date_trunc('hour', o.observed_at, 'UTC') AS observed_at,
           %PUBLIC_STATE% NOT IN ('accepted', 'historical') AS pending,
           v.s3_max_temp, v.s3_min_temp, v.s3_rainfall_24h
    FROM register_observations o
    CROSS JOIN LATERAL (
      SELECT CASE WHEN jsonb_typeof(o.body -> 'workbook') = 'object'
                  THEN o.body -> 'workbook' ELSE o.body END AS wb
    ) w
    CROSS JOIN LATERAL (
      SELECT CASE WHEN jsonb_typeof(wb -> 's3_max_temp') = 'string'
                  THEN wb ->> 's3_max_temp' END AS s3_max_temp,
             CASE WHEN jsonb_typeof(wb -> 's3_min_temp') = 'string'
                  THEN wb ->> 's3_min_temp' END AS s3_min_temp,
             CASE WHEN jsonb_typeof(wb -> 's3_rainfall_24h') = 'string'
                  THEN wb ->> 's3_rainfall_24h' END AS s3_rainfall_24h
    ) v
    WHERE o.kind = 'SYNOP'
      AND o.station_id = :station
      AND %PUBLIC_ROW%
      AND o.observed_at >= :start AND o.observed_at < :stop
      AND COALESCE(
        NULLIF(btrim(v.s3_max_temp), ''),
        NULLIF(btrim(v.s3_min_temp), ''),
        NULLIF(btrim(v.s3_rainfall_24h), '')
      ) IS NOT NULL
    ORDER BY observed_at
    """
_ROWS_SQL = public.public_query(_ROWS_TEMPLATE)
_STAFF_ROWS_SQL = public.public_query(
    _ROWS_TEMPLATE.replace(
        "%PUBLIC_ROW%", "(%PUBLIC_ROW% OR o.state IN ('draft', 'qc_pending'))"
    )
)


def climate_day(observed_at: datetime) -> date:
    """The day a reading belongs to: its UTC date. GMS's rule; change it here."""
    return observed_at.astimezone(UTC).date()


def _field(workbook: dict[str, Any], key: str) -> str:
    value = workbook.get(key)
    return value.strip() if isinstance(value, str) else ""


# The oldest year the route accepts.
FIRST_YEAR = 1900
ONE_DAY = timedelta(days=1)

# 24 h total from the group, read as on the other public pages.
rain_total_mm = public.rain_24h_mm


def day_temperatures(
    highs: list[float], lows: list[float]
) -> tuple[float | None, float | None]:
    """A day's Tx and Tn: highest and lowest keyed; one reading is enough.

    What makes a complete temperature day is GMS's rule; change it here.
    """
    return max(highs, default=None), min(lows, default=None)


def daily_values(rows: list[tuple[datetime, dict[str, Any]]]) -> list[DailyValue]:
    """One value per climate day: Tx, Tn and the highest 24 h rainfall."""
    highs: dict[date, list[float]] = {}
    lows: dict[date, list[float]] = {}
    rain: dict[date, float] = {}
    for observed_at, workbook in rows:
        day = climate_day(observed_at)
        high = public.temperature(_field(workbook, "s3_max_temp"))
        low = public.temperature(_field(workbook, "s3_min_temp"))
        total = rain_total_mm(_field(workbook, "s3_rainfall_24h"))
        if high is not None:
            highs.setdefault(day, []).append(high)
        if low is not None:
            lows.setdefault(day, []).append(low)
        if total is not None:
            rain[day] = max(rain.get(day, total), total)
    return [
        DailyValue(
            day,
            *day_temperatures(highs.get(day, []), lows.get(day, [])),
            rain_mm=rain.get(day),
        )
        for day in sorted(highs.keys() | lows.keys() | rain.keys())
    ]


def _read(period: str, indices: Indices) -> ClimateIndices:
    return ClimateIndices(period=period, **indices.__dict__)


def _year_indices(
    year: int, days: list[DailyValue], provisional: bool, to_date: bool = False
) -> ClimateIndicesYear:
    months = []
    for m in range(1, 13):
        first = date(year, m, 1)
        last = (date(year + 1, 1, 1) if m == 12 else date(year, m + 1, 1)) - timedelta(
            days=1
        )
        months.append(
            _read(
                f"{year:04d}-{m:02d}",
                compute(days, first, last, max_missing=MAX_MISSING_MONTH),
            )
        )
    withheld = frozenset(v for month in months for v in month.incomplete)
    annual = compute(
        days,
        date(year, 1, 1),
        date(year, 12, 31),
        max_missing=MAX_MISSING_YEAR,
        withheld=withheld,
        carry_spells=True,
    )
    return ClimateIndicesYear(
        station_id=public.MBIA_STATION,
        year=year,
        annual=_read(f"{year:04d}", annual),
        months=months,
        provisional=provisional,
        to_date=to_date,
    )


async def _rows(
    session: AsyncSession, start: datetime, stop: datetime, *, staff: bool = False
) -> list[Any]:
    # The lower limit keeps a misdated reading (year 1, say) out of the date maths.
    result = await session.execute(
        _STAFF_ROWS_SQL if staff else _ROWS_SQL,
        {
            "station": public.MBIA_STATION,
            "import_mark": IMPORT_NOTE_PREFIX,
            "start": start
            if staff
            else max(start, datetime(FIRST_YEAR, 1, 1, tzinfo=UTC)),
            "stop": stop,
        },
    )
    return list(result.mappings().all())


def _daily(records: list[Any]) -> list[DailyValue]:
    return daily_values(
        [
            (
                r["observed_at"],
                {k: r[k] for k in ("s3_max_temp", "s3_min_temp", "s3_rainfall_24h")},
            )
            for r in records
        ]
    )


async def season_summary(
    session: AsyncSession, month: str, now: datetime
) -> ClimateSeasonSummary:
    _, last, stop = public.month_bounds(month, now)
    start = season_start(last.date())
    ended = stop <= now
    start_at = datetime.combine(start, time.min, UTC)
    # Even before the month ends, surface register failures rather than a blank result.
    records = await _rows(session, start_at, stop if ended else start_at, staff=True)
    values = compute_season(
        _daily([row for row in records if not row["pending"]]),
        start,
        stop.date(),
        ended=ended,
    )
    return ClimateSeasonSummary(
        period_start=start,
        period_end=stop.date() - ONE_DAY,
        provisional=any(row["pending"] for row in records),
        **{
            key: ClimateSeasonMetric.model_validate(value, from_attributes=True)
            for key, value in values.items()
        },
    )


@dataclass(frozen=True)
class _Pending:
    """Days with a reading that is not accepted yet, and those with a rain total."""

    days: set[date]
    rain_days: set[date]


def _lookback(year: int) -> date:
    # Rx5day windows ending in the first days reach into the previous year.
    return date(year, 1, 1) - timedelta(days=RX_WINDOW_DAYS - 1)


def _spell_days(year: int, days: list[DailyValue]) -> set[date]:
    """The days outside ``year`` whose rain decides a spell of that year.

    A spell counts in the year it ends. So these are the days of a spell that runs
    into the year, with the day that broke it, and 1 January after, which says
    whether the spell of 31 December ends there.
    """
    wet = {d.day: d.rain_mm >= WET_DAY_MM for d in days if d.rain_mm is not None}
    first, after = date(year, 1, 1), date(year + 1, 1, 1)
    found = {after} if after in wet and after - ONE_DAY in wet else set()
    day = first - ONE_DAY
    while first in wet and day in wet:
        found.add(day)
        if wet[day] != wet[first]:
            break
        day -= ONE_DAY
    return found


def _summary(
    year: int, days: list[DailyValue], pending: _Pending, today: date
) -> ClimateIndicesYear:
    """One year from ``days`` (sorted). A dry or wet spell counts in the year it
    ends, so the year before and 1 January after are read too."""
    first = bisect_left(days, date(year - 1, 1, 1), key=lambda d: d.day)
    last = bisect_right(days, date(year + 1, 1, 1), key=lambda d: d.day)
    summary = _year_indices(
        year,
        days[first:last],
        any(_lookback(year) <= day <= date(year, 12, 31) for day in pending.days),
        year >= today.year,
    )
    if "rain" not in summary.annual.incomplete and not pending.rain_days.isdisjoint(
        _spell_days(year, days[first:last])
    ):
        summary.provisional = True
    return summary


def _pending(records: list[Any]) -> _Pending:
    waiting = [r for r in records if r["pending"]]
    return _Pending(
        days={climate_day(r["observed_at"]) for r in waiting},
        rain_days={
            climate_day(r["observed_at"])
            for r in waiting
            if rain_total_mm((r["s3_rainfall_24h"] or "").strip()) is not None
        },
    )


def _one_year(year: int, records: list[Any], today: date) -> ClimateIndicesYear | None:
    """The asked year from its rows (CPU work, no I/O)."""
    days = _daily(records)
    if not any(d.day.year == year for d in days):
        return None
    return _summary(year, days, _pending(records), today)


async def climate_year(
    session: AsyncSession, year: int, now: datetime
) -> ClimateIndicesYear | None:
    now = now.astimezone(UTC)
    if not FIRST_YEAR <= year <= now.year:
        return None
    # A reading timed in the future is a typo (same guard as the month summary).
    stop = min(datetime(year + 1, 1, 2, tzinfo=UTC), now + timedelta(minutes=15))
    records = await _rows(session, datetime(year - 1, 1, 1, tzinfo=UTC), stop)
    return await run_in_threadpool(_one_year, year, records, climate_day(now))


def _record_years(records: list[Any], today: date) -> list[ClimateIndicesRecordYear]:
    """Whole-year values of every year with readings (CPU work, no I/O)."""
    days = _daily(records)
    pending = _pending(records)
    years: list[ClimateIndicesRecordYear] = []
    for year in sorted({d.day.year for d in days}):
        summary = _summary(year, days, pending, today)
        years.append(
            ClimateIndicesRecordYear(
                year=year,
                annual=summary.annual,
                provisional=summary.provisional,
                to_date=summary.to_date,
            )
        )
    return years


async def climate_years(now: datetime) -> list[ClimateIndicesRecordYear]:
    """``years`` of the response, cached for all requests (``climate_cache``).

    The shared calculation opens its own session, so it can outlive the request
    that started it. Raises ``climate_cache.YearsUnavailableError``.
    """

    async def build() -> list[ClimateIndicesRecordYear]:
        session = database.create_session()
        if session is None:
            raise climate_cache.YearsUnavailableError
        async with session:
            records = await _rows(
                session,
                datetime(FIRST_YEAR, 1, 1, tzinfo=UTC),
                now.astimezone(UTC) + timedelta(minutes=15),
            )
        return await run_in_threadpool(_record_years, records, climate_day(now))

    return await climate_cache.cached_years(build)
