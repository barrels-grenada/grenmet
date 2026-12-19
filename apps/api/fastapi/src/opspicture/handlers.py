"""Integration event handlers of the ops picture (ADR-0078, ADR-0079 decision 6).

A handler never commits (``src/integration_events.py``). Each one is idempotent
on its own as well as through the receipt: it upserts on the item's unique key.
An event it does not know is ignored, so a new step a publisher adds (such as
``.amended``) never fails the worker; it just waits for a handler.
"""

import logging
from datetime import datetime
from typing import Any

from sqlalchemy import case, or_, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from src.integration_events import IntegrationEvent
from src.utils.datetime import utc_now

from .models import PictureItem

logger = logging.getLogger(__name__)

AVIATIONMET = "aviationmet"
INCIDENTS = "incidents"
INCIDENT_CHECKLIST_UPDATED = "incidents.checklist_updated"
#: Incident event name to whether the incident is active afterwards.
_INCIDENT_STEPS = {
    "incidents.incident_opened": True,
    "incidents.incident_closed": False,
    "incidents.incident_reopened": True,
}
#: Step suffix to whether the warning is active afterwards. ``amended`` (#3492) also
#: ends the superseded item (``supersedes_id``), see ``on_aviationmet_warning``.
_STEPS = {"issued": True, "cancelled": False, "expired": False, "amended": True}
_KINDS = {
    "aerodrome_warning": "Aerodrome warning",
    "wind_shear_warning": "Wind shear warning",
}


def _naive(moment: datetime) -> datetime:
    return moment.replace(tzinfo=None) if moment.tzinfo else moment


def _parse(name: str) -> tuple[str, bool] | None:
    """``(noun, active)`` of an ``aviationmet.<noun>_<step>`` name, else ``None``."""
    publisher, _, rest = name.partition(".")
    if publisher != AVIATIONMET:
        return None
    for noun in _KINDS:
        step = rest.removeprefix(f"{noun}_")
        if step != rest and step in _STEPS:
            return noun, _STEPS[step]
    return None


_KEY = ["organisation_id", "section", "source_id"]


async def on_aviationmet_warning(
    session: AsyncSession, event: IntegrationEvent
) -> None:
    """Keep the active-warnings section: an issue adds the item, a cancel or an
    expiry ends it, an amendment adds the new item and ends the one it supersedes
    (in the same organisation; an end that came first stays ended). Anything else
    is ignored."""
    parsed = _parse(event.name)
    data = event.data.model_dump()
    organisation_id = event.organisation_id
    warning_id = data.get("warning_id")
    valid_to = data.get("valid_to")
    if parsed is None or not organisation_id or not warning_id:
        logger.info(
            "Ops picture ignored an event it has no handler for",
            extra={"area": "opspicture"},
        )
        return
    noun, active = parsed
    phenomenon = str(data.get("phenomenon", "")).replace("_", " ")
    title = f"{_KINDS[noun]} {data.get('aerodrome', '')}: {phenomenon}"
    now = utc_now()
    statement = pg_insert(PictureItem).values(
        organisation_id=organisation_id,
        section=AVIATIONMET,
        source_id=str(warning_id),
        title=title[:200],
        severity="warning",
        occurred_at=_naive(event.occurred_at),
        valid_until=_naive(valid_to) if isinstance(valid_to, datetime) else None,
        active=active,
        updated_at=now,
    )
    if active:
        # An issue never reopens an item an end event already closed, but it
        # fills in the details of one an early end or amendment created.
        statement = statement.on_conflict_do_update(
            index_elements=_KEY,
            set_={
                "title": statement.excluded.title,
                "occurred_at": statement.excluded.occurred_at,
                "valid_until": statement.excluded.valid_until,
                "updated_at": now,
            },
        )
    else:
        statement = statement.on_conflict_do_update(
            index_elements=_KEY, set_={"active": False, "updated_at": now}
        )
    await session.execute(statement)
    superseded = data.get("supersedes_id")
    if event.name.endswith("_amended") and superseded and superseded != warning_id:
        await session.execute(
            pg_insert(PictureItem)
            .values(
                organisation_id=organisation_id,
                section=AVIATIONMET,
                source_id=str(superseded),
                title=title[:200],
                severity="warning",
                occurred_at=_naive(event.occurred_at),
                valid_until=None,
                active=False,
                updated_at=now,
            )
            .on_conflict_do_update(
                index_elements=_KEY, set_={"active": False, "updated_at": now}
            )
        )


def _details(data: dict[str, Any], event: IntegrationEvent) -> dict[str, Any]:
    location = data.get("location")
    return {
        "location": str(location)[:200] if location else None,
        "checks_done": data.get("checks_done"),
        "checks_total": data.get("checks_total"),
        "details_at": _naive(event.occurred_at),
    }


