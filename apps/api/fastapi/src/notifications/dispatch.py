"""Drain the notification email outbox. Called by the worker; testable without Redis.

React Email (the shared ``notification`` template, rendered by web-auth) is tried
first; the autoescaped Jinja/MJML copy is the fallback so mail still goes out
when the render service is unavailable. Delivery itself goes through
:func:`src.email.send_email` (Resend in deployed environments, SMTP locally).
"""

import logging
from collections.abc import Awaitable, Callable, Collection
from dataclasses import replace
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit
from uuid import UUID

from jinja2 import Environment, FileSystemLoader, select_autoescape
from resend.exceptions import ResendError
from sqlalchemy import ColumnElement, String, and_, cast, exists, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from src import email as email_module
from src import email_layout, operational_metrics, recipients
from src.auth import apps, placeholders
from src.auth.models import User
from src.db_io import end_transaction
from src.email_colour import CLIENT_ACCENT, DEFAULT_ACCENT
from src.email_config import email_settings
from src.organisations import service as organisations
from src.outbox import Outbox, OutboxStatus, RetryPolicy
from src.push import service as push
from src.push import staff
from src.push.models import StaffDevice
from src.subscriptions.constants import NEWSLETTER_KEY_PREFIX, NEWSLETTER_TEMPLATE
from src.utils.datetime import utc_now

from . import (
    aviationmet_handlers,
    events,
    notices,
    retry,
    service,
    transitions,
    usefulness,
)
from .config import notification_settings
from .models import (
    Notification,
    NotificationDelivery,
    NotificationPreference,
    OutboundEmail,
    OutboundEmailStatus,
)

logger = logging.getLogger(__name__)

Sender = Callable[..., None]
OUTBOUND_KEY_PREFIX = "outbound-email/"

# Pause only the failing channel after this many consecutive retries. Other
# channels keep their place in the queue. Unclaimed rows spend no attempt.
_STRIKES = 3
# Covers rendering, the send-slot wait and the bounded provider call.
_SEND_LEASE = timedelta(minutes=5)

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


GAVE_UP_MESSAGE = "Email given up after its last attempt"
# The counts are in the text: the error tracker drops other fields.
SETTLED_MESSAGE = "%s emails with no attempt left settled as given up (%s)"
STRANDED_MESSAGE = "%s emails given up because their outbox message was dead"
TOO_OLD_MESSAGE = "%s emails given up unsent because they came too late (%s)"
TOO_LATE_MESSAGE = "Email given up: too late to be useful"
TOO_LATE_ERROR = "Delivery failed: TooLateToBeUseful"
#: Rows settled in one run; the next run takes the rest.
_SETTLE_LIMIT = 1000


def _log_gave_up(exc: BaseException, *, source: str, attempts: int, **ids: str) -> None:
    """One error for a mail that will never arrive. Class only, never the address."""
    logger.error(
        GAVE_UP_MESSAGE,
        extra={
            "area": "email.gave_up",
            "source": source,
            "error_type": type(exc).__name__,
            "attempts": attempts,
            **ids,
        },
    )


async def _settle_used_up[MailT: (OutboundEmail, NotificationDelivery)](
    session: AsyncSession,
    table: type[MailT],
    *,
    source: str,
    max_attempts: int | ColumnElement[int],
) -> None:
    """Give up the mails that wait for a retry but have no attempt left.

    No drain claims such a row, so nothing is sent or stopped here: the row only becomes
    final, which lets the clean-up remove it. Each row is counted in one error, once,
    without its address. ``notification_delivery.updated_at`` keeps the time of the
    last attempt, so old rows do not look like new failures to the monitor."""
    rows = (
        await session.scalars(
            select(table)
            .where(transitions.used_up(table, max_attempts=max_attempts))
            .limit(_SETTLE_LIMIT)
            .with_for_update(skip_locked=True)
            .execution_options(populate_existing=True)
        )
    ).all()
    if not rows:
        return
    for row in rows:
        transitions.mark_failed(row, row.last_error or "Delivery failed", retry_at=None)
    # commit: settled rows stay settled whatever happens to the sends that follow
    await session.commit()
    logger.error(SETTLED_MESSAGE, len(rows), source, extra={"area": "email.gave_up"})


def deliver_message() -> ColumnElement[bool]:
    """Joins an ``outbound_email`` row to its ``email.deliver`` outbox message."""
    return and_(
        Outbox.topic == service.EMAIL_DELIVER,
        Outbox.dedupe_key == cast(OutboundEmail.id, String),
    )


