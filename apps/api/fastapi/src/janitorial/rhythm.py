"""When an area is next due: the rhythm of its most frequent active task."""

from datetime import date, datetime, timedelta
from typing import Any

from sqlalchemy import ColumnElement, Text, and_, case, cast, func, select, tuple_
from sqlalchemy.ext.asyncio import AsyncSession

from .models import AreaTask, ChangeEvent, ShiftAssignment, Visit


async def rhythms(session: AsyncSession, area_ids: list[int]) -> dict[int, int]:
    """Minutes between rounds: each area's most frequent active task."""
    minutes = (
        AreaTask.freq_period_value
        * case((AreaTask.freq_period_unit == "day", 1440), else_=1)
        / AreaTask.freq_count
    )
    rows = await session.execute(
        select(AreaTask.area_id, func.min(minutes))
        .where(AreaTask.area_id.in_(area_ids), AreaTask.active.is_(True))
        .group_by(AreaTask.area_id)
    )
    return {area_id: max(1, round(value)) for area_id, value in rows.tuples()}


def due_at(
    last: datetime | None, rhythm: int | None, start: datetime, end: datetime
) -> datetime | None:
    """When the area is next due on this shift; ``None`` once nothing more is."""
    if rhythm is not None:
        due = (last or start) + timedelta(minutes=rhythm)
        if due < end:
            return due
    return None if last else end


def sent_late_event() -> ColumnElement[bool]:
    """Joins a visit to the event that keeps when a late send was scanned."""
    return and_(
        ChangeEvent.entity == "visit",
        ChangeEvent.entity_id == cast(Visit.id, Text),
        ChangeEvent.changes.has_key("scannedAt"),
    )


def scan_made(started_at: datetime, changes: dict[str, Any] | None) -> datetime:
    """When a visit's label was scanned: a late send's own time, else the arrival."""
    if not changes:
        return started_at
    return datetime.fromisoformat(changes["scannedAt"][1])


async def last_rounds(
    session: AsyncSession, shifts: set[tuple[date, int]], area_ids: set[int]
) -> dict[tuple[date, int, int], datetime]:
    """The latest finished round per (work date, shift pattern, area), by anyone.

    A late send counts from when it says the label was scanned.
    """
    if not shifts or not area_ids:
        return {}
    rows = await session.execute(
        select(
            ShiftAssignment.work_date,
            ShiftAssignment.shift_pattern_id,
            Visit.area_id,
            Visit.started_at,
            ChangeEvent.changes,
        )
        .join(ShiftAssignment, ShiftAssignment.id == Visit.shift_assignment_id)
        .outerjoin(ChangeEvent, sent_late_event())
        .where(
            tuple_(ShiftAssignment.work_date, ShiftAssignment.shift_pattern_id).in_(
                list(shifts)
            ),
            Visit.area_id.in_(area_ids),
            Visit.completed_at.is_not(None),
        )
    )
    latest: dict[tuple[date, int, int], datetime] = {}
    for work_date, pattern_id, area_id, started_at, changes in rows:
        made = scan_made(started_at, changes)
        key = (work_date, pattern_id, area_id)
        latest[key] = max(made, latest.get(key, made))
    return latest


__all__ = ["due_at", "last_rounds", "rhythms", "scan_made", "sent_late_event"]
