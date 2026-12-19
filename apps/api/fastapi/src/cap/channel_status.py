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
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.auth.policy import require_permission
from src.cap.delivery import JOB_CHANNELS, error_class
from src.cap.models import (
    CapAlert,
    CapJobEvent,
    CapJobStatus,
    CapLifecycleState,
    CapMessageType,
    CapScope,
    CapStatus,
)
from src.cap.schemas import CapChannelStatusListPublic, CapChannelStatusPublic
from src.utils.datetime import utc_now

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
                CapAlert.lifecycle_state == CapLifecycleState.PUBLISHED,
                CapAlert.scope == CapScope.PUBLIC,
                CapAlert.status == CapStatus.ACTUAL,
                CapAlert.msg_type.in_({CapMessageType.ALERT, CapMessageType.UPDATE}),
                CapAlert.sent <= utc_now(),
                CapAlert.published_at.is_not(None),
            )
        )
    ).scalar_one()


async def _failed_error_class(
    session: AsyncSession, *, kind: str, failed_at: datetime
) -> str | None:
    job = (
        (
            await session.execute(
                select(CapJobEvent)
                .where(
                    CapJobEvent.kind == kind,
                    CapJobEvent.status == CapJobStatus.FAILED,
                    CapJobEvent.updated_at == failed_at,
                )
                .limit(1)
            )
        )
        .scalars()
        .first()
    )
    return error_class(job) if job is not None else None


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
    # Newest SUCCEEDED and FAILED time per kind, aggregated in SQL.
    rows = (
        await session.execute(
            select(
                CapJobEvent.kind,
                sa.func.max(CapJobEvent.updated_at).filter(
                    CapJobEvent.status == CapJobStatus.SUCCEEDED
                ),
                sa.func.max(CapJobEvent.updated_at).filter(
                    CapJobEvent.status == CapJobStatus.FAILED
                ),
            )
            .where(CapJobEvent.kind.in_(kinds))
            .group_by(CapJobEvent.kind)
        )
    ).all()
    times = {kind: (ok, bad) for kind, ok, bad in rows}
    for key, label, kind in JOB_CHANNELS:
        ok, bad = times.get(kind, (None, None))
        channels.append(
            CapChannelStatusPublic(
                key=key,
                label=label,
                state="connected",
                last_success_at=ok,
                last_failure_at=bad,
                last_error_class=(
                    await _failed_error_class(session, kind=kind, failed_at=bad)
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
