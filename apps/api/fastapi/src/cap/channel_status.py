"""Real publish status per outbound channel (#4447, #4459).

Read-only. A time is only ever reported from stored data: the public feed from
the newest published Actual/Public alert, email from the mail log, other channels from
SUCCEEDED and FAILED job rows. A queued, running or skipped job proves nothing,
so it never counts as a delivery. Channels with no publisher or no data source
are reported as ``not_connected`` with no time.
"""

from datetime import datetime

import sqlalchemy as sa
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import ARRAY, aggregate_order_by
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.auth.policy import require_permission
from src.cap.delivery import (
    EMAIL_PREFIX,
    JOB_CHANNELS,
    OLD_EMAIL_PREFIX,
    checked_class,
)
from src.cap.models import (
    CapAlert,
    CapJobEvent,
    CapJobStatus,
    CapMessageType,
    CapScope,
    CapStatus,
)
from src.cap.schemas import CapChannelStatusListPublic, CapChannelStatusPublic
from src.cap.transitions import EVER_PUBLISHED_STATES
from src.notifications import mail_counts
from src.utils.datetime import utc_now

# The public feed shows Alert, Update and Cancel messages (cancels for 24 hours),
# and an alert stays visible after it expires or is replaced or cancelled.
_FEED_MESSAGE_TYPES = {
    CapMessageType.ALERT,
    CapMessageType.UPDATE,
    CapMessageType.CANCEL,
}

# Outbound feeds and acknowledgements CAP has no publisher or data source for.
NOT_CONNECTED: tuple[tuple[str, str], ...] = (
    ("wmo_alert_hub", "WMO Alert Hub"),
    ("google_public_alerts", "Google Public Alerts"),
    ("radio_ack", "Radio acknowledgement"),
)


async def _public_feed_published_at(session: AsyncSession) -> datetime | None:
    return (
        await session.execute(
            select(sa.func.max(CapAlert.published_at)).where(
                CapAlert.lifecycle_state.in_(EVER_PUBLISHED_STATES),
                CapAlert.scope == CapScope.PUBLIC,
                CapAlert.status == CapStatus.ACTUAL,
                CapAlert.msg_type.in_(_FEED_MESSAGE_TYPES),
                CapAlert.sent <= utc_now(),
                CapAlert.published_at.is_not(None),
            )
        )
    ).scalar_one()


async def get_channel_status(
    *, session: AsyncSession, current_user: User
) -> CapChannelStatusListPublic:
    require_permission(
        current_user=current_user, permission_key="cap.integrations.read"
    )
    channels = [
        CapChannelStatusPublic(
            key="public_feed",
            label="Public feed",
            state="connected",
            last_success_at=await _public_feed_published_at(session),
        )
    ]
    kinds = [kind for _, _, kind in JOB_CHANNELS]
    # A push or webhook job with nobody to send to delivers nothing.
    sent = CapJobEvent.result["count"].as_integer()
    delivered = sa.and_(
        CapJobEvent.status == CapJobStatus.SUCCEEDED,
        sa.or_(sent.is_(None), sent > 0),
    )
    failed = CapJobEvent.status == CapJobStatus.FAILED
    failed_class = sa.type_coerce(
        sa.func.array_agg(
            aggregate_order_by(
                CapJobEvent.result["error_class"].as_string(),
                CapJobEvent.updated_at.desc(),
            )
        ).filter(failed),
        ARRAY(sa.String),
    )
    # One grouped query: newest delivered and failed time per kind, plus the
    # newest failure's class name.
    rows = (
        await session.execute(
            select(
                CapJobEvent.kind,
                sa.func.max(CapJobEvent.updated_at).filter(delivered),
                sa.func.max(CapJobEvent.updated_at).filter(failed),
                failed_class[1],
            )
            .where(CapJobEvent.kind.in_(kinds))
            .group_by(CapJobEvent.kind)
        )
    ).all()
    times = {kind: (ok, bad, cls) for kind, ok, bad, cls in rows}
    mail = await mail_counts.count_mail(
        session, EMAIL_PREFIX, OLD_EMAIL_PREFIX, include_nested=True
    )
    # An email counts when the mail service took it, not when its job ended. A job that
    # failed before it queued anything is a failure too: the later one is shown.
    _, job_failed_at, job_class = times.get("publish.email", (None, None, None))
    failed_at, error = mail.last_failure_at, mail.last_error_class
    if job_failed_at and (failed_at is None or job_failed_at > failed_at):
        failed_at, error = job_failed_at, job_class
    times["publish.email"] = (mail.last_sent_at, failed_at, error)
    for key, label, kind in JOB_CHANNELS:
        ok, bad, cls = times.get(kind, (None, None, None))
        channels.append(
            CapChannelStatusPublic(
                key=key,
                label=label,
                state="connected",
                last_success_at=ok,
                last_failure_at=bad,
                last_error_class=checked_class(cls) if bad is not None else None,
            )
        )
    channels.extend(
        CapChannelStatusPublic(key=key, label=label, state="not_connected")
        for key, label in NOT_CONNECTED
    )
    return CapChannelStatusListPublic(channels=channels)
