"""Drain the notification email outbox. Called by the worker; testable without Redis.

React Email (the shared ``notification`` template, rendered by web-auth) is tried
first; the autoescaped Jinja/MJML copy is the fallback so mail still goes out
when the render service is unavailable. Delivery itself goes through
:func:`src.email.send_email` (Resend in deployed environments, SMTP locally).
"""

import logging
from collections.abc import Callable
from datetime import timedelta
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from jinja2 import Environment, FileSystemLoader, select_autoescape
from resend.exceptions import ResendError
from sqlalchemy import ColumnElement, String, and_, cast, exists, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from src import email as email_module
from src import email_layout, operational_metrics, recipients
from src.auth import apps, placeholders
from src.auth.models import User
from src.email_config import email_settings
from src.outbox import Outbox
from src.subscriptions.constants import NEWSLETTER_TEMPLATE
from src.utils.datetime import utc_now
from src.utils.retry_state import backoff_seconds

from . import events, service
from .config import notification_settings
from .models import (
    DeliveryStatus,
    Notification,
    NotificationDelivery,
    OutboundEmail,
    OutboundEmailStatus,
)

logger = logging.getLogger(__name__)

Sender = Callable[..., None]

# Same backoff curve as the CAP outbox (src/cap/publish/dispatch.py).
_RETRY_BASE_SECONDS = 10
_RETRY_MAX_SECONDS = 3600

_templates = Environment(
    loader=FileSystemLoader(
        Path(__file__).parent.parent.parent / "email-templates" / "build"
    ),
    autoescape=select_autoescape(["html"]),
)


def failure_reason(exc: BaseException) -> str:
    """What ``last_error`` keeps of a failed send: the class only, because the
    message can carry the address (a provider refusal often quotes it)."""
    return f"Delivery failed: {type(exc).__name__}"


def is_refused(exc: BaseException) -> bool:
    """The provider refused this message for good (``email.classify_send_failure``):
    it is failed once and never retried. Everything else keeps its retries."""
    return email_module.classify_send_failure(exc) is email_module.SendFailure.PERMANENT


#: ``operational_metrics.EMAIL_REFUSED_SOURCES`` names for the two legacy drains.
LEGACY_OUTBOUND = "outbound_email.legacy"
NOTIFICATION_DELIVERY = "notification_delivery"


async def _report_refused(exc: BaseException, *, source: str, **ids: str) -> None:
    """The one line a refused email leaves: the error class and our own row id,
    never the provider's message (it quotes the address). Also counts it
    (``operational_metrics.email_refused``), which raises one error for a burst."""
    error_type = type(exc).__name__
    logger.warning(
        "Email refused by the provider; not retried",
        extra={"area": "email.refused", "error_type": error_type, **ids},
    )
    # The row id only tells one mail from another in memory; it is not stored.
    await operational_metrics.email_refused(
        source, error_type, row_id="/".join(ids.values())
    )


def _log_failed(message: str, exc: BaseException, **ids: str) -> None:
    """A failed send the legacy drains will retry: an error when the fault is our
    configuration (someone must notice), a warning otherwise. Class only."""
    configuration = (
        email_module.classify_send_failure(exc)
        is email_module.SendFailure.CONFIGURATION
    )
    logger.log(
        logging.ERROR if configuration else logging.WARNING,
        message,
        extra={"error_type": type(exc).__name__, **ids},
    )


def outbound_idempotency_key(row: OutboundEmail) -> str:
    """Resend idempotency key for an ``outbound_email`` row that keeps its id
    across retries (``email.deliver`` and the legacy drain)."""
    return f"outbound-email/{row.id}"


def _retry_delay_seconds(attempts: int) -> int:
    return backoff_seconds(
        attempts, base_seconds=_RETRY_BASE_SECONDS, max_seconds=_RETRY_MAX_SECONDS
    )


def _origin(url: str) -> str:
    parts = urlsplit(url)
    return f"{parts.scheme}://{parts.netloc}".lower()


def _is_own_app_link(link: str) -> bool:
    """Whether an absolute link points at the portal or a registered app."""
    origins = {_origin(notification_settings.NOTIFICATIONS_WEB_BASE_URL)}
    origins.update(_origin(app.url) for app in apps.all_apps() if app.url)
    return _origin(link) in origins


def link_url(link_path: str | None) -> str | None:
    """The address in a notification email: a portal path joined to the portal base
    URL, or an absolute link to one of our own apps (Barrels HR). Any other
    absolute address is dropped: a notification never links off our sites."""
    if not link_path:
        return None
    if link_path.startswith(("https://", "http://")):
        return link_path if _is_own_app_link(link_path) else None
    return f"{notification_settings.NOTIFICATIONS_WEB_BASE_URL.rstrip('/')}{link_path}"


