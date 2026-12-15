"""Daily counts: the rollup write and the organisation read (ADR-0075).

Service functions flush and never commit; the caller owns the transaction.
"""

import logging
from dataclasses import dataclass, field
from datetime import date, timedelta

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from src.utils.datetime import utc_now

from . import sources
from .models import CountSourceKind, DailyCount

logger = logging.getLogger(__name__)

#: A count below this is merged into "other" for every view but Barrels' owner
#: (ADR-0075 decision 3); a merged total under it is withheld too.
SMALL_COUNT = 5
#: The longest range one read may ask for.
MAX_RANGE_DAYS = 366


async def upsert_counts(
    session: AsyncSession, *, day: date, rows: list[sources.CountRow]
) -> int:
    """Write counts for one day on the table key; a rerun overwrites, never adds."""
    if not rows:
        return 0
    values = [
        {
            "day": day,
            "app": row.app,
            "event": row.event,
            "dimension_name": row.dimension_name,
            "dimension_value": row.dimension_value,
            "organisation_id": row.organisation_id,
            "source": CountSourceKind.SERVER.value,
            "count": row.count,
            "updated_at": utc_now(),
        }
        for row in rows
        if row.count > 0
    ]
    if not values:
        return 0
    statement = insert(DailyCount).values(values)
    statement = statement.on_conflict_do_update(
        index_elements=[
            DailyCount.day,
            DailyCount.app,
            DailyCount.event,
            DailyCount.dimension_name,
            DailyCount.dimension_value,
            DailyCount.organisation_id,
            DailyCount.source,
        ],
        set_={
            "count": statement.excluded.count,
            "updated_at": statement.excluded.updated_at,
        },
    )
    await session.execute(statement)
    await session.flush()
    return len(values)


async def rollup_day(session: AsyncSession, day: date) -> int:
    """Run every registered server source for ``day``; returns the rows written."""
    written = 0
    for name, source in sources.registered().items():
        rows = await source(session, day)
        written += await upsert_counts(session, day=day, rows=rows)
        logger.info(
            "Analytics source rolled up",
            extra={"area": f"analytics.{name}"},
        )
    return written


async def rollup_recent(session: AsyncSession, *, today: date, days: int = 2) -> int:
    """Roll up the last ``days`` finished days (late rows catch up on the next run)."""
    written = 0
    for back in range(1, days + 1):
        written += await rollup_day(session, today - timedelta(days=back))
    return written


@dataclass
class EventTotals:
    app: str
    event: str
    dimension_name: str
    dimension_value: str
    days: list[tuple[date, int]] = field(default_factory=list)
    other: int | None = None

    @property
    def total(self) -> int:
        return sum(count for _, count in self.days) + (self.other or 0)


async def dashboard(
    session: AsyncSession, *, organisation_id: str, start: date, end: date
) -> list[EventTotals]:
    """One organisation's counts between two days, small counts merged.

    Days under ``SMALL_COUNT`` are folded into ``other``; ``other`` is shown only
    when the merged total reaches ``SMALL_COUNT`` so it never exposes one small
    count. Sources are summed per day. Totals only, never a visitor's trail.
    """
    rows = (
        await session.execute(
            select(
                DailyCount.day,
                DailyCount.app,
                DailyCount.event,
                DailyCount.dimension_name,
                DailyCount.dimension_value,
                DailyCount.count,
            )
            .where(
                DailyCount.organisation_id == organisation_id,
                DailyCount.day >= start,
                DailyCount.day <= end,
            )
            .order_by(DailyCount.app, DailyCount.event, DailyCount.day)
        )
    ).all()
    cells: dict[tuple[str, str, str, str, date], int] = {}
    for day, app, event, dim_name, dim_value, count in rows:
        key = (app, event, dim_name, dim_value, day)
        cells[key] = cells.get(key, 0) + count
    grouped: dict[tuple[str, str, str, str], EventTotals] = {}
    merged: dict[tuple[str, str, str, str], int] = {}
    for (app, event, dim_name, dim_value, day), count in sorted(cells.items()):
        group = (app, event, dim_name, dim_value)
        totals = grouped.setdefault(group, EventTotals(*group))
        if count >= SMALL_COUNT:
            totals.days.append((day, count))
        else:
            merged[group] = merged.get(group, 0) + count
    for group, small in merged.items():
        if small >= SMALL_COUNT:
            grouped[group].other = small
    return [totals for totals in grouped.values() if totals.days or totals.other]
