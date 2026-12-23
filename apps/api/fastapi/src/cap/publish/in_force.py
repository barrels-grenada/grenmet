"""Whether a warning message may still be sent (#4783).

One rule for email, browser alerts and webhooks, read again right before each send, so a
retry never tells people something that a later message already changed.
"""

import uuid

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased
from sqlalchemy.sql.elements import ColumnElement

from src.cap.leading import is_all_clear
from src.cap.models import (
    CapAlert,
    CapInfo,
    CapJobEvent,
    CapJobStatus,
    CapLifecycleState,
    CapMessageType,
    CapReference,
)
from src.utils.datetime import utc_now


class SendingStopped(Exception):
    """The message lost its place during a run: what is left is skipped, not failed."""

    def __init__(self, reason: str, delivered: list[str]) -> None:
        super().__init__(reason)
        self.reason = reason
        self.delivered = delivered


def _open() -> ColumnElement[bool]:
    return or_(CapInfo.expires.is_(None), CapInfo.expires > utc_now())


async def reason_not_to_send(
    *, session: AsyncSession, alert_id: uuid.UUID, mail: bool = False
) -> str | None:
    """Why this message must not go out any more, or None while it should.

    - A Cancel always goes out: a false warning must be withdrawable.
    - A message that was cancelled, or that a later one replaced, does not.
    - An Alert that has ended does not. Ended is every info block over, also before
      ``expiry.py`` says so, or expired by hand.
    - An Update that has ended does not either, unless an earlier message it names would
      still be running: people who hold that one must hear that it ended.
    - ``mail``: a replaced message still goes by email until the email of its Update
      is queued (``update_not_mailed``), or its readers could get neither.
    """
    # Columns, not the mapped row: the session may still hold that row from earlier.
    alert = (
        await session.execute(
            select(
                CapAlert.msg_type,
                CapAlert.lifecycle_state,
            ).where(CapAlert.id == alert_id)
        )
    ).one_or_none()
    if alert is None or alert.msg_type == CapMessageType.CANCEL:
        return None
    if alert.lifecycle_state == CapLifecycleState.CANCELLED:
        return "alert is cancelled"
    if mail and await update_not_mailed(session=session, alert_id=alert_id):
        return "alert has expired" if await _has_ended(session, alert_id) else None
    update = alert.msg_type == CapMessageType.UPDATE
    if update and await _later_ones(session, alert_id):
        return "alert is replaced"
    if alert.lifecycle_state == CapLifecycleState.EXPIRED:
        reason = "alert is expired"
    elif await _has_ended(session, alert_id):
        reason = "alert has expired"
    else:
        return None
    if update and await _an_earlier_one_would_run(session, alert_id):
        return None
    return reason


async def _later_ones(session: AsyncSession, alert_id: uuid.UUID) -> list[uuid.UUID]:
    """The published messages that replaced or cancelled this one.

    Publishing checked their references, so one that names this message did end it.
    ``expiry.py`` leaves the same state as a replacement, so the state does not tell.
    """
    old, later = aliased(CapAlert), aliased(CapAlert)
    found = await session.scalars(
        select(later.id)
        .distinct()
        .join(CapReference, CapReference.alert_id == later.id)
        .join(old, old.identifier == CapReference.identifier)
        .where(
            old.id == alert_id,
            later.published_at.is_not(None),
            later.msg_type.in_((CapMessageType.UPDATE, CapMessageType.CANCEL)),
            later.sender == old.sender,
            later.status == old.status,
            later.scope == old.scope,
        )
    )
    return list(found.all())


async def update_not_mailed(*, session: AsyncSession, alert_id: uuid.UUID) -> bool:
    """True when an Update replaced this message and its own email is not queued.

    Its email job queues every reader's message or none, so until it succeeds nobody has
    the Update by email, and an earlier email cannot arrive after it. This holds only
    while that Update warns: not once it ended, was cancelled or replaced, and not for an
    All Clear.
    """
    later = await _later_ones(session, alert_id)
    if len(later) != 1:
        return False
    newer = (
        await session.execute(
            select(CapAlert.msg_type, CapAlert.lifecycle_state).where(
                CapAlert.id == later[0]
            )
        )
    ).one()
    if tuple(newer) != (CapMessageType.UPDATE, CapLifecycleState.PUBLISHED):
        return False
    jobs = await session.scalars(
        select(CapJobEvent.status).where(
            CapJobEvent.alert_id == later[0], CapJobEvent.kind == "publish.email"
        )
    )
    waiting = {CapJobStatus.QUEUED, CapJobStatus.RUNNING, CapJobStatus.FAILED}
    statuses = set(jobs.all())
    if not statuses or not statuses <= waiting:
        return False
    parts = await session.scalars(
        select(CapInfo).where(CapInfo.alert_id == later[0], _open())
    )
    return any(not is_all_clear(part) for part in parts)


async def _has_ended(session: AsyncSession, alert_id: uuid.UUID) -> bool:
    """True when the message has info blocks and every one is over."""
    blocks = select(CapInfo.id).where(CapInfo.alert_id == alert_id).limit(1)
    return (
        await session.scalar(blocks) is not None
        and await session.scalar(blocks.where(_open())) is None
    )


async def _an_earlier_one_would_run(session: AsyncSession, alert_id: uuid.UUID) -> bool:
    """True when a message that this one names has an info block that is not over."""
    found = await session.scalar(
        select(CapInfo.id)
        .join(CapAlert, CapAlert.id == CapInfo.alert_id)
        .join(CapReference, CapReference.identifier == CapAlert.identifier)
        .where(CapReference.alert_id == alert_id, _open())
        .limit(1)
    )
    return found is not None


async def stop_if_withdrawn(
    *, session: AsyncSession, alert_id: uuid.UUID | None, delivered: list[str]
) -> None:
    """Called before each recipient of a run; raises ``SendingStopped``."""
    if alert_id is None:
        return
    reason = await reason_not_to_send(session=session, alert_id=alert_id)
    if reason is not None:
        raise SendingStopped(reason, delivered)
