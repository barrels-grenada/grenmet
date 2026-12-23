"""The incidents part of the daily report (``src/organisations/day_sections.py``).

The day's incidents, and earlier ones that are still open. Reference, title, place
and status only: no notes, no people."""

from datetime import datetime

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession

from src.organisations import day_sections
from src.organisations.day_sections import MAX_LINES, DayLine, DayPart

from .models import Incident, IncidentStatus
from .record_links import KIND, READ_KEY


def _line(incident: Incident, airport: str | None, start: datetime) -> DayLine:
    details = [incident.status.capitalize()]
    if incident.location:
        details.append(incident.location)
    if incident.exercise:
        details.append("Exercise")
    if airport is not None and incident.airport is None:
        details.append("Airport not stated")
    return DayLine(
        text=f"{incident.reference} {incident.title}",
        at=incident.occurred_at,
        group="On this day"
        if incident.occurred_at >= start
        else "Still open from before",
        details=tuple(details),
        kind=KIND,
        id=incident.id,
    )


async def _source(
    session: AsyncSession,
    organisation_id: str,
    airport: str | None,
    start: datetime,
    stop: datetime,
) -> DayPart:
    where = [
        Incident.organisation_id == organisation_id,
        Incident.occurred_at < stop,
        sa.or_(
            Incident.occurred_at >= start,
            Incident.status == IncidentStatus.OPEN.value,
        ),
    ]
    # Without an airport the report is about the logs that name none, so an
    # incident of a named airport belongs to that airport's report.
    where.append(
        Incident.airport.is_(None)
        if airport is None
        else sa.or_(Incident.airport == airport, Incident.airport.is_(None))
    )
    total = await session.scalar(
        sa.select(sa.func.count()).select_from(Incident).where(*where)
    )
    rows = await session.scalars(
        sa.select(Incident)
        .where(*where)
        .order_by((Incident.occurred_at < start), Incident.occurred_at, Incident.id)
        .limit(MAX_LINES)
    )
    return DayPart(total or 0, [_line(row, airport, start) for row in rows])


SECTION = day_sections.DaySection(
    product="incidents",
    title="Incidents",
    source=_source,
    read_key=READ_KEY,
    expected=True,
)


def register() -> None:
    day_sections.register(SECTION)
