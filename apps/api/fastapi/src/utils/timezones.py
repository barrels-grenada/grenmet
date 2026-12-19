"""Shared timezone helpers.

Database datetimes are naive UTC (``src.utils.datetime.utc_now``). Business rules
that depend on a wall clock (opening hours, "today", reminders) convert through
these helpers instead of redefining ``ZoneInfo("America/Grenada")`` per module.
"""

import re
from datetime import UTC, date, datetime, time
from functools import cache
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from src.utils.datetime import utc_now

DEFAULT_TIMEZONE = "America/Grenada"


@cache
def zone(name: str = DEFAULT_TIMEZONE) -> ZoneInfo:
    """The ``ZoneInfo`` for an IANA name; raises ``ValueError`` for unknown names."""
    try:
        return ZoneInfo(name)
    except (ZoneInfoNotFoundError, ValueError) as error:
        raise ValueError(f"Unknown timezone: {name}") from error


#: Grenada's zone (UTC-4, no daylight saving). Import this instead of
#: constructing ``ZoneInfo("America/Grenada")`` in a module.
GRENADA = zone(DEFAULT_TIMEZONE)


def is_valid_timezone(name: str) -> bool:
    try:
        zone(name)
    except ValueError:
        return False
    return True


def local_to_utc(day: date, at: time, tz: ZoneInfo) -> datetime:
    """A local wall-clock time as naive UTC.

    A time skipped by a daylight-saving jump resolves forward (``fold=0``
    semantics of ``zoneinfo``); an ambiguous time takes its first occurrence.
    """
    return datetime.combine(day, at, tzinfo=tz).astimezone(UTC).replace(tzinfo=None)


def utc_to_local(moment: datetime, tz: ZoneInfo) -> datetime:
    """A naive-UTC datetime as an aware local datetime."""
    return moment.replace(tzinfo=UTC).astimezone(tz)


def local_today(tz: ZoneInfo = GRENADA) -> date:
    """Today's calendar date in Grenada (or ``tz``), never the UTC date (#797)."""
    return utc_to_local(utc_now(), tz).date()


def local_time(value: str) -> datetime:
    """A form time such as ``2026-09-01T09:00`` as an aware Grenada datetime.

    Raises ``ValueError`` for any other shape (weather product fields, #3001).
    """
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}", value):
        raise ValueError("Invalid local time")
    return datetime.fromisoformat(value).replace(tzinfo=GRENADA)
