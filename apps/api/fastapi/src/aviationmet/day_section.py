"""Warnings in force on a day, for the daily report (``src/organisations/day_sections.py``).

Issued warnings only, as they were sent. They are safety messages for everybody at
the aerodrome, so the section asks no key of its own (as in the ops picture)."""

from datetime import datetime

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from src.organisations import day_sections
from src.organisations.day_sections import MAX_LINES, DayLine, DayPart

from .models import AviationWarning

#: The record kind on the automatic log entries about a warning.
KIND = "aviationmet.warning"


def _ended_at() -> sa.ColumnElement[datetime]:
    """When it was cancelled or replaced; far away when it simply ran out."""
    newer = aliased(AviationWarning)
    replaced = (
        sa.select(sa.func.min(newer.issued_at))
        .where(
            newer.supersedes_id == AviationWarning.id,
            newer.organisation_id == AviationWarning.organisation_id,
        )
        .correlate(AviationWarning)
        .scalar_subquery()
    )
    # LEAST ignores a NULL.
    return sa.func.least(AviationWarning.cancelled_at, replaced)


def _state(row: AviationWarning, ended: datetime | None, stop: datetime) -> str:
    """As it stood at the end of the day, not as it stands now."""
    if ended is None or ended >= stop:
        return "Issued"
    return "Cancelled" if row.cancelled_at == ended else "Replaced by a newer warning"


async def _source(
    session: AsyncSession,
    organisation_id: str,
    airport: str | None,
    start: datetime,
    stop: datetime,
) -> DayPart:
    ended = _ended_at()
    where = [
        AviationWarning.organisation_id == organisation_id,
        AviationWarning.issued_at.is_not(None),
        AviationWarning.issued_at < stop,
        AviationWarning.valid_from < stop,
        AviationWarning.valid_to > start,
        # Cancelled or replaced before the day began: not in force on the day.
        sa.or_(ended.is_(None), ended > start),
    ]
    if airport is not None:
        where.append(AviationWarning.aerodrome == airport)
    total = await session.scalar(
        sa.select(sa.func.count()).select_from(AviationWarning).where(*where)
    )
    rows = await session.execute(
        sa.select(AviationWarning, ended)
        .where(*where)
        .order_by(AviationWarning.issued_at, AviationWarning.id)
        .limit(MAX_LINES)
    )
    return DayPart(
        total or 0,
        [
            DayLine(
                text=row.issued_text or row.phenomenon.replace("_", " ").capitalize(),
                at=row.issued_at,
                details=(_state(row, ended_at, stop),),
            )
            for row, ended_at in rows.tuples()
        ],
    )


async def _airports(
    session: AsyncSession, organisation_id: str, ids: list[str]
) -> dict[str, str | None]:
    rows = await session.execute(
        sa.select(AviationWarning.id, AviationWarning.aerodrome).where(
            AviationWarning.organisation_id == organisation_id,
            AviationWarning.id.in_(ids),
        )
    )
    airports: dict[str, str | None] = {}
    airports.update(rows.tuples().all())
    return airports


async def _named_airports(
    session: AsyncSession, organisation_id: str
) -> set[str | None]:
    rows = await session.scalars(
        sa.select(AviationWarning.aerodrome)
        .where(
            AviationWarning.organisation_id == organisation_id,
            AviationWarning.issued_at.is_not(None),
        )
        .distinct()
    )
    return set(rows)


SECTION = day_sections.DaySection(
    product="aviationmet",
    title="Weather warnings",
    read_key=None,
    source=_source,
    expected=True,
    named_airports=_named_airports,
)
ENTRIES = day_sections.EntrySource(
    kind=KIND, title="Weather warnings", read_key=None, airports=_airports
)


def register() -> None:
    day_sections.register(SECTION)
    day_sections.register_entries(ENTRIES)
