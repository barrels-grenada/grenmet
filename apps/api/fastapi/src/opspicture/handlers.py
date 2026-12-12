"""Integration event handlers of the ops picture (ADR-0078, ADR-0079 decision 6).

A handler never commits (``src/integration_events.py``). Each one is idempotent
on its own as well as through the receipt: it upserts on the item's unique key.
An event it does not know is ignored, so a new step a publisher adds (such as
``.amended``) never fails the worker; it just waits for a handler.
"""

import logging
from datetime import datetime

from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from src.integration_events import IntegrationEvent
from src.utils.datetime import utc_now

from .models import PictureItem

logger = logging.getLogger(__name__)

AVIATIONMET = "aviationmet"
INCIDENTS = "incidents"
#: Incident event name to whether the incident is active afterwards.
_INCIDENT_STEPS = {
    "incidents.incident_opened": True,
    "incidents.incident_closed": False,
}
#: Step suffix to whether the warning is active afterwards. ``amended`` also ends the
#: item of the warning it replaces (``supersedes_id``): that warning gets no event.
_STEPS = {"issued": True, "amended": True, "cancelled": False, "expired": False}
_KINDS = {
    "aerodrome_warning": "Aerodrome warning",
    "wind_shear_warning": "Wind shear warning",
}


def _naive(moment: datetime) -> datetime:
    return moment.replace(tzinfo=None) if moment.tzinfo else moment


def _parse(name: str) -> tuple[str, str] | None:
    """``(noun, step)`` of an ``aviationmet.<noun>_<step>`` name, else ``None``."""
    publisher, _, rest = name.partition(".")
    if publisher != AVIATIONMET:
        return None
    for noun in _KINDS:
        step = rest.removeprefix(f"{noun}_")
        if step != rest and step in _STEPS:
            return noun, step
    return None


_KEY = ["organisation_id", "section", "source_id"]


async def on_aviationmet_warning(
    session: AsyncSession, event: IntegrationEvent
) -> None:
    """Keep the active-warnings section: an issue adds the item, a cancel or an
    expiry ends it, and an amendment adds its item and ends the one it replaces.
    Anything else is ignored."""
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
    noun, step = parsed
    active = _STEPS[step]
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
        # An issue never reopens an item an end event already closed.
        statement = statement.on_conflict_do_nothing(index_elements=_KEY)
    else:
        statement = statement.on_conflict_do_update(
            index_elements=_KEY, set_={"active": False, "updated_at": now}
        )
    await session.execute(statement)
    superseded_id = data.get("supersedes_id")
    if step == "amended" and superseded_id:
        await _end(session, organisation_id, str(superseded_id), title, event, now)


async def _end(
    session: AsyncSession,
    organisation_id: str,
    source_id: str,
    title: str,
    event: IntegrationEvent,
    now: datetime,
) -> None:
    """End one warning item; an item not seen yet is stored ended, so its late
    issue event cannot open it."""
    await session.execute(
        pg_insert(PictureItem)
        .values(
            organisation_id=organisation_id,
            section=AVIATIONMET,
            source_id=source_id,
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


async def on_incident(session: AsyncSession, event: IntegrationEvent) -> None:
    """Keep the incidents section: an opening adds the item, a closing ends it.
    A closing that arrives first stays closed. Anything else is ignored."""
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
    )
    if active:
        # An opening never reopens an item a closing already ended.
        statement = statement.on_conflict_do_nothing(index_elements=_KEY)
    else:
        statement = statement.on_conflict_do_update(
            index_elements=_KEY, set_={"active": False, "updated_at": now}
        )
    await session.execute(statement)


OPSLOG = "opslog"
OPSLOG_ENTRY_POSTED = "opslog.entry_posted"


async def on_opslog_entry(session: AsyncSession, event: IntegrationEvent) -> None:
    """Keep the ops log section: a posted entry adds an item titled with its text
    (cut to the picture limit). A private entry, another event, or one with no
    organisation is ignored. A repeat changes nothing."""
    data = event.data.model_dump()
    entry_id = data.get("entry_id")
    organisation_id = event.organisation_id
    if (
        event.name != OPSLOG_ENTRY_POSTED
        or data.get("private")
        or not organisation_id
        or not entry_id
    ):
        logger.info(
            "Ops picture ignored an event it has no handler for",
            extra={"area": "opspicture"},
        )
        return
    statement = (
        pg_insert(PictureItem)
        .values(
            organisation_id=organisation_id,
            section=OPSLOG,
            source_id=str(entry_id),
            title=str(data.get("text", ""))[:200],
            severity="info",
            occurred_at=_naive(event.occurred_at),
            valid_until=None,
            active=True,
            updated_at=utc_now(),
        )
        .on_conflict_do_nothing(index_elements=_KEY)
    )
    await session.execute(statement)