async def render_email(notification: Notification) -> tuple[str, str]:
    """Return (subject, html) for a notification."""
    project_name = email_settings.PROJECT_NAME
    url = link_url(notification.link_path)
    if email_settings.EMAIL_RENDER_URL:
        try:
            rendered = await email_module.render_remote(
                "notification",
                {
                    "projectName": project_name,
                    "title": notification.title,
                    "body": notification.body,
                    "linkUrl": url,
                },
            )
            return rendered.subject, rendered.html_content
        except Exception:
            logger.warning("React Email render failed; using Jinja fallback")
    html = _templates.get_template("notification.html").render(
        project_name=project_name,
        title=notification.title,
        body=notification.body,
        link_url=url,
    )
    return notification.title, html


async def _deliver(
    session: AsyncSession, delivery: NotificationDelivery, sender: Sender
) -> None:
    delivery.attempts += 1
    delivery.updated_at = utc_now()
    notification = await session.get(Notification, delivery.notification_id)
    user = (
        await session.get(User, notification.recipient_user_id)
        if notification
        else None
    )
    skip_reason = None
    kind: recipients.EmailKind = "broadcast"
    if notification is not None and recipients.uses_test_list():
        kind = await events.email_kind(
            session,
            notification.event_key,
            receiver=notification.recipient_user_id,
            entity_id=notification.entity_id,
        )
    if notification is None or user is None or not user.is_active:
        skip_reason = "Recipient no longer active"
    elif not user.email:
        skip_reason = "No email address"
    elif recipients.held(kind, email=user.email):
        skip_reason = recipients.HELD
    elif not notification_settings.email_allowed(user.email):
        skip_reason = "Email domain not allowed in this environment"
    elif not email_settings.emails_enabled:
        skip_reason = "Email is not configured"
    if skip_reason:
        delivery.status = DeliveryStatus.SKIPPED.value
        delivery.last_error = skip_reason
        if skip_reason == recipients.HELD:
            delivery.next_retry_at = None
        return
    assert notification is not None
    assert user is not None
    try:
        subject, html = await render_email(notification)
        await email_module.run_send(
            sender,
            email_to=user.email,
            kind=kind,
            subject=subject,
            html_content=html,
            idempotency_key=f"notification-delivery/{delivery.id}",
        )
    except Exception as exc:
        delivery.status = DeliveryStatus.FAILED.value
        delivery.last_error = failure_reason(exc)
        if is_refused(exc):
            # Failed with no retry time is final: the claim query never takes it.
            delivery.next_retry_at = None
            await _report_refused(
                exc, source=NOTIFICATION_DELIVERY, delivery_id=str(delivery.id)
            )
            return
        delivery.next_retry_at = utc_now() + timedelta(
            seconds=_retry_delay_seconds(delivery.attempts)
        )
        _log_failed("Notification email failed", exc, delivery_id=str(delivery.id))
        return
    delivery.status = DeliveryStatus.SENT.value
    delivery.sent_at = utc_now()
    delivery.last_error = None
    delivery.next_retry_at = None


async def process_due_deliveries(
    *,
    session: AsyncSession,
    limit: int | None = None,
    max_attempts: int | None = None,
    sender: Sender | None = None,
) -> int:
    """Send pending emails and due retries. Returns how many were handled."""
    limit = limit or notification_settings.NOTIFICATIONS_BATCH_SIZE
    max_attempts = max_attempts or notification_settings.NOTIFICATIONS_MAX_ATTEMPTS
    send = sender or email_module.send_email
    now = utc_now()
    due = (
        select(NotificationDelivery)
        .where(
            or_(
                NotificationDelivery.status == DeliveryStatus.PENDING.value,
                (NotificationDelivery.status == DeliveryStatus.FAILED.value)
                & (NotificationDelivery.attempts < max_attempts)
                # A failed row with no retry time is final (a refused address).
                & (NotificationDelivery.next_retry_at <= now),
            )
        )
        .order_by(NotificationDelivery.created_at)
        .limit(1)
        # Claim one row per transaction so a commit never releases rows another
        # worker could then send twice.
        .with_for_update(skip_locked=True)
    )
    handled = 0
    while handled < limit:
        delivery = await session.scalar(due)
        if delivery is None:
            break
        await _deliver(session, delivery, send)
        await session.commit()
        handled += 1
    if handled:
        logger.info("Processed notification emails", extra={"count": handled})
    return handled


