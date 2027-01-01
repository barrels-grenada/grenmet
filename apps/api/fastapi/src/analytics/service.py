"""Daily counts: the rollup write and the organisation read (ADR-0075).

Service functions flush and never commit; the caller owns the transaction.
"""

import logging
from dataclasses import dataclass, field
from datetime import date, timedelta

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import DBAPIError, PendingRollbackError
from sqlalchemy.ext.asyncio import AsyncSession

from src.utils.datetime import utc_now

from . import sources
from .models import CountSourceKind, DailyCount

logger = logging.getLogger(__name__)

#: A day's count below this is withheld in every client view (ADR-0075 decision 3).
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


async def rollup_day(
    session: AsyncSession, day: date, *, failed_sources: set[str] | None = None
) -> int:
    """Run every registered server source for ``day``; returns the rows written."""
    written = 0
    for name, source in sources.registered().items():
        try:
            async with session.begin_nested():
                rows = await source(session, day)
                source_written = await upsert_counts(session, day=day, rows=rows)
        except Exception as exc:
            if (
                not session.is_active
                or isinstance(exc, PendingRollbackError)
                or (isinstance(exc, DBAPIError) and exc.connection_invalidated)
            ):
                raise
            if failed_sources is not None:
                failed_sources.add(name)
            # Driver errors can include row values even with hide_parameters.
            # Keep the original traceback and class name, with a fresh exception
            # so neither its message nor its chained causes reach the log.
            error_type = type(exc).__name__
            logger.error(
                "Analytics source %s failed for %s",
                name,
                day,
                exc_info=(RuntimeError, RuntimeError(error_type), exc.__traceback__),
                extra={"area": f"analytics.{name}", "error_type": error_type},
            )
            continue
        written += source_written
        logger.info(
            "Analytics source rolled up",
            extra={"area": f"analytics.{name}"},
        )
    return written


async def rollup_recent(
    session: AsyncSession,
    *,
    today: date,
    days: int = 2,
    failed_sources: set[str] | None = None,
) -> int:
    """Roll up the last ``days`` finished days (late rows catch up on the next run)."""
    written = 0
    for back in range(1, days + 1):
        written += await rollup_day(
            session, today - timedelta(days=back), failed_sources=failed_sources
        )
    return written


@dataclass
class EventTotals:
    app: str
    event: str
    dimension_name: str
    dimension_value: str
    #: ``None`` for a day whose count is under ``SMALL_COUNT``: withheld.
    days: list[tuple[date, int | None]] = field(default_factory=list)

    @property
    def total(self) -> int:
        """Sum of the days shown; withheld days add nothing."""
        return sum(count for _, count in self.days if count is not None)


async def dashboard(
    session: AsyncSession, *, organisation_id: str, start: date, end: date
) -> list[EventTotals]:
    """One organisation's counts between two days.

    A day (per event and dimension value, sources summed) under ``SMALL_COUNT`` is
    withheld, never merged into another figure: a merged figure could be
    subtracted between overlapping ranges to recover a small count. Totals only,
    never a visitor's trail.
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
    for (app, event, dim_name, dim_value, day), count in sorted(cells.items()):
        group = (app, event, dim_name, dim_value)
        totals = grouped.setdefault(group, EventTotals(*group))
        totals.days.append((day, count if count >= SMALL_COUNT else None))
    return list(grouped.values())
