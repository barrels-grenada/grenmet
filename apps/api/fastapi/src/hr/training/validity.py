"""How long training counts, shared by the matrix and the reminder job.

Pure functions: no session, no clock. Courses and positions are free text in HR's
records, so both are compared by ``text_key``: letter case and extra spaces never
make two courses out of one.
"""

import calendar
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import date
from enum import Enum

from .models import TrainingRecord, TrainingRequirement

#: Days before its end that training shows as "ends soon": the first reminder.
ENDS_SOON_DAYS = 60


class TrainingStatus(str, Enum):
    VALID = "valid"
    ENDS_SOON = "ends_soon"
    ENDED = "ended"
    MISSING = "missing"
    NOT_NEEDED = "not_needed"


#: What somebody has to act on.
NEEDS_ACTION = frozenset(
    {TrainingStatus.ENDS_SOON, TrainingStatus.ENDED, TrainingStatus.MISSING}
)


@dataclass(frozen=True)
class Need:
    """One course a person needs. ``valid_months`` None: it does not end by itself."""

    course_name: str
    valid_months: int | None


@dataclass(frozen=True)
class Held:
    """The record that carries a person's course, and the last day it counts."""

    record: TrainingRecord
    ends_on: date | None


def text_key(value: str | None) -> str:
    return " ".join((value or "").split()).lower()


def add_months(day: date, months: int) -> date:
    """The same day ``months`` later, or that month's last day when it is shorter."""
    index = day.year * 12 + (day.month - 1) + months
    year, month = divmod(index, 12)
    last = calendar.monthrange(year, month + 1)[1]
    return date(year, month + 1, min(day.day, last))


def record_end(record: TrainingRecord, valid_months: int | None) -> date | None:
    """The last day a completed course counts: the certificate's own date or the
    organisation's period, whichever comes first."""
    ends = [
        end
        for end in (
            record.expires_on,
            add_months(record.completed_on, valid_months) if valid_months else None,
        )
        if end is not None
    ]
    return min(ends) if ends else None


def best_record(
    records: Iterable[TrainingRecord], valid_months: int | None
) -> Held | None:
    """The completed record that counts longest. Attended or failed never counts.

    A record without an end gives way to a newer one that has an end: the renewed
    certificate says when the training ends, the old one only left it out.
    """
    held = [
        Held(record, record_end(record, valid_months))
        for record in records
        if record.result == "completed" and record.archived_at is None
    ]
    renewed_on = max(
        (item.record.completed_on for item in held if item.ends_on), default=date.min
    )
    return max(
        (
            item
            for item in held
            if item.ends_on or item.record.completed_on > renewed_on
        ),
        key=lambda item: (item.ends_on or date.max, item.record.completed_on),
        default=None,
    )


def status_of(held: Held | None, today: date) -> TrainingStatus:
    if held is None:
        return TrainingStatus.MISSING
    if held.ends_on is None:
        return TrainingStatus.VALID
    days_left = (held.ends_on - today).days
    if days_left < 0:
        return TrainingStatus.ENDED
    return (
        TrainingStatus.ENDS_SOON
        if days_left <= ENDS_SOON_DAYS
        else TrainingStatus.VALID
    )


def needs_for(
    requirements: Iterable[TrainingRequirement],
    *,
    department_id: str,
    position: str | None,
) -> dict[str, Need]:
    """The courses one person needs, by course key. When a department rule and a
    position rule name the same course, the shorter period holds."""
    needs: dict[str, Need] = {}
    own_position = text_key(position)
    for requirement in requirements:
        if requirement.department_id != department_id or (
            requirement.position_key and requirement.position_key != own_position
        ):
            continue
        known = needs.get(requirement.course_key)
        periods = [
            months
            for months in (
                known.valid_months if known else None,
                requirement.valid_months,
            )
            if months
        ]
        needs[requirement.course_key] = Need(
            course_name=known.course_name if known else requirement.course_name,
            valid_months=min(periods) if periods else None,
        )
    return needs