async def on_checklist(session: AsyncSession, event: IntegrationEvent) -> None:
    """Update the location and checklist progress of an incident item already in
    the picture (an item with no details yet takes the first event).
    The newest event wins; it never adds an item or changes its state or time,
    and one that arrives before the opening is ignored (the opening carries the
    progress as of then)."""
    data = event.data.model_dump()
    incident_id = data.get("incident_id")
    organisation_id = event.organisation_id
    if (
        event.name != INCIDENT_CHECKLIST_UPDATED
        or not organisation_id
        or not incident_id
    ):
        logger.info(
            "Ops picture ignored an event it has no handler for",
            extra={"area": "opspicture"},
        )
        return
    moment = _naive(event.occurred_at)
    await session.execute(
        update(PictureItem)
        .where(
            PictureItem.organisation_id == organisation_id,
            PictureItem.section == INCIDENTS,
            PictureItem.source_id == str(incident_id),
            or_(PictureItem.details_at.is_(None), PictureItem.details_at <= moment),
        )
        .values(
            location=_details(data, event)["location"],
            checks_done=data.get("checks_done"),
            checks_total=data.get("checks_total"),
            details_at=moment,
            updated_at=utc_now(),
        )
    )


async def on_incident(session: AsyncSession, event: IntegrationEvent) -> None:
    """Keep the incidents section: an opening adds the item, a closing ends it, a
    reopening brings it back. The newest step by event time wins, so a step that
    arrives late (a closing before its opening, an opening after a later closing)
    never undoes a newer one; the item's time is that of the step applied.
    Anything else is ignored."""
    active = _INCIDENT_STEPS.get(event.name)
    data = event.data.model_dump()
    organisation_id = event.organisation_id
    incident_id = data.get("incident_id")
    if active is None or not organisation_id or not incident_id:
        logger.info(
            "Ops picture ignored an event it has no handler for",
            extra={"area": "opspicture"},
        )
        return
    reference = data.get("reference")
    title = (
        f"{reference}: {data.get('title', '')}"
        if reference
        else str(data.get("title", ""))
    )
    now = utc_now()
    statement = pg_insert(PictureItem).values(
        organisation_id=organisation_id,
        section=INCIDENTS,
        source_id=str(incident_id),
        title=title[:200],
        severity=str(data.get("severity", "warning"))[:20],
        occurred_at=_naive(event.occurred_at),
        valid_until=None,
        active=active,
        updated_at=now,
        **_details(data, event),
    )
    # The details follow the newest event that carried them (a checklist tick
    # may be newer than the step being applied).
    excluded = statement.excluded
    newer = PictureItem.details_at.is_(None) | (
        PictureItem.details_at <= excluded.details_at
    )
    statement = statement.on_conflict_do_update(
        index_elements=_KEY,
        set_={
            "title": excluded.title,
            "severity": excluded.severity,
            "occurred_at": excluded.occurred_at,
            "active": active,
            "updated_at": now,
            "location": case((newer, excluded.location), else_=PictureItem.location),
            "checks_done": case(
                (newer, excluded.checks_done), else_=PictureItem.checks_done
            ),
            "checks_total": case(
                (newer, excluded.checks_total), else_=PictureItem.checks_total
            ),
            "details_at": case(
                (newer, excluded.details_at), else_=PictureItem.details_at
            ),
        },
        where=PictureItem.occurred_at <= statement.excluded.occurred_at,
    )
    await session.execute(statement)


OPSLOG = "opslog"
OPSLOG_ENTRY_POSTED = "opslog.entry_posted"
OPSLOG_ENTRY_UPDATED = "opslog.entry_updated"


async def on_opslog_entry(session: AsyncSession, event: IntegrationEvent) -> None:
    """Keep the ops log section. A posted entry adds an item titled with its text
    (cut to the picture limit); a repeat changes nothing. An update (#4220)
    replaces the text, the newest event winning, and a private one ends the item
    so it is no longer shown. A private post, another event, or one with no
    organisation is ignored."""
    data = event.data.model_dump()
    entry_id = data.get("entry_id")
    organisation_id = event.organisation_id
    updated = event.name == OPSLOG_ENTRY_UPDATED
    private = bool(data.get("private"))
    if (
        event.name not in (OPSLOG_ENTRY_POSTED, OPSLOG_ENTRY_UPDATED)
        or (private and not updated)
        or not organisation_id
        or not entry_id
    ):
        logger.info(
            "Ops picture ignored an event it has no handler for",
            extra={"area": "opspicture"},
        )
        return
    now = utc_now()
    statement = pg_insert(PictureItem).values(
        organisation_id=organisation_id,
        section=OPSLOG,
        source_id=str(entry_id),
        title="" if private else str(data.get("text", ""))[:200],
        severity="info",
        occurred_at=_naive(event.occurred_at),
        valid_until=None,
        active=not private,
        updated_at=now,
    )
    if not updated:
        await session.execute(statement.on_conflict_do_nothing(index_elements=_KEY))
        return
    await session.execute(
        statement.on_conflict_do_update(
            index_elements=_KEY,
            set_={
                "title": statement.excluded.title,
                "active": statement.excluded.active,
                "occurred_at": statement.excluded.occurred_at,
                "updated_at": now,
            },
            where=PictureItem.occurred_at <= statement.excluded.occurred_at,
        )
    )
