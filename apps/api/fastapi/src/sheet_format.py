"""Date text shared by the weather sheets (#3001): local time, no zone maths.

Sheets print the 12-hour clock ("6:00 p.m., Wed 23 Dec").
"""

import re
from datetime import datetime, timedelta


def local(value: str) -> datetime | None:
    try:
        return datetime.fromisoformat(value) if value else None
    except ValueError:
        return None


def _twelve_hour(hour: int, minute: int) -> str:
    if minute == 0 and hour in (0, 12):
        return "12:00 noon" if hour else "12:00 midnight"
    half = "p.m." if hour >= 12 else "a.m."
    return f"{hour % 12 or 12}:{minute:02d} {half}"


def time_of_day(value: datetime) -> str:
    return _twelve_hour(value.hour, value.minute)


def clock(value: str) -> str:
    """A stored "HH:MM" on the 12-hour clock; other typed text as it is."""
    match = re.fullmatch(r"([01]?\d|2[0-3]):([0-5]\d)", value.strip())
    if not match:
        return value
    return _twelve_hour(int(match[1]), int(match[2]))


def moment(value: datetime) -> str:
    return f"{time_of_day(value)}, {value:%a %-d %b}"


def when(value: str, *, with_date: bool = True) -> str:
    parsed = local(value)
    if parsed is None:
        return value or "—"
    return f"{moment(parsed)} {parsed.year}" if with_date else time_of_day(parsed)


def span_text(start: str, end: str) -> str:
    a, b = local(start), local(end)
    if not (a and b):
        return "—"
    return f"{period_end(a, starting=True)} to {period_end(b)}"


def period_end(value: datetime, *, starting: bool = False) -> str:
    """A moment that bounds a period: midnight says which day it belongs to."""
    if value.hour or value.minute:
        return moment(value)
    if starting:
        return f"12:00 midnight at the start of {value:%a %-d %b}"
    return f"12:00 midnight at the end of {value - timedelta(days=1):%a %-d %b}"
