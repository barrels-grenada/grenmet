"""The "now open" mail for a launched app's notify list (#2495).

An admin request queues one step on the outbox (``request_send``). The ARQ
worker's ``drain_outbox`` job runs ``send_batch`` for that step. A step:

- claims up to ``APP_OPEN_BATCH_SIZE`` rows that are confirmed, not suppressed
  and not yet marked (``FOR UPDATE SKIP LOCKED``), and queues their mail, paced
  by ``APP_OPEN_SEND_SPACING_SECONDS`` through ``run_at``;
- marks ``notified_at`` only on rows whose mail was actually queued, in the same
  transaction as that mail;
- queues the next step with ``run_at`` set to when this batch's last mail is due,
  so each step claims about one batch ahead and the whole run is paced, not
  claimed in one pass.

A mail is re-checked when it is sent: an address unsubscribed or erased after the
claim gets no mail (``still_wanted``), and unsubscribing or erasing drops its
queued mail at once (``release_queued_mail``). A second request for the same app
is refused while a step is still queued (``request_send``).

Personal data: addresses are never logged. Logs carry counts only.
"""

import logging
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from src import outbox, recipients
from src.email_config import email_settings
from src.email_layout import CARD_TEMPLATE, Action, EmailCard, to_props
from src.notifications import dispatch
from src.notifications import service as notification_service
from src.subscriptions import service
from src.subscriptions.config import subscriptions_settings
from src.utils.datetime import utc_now

from . import app_waitlist
from .exceptions import AppOpenAlreadyQueuedError, AppOpenNotLaunchedError

logger = logging.getLogger(__name__)

REQUEST_TOPIC = "subscriptions.app_open"


@dataclass(frozen=True)
class AppOpenCounts:
    to_send: int
    already_sent: int
    suppressed: int
    set_aside_suppressed: int
    set_aside_deduped: int


def _mail_key(app_id: str, row_id: uuid.UUID) -> str:
    """Dedupe key of one row's "now open" mail (unique per row and app)."""
    return f"app-open:{app_id}:{row_id}"


def _naive(moment: datetime) -> datetime:
    """Outbox timestamps are naive UTC (``src.utils.datetime.utc_now``)."""
    return moment.astimezone(UTC).replace(tzinfo=None) if moment.tzinfo else moment


async def counts(session: AsyncSession, app_id: str) -> AppOpenCounts:
    """What a run would do, read only. Nothing is claimed or queued."""
    found = await service.send_counts(session, app_waitlist.list_key(app_id))
    return AppOpenCounts(
        to_send=found.to_send,
        already_sent=found.already_sent,
        suppressed=found.suppressed,
        set_aside_suppressed=found.set_aside_suppressed,
        set_aside_deduped=found.set_aside_deduped,
    )


async def _step_pending(session: AsyncSession, app_id: str) -> bool:
    """True while a send step for this app is still queued on the outbox."""
    found = await session.scalar(
        select(outbox.Outbox.id)
        .where(
            outbox.Outbox.topic == REQUEST_TOPIC,
            outbox.Outbox.status == outbox.OutboxStatus.PENDING.value,
            outbox.Outbox.payload["app_id"].astext == app_id,
        )
        .limit(1)
    )
    return found is not None


async def request_send(
    session: AsyncSession, *, app_id: str, requested_by: uuid.UUID
) -> None:
    """Queue the first step of a send run for a launched app. The caller commits.

    Refused (409) while a step of an earlier run is still queued for the same app,
    so repeated calls cannot multiply the send rate. A per-app transaction lock
    makes the check and the insert one step, so two concurrent requests cannot both
    pass. Even so, the claim in ``send_batch`` means no row is mailed twice."""
    if app_waitlist.launched_app(app_id) is None:
        raise AppOpenNotLaunchedError()
    await session.execute(
        text("SELECT pg_advisory_xact_lock(hashtext(:key))"),
        {"key": f"{REQUEST_TOPIC}:{app_id}"},
    )
    if await _step_pending(session, app_id):
        raise AppOpenAlreadyQueuedError()
    await outbox.enqueue(
        session,
        topic=REQUEST_TOPIC,
        payload={"app_id": app_id, "requested_by": str(requested_by)},
        dedupe_key=f"app-open:{app_id}:{uuid.uuid4().hex}",
    )


