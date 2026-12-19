"""The integration events incidents publishes (#2887, ADR-0078, ADR-0079).

``incidents.incident_opened`` when a draft is opened and ``incidents.incident_closed``
when an open incident is closed, and ``incidents.incident_reopened`` when a closed one
is reopened. All carry ``IncidentEvent``: identity, reference, title, a severity
word, the place and checklist counts (#4459), no names of people and no other
free-text details. The place is free text, so a consumer shows it only to a reader
holding ``incidents.incidents.read``. ``incidents.checklist_updated`` (a tick, or
an edit of the place of an open incident) carries the same payload.
The occurrence key is ``<incident id>:open`` for the opening and
``<incident id>:<close|reopen>:<time of the step>`` after it, so publishing a step
twice adds nothing while a second close after a reopening is a new event. The event
time is the time of the step; a consumer applies the newest. Training exercises
publish nothing.
"""

from datetime import datetime

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src import integration_events
from src.models import BaseModel
from src.utils.datetime import utc_now

from .models import Incident, IncidentCheck
from .register import CHECKLIST_UPDATED, CLOSED, OPENED, PUBLISHER, REOPENED

#: Incidents carry no severity of their own yet; every one shows as a warning.
DEFAULT_SEVERITY = "warning"


class IncidentEvent(BaseModel):
    """What a consumer learns about an incident step."""

    incident_id: str
    reference: str | None = None
    title: str
    severity: str = DEFAULT_SEVERITY
    #: Where it is (a place, never a person) and checklist lines done of the
    #: total as of the event (#4459).
    location: str | None = None
    checks_done: int = 0
    checks_total: int = 0


async def _progress(session: AsyncSession, incident: Incident) -> tuple[int, int]:
    await session.flush()
    row = (
        await session.execute(
            select(func.count(IncidentCheck.done_at), func.count()).where(
                IncidentCheck.incident_id == incident.id
            )
        )
    ).one()
    return int(row[0]), int(row[1])


async def _publish(
    session: AsyncSession,
    incident: Incident,
    event: str,
    key: str,
    occurred_at: datetime | None = None,
) -> None:
    if incident.exercise:
        return
    done, total = await _progress(session, incident)
    await integration_events.publish(
        session,
        publisher=PUBLISHER,
        event=event,
        data=IncidentEvent(
            incident_id=incident.id,
            reference=incident.reference,
            title=incident.title,
            location=incident.location,
            checks_done=done,
            checks_total=total,
        ),
        key=key,
        organisation_id=incident.organisation_id,
        occurred_at=occurred_at,
    )


async def publish_opened(session: AsyncSession, incident: Incident) -> None:
    """Publish the opening in the caller's transaction (no commit)."""
    await _publish(session, incident, OPENED, f"{incident.id}:open")


async def publish_closed(session: AsyncSession, incident: Incident) -> None:
    """Publish the closing in the caller's transaction (no commit)."""
    moment = incident.closed_at
    if moment is None:
        raise ValueError("A closed incident has a closing time")
    await _publish(
        session, incident, CLOSED, f"{incident.id}:close:{moment.isoformat()}", moment
    )


async def publish_reopened(
    session: AsyncSession, incident: Incident, moment: datetime
) -> None:
    """Publish the reopening, stamped ``moment``, in the caller's transaction."""
    await _publish(
        session,
        incident,
        REOPENED,
        f"{incident.id}:reopen:{moment.isoformat()}",
        moment,
    )


async def publish_checklist_updated(session: AsyncSession, incident: Incident) -> None:
    """Publish the new checklist progress in the caller's transaction (no commit).
    Every tick is its own event (the key carries the time); the newest wins."""
    moment = utc_now()
    await _publish(
        session,
        incident,
        CHECKLIST_UPDATED,
        f"{incident.id}:checklist:{moment.isoformat()}",
        moment,
    )
