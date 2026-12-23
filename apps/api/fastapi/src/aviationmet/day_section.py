"""Warnings in force on a day, for the daily report (``src/organisations/day_sections.py``).

Issued warnings only, as they were sent. They are safety messages for everybody at
the aerodrome, so the section asks no key of its own (as in the ops picture)."""

from datetime import datetime

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession

from src.organisations import day_sections
from src.organisations.day_sections import MAX_LINES, DayLine, DayPart

from .models import AviationWarning


async def _source(
    session: AsyncSession,
    organisation_id: str,
    airport: str | None,
    start: datetime,
    stop: datetime,
) -> DayPart:
    where = [
        AviationWarning.organisation_id == organisation_id,
        AviationWarning.issued_at.is_not(None),
        AviationWarning.issued_at < stop,
        AviationWarning.valid_from < stop,
        AviationWarning.valid_to > start,
        # Cancelled before the day began: it was not in force on the day.
        sa.or_(
            AviationWarning.cancelled_at.is_(None),
            AviationWarning.cancelled_at > start,
        ),
    ]
    if airport is not None:
        where.append(AviationWarning.aerodrome == airport)
    total = await session.scalar(
        sa.select(sa.func.count()).select_from(AviationWarning).where(*where)
    )
    rows = await session.scalars(
        sa.select(AviationWarning)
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
                details=(row.status.capitalize(),),
            )
            for row in rows
        ],
    )


SECTION = day_sections.DaySection(
    product="aviationmet",
    title="Weather warnings",
    source=_source,
    expected=True,
)


def register() -> None:
    day_sections.register(SECTION)
