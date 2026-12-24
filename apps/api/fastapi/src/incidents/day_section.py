"""The incidents part of the daily report (``src/organisations/day_sections.py``).

The day's incidents, and earlier ones that were open at some time of the day.
Reference, title, place and status only: no notes, no people. The status is the one
at the end of the day, read from the timeline, so a report made or corrected later
does not show what happened afterwards."""

from datetime import datetime

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession

from src.organisations import day_sections
from src.organisations.day_sections import MAX_LINES, DayLine, DayPart

from .models import Incident, IncidentTimelineEntry, IncidentTimelineKind
from .record_links import KIND, READ_KEY

_WORDS = {
    IncidentTimelineKind.OPENED.value: "Open",
    IncidentTimelineKind.REOPENED.value: "Open",
    IncidentTimelineKind.CLOSED.value: "Closed",
}
_OPENINGS = (IncidentTimelineKind.OPENED.value, IncidentTimelineKind.REOPENED.value)


def _step_before(moment: datetime) -> sa.ScalarSelect[str]:
    """The incident's last change of status before ``moment``; NULL for a draft."""
    step = IncidentTimelineEntry
    return (
        sa.select(step.kind)
        .where(
            step.incident_id == Incident.id,
            step.kind.in_(_WORDS),
            step.occurred_at < moment,
        )
        .order_by(step.occurred_at.desc(), step.created_at.desc(), step.id.desc())
        .limit(1)
        .correlate(Incident)
        .scalar_subquery()
    )


def _line(
    incident: Incident, step: str | None, airport: str | None, start: datetime
) -> DayLine:
    details = [_WORDS[step] if step else "Draft"]
    if incident.location:
        details.append(incident.location)
    if incident.exercise:
        details.append("Exercise")
    if airport is not None and incident.airport is None:
        details.append("Airport not stated")
    return DayLine(
        text=f"{incident.reference} {incident.title}",
        at=incident.occurred_at,
        group="On this day" if incident.occurred_at >= start else "From an earlier day",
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
    opened_that_day = sa.exists().where(
        IncidentTimelineEntry.incident_id == Incident.id,
        IncidentTimelineEntry.kind.in_(_OPENINGS),
        IncidentTimelineEntry.occurred_at >= start,
        IncidentTimelineEntry.occurred_at < stop,
    )
    where = [
        Incident.organisation_id == organisation_id,
        Incident.occurred_at < stop,
        sa.or_(
            Incident.occurred_at >= start,
            _step_before(start).in_(_OPENINGS),
            opened_that_day,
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
    rows = await session.execute(
        sa.select(Incident, _step_before(stop))
        .where(*where)
        .order_by((Incident.occurred_at < start), Incident.occurred_at, Incident.id)
        .limit(MAX_LINES)
    )
    return DayPart(
        total or 0, [_line(row, step, airport, start) for row, step in rows.tuples()]
    )


async def _airports(
    session: AsyncSession, organisation_id: str, ids: list[str]
) -> dict[str, str | None]:
    rows = await session.execute(
        sa.select(Incident.id, Incident.airport).where(
            Incident.organisation_id == organisation_id, Incident.id.in_(ids)
        )
    )
    return dict(rows.tuples().all())


async def _named_airports(
    session: AsyncSession, organisation_id: str
) -> set[str | None]:
    rows = await session.scalars(
        sa.select(Incident.airport)
        .where(Incident.organisation_id == organisation_id)
        .distinct()
    )
    return set(rows)


SECTION = day_sections.DaySection(
    product="incidents",
    title="Incidents",
    read_key=READ_KEY,
    source=_source,
    expected=True,
    named_airports=_named_airports,
    until_now=True,
)
ENTRIES = day_sections.EntrySource(
    kind=KIND, title="Incidents", read_key=READ_KEY, airports=_airports
)


def register() -> None:
    day_sections.register(SECTION)
    day_sections.register_entries(ENTRIES)