# ── Public-flow outbox (subscriptions, contact messages) ─────────────────────

# React Email template name -> Jinja fallback file in email-templates/build.
_OUTBOUND_JINJA = {
    "subscription-confirm": "subscription_confirm.html",
    "organisation-invitation": "organisation_invitation.html",
    "superuser-invitation": "superuser_invitation.html",
    "notification": "notification.html",
    "cap-alert": "cap_alert.html",
    "newsletter": "newsletter.html",
}


#: Templates whose ``unsubscribeLink`` prop is a one-click (POST) target.
UNSUBSCRIBE_TEMPLATES = frozenset({NEWSLETTER_TEMPLATE, email_layout.CARD_TEMPLATE})


def _list_headers(row: OutboundEmail) -> dict[str, str] | None:
    """One-click unsubscribe headers (RFC 2369, RFC 8058) for non-transactional mail
    that carries an ``unsubscribeLink`` prop: the newsletter, and the reminder to
    book again (#2075), whose link is a POST endpoint that accepts any body.

    Mail clients show their own unsubscribe button from these, so readers do not
    need to find the footer link."""
    if row.transactional or row.template not in UNSUBSCRIBE_TEMPLATES:
        return None
    link = (row.props or {}).get("unsubscribeLink")
    if not isinstance(link, str) or not link:
        return None
    return {
        "List-Unsubscribe": f"<{link}>",
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    }


async def _render_content(
    *, subject: str, html: str | None, template: str | None, props: dict[str, Any]
) -> tuple[str, str, str | None]:
    """``(subject, html, text)``; ``text`` is None when the template has none."""
    if html is not None:
        return subject, html, None
    name = template or ""
    if name == email_layout.CARD_TEMPLATE:
        # Structured mail is rendered here, at delivery, from the stored props.
        card_rendered = await email_layout.render_card(email_layout.from_props(props))
        return card_rendered.subject, card_rendered.html, card_rendered.text
    if email_settings.EMAIL_RENDER_URL:
        try:
            remote = await email_module.render_remote(name, props)
            return remote.subject, remote.html_content, remote.text_content
        except Exception:
            logger.warning("React Email render failed; using Jinja fallback")
    html_out = _templates.get_template(_OUTBOUND_JINJA[name]).render(**props)
    return subject, html_out, None


async def _render_outbound(row: OutboundEmail) -> tuple[str, str, str | None]:
    return await _render_content(
        subject=row.subject, html=row.html, template=row.template, props=row.props
    )


def drop_unsent(mail: OutboundEmail, *, reason: str, placeholder: str) -> bool:
    """Settle an unsent mail as skipped and clear what it holds: its address becomes
    ``placeholder`` and its content goes. Used when the reason to send has gone (a
    subscriber unsubscribed after queueing, #2495). Only rows ``is_unsent`` names
    (pending, or failed with a retry scheduled) change; a sent, skipped or final row
    is left as it is and False is returned. The caller commits."""
    if not is_unsent(mail):
        return False
    mail.status = OutboundEmailStatus.SKIPPED.value
    mail.last_error = reason
    mail.to_email = placeholder
    mail.props = {}
    mail.html = None
    mail.next_retry_at = None
    return True


async def _no_longer_wanted(session: AsyncSession, row: OutboundEmail) -> bool:
    """A "now open" mail (#2495) whose subscriber unsubscribed or was erased since it
    was queued. Checked at send time, not at queue time."""
    key = getattr(row, "dedupe_key", None) or ""
    if not key.startswith("app-open:"):
        return False
    # Local import: the subscriptions domain imports this module. The app_waitlists
    # module installs the check (``subscriptions.list_hooks``).
    from src.subscriptions import list_hooks

    return not await list_hooks.mail_still_wanted(session, key)


async def _withdrawn_reason(session: AsyncSession, row: OutboundEmail) -> str | None:
    """Why a mail held in the queue must no longer go out, e.g. its warning ended."""
    key = getattr(row, "dedupe_key", None)
    if not key:
        return None
    from src.subscriptions import list_hooks

    return await list_hooks.mail_withdrawn(session, key)


async def _bring_up_to_date(session: AsyncSession, row: OutboundEmail) -> None:
    """Let the owner of a mail that waited say again what it tells, e.g. advice that is
    over by now. A provider that already took the first text answers a repeat with
    ``RESEND_IDEMPOTENCY_REUSED``, which counts as sent, so nobody is mailed twice."""
    key = getattr(row, "dedupe_key", None)
    if not key:
        return
    from src.subscriptions import list_hooks

    fresh = await list_hooks.mail_refresh(session, key)
    if fresh is not None:
        row.subject, props = fresh
        row.props = {**row.props, **props}


