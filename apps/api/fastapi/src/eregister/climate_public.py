"""Public climate indices for MBIA (78958) from the register (#992, first slice).

Daily values follow the month summary: one UTC date per reading, the 24 h
rainfall total of the section 3 report (highest of the day), Tx and Tn as keyed
in section 3 (highest and lowest of the day). Spot air temperatures are not
used: they would understate TXx and overstate TNn. Rejected and superseded
readings are ignored; historical archive records count.
"""

from datetime import UTC, date, datetime, timedelta
from typing import Any

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from . import public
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
           (o.observed_at AT TIME ZONE 'UTC')::date AS day,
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
      AND o.observed_at < :stop
      AND NOT EXISTS (
        SELECT 1 FROM register_observations newer
        WHERE newer.supersedes_id = o.id AND newer.state <> 'rejected'
      )
    ORDER BY day
    """
)


def _field(workbook: dict[str, Any], key: str) -> str:
    value = workbook.get(key)
    return str(value).strip() if value is not None else ""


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


def daily_values(rows: list[tuple[date, dict[str, Any]]]) -> list[DailyValue]:
    """One value per UTC date: highest Tx, lowest Tn, highest 24 h rainfall."""
    tx: dict[date, float] = {}
    tn: dict[date, float] = {}
    rain: dict[date, float] = {}
    for day, workbook in rows:
        high = public.temperature(_field(workbook, "s3_max_temp"))
        low = public.temperature(_field(workbook, "s3_min_temp"))
        total = rain_total_mm(_field(workbook, "s3_rainfall_24h"))
        if high is not None:
            tx[day] = max(tx.get(day, high), high)
        if low is not None:
            tn[day] = min(tn.get(day, low), low)
        if total is not None:
            rain[day] = max(rain.get(day, total), total)
    return [
        DailyValue(day, tx.get(day), tn.get(day), rain.get(day))
        for day in sorted(tx.keys() | tn.keys() | rain.keys())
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


async def climate_record(
    session: AsyncSession, year: int, now: datetime
) -> tuple[ClimateIndicesYear | None, list[ClimateIndicesRecordYear]]:
    """The asked year in full (None with no readings) and every year's totals."""
    now = now.astimezone(UTC)
    # A reading timed in the future is a typo (same guard as the month summary).
    result = await session.execute(
        _ROWS_SQL,
        {"station": public.MBIA_STATION, "stop": now + timedelta(minutes=15)},
    )
    records = result.mappings().all()
    days = daily_values(
        [
            (
                r["day"],
                {k: r[k] for k in ("s3_max_temp", "s3_min_temp", "s3_rainfall_24h")},
            )
            for r in records
        ]
    )
    pending = {r["day"] for r in records if r["pending"]}
    asked: ClimateIndicesYear | None = None
    years: list[ClimateIndicesRecordYear] = []
    for found in sorted({r["day"].year for r in records}):
        if found > now.year:
            continue
        # Rx5day windows ending in the first days reach into the previous year.
        first = date(found, 1, 1) - timedelta(days=RX_WINDOW_DAYS - 1)
        last = date(found, 12, 31)
        summary = _year_indices(
            found,
            [d for d in days if first <= d.day <= last],
            any(first <= day <= last for day in pending),
        )
        years.append(
            ClimateIndicesRecordYear(
                year=found,
                annual=summary.annual,
                provisional=summary.provisional,
            )
        )
        if found == year:
            asked = summary
    return asked, years
