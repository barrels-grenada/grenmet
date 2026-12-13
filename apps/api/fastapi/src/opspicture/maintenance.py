"""Ops picture upkeep: catch-up replay and pruning (#2887 slice 4, ADR-0079 decision 4).

Both run in the worker (``jobs.maintain_opspicture``) and are safe to run again.

Catch-up works from the stored events: the platform outbox rows of this module's
consumer topics (``event:opspicture:<event>``). A delivered row's payload is
cleared (``src/outbox.py``), so only rows that never finished can be replayed: a
dead row goes back to pending (``outbox.rearm``, capped at ``MAX_REARMS``) and a
pending row that waits out a back-off is brought forward. The drain then runs the
handler, whose receipt and upserts make a repeat change nothing. Only rows from
the last ``WINDOW`` are replayed, so a replayed opening never revives an item that
pruning already removed.

Pruning keeps the table to what the picture can still show: a row ended, lapsed
or (ops log) posted more than ``WINDOW`` ago goes. An end that arrives before its
start is protected for that long, which is far beyond any outbox delay.
"""

import logging
from dataclasses import dataclass
from datetime import datetime, timedelta

from sqlalchemy import ColumnElement, delete, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src import outbox
from src.utils.datetime import utc_now

from .models import PictureItem
from .service import SECTIONS

logger = logging.getLogger(__name__)

#: How far back a replay reaches and how long an ended item is kept.
WINDOW = timedelta(hours=48)
PRUNE_BATCH = 1000
#: A pending row is brought forward only when it waits longer than the outbox's
#: longest back-off (one hour), so a normal retry delay is respected.
ADVANCE_AFTER = timedelta(hours=1)
#: Re-arms the hourly catch-up may spend on one row. The rest of ``outbox.MAX_REARMS``
#: stays with the operator, so a row still failing after a fix ships can be retried,
#: and a bad row fires the dead-letter alert again at most once from this job.
AUTO_REARMS = 1

#: ``last_error`` of a row the outbox dead-lettered at once (``TerminalFailure``):
#: no retry can fix it, so a replay would only fire the dead-letter signal again.
_TERMINAL = "TerminalFailure"
#: This module's consumer name in the outbox topic (``event:<consumer>:<event>``).
_TOPIC = "event:opspicture:"
OPSLOG = "opslog"


@dataclass(frozen=True)
class CatchUp:
    rearmed: int
    advanced: int
    refused: int


def _topic_filter(section: str | None) -> ColumnElement[bool]:
    """Topics of the picture's consumers; one section's when ``section`` is given.
    A section key is its publisher's name (``aviationmet.``, ``incidents.``, ...)."""
    if section is None:
        return outbox.Outbox.topic.startswith(_TOPIC, autoescape=True)
    if section not in SECTIONS:
        raise ValueError(f"Unknown ops picture section: {section!r}")
    return outbox.Outbox.topic.startswith(f"{_TOPIC}{section}.", autoescape=True)


async def catch_up(
    session: AsyncSession,
    *,
    organisation_id: str | None = None,
    section: str | None = None,
    now: datetime | None = None,
) -> CatchUp:
    """Re-arm the dead event rows of the last ``WINDOW`` and bring forward the
    pending ones that wait over an hour, for one organisation and/or section or for all. Does not commit.
    A row with no payload left (erased) or dead-lettered at once (terminal) is not touched; one that has used its
    re-arms stays dead and is counted in ``refused``; catch-up spends at most
    ``AUTO_REARMS`` per row and leaves the rest to the operator."""
    moment = now or utc_now()
    scope: list[ColumnElement[bool]] = [
        _topic_filter(section),
        outbox.Outbox.created_at >= moment - WINDOW,
    ]
    if organisation_id is not None:
        scope.append(outbox.Outbox.organisation_id == organisation_id)
    dead = await session.scalars(
        select(outbox.Outbox)
        .where(
            *scope,
            outbox.Outbox.status == outbox.OutboxStatus.DEAD.value,
            outbox.Outbox.payload != {},
            outbox.Outbox.last_error.is_distinct_from(_TERMINAL),
        )
        .order_by(outbox.Outbox.created_at)
        .with_for_update(skip_locked=True)
    )
    rearmed = refused = 0
    for row in dead:
        if row.rearms >= AUTO_REARMS:
            refused += 1
            continue
        try:
            outbox.rearm(row, moment)
        except outbox.RearmRefused:
            refused += 1
        else:
            rearmed += 1
    moved = await session.execute(
        update(outbox.Outbox)
        .where(
            *scope,
            outbox.Outbox.status == outbox.OutboxStatus.PENDING.value,
            outbox.Outbox.next_attempt_at > moment + ADVANCE_AFTER,
        )
        .values(next_attempt_at=moment)
    )
    advanced = int(getattr(moved, "rowcount", 0) or 0)
    result = CatchUp(rearmed=rearmed, advanced=advanced, refused=refused)
    if rearmed or refused or advanced:
        logger.info(
            "Ops picture catch-up",
            extra={
                "area": "opspicture",
                "rearmed": result.rearmed,
                "advanced": result.advanced,
                "refused": result.refused,
            },
        )
    return result


async def prune(
    session: AsyncSession, *, now: datetime | None = None, batch: int = PRUNE_BATCH
) -> int:
    """Delete picture rows past ``WINDOW``: ended ones (by their last update),
    ones whose ``valid_until`` has passed, and ops log entries (by their time).
    An open item with no end time stays until its source ends it. One commit per
    batch; returns the rows deleted."""
    cutoff = (now or utc_now()) - WINDOW
    old = or_(
        PictureItem.active.is_(False) & (PictureItem.updated_at < cutoff),
        PictureItem.valid_until < cutoff,
        (PictureItem.section == OPSLOG) & (PictureItem.occurred_at < cutoff),
    )
    deleted = 0
    while True:
        ids = select(PictureItem.id).where(old).limit(batch)
        result = await session.execute(
            delete(PictureItem).where(PictureItem.id.in_(ids))
        )
        count = int(getattr(result, "rowcount", 0) or 0)
        await session.commit()
        deleted += count
        if count < batch:
            break
    return deleted
