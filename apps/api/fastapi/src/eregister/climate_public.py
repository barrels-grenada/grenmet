"""Public climate indices for MBIA (78958) from the register (#992, first slice).

Daily values follow the month summary: one UTC date per reading, the 24 h
rainfall total of the section 3 report (highest of the day), Tx and Tn as keyed
in section 3 (highest and lowest of the day). Spot air temperatures are not
used: they would understate TXx and overstate TNn. Rejected and superseded
readings are ignored; historical archive records count.
"""

from datetime import UTC, date, datetime, time, timedelta
from typing import Any

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

from . import climate_cache, public
from .climate_indices import (
    MAX_MISSING_MONTH,
    MAX_MISSING_YEAR,
    RX_WINDOW_DAYS,
    DailyValue,
    Indices,
    compute,
)
from .code_tables import FOUR_DIGIT_GROUP, THREE_DIGIT_GROUP
from .schemas import ClimateIndices, ClimateIndicesRecordYear, ClimateIndicesYear

_ROWS_SQL = text(
    """
    SELECT DISTINCT
           date_trunc('hour', o.observed_at, 'UTC') AS observed_at,
           o.state NOT IN ('accepted', 'historical') AS pending,
           wb ->> 's3_max_temp' AS s3_max_temp,
           wb ->> 's3_min_temp' AS s3_min_temp,
           wb ->> 's3_rainfall_24h' AS s3_rainfall_24h
    FROM register_observations o
    CROSS JOIN LATERAL (
      SELECT CASE WHEN jsonb_typeof(o.body -> 'workbook') = 'object'
                  THEN o.body -> 'workbook' ELSE o.body END AS wb
    ) w
    WHERE o.kind = 'SYNOP'
      AND o.station_id = :station
      AND o.state NOT IN ('rejected', 'superseded')
      AND o.observed_at >= :start AND o.observed_at < :stop
      AND NOT EXISTS (
        SELECT 1 FROM register_observations newer
        WHERE newer.supersedes_id = o.id AND newer.state <> 'rejected'
      )
    ORDER BY observed_at
    """
)


def climate_day(observed_at: datetime) -> date:
    """The day a reading belongs to: its UTC date. GMS's rule; change it here."""
    return observed_at.astimezone(UTC).date()


def _field(workbook: dict[str, Any], key: str) -> str:
    value = workbook.get(key)
    return str(value).strip() if value is not None else ""


# The oldest year the route accepts.
FIRST_YEAR = 1900
# The same ranges the month summary SQL accepts.
MAX_DAILY_RAIN_MM = 1000.0


def rain_total_mm(raw: str) -> float | None:
    """24 h total from the group: 4 digits in tenths, 3 digits RRR, or plain mm."""
    if raw.isdigit() and len(raw) == FOUR_DIGIT_GROUP:
        value = public.rain_24h_mm(raw)
    elif raw.isdigit() and len(raw) == THREE_DIGIT_GROUP:
        value = public.rain(raw)[0]
    else:
        value = public.rain_24h_mm(raw)
    if value is None or not 0 <= value <= MAX_DAILY_RAIN_MM:
        return None
    return value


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
    year: int, days: list[DailyValue], provisional: bool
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
    )
    return ClimateIndicesYear(
        station_id=public.MBIA_STATION,
        year=year,
        annual=_read(f"{year:04d}", annual),
        months=months,
        provisional=provisional,
    )


async def _rows(session: AsyncSession, start: datetime, stop: datetime) -> list[Any]:
    # The lower limit keeps a misdated reading (year 1, say) out of the date maths.
    result = await session.execute(
        _ROWS_SQL,
        {
            "station": public.MBIA_STATION,
            "start": max(start, datetime(FIRST_YEAR, 1, 1, tzinfo=UTC)),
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


def _days_of(records: list[Any]) -> set[date]:
    return {climate_day(r["observed_at"]) for r in records}


def _lookback(year: int) -> date:
    # Rx5day windows ending in the first days reach into the previous year.
    return date(year, 1, 1) - timedelta(days=RX_WINDOW_DAYS - 1)


async def climate_year(
    session: AsyncSession, year: int, now: datetime
) -> ClimateIndicesYear | None:
    now = now.astimezone(UTC)
    if not FIRST_YEAR <= year <= now.year:
        return None
    start = datetime.combine(_lookback(year), time(), UTC)
    # A reading timed in the future is a typo (same guard as the month summary).
    stop = min(datetime(year + 1, 1, 1, tzinfo=UTC), now + timedelta(minutes=15))
    records = await _rows(session, start, stop)
    if not any(day.year == year for day in _days_of(records)):
        return None
    return _year_indices(year, _daily(records), any(r["pending"] for r in records))


def _record_years(records: list[Any]) -> list[ClimateIndicesRecordYear]:
    """Whole-year values of every year with readings (CPU work, no I/O)."""
    days = _daily(records)
    pending = _days_of([r for r in records if r["pending"]])
    years: list[ClimateIndicesRecordYear] = []
    for year in sorted({day.year for day in _days_of(records)}):
        first, last = _lookback(year), date(year, 12, 31)
        summary = _year_indices(
            year,
            [d for d in days if first <= d.day <= last],
            any(first <= day <= last for day in pending),
        )
        years.append(
            ClimateIndicesRecordYear(
                year=year, annual=summary.annual, provisional=summary.provisional
            )
        )
    return years


async def climate_years(
    session: AsyncSession, now: datetime
) -> list[ClimateIndicesRecordYear]:
    """``years`` of the response, cached for all requests (``climate_cache``)."""

    async def build() -> list[ClimateIndicesRecordYear]:
        records = await _rows(
            session,
            datetime(FIRST_YEAR, 1, 1, tzinfo=UTC),
            now.astimezone(UTC) + timedelta(minutes=15),
        )
        return await run_in_threadpool(_record_years, records)

    return await climate_cache.cached_years(build)
