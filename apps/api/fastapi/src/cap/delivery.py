"""Per-channel delivery view of one warning, and a manual retry (#907).

One row per delivery channel for one alert: the public feed, email, browser
push, webhooks, the social image and WIS2. Status, attempts and times come from
the worker jobs and the email log. The last error is only its class
name, never the provider's message, a URL or a recipient address.

``retry_channel`` makes one FAILED job due again at once, with its attempts
reset so a job that ran out of attempts runs again. It never queues a second
job and never touches a queued, running, succeeded or skipped one.

The two picture channels send nothing. They can be retried after the warning is
cancelled or has ended, and are labelled "out of date" while the stored picture
shows an older state.
"""

import re
import uuid
from datetime import datetime, timedelta

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src import recipients
from src.auth.models import User
from src.auth.policy import require_permission
from src.cap.common import _record_audit
from src.cap.exceptions import (
    CapAlertNotFoundError,
    CapDeliveryChannelNotFoundError,
    CapStateError,
)
from src.cap.models import (
    CapAlert,
    CapAuditEvent,
    CapJobEvent,
    CapJobStatus,
    CapLifecycleState,
)
from src.cap.publish.pictures import shown_key, state_of
from src.cap.schemas import (
    CapDeliveryChannelPublic,
    CapDeliveryRecipientsPublic,
    CapDeliveryStatus,
    CapDeliveryViewPublic,
)
from src.cap.tasks import PICTURE_KINDS, WIS2_KIND, wis2box_enabled
from src.notifications import mail_counts
from src.utils.datetime import utc_now

# (channel key, label, job kind). The public feed has no job: the alert row is
# the feed entry once it is published.
JOB_CHANNELS: tuple[tuple[str, str, str], ...] = (
    ("email", "Email", "publish.email"),
    ("push", "Browser push", "publish.push"),
    ("webhooks", "Webhooks", "publish.webhooks"),
    ("social", "Social image", "publish.social_image"),
    ("map", "Map image", "publish.static_map"),
)
WIS2_CHANNEL = ("wis2box", "WIS2 (wis2box)", WIS2_KIND)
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
#: A job retried by hand cannot be retried again inside this window.
RETRY_COOLDOWN = timedelta(seconds=60)
_CLASS_NAME = re.compile(r"^[A-Za-z_][A-Za-z0-9_]{0,79}$")
#: How the mail log names a warning's mails (``publish/email_channel.py``): this,
#: the alert id, the reader.
EMAIL_PREFIX = "cap-mail:"
#: The name before #4836, with the CAP identifier instead of the alert id. The log
#: keeps such mails for 90 days.
OLD_EMAIL_PREFIX = "cap-alert:"


def mail_prefixes(alert_id: uuid.UUID, identifier: str) -> tuple[str, str]:
    """What the keys of one warning's mails start with."""
    return f"{EMAIL_PREFIX}{alert_id}:", f"{OLD_EMAIL_PREFIX}{identifier}:"


def checked_class(value: object) -> str:
    if isinstance(value, str) and _CLASS_NAME.fullmatch(value):
        return value
    return "Unknown"


def error_class(job: CapJobEvent) -> str | None:
    """The class name of the job's last failure, or None when it did not fail."""
    if job.status != CapJobStatus.FAILED:
        return None
    result = job.result if isinstance(job.result, dict) else {}
    value = result.get("error_class")
    if value == "PublishError" and job.kind == "publish.wis2box":
        # The hand-off names what was wrong: the sender or the document (#913).
        named = result.get("error")
        if isinstance(named, str) and _CLASS_NAME.match(named):
            return named
    return checked_class(value)


def _email_status(counts: mail_counts.MailCounts) -> CapDeliveryStatus:
    if counts.waiting:
        return "running"
    if counts.accepted:
        return "succeeded"
    if counts.failed:
        return "failed"
    return "skipped" if counts.skipped else "succeeded"


async def _email_outcomes(
    session: AsyncSession,
    alert: CapAlert,
    job: CapJobEvent,
    row: CapDeliveryChannelPublic,
) -> CapDeliveryChannelPublic:
    """The email row as its mails stand now, once the job has queued them."""
    counts = await mail_counts.count_mail(
        session, *mail_prefixes(alert.id, alert.identifier)
    )
    result = job.result or {}
    if not counts.total and (result.get("queued") or result.get("already_queued")):
        return row
    changes: dict[str, object] = {
        "status": _email_status(counts),
        "recipients": CapDeliveryRecipientsPublic.model_validate(
            counts, from_attributes=True
        ),
    }
    if counts.failed:
        changes["last_error_class"] = checked_class(counts.last_error_class)
    if counts.last_sent_at:
        changes["updated_at"] = max(job.updated_at, counts.last_sent_at)
    return row.model_copy(update=changes)


