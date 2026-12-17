"""Per-channel delivery view of one warning (#907, read-only slice).

One row per delivery channel for one alert: the public feed, email, browser
push, webhooks, the social image and WIS2. Status, attempts and times come from
the ``CapJobEvent`` rows the worker keeps. The last error is only its class
name, never the provider's message, a URL or a recipient address. Manual
republish is not part of this slice.
"""

import re
import uuid

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.auth.policy import require_permission
from src.cap.exceptions import CapAlertNotFoundError
from src.cap.models import CapAlert, CapJobEvent, CapJobStatus, CapLifecycleState
from src.cap.schemas import (
    CapDeliveryChannelPublic,
    CapDeliveryStatus,
    CapDeliveryViewPublic,
)
from src.cap.tasks import NOT_CONFIGURED_CHANNELS

# (channel key, label, job kind). The public feed has no job: the alert row is
# the feed entry once it is published.
JOB_CHANNELS: tuple[tuple[str, str, str], ...] = (
    ("email", "Email", "publish.email"),
    ("push", "Browser push", "publish.push"),
    ("webhooks", "Webhooks", "publish.webhooks"),
    ("social", "Social image", "publish.social_image"),
)
_LIVE_STATES = frozenset(
    {
        CapLifecycleState.PUBLISHED,
        CapLifecycleState.EXPIRED,
        CapLifecycleState.CANCELLED,
    }
)
_STATUS_WORDS: dict[CapJobStatus, CapDeliveryStatus] = {
    CapJobStatus.QUEUED: "queued",
    CapJobStatus.RUNNING: "running",
    CapJobStatus.SUCCEEDED: "succeeded",
    CapJobStatus.FAILED: "failed",
    CapJobStatus.SKIPPED: "skipped",
}
_CLASS_NAME = re.compile(r"^[A-Za-z_][A-Za-z0-9_]{0,79}$")


def error_class(job: CapJobEvent) -> str | None:
    """The class name of the job's last failure, or None when it did not fail."""
    if job.status != CapJobStatus.FAILED:
        return None
    result = job.result if isinstance(job.result, dict) else {}
    value = result.get("error_class")
    if isinstance(value, str) and _CLASS_NAME.match(value):
        return value
    return "Unknown"


def _from_job(
    *, key: str, label: str, job: CapJobEvent | None
) -> CapDeliveryChannelPublic:
    if job is None:
        return CapDeliveryChannelPublic(key=key, label=label, status="not_queued")
    return CapDeliveryChannelPublic(
        key=key,
        label=label,
        status=_STATUS_WORDS[job.status],
        attempts=job.attempts,
        last_error_class=error_class(job),
        queued_at=job.created_at,
        updated_at=job.updated_at,
        next_retry_at=job.next_retry_at if job.status == CapJobStatus.FAILED else None,
    )


async def get_delivery(
    *, session: AsyncSession, current_user: User, alert_id: uuid.UUID
) -> CapDeliveryViewPublic:
    require_permission(current_user=current_user, permission_key="cap.alert.read")
    alert = await session.get(CapAlert, alert_id)
    if alert is None:
        raise CapAlertNotFoundError()
    jobs = (
        (
            await session.execute(
                select(CapJobEvent)
                .where(CapJobEvent.alert_id == alert_id)
                .order_by(CapJobEvent.created_at)
            )
        )
        .scalars()
        .all()
    )
    latest: dict[str, CapJobEvent] = {}
    for job in jobs:
        latest[job.kind] = job

    live = alert.lifecycle_state in _LIVE_STATES
    channels = [
        CapDeliveryChannelPublic(
            key="public_feed",
            label="Public feed",
            status="succeeded" if live else "not_queued",
            attempts=0,
            queued_at=alert.published_at if live else None,
            updated_at=alert.published_at if live else None,
        )
    ]
    channels.extend(
        _from_job(key=key, label=label, job=latest.get(kind))
        for key, label, kind in JOB_CHANNELS
    )
    channels.extend(
        CapDeliveryChannelPublic(
            key=item["kind"].removeprefix("publish."),
            label=item["name"],
            status="not_configured",
        )
        for item in NOT_CONFIGURED_CHANNELS
        if item["kind"] == "publish.wis2box"
    )
    return CapDeliveryViewPublic(alert_id=alert_id, channels=channels)
