"""When an incident's report is due at the safety office, worked out and never stored.

Handing the report over is the step from draft to open. It is due within
``REPORT_DUE_WITHIN`` of the time the occurrence happened. A training exercise has no
due time. Nothing is refused for being late: an incident entered after the time is
simply marked late.
"""

from datetime import UTC, datetime, timedelta

from sqlalchemy import ColumnElement, and_

from .models import Incident, IncidentStatus

#: A report reaches the safety office within two days of the occurrence: long enough
#: for a shift to finish, hand over and write it up, short enough that memories and
#: evidence are fresh and a serious event is not left unreviewed over a weekend.
REPORT_DUE_WITHIN = timedelta(hours=48)


#: The latest occurrence that still has a due time a calendar can hold.
LATEST_OCCURRENCE = datetime.max.replace(tzinfo=UTC).replace(tzinfo=None) - (
    REPORT_DUE_WITHIN
)


def due_at(incident: Incident) -> datetime | None:
    """The time the report is due, or ``None`` for an exercise and for a time so far
    ahead that nothing can be added to it (rows from before such times were refused)."""
    if incident.exercise or incident.occurred_at > LATEST_OCCURRENCE:
        return None
    return incident.occurred_at + REPORT_DUE_WITHIN


def is_overdue(incident: Incident, *, now: datetime) -> bool:
    """Still a draft and past its due time."""
    due = due_at(incident)
    return (
        due is not None and incident.status == IncidentStatus.DRAFT.value and now > due
    )


def was_reported_late(incident: Incident) -> bool:
    """Handed over (opened) after its due time."""
    due = due_at(incident)
    return (
        due is not None and incident.opened_at is not None and incident.opened_at > due
    )


def overdue_clause(now: datetime) -> ColumnElement[bool]:
    """The SQL form of :func:`is_overdue`, for list filters."""
    return and_(
        Incident.status == IncidentStatus.DRAFT.value,
        Incident.exercise.is_(False),
        Incident.occurred_at + REPORT_DUE_WITHIN < now,
    )
