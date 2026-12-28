"""Approved MBIA observations as the observed side of forecast verification (#4102).

Registered with ``src.verification_sources`` from this module's manifest, so the
verification module reads the register without importing eRegister.

Only accepted SYNOP readings count, by the rule of the public site
(``public.PUBLIC_ROW``): the accepted reading of an hour counts until a correction of it
is accepted. A draft, pending or rejected reading is not an approved record. The day is the Grenada calendar
day of the reading. The extremes are the recorded section 3 maximum and
minimum (items 39-42). The maximum is read from 14:00 on: the groups of the earlier
main hours repeat that of the day before. A day with no recorded extreme has none:
an hourly air temperature never stands in for it. Two minima are given:

- Tonight runs from 18:00 to 07:00. The forecast day runs from 07:00 to 07:00
  and needs at least 18 hourly temperatures.
- Use the lower of the 08:00 report's minimum and the readings in the window.
  If the air at 08:00 is cooler than at 07:00, or than the last reading in the
  window if 07:00 is missing, the reported low may be too late. Then a reading
  in the window must be at or below the reported low.
- For the forecast day, a lower low from 20:00 or 02:00 counts if it is below
  the starting morning's report. If that report is missing, a lower low from
  20:00 or 02:00 leaves the day's minimum unknown.

The periods of the reports are those of WMO Region IV: 12 hours at 12 UTC, 18 at 00
UTC, 24 at 06 UTC. Rainfall is the 24 hour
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

from src import verification_sources
from src.verification_sources import ObservedDay
from src.worker import cron_monitor

from . import database as register_database
from . import public
from .cl1_import import IMPORT_NOTE_PREFIX
from .synop_checker import SYNOP_NOON_HOUR

_SQL = public.public_query(
    """
    SELECT o.observed_at,
           CASE WHEN jsonb_typeof(o.body -> 'workbook') = 'object'
                THEN o.body -> 'workbook' ELSE o.body END AS wb
    FROM register_observations o
    WHERE o.kind = 'SYNOP'
      AND o.station_id = :station
      AND %PUBLIC_STATE% = 'accepted'
      AND o.observed_at >= :start AND o.observed_at < :stop
      AND %PUBLIC_ROW%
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
DAY_FROM = timedelta(hours=8)
#: The local hours of the reports that carry a minimum: 12, 00 and 06 UTC.
MORNING_REPORT = 8
EVENING_REPORT = 20
NIGHT_REPORT = 2
#: Fewer hourly temperatures than this and a dip between the reports can be missed.
DAY_HOURS_MIN = 18
#: The first reading of a night that begins at 18:00, and the last of one that ends at 07:00.
NIGHT_FROM = 19
NIGHT_TO = 7


@dataclass
class _Day:
    maxima: list[tuple[datetime, Decimal]] = field(default_factory=list)
    #: The minimum in the report of 08:00, and in those of 20:00 and 02:00 after it.
    morning_low: float | None = None
    later_lows: list[float] = field(default_factory=list)
    morning_air: float | None = None
    #: Hourly temperatures of the night that ends on the day, and of the 24 hours from 07:00.
    night_air: list[float] = field(default_factory=list)
    day_air: list[float] = field(default_factory=list)
    #: The hours that ``day_air`` tells of: two readings of one hour are one.
    day_hours: set[int] = field(default_factory=set)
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


def _still_falling(morning_air: float | None, readings: list[float]) -> bool:
    # Readings are in time order and end at 07:00 or earlier.
    return bool(readings) and morning_air is not None and morning_air < readings[-1]


def _night_low(night: _Day) -> float | None:
    if night.morning_low is None:
        return None
    lowest = min(night.night_air, default=night.morning_low)
    if lowest > night.morning_low and _still_falling(
        night.morning_air, night.night_air
    ):
        return None
    return min(lowest, night.morning_low)


