"""Calendar recurrence anchored to the first Grenada date."""

from calendar import monthrange
from datetime import date, timedelta
from enum import Enum


class WorkOrderPeriod(str, Enum):
    DAYS = "days"
    WEEKS = "weeks"
    MONTHS = "months"


def next_date(first: date, today: date, every: int, unit: WorkOrderPeriod) -> date:
    """Skip missed periods without letting a short February shift March."""
    if today < first:
        return first
    if unit != WorkOrderPeriod.MONTHS:
        days = every * (7 if unit == WorkOrderPeriod.WEEKS else 1)
        return first + timedelta(days=((today - first).days // days + 1) * days)

    def occurrence(offset: int) -> date:
        years, month = divmod(first.month - 1 + offset, 12)
        year = first.year + years
        return date(year, month + 1, min(first.day, monthrange(year, month + 1)[1]))

    months = (today.year - first.year) * 12 + today.month - first.month
    offset = months // every * every
    candidate = occurrence(offset)
    return candidate if candidate > today else occurrence(offset + every)
