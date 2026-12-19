"""Real publish status per outbound channel (#4447, #4459).

Read-only. A time is only ever reported from stored data: the public feed from
the newest published Actual/Public alert, a job channel from its newest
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
from src.cap.delivery import _CLASS_NAME, JOB_CHANNELS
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
    # A job that found nobody to send to ends SUCCEEDED with a zero count
    # (webhooks and push: ``count``; email: ``subscribers``). That delivered
    # nothing, so it is not a success.
    sent = sa.func.coalesce(
        CapJobEvent.result["count"].as_integer(),
        CapJobEvent.result["subscribers"].as_integer(),
    )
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
    for key, label, kind in JOB_CHANNELS:
        ok, bad, cls = times.get(kind, (None, None, None))
        channels.append(
            CapChannelStatusPublic(
                key=key,
                label=label,
                state="connected",
                last_success_at=ok,
                last_failure_at=bad,
                last_error_class=(
                    (cls if cls and _CLASS_NAME.match(cls) else "Unknown")
                    if bad is not None
                    else None
                ),
            )
        )
    channels.extend(
        CapChannelStatusPublic(key=key, label=label, state="not_connected")
        for key, label in NOT_CONNECTED
    )
    return CapChannelStatusListPublic(channels=channels)
