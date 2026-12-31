"""When a plan is due, in Grenada time. Pure functions.

An occurrence is ``upcoming`` before its time, ``due`` for ``grace_minutes`` after
it, ``late`` until ``close_minutes`` after it, then ``missed``.
"""

import calendar
from collections.abc import Iterable, Iterator
from datetime import date, datetime, time, timedelta

from src.utils.timezones import GRENADA, local_to_utc, utc_to_local

from .models import PlanFrequency, PlanPeriod

#: The longest a plan may stay open; lists look back this far.
MAX_CLOSE_MINUTES = 14 * 24 * 60
EARLY_START = timedelta(hours=12)


def _matches(schedule: dict[str, object], day: date) -> bool:
    frequency = schedule["frequency"]
    if frequency == PlanFrequency.WEEKLY.value:
        weekdays = schedule["weekdays"]
        return isinstance(weekdays, list) and day.weekday() in weekdays
    if frequency == PlanFrequency.MONTHLY.value:
        wanted = schedule["month_day"]
        last = calendar.monthrange(day.year, day.month)[1]
        return isinstance(wanted, int) and day.day == min(wanted, last)
    return True


def occurrences(
    periods: Iterable[PlanPeriod], start: datetime, end: datetime
) -> Iterator[tuple[datetime, datetime, datetime]]:
    """``(due_at, late_after, missed_after)`` for due times in ``[start, end)``."""
    for period in periods:
        first = max(start, period.starts_at)
        last = min(end, period.ends_at) if period.ends_at else end
        if first >= last:
            continue
        schedule = period.schedule
        grace = timedelta(minutes=schedule["grace_minutes"])
        close = timedelta(minutes=schedule["close_minutes"])
        day = utc_to_local(first, GRENADA).date()
        while day <= utc_to_local(last, GRENADA).date():
            if _matches(schedule, day):
                for value in schedule["times"]:
                    due = local_to_utc(day, time.fromisoformat(value), GRENADA)
                    if first <= due < last:
                        yield due, due + grace, due + close
            day += timedelta(days=1)


def state_at(
    now: datetime, due: datetime, late_after: datetime, missed_after: datetime
) -> str:
    if now < due:
        return "upcoming"
    if now <= late_after:
        return "due"
    return "late" if now <= missed_after else "missed"