def _mail_props(name: str, url: str, unsubscribe_link: str) -> dict[str, Any]:
    card = EmailCard(
        subject=f"{name} is now open",
        eyebrow="Now open",
        title=f"{name} is now open",
        paragraphs=(f"{name} is open. You asked us to tell you when it opened.",),
        primary=Action(f"Open {name}", url),
        quiet=f"You get this because you asked to hear when {name} opens.",
        quiet_link=Action("Stop these emails", unsubscribe_link),
        footer=email_settings.PROJECT_NAME,
    )
    # The one-click header reads ``unsubscribeLink`` (dispatch._list_headers).
    return {**to_props(card), "unsubscribeLink": unsubscribe_link}


@outbox.handler(REQUEST_TOPIC)
async def send_batch(session: AsyncSession, message: outbox.OutboxMessage) -> None:
    """One step of a send run: claim a batch, queue its mail, mark what was queued.

    Runs in the outbox drain's transaction, so the marks, the queued mail and the
    next step commit together or not at all."""
    payload = message.payload
    app_id = str(payload.get("app_id", ""))
    launched = app_waitlist.launched_app(app_id)
    if launched is None:
        # The launch entry was removed after the request: nothing to send from.
        logger.warning("App open mail skipped: app is not launched")
        return
    now = utc_now()
    not_before = payload.get("not_before")
    base = max(now, datetime.fromisoformat(not_before)) if not_before else now
    spacing = timedelta(seconds=subscriptions_settings.APP_OPEN_SEND_SPACING_SECONDS)
    batch = subscriptions_settings.APP_OPEN_BATCH_SIZE
    rows = await service.claim_unsent(session, app_waitlist.list_key(app_id), batch)
    queued = 0
    for index, row in enumerate(rows):
        if row.email is None:  # unreachable after the claim; narrows the type
            service.set_aside_row(row, "no_address", now)
            continue
        created = await notification_service.enqueue_email_once(
            session=session,
            to_email=row.email,
            subject=f"{launched.name} is now open",
            dedupe_key=_mail_key(app_id, row.id),
            template=CARD_TEMPLATE,
            props=_mail_props(
                launched.name, launched.url, service.unsubscribe_link(row.id)
            ),
            run_at=_naive(base + index * spacing),
        )
        if created and recipients.held("broadcast", email=row.email):
            service.set_aside_row(row, "held", now)
            continue
        if created:
            service.mark_notified(row, now)
            queued += 1
            continue
        # Not queued: set aside so the next claim moves on. Only a row whose mail is
        # really queued counts as sent. Suppressed (checked again here, so the claim
        # and the queue agree) or already queued under its key.
        suppressed_now = await notification_service.is_suppressed(
            session=session, email=row.email
        )
        service.set_aside_row(row, "suppressed" if suppressed_now else "deduped", now)
    await session.flush()
    # Every claimed row is now marked (sent or set aside), so claims always shrink and
    # the chain ends on a short batch. A full batch always continues it.
    if len(rows) == batch:
        end = _naive(base + len(rows) * spacing)
        await outbox.enqueue(
            session,
            topic=REQUEST_TOPIC,
            payload={
                "app_id": app_id,
                "requested_by": payload.get("requested_by"),
                "not_before": end.isoformat(),
            },
            dedupe_key=f"app-open:{app_id}:{uuid.uuid4().hex}",
            run_at=end,
        )
    logger.info(
        "App open mail batch",
        extra={"claimed": len(rows), "queued": queued, "app_id": app_id},
    )


async def still_wanted(session: AsyncSession, dedupe_key: str) -> bool:
    """Send-time check for a queued "now open" mail (called by the email sender).

    False when the row is no longer confirmed on its app's list, its reader closed their
    account since (#5140), or its address is suppressed now. Keys of other mail return True, so the caller's other checks decide."""
    parts = dedupe_key.split(":")
    if len(parts) != 3 or parts[0] != "app-open":
        return True
    try:
        row_id = uuid.UUID(parts[2])
    except ValueError:
        return False
    row = await service.get_confirmed_row(
        session, row_id, app_waitlist.list_key(parts[1])
    )
    if row is None or row.email is None:
        return False
    if await service.waits_for_closed_account(session, row.id):
        return False
    return not await notification_service.is_suppressed(
        session=session, email=row.email
    )


async def release_queued_mail(session: AsyncSession, row: app_waitlist.ListRow) -> None:
    """Drop the queued "now open" mail of one row that unsubscribed or was erased.

    The mail is marked skipped and its address and content are cleared, so nothing
    is sent and no address is kept. Other lists' mail of the same address is not
    touched. The caller commits."""
    if not row.list_key.startswith(app_waitlist.LIST_KEY_PREFIX):
        return
    app_id = row.list_key[len(app_waitlist.LIST_KEY_PREFIX) :]
    await dispatch.drop_unsent_by_key(
        session,
        dedupe_key=_mail_key(app_id, row.id),
        reason="Unsubscribed before sending",
    )
