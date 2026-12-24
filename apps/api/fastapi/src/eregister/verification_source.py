"""Approved MBIA observations as the observed side of forecast verification (#4102).

Registered with ``src.verification_sources`` from this module's manifest, so the
verification module reads the register without importing eRegister.

Only ``accepted`` SYNOP readings count: a draft, pending, rejected or
superseded reading is not an approved record. The day is the Grenada calendar
day of the reading. The extremes are the recorded section 3 maximum and
minimum (items 39-42), read from 14:00 and 08:00 on: the groups of the earlier
main hours repeat those of the day before. An hourly air temperature never stands
in for them, and a day with no recorded extreme has none, not a guess. Rainfall is the 24 hour
total of the section 3 group; the largest total reported that day is kept.
"""

import json
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from typing import Any

from sqlalchemy import text

from src import verification_sources
from src.verification_sources import ObservedDay
from src.worker import cron_monitor

from . import database as register_database
from . import public

_SQL = text(
    """
    SELECT o.observed_at,
           CASE WHEN jsonb_typeof(o.body -> 'workbook') = 'object'
                THEN o.body -> 'workbook' ELSE o.body END AS wb
    FROM register_observations o
    WHERE o.kind = 'SYNOP'
      AND o.station_id = :station
      AND o.state = 'accepted'
      AND o.observed_at >= :start AND o.observed_at < :stop
      AND NOT EXISTS (
        SELECT 1 FROM register_observations newer
        WHERE newer.supersedes_id = o.id AND newer.state <> 'rejected'
      )
    ORDER BY o.observed_at
    """
)


def _local_midnight(day: date) -> datetime:
    """UTC instant of local midnight at the start of ``day``."""
    return datetime(day.year, day.month, day.day, tzinfo=UTC) - public.GRENADA_OFFSET


def _workbook(value: Any) -> dict[str, Any]:
    """The workbook JSON as a dict, whichever way the driver returns jsonb."""
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except ValueError:
            return {}
    return value if isinstance(value, dict) else {}


def _decimal(value: float | None) -> Decimal | None:
    return None if value is None else Decimal(str(round(value, 1)))


async def observed_days(station: str, first: date, last: date) -> list[ObservedDay]:
    """One entry per Grenada day in ``first`` to ``last`` with an approved reading."""
    session = register_database.create_session()
    if session is None:
        await cron_monitor.missing_database("score_forecasts", "EREGISTER_DATABASE_URL")
        return []
    start = _local_midnight(first)
    stop = _local_midnight(last + timedelta(days=1))
    async with session:
        rows = (
            await session.execute(
                _SQL, {"station": station, "start": start, "stop": stop}
            )
        ).mappings()
        days: dict[date, dict[str, list[float]]] = {}
        for row in rows:
            workbook = _workbook(row["wb"])
            at = row["observed_at"]
            midnight = public.grenada_day_start(at)
            local = (midnight + public.GRENADA_OFFSET).date()
            bucket = days.setdefault(local, {"max": [], "min": [], "rain": []})
            for key, field, parse, since in (
                ("max", "s3_max_temp", public.temperature, public.HIGHEST_FROM),
                ("min", "s3_min_temp", public.temperature, public.LOWEST_FROM),
                ("rain", "s3_rainfall_24h", public.rain_24h_mm, timedelta(0)),
            ):
                raw = workbook.get(field)
                parsed = parse(raw.strip()) if isinstance(raw, str) else None
                if parsed is not None and public.is_todays(at, midnight, since):
                    bucket[key].append(parsed)
    return [
        ObservedDay(
            day=day,
            max_c=_decimal(max(bucket["max"])) if bucket["max"] else None,
            min_c=_decimal(min(bucket["min"])) if bucket["min"] else None,
            rain_mm=_decimal(max(bucket["rain"])) if bucket["rain"] else None,
        )
        for day, bucket in sorted(days.items())
    ]


def register() -> None:
    verification_sources.register_observations(observed_days)