async def _outbound_skip_reason(
    session: AsyncSession, row: OutboundEmail, kind: recipients.EmailKind | None
) -> str | None:
    if not row.transactional and await service.is_suppressed(
        session=session, email=row.to_email
    ):
        return "Address is on the suppression list"
    if await _no_longer_wanted(session, row):
        return "No longer subscribed to this list"
    if withdrawn := await _withdrawn_reason(session, row):
        return withdrawn
    if recipients.held(kind, email=row.to_email):
        return recipients.HELD
    if not email_settings.emails_enabled:
        return "Email is not configured"
    return None


async def send_outbound_row(
    session: AsyncSession,
    row: OutboundEmail,
    *,
    attempts: int,
    kind: recipients.EmailKind | None = None,
    source: str = service.EMAIL_DELIVER,
    sender: Sender | None = None,
    from_name: str | None = None,
    reply_to: str | None = None,
    idempotency_key: str | None = None,
) -> None:
    """Send one email for the outbox handlers (``outbox_handlers``).

    Mirrors the legacy drain: suppression is checked at send time for
    non-transactional mail and an unconfigured sender marks the row ``skipped``.
    A send or render failure is raised so the outbox backs off and retries; the
    caller's transaction (including this row) is then rolled back. A refusal that
    no retry can fix (``is_refused``) is not raised: the row is settled ``failed``
    with the error class, so the outbox row finishes and nothing is retried or
    dead-lettered. Whatever the outcome, the content (props, html) is cleared once
    the row is final.
    ``source`` is the caller's outbox topic (``email.deliver`` unless given), for
    the refused-mail counter.
    ``from_name`` and ``reply_to`` (business mail) are passed to the sender only
    when given, so the default sender is unchanged. ``idempotency_key`` must stay
    the same across retries of one mail; it defaults to the row's id.
    """
    send = sender or email_module.send_email
    row.attempts = attempts
    skip_reason = await _outbound_skip_reason(session, row, kind)
    if skip_reason:
        row.status = OutboundEmailStatus.SKIPPED.value
        row.last_error = skip_reason
    else:
        await _bring_up_to_date(session, row)
        subject, html, text = await _render_outbound(row)
        extra: dict[str, Any] = {}
        headers = _list_headers(row)
        if headers:
            extra["headers"] = headers
        if text:
            extra["text_content"] = text
        if from_name:
            extra["from_name"] = from_name
        if reply_to:
            extra["reply_to"] = reply_to
        try:
            await email_module.run_send(
                send,
                email_to=row.to_email,
                kind=kind,
                subject=subject,
                html_content=html,
                idempotency_key=idempotency_key or outbound_idempotency_key(row),
                **extra,
            )
        except ResendError as exc:
            if not is_refused(exc):
                raise
            row.status = OutboundEmailStatus.FAILED.value
            row.last_error = failure_reason(exc)
            await _report_refused(exc, source=source, email_id=str(row.id))
        else:
            row.status = OutboundEmailStatus.SENT.value
            row.sent_at = utc_now()
            row.last_error = None
    row.next_retry_at = None
    # Links in props carry tokens; nothing needs them once the mail is final.
    row.props = {}
    row.html = None


async def _deliver_outbound(
    session: AsyncSession, row: OutboundEmail, sender: Sender
) -> None:
    # A row from before the outbox does not say its kind: outside production it is held.
    row.attempts += 1
    skip_reason = await _outbound_skip_reason(session, row, None)
    if skip_reason:
        row.status = OutboundEmailStatus.SKIPPED.value
        row.last_error = skip_reason
        row.props = {}
        if skip_reason == recipients.HELD:
            row.html = None
            row.next_retry_at = None
        return
    try:
        await _bring_up_to_date(session, row)
        subject, html, _text = await _render_outbound(row)
        await email_module.run_send(
            sender,
            email_to=row.to_email,
            kind=None,
            subject=subject,
            html_content=html,
            idempotency_key=outbound_idempotency_key(row),
        )
    except Exception as exc:
        row.status = OutboundEmailStatus.FAILED.value
        row.last_error = failure_reason(exc)
        if is_refused(exc):
            row.next_retry_at = None
            row.props = {}
            row.html = None
            await _report_refused(exc, source=LEGACY_OUTBOUND, email_id=str(row.id))
            return
        row.next_retry_at = utc_now() + timedelta(
            seconds=_retry_delay_seconds(row.attempts)
        )
        _log_failed("Outbound email failed", exc, email_id=str(row.id))
        return
    row.status = OutboundEmailStatus.SENT.value
    row.sent_at = utc_now()
    row.last_error = None
    row.next_retry_at = None
    # Links in props carry tokens; nothing needs them once the mail is out.
    row.props = {}
    row.html = None