async def outbound_ids_never_sent(
    session: AsyncSession, ids: Collection[UUID], *, uncounted_skip_reason: str
) -> set[UUID]:
    """Find mail stopped before contacting the provider, or definitively refused.

    On its first run the handler can finish a failed mail as done only if it was
    too late to try or the provider refused it. A timeout instead leaves the outbox
    pending or dead. When that evidence is missing, a failed attempt is ambiguous.
    The worker counts its skip as an attempt, unlike the caller's own policy stop.
    """
    if not ids:
        return set()
    attempted = exists().where(deliver_message(), Outbox.attempts > 0)
    first_run_finished = exists().where(
        deliver_message(),
        Outbox.status == OutboxStatus.DONE.value,
        Outbox.attempts == 1,
    )
    never_tried = and_(OutboundEmail.attempts == 0, ~attempted)
    return set(
        await session.scalars(
            select(OutboundEmail.id).where(
                OutboundEmail.id.in_(ids),
                or_(
                    and_(
                        OutboundEmail.status == OutboundEmailStatus.SKIPPED.value,
                        or_(
                            never_tried,
                            and_(
                                OutboundEmail.attempts == 1,
                                OutboundEmail.last_error != uncounted_skip_reason,
                            ),
                        ),
                    ),
                    and_(
                        transitions.gave_up(OutboundEmail),
                        or_(
                            never_tried,
                            and_(OutboundEmail.attempts == 1, first_run_finished),
                        ),
                    ),
                ),
            )
        )
    )


async def _settle_stranded(session: AsyncSession) -> None:
    """Give up the waiting mails whose outbox message is dead.

    ``outbox_handlers`` does this in the transaction that marks the message dead, but
    the outbox keeps the message dead when that step fails. The mail would then wait
    until the message is purged, and look like one the older drain has to send. It
    takes over the message's attempts and error, because one of those tries may have
    reached the person."""
    found = (
        await session.execute(
            select(OutboundEmail, Outbox.attempts, Outbox.last_error)
            .join(Outbox, deliver_message())
            .where(
                transitions.waiting(OutboundEmail),
                Outbox.status == OutboxStatus.DEAD.value,
            )
            .limit(_SETTLE_LIMIT)
            .with_for_update(of=OutboundEmail, skip_locked=True)
            .execution_options(populate_existing=True)
        )
    ).all()
    if not found:
        return
    for row, attempts, error in found:
        row.attempts = attempts
        transitions.mark_failed(
            row, f"Delivery failed: {error or 'Unknown'}", retry_at=None
        )
    # commit: settled rows stay settled whatever happens to the sends that follow
    await session.commit()
    logger.error(STRANDED_MESSAGE, len(found), extra={"area": "email.gave_up"})


async def _settle_too_late[MailT: (OutboundEmail, NotificationDelivery)](
    session: AsyncSession, table: type[MailT], *, source: str, now: datetime
) -> None:
    """Give up the mails of a 30 second drain that waited past ``usefulness.DEFAULT``.

    For ``outbound_email`` only those without an outbox message, which carries a time
    of its own. ``notification_delivery.updated_at`` stays, as in ``_settle_used_up``."""
    cutoff = now - usefulness.DEFAULT
    late = [
        transitions.waiting(table),
        table.created_at <= cutoff
        if table is NotificationDelivery
        else table.created_at < cutoff,
    ]
    if table is OutboundEmail:
        late.append(~exists().where(deliver_message()))
    rows = (
        await session.scalars(
            select(table)
            .where(*late)
            .limit(_SETTLE_LIMIT)
            .with_for_update(skip_locked=True)
            .execution_options(populate_existing=True)
        )
    ).all()
    if not rows:
        return
    for row in rows:
        transitions.mark_failed(row, TOO_LATE_ERROR, retry_at=None)
    # commit: settled rows stay settled whatever happens to the sends that follow
    await session.commit()
    logger.error(TOO_OLD_MESSAGE, len(rows), source, extra={"area": "email.gave_up"})


def _next_try(
    row: OutboundEmail | NotificationDelivery,
    policy: RetryPolicy,
) -> datetime | None:
    """When to try a failed mail again; None when no attempt is left, or when it would
    come too late to be useful."""
    policy = replace(policy, until=row.created_at + usefulness.DEFAULT)
    return policy.next_try(row.attempts, utc_now())