def _day_low(seen: _Day, following: _Day) -> float | None:
    """The lowest from 07:00 to 07:00, if the readings place it there."""
    if following.morning_low is None or len(seen.day_hours) < DAY_HOURS_MIN:
        return None
    lowest = min(seen.day_air)
    later = min(seen.later_lows, default=lowest)
    if later < min(lowest, following.morning_low):
        if seen.morning_low is None:
            return None
        if later < seen.morning_low:
            return later
    if lowest > following.morning_low and _still_falling(
        following.morning_air, seen.day_air
    ):
        return None
    return min(lowest, following.morning_low)


def _observed(day: date, seen: _Day, following: _Day) -> ObservedDay:
    winds = list(seen.winds.values())
    speeds = [speed for _, speed in winds]
    return ObservedDay(
        day=day,
        max_c=max((value for _, value in seen.maxima), default=None),
        max_readings=tuple(seen.maxima),
        min_c=_decimal(_night_low(seen)),
        day_min_c=_decimal(_day_low(seen, following)),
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
    # The night that ends on the first day begins the evening before.
    start = _local_midnight(first) - timedelta(hours=6) - public.EARLY
    # The rain and the minimum of the last day are in the report of the next morning.
    stop = _local_midnight(last + timedelta(days=2))
    days: dict[date, _Day] = defaultdict(_Day)
    async with session:
        rows = await session.execute(
            _SQL,
            {
                "station": station,
                "start": start,
                "stop": stop,
                "import_mark": IMPORT_NOTE_PREFIX,
            },
        )
        for row in rows.mappings():
            _add(days, row["observed_at"], _workbook(row["wb"]))
    return [
        _observed(day, days[day], days.get(day + timedelta(days=1), _Day()))
        for day in sorted(days)
        if first <= day <= last
    ]


def _add(days: dict[date, _Day], at: datetime, workbook: dict[str, Any]) -> None:
    midnight = public.grenada_day_start(at)
    today = days[(midnight + public.GRENADA_OFFSET).date()]
    highest = _decimal(public.temperature(_text(workbook, "s3_max_temp")))
    if highest is not None and public.is_todays(at, midnight, public.HIGHEST_FROM):
        today.maxima.append((at, highest))
    rain = public.rain_24h_mm(_text(workbook, "s3_rainfall_24h"))
    rain_day = _rain_day(at)
    if rain is not None and rain_day is not None:
        days[rain_day].rain.append(rain)
    # The report of an hour can be stored a few minutes before it.
    hour = at.astimezone(UTC) + public.EARLY + public.GRENADA_OFFSET
    from_seven = days[(hour - DAY_FROM).date()]
    # A late 07:00 reading is past the end of both temperature windows.
    if hour.hour != NIGHT_TO or hour - public.EARLY <= hour.replace(
        minute=0, second=0, microsecond=0
    ):
        _add_temperatures(days, from_seven, hour, workbook)
    _, direction, speed = public.wind(workbook)
    if speed is not None:
        from_seven.winds[hour.hour] = (direction, speed)
    gust, _ = public.gust(workbook)
    if gust is not None:
        from_seven.gusts.append(gust)


def _add_temperatures(
    days: dict[date, _Day], from_seven: _Day, hour: datetime, workbook: dict[str, Any]
) -> None:
    lowest = public.temperature(_text(workbook, "s3_min_temp"))
    if lowest is not None:
        if hour.hour == MORNING_REPORT:
            days[hour.date()].morning_low = lowest
        elif hour.hour in {EVENING_REPORT, NIGHT_REPORT}:
            from_seven.later_lows.append(lowest)
    air = public.temperature(_text(workbook, "air_temp"))
    if air is None:
        return
    if hour.hour == MORNING_REPORT:
        days[hour.date()].morning_air = air
    from_seven.day_air.append(air)
    from_seven.day_hours.add(hour.hour)
    if hour.hour >= NIGHT_FROM:
        days[hour.date() + timedelta(days=1)].night_air.append(air)
    elif hour.hour <= NIGHT_TO:
        days[hour.date()].night_air.append(air)


def register() -> None:
    verification_sources.register_observations(observed_days)
