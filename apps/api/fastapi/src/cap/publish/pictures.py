"""Whether a warning's pictures still say what has happened to it (#4665)."""

import logging
import uuid
from collections.abc import Sequence
from datetime import datetime, timedelta

from sqlalchemy import and_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.cap.models import (
    CapAlert,
    CapInfo,
    CapJobEvent,
    CapJobStatus,
    CapLifecycleState,
    CapMessageType,
    CapReference,
    CapScope,
    CapStatus,
)
from src.cap.picture import Standing, in_force
from src.cap.tasks import PICTURE_KINDS
from src.utils.datetime import utc_now
from src.worker.config import worker_settings

MAX_REDRAWS_PER_RUN = 20
# The check looks at warnings or parts withdrawn or ended this recently.
logger = logging.getLogger(__name__)

_SWEEP_WINDOW = timedelta(days=7)
_MAX_SWEPT = 500


async def state_of(
    *, session: AsyncSession, alert: CapAlert, now: datetime
) -> tuple[Standing, str]:
    """What has happened to a warning, and the key of what a picture shows.

    The key is the standing, or for a warning still in force with parts that have
    ended, how many: a picture stored under another key is out of date.
    """
    later = set(
        await session.scalars(
            select(CapAlert.msg_type)
            .join(CapReference, CapReference.alert_id == CapAlert.id)
            .where(
                CapReference.identifier == alert.identifier,
                CapAlert.published_at.is_not(None),
                CapAlert.status == CapStatus.ACTUAL,
                CapAlert.scope == CapScope.PUBLIC,
            )
        )
    )
    state = await session.scalar(
        select(CapAlert.lifecycle_state).where(CapAlert.id == alert.id)
    )
    if CapMessageType.CANCEL in later or state == CapLifecycleState.CANCELLED:
        return "cancelled", "cancelled"
    if CapMessageType.UPDATE in later:
        return "replaced", "replaced"
    if state == CapLifecycleState.EXPIRED:
        return "ended", "ended"
    ends = list(
        await session.scalars(
            select(CapInfo.expires).where(CapInfo.alert_id == alert.id)
        )
    )
    over = sum(not in_force(end, now) for end in ends)
    if ends and over == len(ends):
        return "ended", "ended"
    return "current", f"current:{over}" if over else "current"


def shown_key(
    jobs: Sequence[CapJobEvent], *, unrecorded: str | None = None
) -> str | None:
    """The key the stored picture was drawn under, or None when none was stored.

    A picture drawn before the key was recorded is ``unrecorded``: unknown.
    """
    done = [job for job in jobs if job.status == CapJobStatus.SUCCEEDED]
    if not done:
        return None
    result = max(done, key=lambda job: job.updated_at).result or {}
    key = result.get("standing", unrecorded)
    return None if key is None else str(key)


#: The standings after which a warning's picture must no longer say it is in force.
_OVER = ("cancelled", "replaced", "ended")


async def known_out_of_date(
    *, session: AsyncSession, alert_id: uuid.UUID, kind: str
) -> bool:
    """Whether the stored picture of ``kind`` is known to show an old state (#4738).

    Known means it was stored under a key other than the warning's present one. A
    picture with no recorded key is known to be old only once the warning is
    cancelled, replaced or ended. No stored picture is not known to be old. At most
    five queries, the last four only when a picture was stored.
    """
    jobs = list(
        await session.scalars(
            select(CapJobEvent).where(
                CapJobEvent.alert_id == alert_id,
                CapJobEvent.kind == kind,
                CapJobEvent.status == CapJobStatus.SUCCEEDED,
            )
        )
    )
    if not jobs:
        return False
    alert = await session.get(CapAlert, alert_id)
    if alert is None:
        return False
    _, key_now = await state_of(session=session, alert=alert, now=utc_now())
    shown = shown_key(jobs)
    return key_now in _OVER if shown is None else shown != key_now