def outbound_idempotency_key(row: OutboundEmail) -> str:
    """Resend idempotency key for an ``outbound_email`` row that keeps its id
    across retries (``email.deliver`` and the legacy drain)."""
    return f"{OUTBOUND_KEY_PREFIX}{row.id}"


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
        accent = (
            DEFAULT_ACCENT
            if notification.event_key == notices.NOTICE
            and notification.organisation_id == organisations.BARRELS_ORGANISATION_ID
            else CLIENT_ACCENT
        )
        try:
            rendered = await email_module.render_remote(
                "notification",
                {
                    "projectName": project_name,
                    "accent": accent,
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


async def _browser_target(
    session: AsyncSession, notice: Notification, delivery: NotificationDelivery
) -> push.PushTarget | None:
    uid = notice.recipient_user_id
    if notice.organisation_id and not await organisations.find_membership(
        session, user_id=uid, organisation_id=notice.organisation_id
    ):
        return None
    if not events.get(notice.event_key).urgent and not await session.scalar(
        select(NotificationPreference.push_enabled).where(
            NotificationPreference.user_id == uid,
            NotificationPreference.event_key == notice.event_key,
        )
    ):
        return None
    return await staff.target(session, uid, delivery.device_id)


async def _deliver(
    session: AsyncSession,
    delivery: NotificationDelivery,
    sender: Sender,
    *,
    max_attempts: int | None,
) -> bool:
    """Handle a due row and report whether it needs a retry."""
    transitions.require_waiting(delivery)
    notification = await session.get(Notification, delivery.notification_id)
    user = (
        await session.get(User, notification.recipient_user_id, populate_existing=True)
        if notification
        else None
    )
    browser = delivery.channel == "push"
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
    elif browser:
        # An address that mail cannot use does not silence a browser.
        skip_reason = recipients.HELD if recipients.held("push") else None
    elif not user.email:
        skip_reason = "No email address"
    elif recipients.held(kind, email=user.email):
        skip_reason = recipients.HELD
    elif not notification_settings.email_allowed(user.email):
        skip_reason = "Email domain not allowed in this environment"
    elif not email_settings.emails_enabled:
        skip_reason = "Email is not configured"
    if skip_reason:
        delivery.attempts += 1
        delivery.updated_at = utc_now()
        transitions.mark_skipped(delivery, skip_reason)
        return False
    assert notification is not None
    assert user is not None

    address = user.email
    delivery_id = delivery.id
    warning = notification.event_key == aviationmet_handlers.EVENT_KEY
    policy = retry.delivery_policy(
        urgent=service.is_urgent(notification.event_key), max_attempts=max_attempts
    )
    # Keep the row unavailable after releasing its lock. Recovery reuses the key.
    lease = min(utc_now() + _SEND_LEASE, delivery.created_at + usefulness.DEFAULT)
    delivery.next_retry_at = lease
    await end_transaction(session)
    stopped = deferred = False

    async def still_wanted() -> bool:
        nonlocal stopped, deferred
        current_address = await session.scalar(
            select(User.email).where(
                User.id == notification.recipient_user_id, User.is_active.is_(True)
            )
        )
        active_lease = await session.scalar(
            select(NotificationDelivery.id).where(
                NotificationDelivery.id == delivery_id,
                NotificationDelivery.next_retry_at == lease,
                transitions.waiting(NotificationDelivery),
            )
        )
        stopped = (
            not current_address
            or (
                recipients.held("push")
                if browser
                else recipients.held(kind, email=current_address)
                or not notification_settings.email_allowed(current_address)
            )
            or (
                warning
                and not await aviationmet_handlers.email_still_wanted(
                    session, notification
                )
            )
        )
        deferred = (
            active_lease is None
            or (current_address != address and not browser)
            or utc_now() >= lease
        )
        await end_transaction(session)
        return not stopped and not deferred

    error = None
    outcome = None
    device = None
    try:
        if browser:
            device = await _browser_target(session, notification, delivery)
            if device is None:
                stopped = True
            elif await still_wanted():
                # Templates, deep links and even titles may include personal data.
                title = (
                    "Aviation warning update" if warning else "New staff notification"
                )
                url = link_url("/notifications")
                assert url is not None
                outcome = await push.send(device, {"title": title, "url": url})
        else:
            subject, html = await render_email(notification)
            await email_module.run_send(
                sender,
                before_send=still_wanted,
                email_to=address,
                kind=kind,
                subject=subject,
                html_content=html,
                idempotency_key=f"notification-delivery/{delivery_id}",
            )
    except Exception as exc:
        error = exc
        await session.rollback()

    current = await session.get(
        NotificationDelivery,
        delivery_id,
        populate_existing=True,
        with_for_update=True,
    )
    if (
        current is None
        or current.next_retry_at != lease
        or not transitions.is_waiting(current)
    ):
        return False
    delivery = current
    if deferred and not stopped:
        # The drain's due cutoff was fixed before this claim.
        delivery.next_retry_at = utc_now()
        return False

    delivery.attempts += 1
    delivery.updated_at = utc_now()
    if outcome is not None and device is not None:
        result = await push.record_outcome(
            session=session, subscription=device, outcome=outcome, table=StaffDevice
        )
        if result == "failed":
            retry_at = _next_try(delivery, policy)
            transitions.mark_failed(
                delivery, "Browser delivery failed", retry_at=retry_at
            )
            return retry_at is not None
        stopped = result != "sent"
    if stopped:
        transitions.mark_skipped(delivery, "Warning or recipient no longer current")
        return False
    if error is not None:
        if is_refused(error):
            transitions.mark_failed(delivery, failure_reason(error), retry_at=None)
            await _report_refused(
                error, source=NOTIFICATION_DELIVERY, delivery_id=str(delivery.id)
            )
            return False
        retry_at = _next_try(delivery, policy)
        # Attempts are left but no useful time: the monitor (``lost_mail``) counts it.
        out_of_time = retry_at is None and delivery.attempts < policy.max_attempts
        reason = TOO_LATE_ERROR if out_of_time else failure_reason(error)
        transitions.mark_failed(delivery, reason, retry_at=retry_at)
        if retry_at is None:
            _log_gave_up(
                error,
                source=NOTIFICATION_DELIVERY,
                attempts=delivery.attempts,
                delivery_id=str(delivery.id),
            )
        else:
            _log_failed(
                "Notification email failed", error, delivery_id=str(delivery.id)
            )
        return retry_at is not None
    transitions.mark_sent(delivery)
    return False


async def process_due_deliveries(
    *,
    session: AsyncSession,
    limit: int | None = None,
    max_attempts: int | None = None,
    sender: Sender | None = None,
) -> int:
    """Send pending notifications and due retries. Returns how many were handled."""
    limit = limit or notification_settings.NOTIFICATIONS_BATCH_SIZE
    attempt_limit = retry.delivery_limit(max_attempts)
    send = sender or email_module.send_email
    await _settle_used_up(
        session,
        NotificationDelivery,
        source=NOTIFICATION_DELIVERY,
        max_attempts=attempt_limit,
    )
    now = utc_now()
    await _settle_too_late(
        session, NotificationDelivery, source=NOTIFICATION_DELIVERY, now=now
    )
    due = (
        select(NotificationDelivery)
        .where(
            transitions.due(NotificationDelivery, now=now, max_attempts=attempt_limit),
            NotificationDelivery.created_at > now - usefulness.DEFAULT,
        )
        .order_by(NotificationDelivery.created_at)
        .limit(1)
        # Claim one row per transaction so a commit never releases rows another
        # worker could then send twice.
        .with_for_update(skip_locked=True)
        .execution_options(populate_existing=True)
    )
    handled = 0
    strikes: dict[str, int] = {}
    while handled < limit:
        delivery = await session.scalar(due)
        if delivery is None:
            break
        channel = delivery.channel
        waits = await _deliver(session, delivery, send, max_attempts=max_attempts)
        await session.commit()
        handled += 1
        strikes[channel] = strikes.get(channel, 0) + 1 if waits else 0
        if strikes[channel] >= _STRIKES:
            due = due.where(NotificationDelivery.channel != channel)
    if handled:
        logger.info("Processed notification deliveries", extra={"count": handled})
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
UNSUBSCRIBE_TEMPLATES = frozenset(
    {"cap-alert", NEWSLETTER_TEMPLATE, email_layout.CARD_TEMPLATE}
)

#: Templates sent under their owner's name, not the platform's default. Keyed by
#: template, so mail already queued gets the name too. The address never changes.
TEMPLATE_SENDER_NAMES = {
    "cap-alert": f"Grenada Meteorological Service{email_module.VIA_SUFFIX}",
}


def _list_headers(row: OutboundEmail) -> dict[str, str] | None:
    """One-click unsubscribe headers (RFC 2369, RFC 8058) for non-transactional mail
    that carries an ``unsubscribeLink`` prop: weather warnings, the newsletter, and the
    reminder to book again (#2075), whose link is a POST endpoint that accepts any body.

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
    transitions.mark_skipped(mail, reason)
    mail.to_email = placeholder
    return True


async def _no_longer_wanted(session: AsyncSession, row: OutboundEmail) -> bool:
    """A newsletter or "now open" mail (#2495) whose subscriber unsubscribed or was
    erased since it was queued, or a warnings-stopped note whose reader is confirmed
    again. Checked at send time, not at queue time."""
    key = getattr(row, "dedupe_key", None) or ""
    if key.startswith(NEWSLETTER_KEY_PREFIX):
        from src.subscriptions import newsletter

        return not await newsletter.still_wanted(session, key)
    if key.startswith("alerts-stopped:"):
        from src.subscriptions import service as subscriptions_service

        return not await subscriptions_service.stopped_note_wanted(session, key)
    if not key.startswith("app-open:"):
        return False
    # Local import: the subscriptions domain imports this module. The app_waitlists
    # module installs the check (``subscriptions.list_hooks``).
    from src.subscriptions import list_hooks

    return not await list_hooks.mail_still_wanted(session, key)


async def _withdrawn_reason(session: AsyncSession, row: OutboundEmail) -> str | None:
    """Why a mail held in the queue must no longer go out, e.g. its warning ended."""
    key = getattr(row, "dedupe_key", None)
    if not key and row.transactional and row.template is None:
        key = outbound_idempotency_key(row)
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

    await _renew_list_links(session, row)
    fresh = await list_hooks.mail_refresh(session, key)
    if fresh is not None:
        row.subject, props = fresh
        row.props = {**row.props, **props}


async def _renew_list_links(session: AsyncSession, row: OutboundEmail) -> None:
    """Replace list links that stopped acting while the mail waited, so the footer
    and the ``List-Unsubscribe`` header of a queued mail still work. The
    ``quietLink`` of a "now open" mail is not renewed."""
    links = {
        name: link
        for name in ("unsubscribeLink", "preferencesLink")
        if isinstance(link := (row.props or {}).get(name), str)
    }
    if not links:
        return
    from src.subscriptions import service as subscriptions_service

    try:
        # A savepoint: a failed look-up must not stop a warning going out.
        async with session.begin_nested():
            renewed = {
                name: fresh
                for name, link in links.items()
                if (
                    fresh := await subscriptions_service.renewed_unsubscribe_link(
                        session, link
                    )
                )
            }
    except Exception:
        logger.exception("List links of a queued mail not renewed")
        return
    if renewed:
        row.props = {**row.props, **renewed}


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
    useless_after: datetime | None = None,
    check: Callable[[], Awaitable[str | None]] | None = None,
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
    A mail past ``useless_after`` is given up unsent, with one error. It is not
    ``skipped``, because an earlier try may have reached the person.
    ``source`` is the caller's outbox topic (``email.deliver`` unless given), for
    the refused-mail counter.
    ``from_name`` and ``reply_to`` (business mail) are passed to the sender only
    when given, so the default sender is unchanged. ``idempotency_key`` must stay
    the same across retries of one mail; it defaults to the row's id.
    """
    send = sender or email_module.send_email
    transitions.require_waiting(row)
    row.attempts = attempts
    skip_reason = await _outbound_skip_reason(session, row, kind)
    if skip_reason:
        transitions.mark_skipped(row, skip_reason)
    elif useless_after is not None and utc_now() >= useless_after:
        transitions.mark_failed(row, TOO_LATE_ERROR, retry_at=None)
        logger.error(
            TOO_LATE_MESSAGE, extra={"area": "email.too_late", "source": source}
        )
    else:
        await _bring_up_to_date(session, row)
        subject, html, text = await _render_outbound(row)
        extra: dict[str, Any] = {}
        headers = _list_headers(row)
        if headers:
            extra["headers"] = headers
        if text:
            extra["text_content"] = text
        sender_name = from_name or TEMPLATE_SENDER_NAMES.get(row.template or "")
        if sender_name:
            extra["from_name"] = sender_name
        if reply_to:
            extra["reply_to"] = reply_to
        stopped: str | None = None

        async def still_wanted() -> bool:
            """Asked again with a send slot in hand: the wait for one can be long."""
            nonlocal stopped
            if check is not None:
                stopped = await check()
            else:
                stopped = await _withdrawn_reason(session, row)
            key = getattr(row, "dedupe_key", None) or ""
            # The wait for a send slot is long enough to sign up and confirm again.
            if (
                stopped is None
                and key.startswith("alerts-stopped:")
                and await _no_longer_wanted(session, row)
            ):
                stopped = "No longer subscribed to this list"
            if stopped is not None:
                transitions.mark_skipped(row, stopped)
            return stopped is None

        if check is not None and not await still_wanted():
            return
        try:
            await email_module.run_send(
                send,
                before_send=still_wanted,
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
            transitions.mark_failed(row, failure_reason(exc), retry_at=None)
            await _report_refused(exc, source=source, email_id=str(row.id))
        else:
            if stopped is None:
                transitions.mark_sent(row)


async def _deliver_outbound(
    session: AsyncSession, row: OutboundEmail, sender: Sender, *, max_attempts: int
) -> None:
    transitions.require_waiting(row)
    # A row from before the outbox does not say its kind: outside production it is held.
    row.attempts += 1
    skip_reason = await _outbound_skip_reason(session, row, None)
    if skip_reason:
        transitions.mark_skipped(row, skip_reason)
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
        if is_refused(exc):
            transitions.mark_failed(row, failure_reason(exc), retry_at=None)
            await _report_refused(exc, source=LEGACY_OUTBOUND, email_id=str(row.id))
            return
        retry_at = _next_try(row, replace(retry.ORDINARY, max_attempts=max_attempts))
        transitions.mark_failed(row, failure_reason(exc), retry_at=retry_at)
        if retry_at is None:
            _log_gave_up(
                exc,
                source=LEGACY_OUTBOUND,
                attempts=row.attempts,
                email_id=str(row.id),
            )
        else:
            _log_failed("Outbound email failed", exc, email_id=str(row.id))
        return
    transitions.mark_sent(row)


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
            .where(chosen, transitions.waiting(OutboundEmail))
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
    retry scheduled (``transitions.WAITING``)."""
    return transitions.is_waiting(row)


def skip_unsent(row: OutboundEmail, reason: str) -> None:
    """Mark an unsent mail skipped with ``reason``, e.g. when its address is deleted
    (issue #1629). Does nothing for a mail that is final (sent, skipped, or failed with
    no retry left)."""
    if not is_unsent(row):
        return
    transitions.mark_skipped(row, reason)


async def process_outbound_emails(
    *,
    session: AsyncSession,
    limit: int | None = None,
    max_attempts: int | None = None,
    sender: Sender | None = None,
) -> int:
    """Drain legacy public-flow emails (queued before the outbox move). Returns the count.

    Rows with an ``email.deliver`` outbox row are sent by ``outbox.drain`` instead.
    First gives up the rows that must not be sent any more: no attempt left, a dead
    outbox message, or older than ``usefulness.DEFAULT``.
    Remove this job once no ``outbound_email`` row is pending without one."""
    limit = limit or notification_settings.NOTIFICATIONS_BATCH_SIZE
    max_attempts = max_attempts or notification_settings.NOTIFICATIONS_MAX_ATTEMPTS
    send = sender or email_module.send_email
    await _settle_used_up(
        session, OutboundEmail, source=LEGACY_OUTBOUND, max_attempts=max_attempts
    )
    await _settle_stranded(session)
    now = utc_now()
    await _settle_too_late(session, OutboundEmail, source=LEGACY_OUTBOUND, now=now)
    due = (
        select(OutboundEmail)
        .where(
            # Rows queued before the outbox move have no ``email.deliver`` row;
            # newer ones are retried by ``outbox.drain`` and left alone here.
            ~exists().where(deliver_message()),
            transitions.due(OutboundEmail, now=now, max_attempts=max_attempts),
            # A batch too large to settle in one run is still never sent late.
            OutboundEmail.created_at >= now - usefulness.DEFAULT,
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
        await _deliver_outbound(session, row, send, max_attempts=max_attempts)
        await session.commit()
        handled += 1
    if handled:
        logger.info("Processed outbound emails", extra={"count": handled})
    return handled
