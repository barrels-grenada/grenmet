"""Approved MBIA observations as the observed side of forecast verification (#4102).

Registered with ``src.verification_sources`` from this module's manifest, so the
verification module reads the register without importing eRegister.

Only ``accepted`` SYNOP readings count: a draft, pending, rejected or
superseded reading is not an approved record. The day is the Grenada calendar
day of the reading. The extremes are the recorded section 3 maximum and
minimum (items 39-42), read from 14:00 and 08:00 on: the groups of the earlier
main hours repeat those of the day before. An hourly air temperature never stands
in for them, and a day with no recorded extreme has none, not a guess. Rainfall is the 24 hour
total of the section 3 group, reported once a day at 12 UTC (08:00 in Grenada). It
covers the 24 hours before, so it belongs to the day before the report: 08:00 of that
day to 08:00 of the next. A total in a report of another hour has no known period and
does not count. Wind is that of the hourly readings after 07:00 of the
day up to 07:00 of the next, as a forecast day runs.
"""

import json
import math
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from typing import Any

from sqlalchemy import text

from src import verification_sources
from src.verification_sources import ObservedDay
from src.worker import cron_monitor

from . import database as register_database
from . import public
from .synop_checker import SYNOP_NOON_HOUR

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


def _rain_day(at: datetime) -> date | None:
    """The day whose rain a report of ``at`` totals; ``None`` outside 12 UTC."""
    noon = at.astimezone(UTC).replace(
        hour=SYNOP_NOON_HOUR, minute=0, second=0, microsecond=0
    )
    if not noon - public.EARLY <= at < noon + timedelta(hours=1):
        return None
    return noon.date() - timedelta(days=1)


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


#: The reading of 08:00 is the first of a day that begins at 07:00: a reading tells of
#: the ten minutes before it.
WIND_DAY_FROM = timedelta(hours=8)


@dataclass
class _Day:
    highest: list[float] = field(default_factory=list)
    lowest: list[float] = field(default_factory=list)
    rain: list[float] = field(default_factory=list)
    #: Hour to its wind: direction (none when calm or variable), knots.
    winds: dict[int, tuple[int | None, int]] = field(default_factory=dict)
    gusts: list[int] = field(default_factory=list)


def _direction(winds: list[tuple[int | None, int]]) -> int | None:
    """Mean direction weighted by speed, 1 to 360; ``None`` when there is none."""
    known = [(math.radians(d), speed) for d, speed in winds if d is not None]
    east = sum(speed * math.sin(angle) for angle, speed in known)
    north = sum(speed * math.cos(angle) for angle, speed in known)
    if math.hypot(east, north) < 0.5:  # winds that cancel out
        return None
    return round(math.degrees(math.atan2(east, north))) % 360 or 360


def _observed(day: date, seen: _Day) -> ObservedDay:
    winds = list(seen.winds.values())
    speeds = [speed for _, speed in winds]
    return ObservedDay(
        day=day,
        max_c=_decimal(max(seen.highest, default=None)),
        min_c=_decimal(min(seen.lowest, default=None)),
        rain_mm=_decimal(max(seen.rain, default=None)),
        wind_max_kt=_decimal(max(speeds, default=None)),
        wind_mean_kt=_decimal(sum(speeds) / len(speeds)) if speeds else None,
        wind_dir_deg=_direction(winds),
        wind_hours=len(winds),
        gust_kt=_decimal(max(seen.gusts, default=None)),
    )


def _text(workbook: dict[str, Any], name: str) -> str:
    raw = workbook.get(name)
    return raw.strip() if isinstance(raw, str) else ""


async def observed_days(station: str, first: date, last: date) -> list[ObservedDay]:
    """One entry per Grenada day in ``first`` to ``last`` with an approved reading."""
    session = register_database.create_session()
    if session is None:
        await cron_monitor.missing_database("score_forecasts", "EREGISTER_DATABASE_URL")
        return []
    start = _local_midnight(first) - public.EARLY
    # The rain of the last day is in the report of the next morning.
    stop = _local_midnight(last + timedelta(days=2))
    days: dict[date, _Day] = defaultdict(_Day)
    async with session:
        rows = await session.execute(
            _SQL, {"station": station, "start": start, "stop": stop}
        )
        for row in rows.mappings():
            _add(days, row["observed_at"], _workbook(row["wb"]))
    return [_observed(day, days[day]) for day in sorted(days) if first <= day <= last]


def _add(days: dict[date, _Day], at: datetime, workbook: dict[str, Any]) -> None:
    midnight = public.grenada_day_start(at)
    today = days[(midnight + public.GRENADA_OFFSET).date()]
    highest = public.temperature(_text(workbook, "s3_max_temp"))
    if highest is not None and public.is_todays(at, midnight, public.HIGHEST_FROM):
        today.highest.append(highest)
    lowest = public.temperature(_text(workbook, "s3_min_temp"))
    if lowest is not None and public.is_todays(at, midnight, public.LOWEST_FROM):
        today.lowest.append(lowest)
    rain = public.rain_24h_mm(_text(workbook, "s3_rainfall_24h"))
    rain_day = _rain_day(at)
    if rain is not None and rain_day is not None:
        days[rain_day].rain.append(rain)
    # The report of an hour can be stored a few minutes before it.
    hour = at.astimezone(UTC) + public.EARLY + public.GRENADA_OFFSET
    wind_day = days[(hour - WIND_DAY_FROM).date()]
    _, direction, speed = public.wind(workbook)
    if speed is not None:
        wind_day.winds[hour.hour] = (direction, speed)
    gust, _ = public.gust(workbook)
    if gust is not None:
        wind_day.gusts.append(gust)


def register() -> None:
    verification_sources.register_observations(observed_days)