def _covers(job: CapJobEvent, key: str) -> bool:
    """Whether the newest job leaves nothing to queue for the state ``key``."""
    if job.status in (CapJobStatus.QUEUED, CapJobStatus.RUNNING):
        return True
    if job.status == CapJobStatus.FAILED:
        # The dispatcher tries it again, and draws the state it finds then.
        if job.attempts < worker_settings.CAP_JOB_MAX_ATTEMPTS:
            return True
    elif job.status != CapJobStatus.SKIPPED:
        return False
    # It gave up: only a state it was not queued for is worth another job.
    return job.payload.get("standing") == key


async def queue_stale_pictures(
    *, session: AsyncSession, limit: int = MAX_REDRAWS_PER_RUN
) -> int:
    """Queue a redraw for each picture that shows an old state, ``limit`` at most.

    A picture already waiting is left alone. A redraw that gave up is not queued
    again for the same state: a person retries it from the delivery view. Commits
    after each warning, so only one row is locked at a time, and an error on one
    warning does not stop the others.
    """
    now = utc_now()
    since = now - _SWEEP_WINDOW
    part_ended = (
        select(CapInfo.id)
        .where(
            CapInfo.alert_id == CapAlert.id,
            CapInfo.expires <= now,
            CapInfo.expires >= since,
        )
        .exists()
    )
    alert_ids = await session.scalars(
        select(CapAlert.id)
        .where(
            CapAlert.status == CapStatus.ACTUAL,
            CapAlert.scope == CapScope.PUBLIC,
            or_(
                and_(
                    CapAlert.lifecycle_state.in_(
                        (CapLifecycleState.CANCELLED, CapLifecycleState.EXPIRED)
                    ),
                    CapAlert.updated_at >= since,
                ),
                and_(
                    CapAlert.lifecycle_state == CapLifecycleState.PUBLISHED,
                    part_ended,
                ),
            ),
        )
        .order_by(CapAlert.updated_at.desc())
        .limit(_MAX_SWEPT)
    )
    found = alert_ids.all()
    if len(found) >= _MAX_SWEPT:
        # The window is ordered by last change: older warnings wait for a later run.
        logger.warning(
            "CAP stale picture check hit its limit", extra={"limit": _MAX_SWEPT}
        )
    queued = 0
    for alert_id in found:
        if queued >= limit:
            break
        try:
            added = await _queue_redraws(
                session=session, alert_id=alert_id, now=now, limit=limit - queued
            )
            # commit: frees this warning's row lock before the next one is taken
            await session.commit()
        except Exception as exc:
            await session.rollback()
            logger.exception(
                "CAP stale picture check failed for a warning",
                extra={"alert_id": str(alert_id), "error_type": type(exc).__name__},
            )
            continue
        queued += added
    return queued


async def _queue_redraws(
    *, session: AsyncSession, alert_id: uuid.UUID, now: datetime, limit: int
) -> int:
    """Queue one warning's out-of-date pictures. Another run's locked row is
    skipped, so two runs at once never queue the same redraw twice."""
    alert = await session.scalar(
        select(CapAlert)
        .where(CapAlert.id == alert_id)
        .with_for_update(skip_locked=True)
        .execution_options(populate_existing=True)
    )
    if alert is None:
        return 0
    rows = await session.scalars(
        select(CapJobEvent)
        .where(
            CapJobEvent.alert_id == alert.id,
            CapJobEvent.kind.in_(PICTURE_KINDS),
        )
        .order_by(CapJobEvent.created_at)
        .execution_options(populate_existing=True)
    )
    jobs = list(rows.all())
    if not jobs:
        return 0
    _, key = await state_of(session=session, alert=alert, now=now)
    queued = 0
    for kind in PICTURE_KINDS:
        mine = [job for job in jobs if job.kind == kind]
        if queued >= limit or not mine or _covers(mine[-1], key):
            continue
        # With no key kept, the check takes it for current and draws it again.
        if shown_key(mine, unrecorded="current") in (None, key):
            continue
        session.add(
            CapJobEvent(
                alert_id=alert.id,
                kind=kind,
                payload={"alert_id": str(alert.id), "standing": key},
            )
        )
        queued += 1
    return queued