def _from_job(
    *, key: str, label: str, job: CapJobEvent | None, held: int = 0
) -> CapDeliveryChannelPublic:
    if job is None:
        return CapDeliveryChannelPublic(key=key, label=label, status="not_queued")
    result = job.result if isinstance(job.result, dict) else {}
    status = _STATUS_WORDS[job.status]
    if held or result.get("reason") == recipients.HELD:
        count = held or result.get("held")
        detail = ""
        if count and "subscribers" in result:
            detail = f", {count} of {result['subscribers']}"
        label = f"{label} ({recipients.HELD}{detail})"
        if held and held == result.get("subscribers") and status == "succeeded":
            status = "skipped"
    return CapDeliveryChannelPublic(
        key=key,
        label=label,
        status=status,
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
    key_now = "current"
    if live:
        _, key_now = await state_of(session=session, alert=alert, now=utc_now())
    for key, label, kind in JOB_CHANNELS:
        newest = latest.get(kind)
        held = 0
        if key == "email" and newest and recipients.uses_test_list():
            # The list may change between fan-out and the worker's final check.
            held = await mail_counts.count_skipped(
                session, recipients.HELD, *mail_prefixes(alert.id, alert.identifier)
            )
        if kind in PICTURE_KINDS:
            shown = shown_key([job for job in jobs if job.kind == kind])
            if shown not in (None, key_now):
                label = f"{label} (out of date)"
        row = _from_job(key=key, label=label, job=newest, held=held)
        if key == "email" and newest and newest.status == CapJobStatus.SUCCEEDED:
            row = await _email_outcomes(session, alert, newest, row)
        channels.append(row)
    if wis2box_enabled():
        key, label, kind = WIS2_CHANNEL
        channels.append(_from_job(key=key, label=label, job=latest.get(kind)))
    else:
        channels.append(
            CapDeliveryChannelPublic(
                key=WIS2_CHANNEL[0], label=WIS2_CHANNEL[1], status="not_configured"
            )
        )
    return CapDeliveryViewPublic(alert_id=alert_id, channels=channels)


async def _retried_recently(
    *, session: AsyncSession, alert_id: uuid.UUID, job_id: uuid.UUID, since: datetime
) -> bool:
    """Whether this job was retried by hand since ``since``, read from the audit log.

    The job's own ``result`` is replaced by every later failure, so the audit
    trail is the record that survives.
    """
    events = await session.scalars(
        select(CapAuditEvent)
        .where(
            CapAuditEvent.alert_id == alert_id,
            CapAuditEvent.action == "delivery.retry",
            CapAuditEvent.created_at >= since,
        )
        .limit(50)
    )
    return any(
        isinstance(event.payload, dict) and event.payload.get("job_id") == str(job_id)
        for event in events
    )


async def retry_channel(
    *,
    session: AsyncSession,
    current_user: User,
    alert_id: uuid.UUID,
    channel: str,
) -> CapDeliveryChannelPublic:
    """Make the newest FAILED job of one channel due now. 409 for any other state."""
    require_permission(current_user=current_user, permission_key="cap.delivery.retry")
    offered = (*JOB_CHANNELS, WIS2_CHANNEL) if wis2box_enabled() else JOB_CHANNELS
    spec = next((c for c in offered if c[0] == channel), None)
    if spec is None:
        raise CapDeliveryChannelNotFoundError()
    key, label, kind = spec
    picture = kind in PICTURE_KINDS
    alert = (
        await session.execute(
            select(CapAlert).where(CapAlert.id == alert_id).with_for_update()
        )
    ).scalar_one_or_none()
    if alert is None:
        raise CapAlertNotFoundError()
    retryable = _LIVE_STATES if picture else {CapLifecycleState.PUBLISHED}
    if alert.lifecycle_state not in retryable:
        # A retry re-sends the original Alert to subscribers and webhooks: never
        # for a warning that has been cancelled, expired or not yet published.
        raise CapStateError(
            "A picture can only be redrawn for a published, cancelled or expired "
            "warning."
            if picture
            else "A delivery can only be retried while the warning is published."
        )
    job = (
        await session.execute(
            select(CapJobEvent)
            .where(CapJobEvent.alert_id == alert_id, CapJobEvent.kind == kind)
            .order_by(CapJobEvent.created_at.desc())
            .limit(1)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()
    if job is None:
        raise CapStateError(
            "Nothing was queued for this channel, so there is nothing to retry."
        )
    if job.status in (CapJobStatus.QUEUED, CapJobStatus.RUNNING):
        raise CapStateError("This channel is already waiting to send or sending.")
    if job.status != CapJobStatus.FAILED:
        raise CapStateError("Only a failed delivery can be retried.")
    now = utc_now()
    if await _retried_recently(
        session=session, alert_id=alert_id, job_id=job.id, since=now - RETRY_COOLDOWN
    ):
        raise CapStateError(
            "This channel was retried less than a minute ago. Wait, then check its status."
        )
    attempts_before = job.attempts
    job.attempts = 0
    job.next_retry_at = now
    job.updated_at = now
    session.add(job)
    state = alert.lifecycle_state.value
    _record_audit(
        session=session,
        alert_id=alert.id,
        actor=current_user,
        action="delivery.retry",
        previous_state=state,
        next_state=state,
        payload={
            "channel": key,
            "job_id": str(job.id),
            "attempts_before": attempts_before,
            "last_error_class": error_class(job),
        },
    )
    await session.commit()
    await session.refresh(job)
    return _from_job(key=key, label=label, job=job)