async def drop_unsent_by_key(
    session: AsyncSession, *, dedupe_key: str, reason: str
) -> int:
    """Settle the unsent mail queued under one dedupe key as skipped (``drop_unsent``)
    and return how many changed. Rows are locked, so a concurrent send waits. The
    caller commits."""
    return await _drop_unsent_where(
        session, OutboundEmail.dedupe_key == dedupe_key, reason
    )


async def drop_unsent_by_key_prefix(
    session: AsyncSession, *, organisation_id: str, key_prefix: str, reason: str
) -> int:
    """``drop_unsent_by_key`` for every key of one organisation that starts with
    ``key_prefix``, matched literally: all the mail about one record, for example."""
    return await _drop_unsent_where(
        session,
        and_(
            OutboundEmail.organisation_id == organisation_id,
            OutboundEmail.dedupe_key.startswith(key_prefix, autoescape=True),
        ),
        reason,
    )


async def _drop_unsent_where(
    session: AsyncSession, chosen: ColumnElement[bool], reason: str
) -> int:
    mails = (
        await session.scalars(
            select(OutboundEmail)
            .where(
                chosen,
                or_(
                    OutboundEmail.status == OutboundEmailStatus.PENDING.value,
                    (OutboundEmail.status == OutboundEmailStatus.FAILED.value)
                    & OutboundEmail.next_retry_at.is_not(None),
                ),
            )
            .with_for_update()
        )
    ).all()
    return sum(
        drop_unsent(
            mail,
            reason=reason,
            placeholder=placeholders.placeholder_email(
                placeholders.new_placeholder_token()
            ),
        )
        for mail in mails
    )


def is_unsent(row: OutboundEmail) -> bool:
    """True while a mail has not been sent and may still be: pending, or failed with a
    retry scheduled. These are the moves the delivery lifecycle allows to skipped."""
    return row.status == OutboundEmailStatus.PENDING.value or (
        row.status == OutboundEmailStatus.FAILED.value and row.next_retry_at is not None
    )


def skip_unsent(row: OutboundEmail, reason: str) -> None:
    """Mark an unsent mail skipped with ``reason``, e.g. when its address is deleted
    (issue #1629). Does nothing for a mail that is final (sent, skipped, or failed with
    no retry left)."""
    if not is_unsent(row):
        return
    row.status = OutboundEmailStatus.SKIPPED.value
    row.last_error = reason


async def process_outbound_emails(
    *,
    session: AsyncSession,
    limit: int | None = None,
    max_attempts: int | None = None,
    sender: Sender | None = None,
) -> int:
    """Drain legacy public-flow emails (queued before the outbox move). Returns the count.

    Rows with an ``email.deliver`` outbox row are sent by ``outbox.drain`` instead.
    Remove this job once no ``outbound_email`` row is pending without one."""
    limit = limit or notification_settings.NOTIFICATIONS_BATCH_SIZE
    max_attempts = max_attempts or notification_settings.NOTIFICATIONS_MAX_ATTEMPTS
    send = sender or email_module.send_email
    now = utc_now()
    due = (
        select(OutboundEmail)
        .where(
            # Rows queued before the outbox move have no ``email.deliver`` row;
            # newer ones are retried by ``outbox.drain`` and left alone here.
            ~exists().where(
                Outbox.topic == service.EMAIL_DELIVER,
                Outbox.dedupe_key == cast(OutboundEmail.id, String),
            ),
            or_(
                OutboundEmail.status == OutboundEmailStatus.PENDING.value,
                (OutboundEmail.status == OutboundEmailStatus.FAILED.value)
                & (OutboundEmail.attempts < max_attempts)
                # A failed row with no retry time is final (``is_unsent``): a
                # refused address, or the log row of a dead ``email.send``.
                & (OutboundEmail.next_retry_at <= now),
            ),
        )
        .order_by(OutboundEmail.created_at)
        .limit(1)
        .with_for_update(skip_locked=True)
    )
    handled = 0
    while handled < limit:
        row = await session.scalar(due)
        if row is None:
            break
        await _deliver_outbound(session, row, send)
        await session.commit()
        handled += 1
    if handled:
        logger.info("Processed outbound emails", extra={"count": handled})
    return handled
