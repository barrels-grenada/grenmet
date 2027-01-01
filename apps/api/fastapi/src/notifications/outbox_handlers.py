"""Outbox topics owned by notifications (ADR-0026). The outbox is the only email
retry engine: growing pauses for about twelve hours (``retry``), then ``dead``.

``email.send`` carries the whole message (keys ``to_email``, ``subject``,
``transactional`` (bool; non-transactional mail skips suppressed addresses), and
either ``html`` or ``template`` with ``props``). Its handler sends it and writes
an ``OutboundEmail`` delivery-log row (sent, skipped or, once dead, failed; never a
body). The outbox clears the payload when the row is done.

An ``email.send`` payload may carry ``log_as``: a placeholder address. The mail
goes to ``to_email``, but its delivery-log row is written with ``log_as`` and no
subject, props or html, and a dead row's payload is erased (account deletion's
confirmation, #1629: the mail must leave no copy of the deleted address).

``email.deliver`` (``service.EMAIL_DELIVER``) is queued by ``service.enqueue_email``
and ``enqueue_email_once``: the payload names the kind and the id of an
``OutboundEmail`` row that holds the content and doubles as the delivery log.
The handler sends it and clears the content once final (sent, skipped or dead).

Import this module (the worker does at startup) to register the handler.
"""

import uuid
from collections.abc import Awaitable, Callable
from datetime import datetime
from typing import Any

import sqlalchemy as sa
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src import email_layout, outbox, recipients
from src.auth import account_notices, email_cards, email_change
from src.subscriptions.constants import CONFIRMATION_TEMPLATE
from src.utils.datetime import utc_now

from . import dispatch, retry, service, transitions, usefulness
from .models import OutboundEmail, OutboundEmailStatus

EMAIL_SEND = "email.send"

#: Asked right before each try of an ``email.send`` mail: why it must not go out any
#: more, or None. An error is a failed try, so the mail waits and is asked about again.
#: A mail that is dropped frees its key, so its sender can queue it again when it is
#: wanted again, e.g. for a new time.
SendCheck = Callable[[AsyncSession, outbox.OutboxMessage], Awaitable[str | None]]
_send_checks: dict[str, SendCheck] = {}


def send_check[CheckT: SendCheck](prefix: str) -> Callable[[CheckT], CheckT]:
    """Register the check of the mails whose ``dedupe_key`` starts with ``prefix``, e.g.
    reminders. A mail can wait for hours, and its booking can be cancelled meanwhile.
    List the module in its manifest's ``worker_modules``, so the worker knows it."""

    def add(check: CheckT) -> CheckT:
        _send_checks[prefix] = check
        return check

    return add


def _check_for(dedupe_key: str) -> SendCheck | None:
    return next(
        (
            check
            for prefix, check in _send_checks.items()
            if dedupe_key.startswith(prefix)
        ),
        None,
    )


# Sign-in codes and password reset links go directly through run_send. The
# queued security notices share the card template with unrelated mail.
_ACCOUNT_SUBJECTS = (
    *account_notices.SUBJECTS.values(),
    email_cards.ISSUED_SUBJECT,
    email_cards.COMPLETED_SUBJECT,
)
_ACCOUNT_TEMPLATES = (CONFIRMATION_TEMPLATE, "reset-password")


def _delivery_priority() -> sa.ColumnElement[int]:
    # Probe outbound_email_pkey for each due email.deliver. Guard the cast so
    # one malformed payload fails in its handler, never in the whole drain.
    key = outbox.Outbox.payload["outbound_email_id"].astext
    email_id = sa.case(
        (
            key.regexp_match("^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$"),
            sa.cast(key, sa.Uuid),
        )
    )
    account = (
        OutboundEmail.template.in_(_ACCOUNT_TEMPLATES)
        | (
            (OutboundEmail.template == email_layout.CARD_TEMPLATE)
            & OutboundEmail.transactional
            & OutboundEmail.subject.in_(_ACCOUNT_SUBJECTS)
        )
        | (
            # The notice to the address an account has just left.
            (OutboundEmail.template == email_change.NOTICE_TEMPLATE)
            & (OutboundEmail.subject == email_change.NOTICE_SUBJECT)
        )
    )
    rank = sa.case(
        (OutboundEmail.template == "cap-alert", outbox.WARNING),
        (account, outbox.ACCOUNT),
        else_=outbox.ORDINARY,
    )
    lookup = select(rank).where(OutboundEmail.id == email_id).scalar_subquery()
    return sa.func.coalesce(lookup, outbox.ORDINARY)


async def enqueue_email(
    session: AsyncSession,
    *,
    to_email: str,
    subject: str,
    dedupe_key: str,
    transactional: bool,
    kind: recipients.EmailKind | None = None,
    html: str | None = None,
    template: str | None = None,
    props: dict[str, Any] | None = None,
    organisation_id: str | None = None,
    run_at: datetime | None = None,
    useless_after: datetime | None = None,
    from_name: str | None = None,
    reply_to: str | None = None,
    log_as: str | None = None,
    written_for: str | None = None,
) -> bool:
    """Queue an email through the outbox; no commit. Returns False for a repeat.

    Structured mail passes ``template`` and ``props`` (rendered at delivery).
    ``useless_after`` is when the mail is no longer worth sending (``usefulness``; a
    day unless given).
    ``written_for`` is kept for the mail's ``send_check``: the state its text describes,
    such as the start of a booking.
    ``from_name`` and ``reply_to`` are the business sender identity (see
    ``notifications.sender_identity.business_identity``); the sender cleans and checks both at send time.
    Mail that a test environment holds is logged at once, without its content, and leaves
    nothing for a worker to send."""
    if html is None and template is None:
        raise ValueError("An email needs html or a template")
    payload: dict[str, Any] = {
        "to_email": to_email,
        "subject": subject,
        "transactional": transactional,
        "html": html,
        "template": template,
        "props": props or {},
        **usefulness.in_payload(useless_after, template=template, run_at=run_at),
    }
    if kind is not None:
        payload["kind"] = kind
    if log_as:
        payload["log_as"] = log_as
    if written_for:
        payload["written_for"] = written_for
    if from_name:
        payload["from_name"] = from_name
    if reply_to:
        payload["reply_to"] = reply_to
    held = recipients.held(kind, email=to_email)
    added = await outbox.enqueue(
        session,
        topic=EMAIL_SEND,
        dedupe_key=dedupe_key,
        organisation_id=organisation_id,
        run_at=run_at,
        payload={} if held else payload,
        settled=held,
    )
    if held and added:
        row = _log_row(payload, organisation_id)
        transitions.mark_skipped(row, recipients.HELD)
        _scrub_if_logged_as(row, payload)
        session.add(row)
    return added


def _log_row(payload: dict[str, Any], organisation_id: str | None) -> OutboundEmail:
    return OutboundEmail(
        id=uuid.uuid4(),
        to_email=service.normalise_email(payload["to_email"]),
        subject=str(payload["subject"])[:300],
        template=payload.get("template"),
        props=payload.get("props") or {},
        html=payload.get("html"),
        transactional=bool(payload.get("transactional", False)),
        # The business that queued the mail (#1963): the outbox row carries it.
        organisation_id=organisation_id,
    )


def _scrub_if_logged_as(row: OutboundEmail, payload: dict[str, Any]) -> None:
    """Write the delivery-log row under ``log_as`` with nothing that names the
    person, the same shape ``address_log.clear_address`` leaves."""
    placeholder = payload.get("log_as")
    if not placeholder:
        return
    from .address_log import DELETED_SUBJECT  # address_log imports this module

    row.to_email = str(placeholder)
    row.subject = DELETED_SUBJECT
    row.props = {}
    row.html = None
    if row.last_error != dispatch.TOO_LATE_ERROR:  # ``lost_mail`` counts by it
        row.last_error = None


async def _email_send_dead(
    session: AsyncSession, message: outbox.OutboxMessage, error: Exception
) -> None:
    row = _log_row(message.payload, message.organisation_id)
    row.attempts = message.attempts + 1
    transitions.mark_failed(row, dispatch.failure_reason(error), retry_at=None)
    _scrub_if_logged_as(row, message.payload)
    session.add(row)
    if message.payload.get("log_as"):
        # A dead row keeps its payload for an operator's retry; this one holds a
        # deleted account's address, so it goes now.
        queued = await session.get(outbox.Outbox, message.id)
        if queued is not None:
            outbox.erase_payload(queued, utc_now())


@outbox.handler(
    EMAIL_SEND,
    on_dead=_email_send_dead,
    retry=retry.rule,
    priority=sa.case(
        (outbox.Outbox.payload["template"].astext == "cap-alert", outbox.WARNING),
        (
            outbox.Outbox.payload["template"].astext.in_(_ACCOUNT_TEMPLATES)
            | outbox.Outbox.dedupe_key.startswith("booking-email-code:")
            | outbox.Outbox.dedupe_key.startswith("account-deleted:")
            | outbox.Outbox.dedupe_key.startswith("account-closure-"),
            outbox.ACCOUNT,
        ),
        else_=outbox.ORDINARY,
    ),
)
async def send_email(session: AsyncSession, message: outbox.OutboxMessage) -> None:
    row = _log_row(message.payload, message.organisation_id)
    registered_check = _check_for(message.dedupe_key)

    async def check() -> str | None:
        reason = await registered_check(session, message) if registered_check else None
        if reason is not None:
            await outbox.free_key(session, message)
        return reason

    if reason := await check():
        row.attempts = message.attempts + 1
        transitions.mark_skipped(row, reason)
    else:
        await dispatch.send_outbound_row(
            session,
            row,
            attempts=message.attempts + 1,
            source=EMAIL_SEND,
            kind=message.payload.get("kind"),
            from_name=message.payload.get("from_name"),
            reply_to=message.payload.get("reply_to"),
            # Each attempt logs a new row, so the outbox message is the stable id.
            idempotency_key=f"outbox/{message.id}",
            useless_after=usefulness.from_payload(message.payload),
            check=check if registered_check is not None else None,
        )
    _scrub_if_logged_as(row, message.payload)
    session.add(row)
    await session.flush()


async def _locked_row(
    session: AsyncSession, message: outbox.OutboxMessage
) -> OutboundEmail | None:
    result = await session.execute(
        select(OutboundEmail)
        .where(OutboundEmail.id == uuid.UUID(message.payload["outbound_email_id"]))
        .with_for_update()
    )
    return result.scalar_one_or_none()


async def _email_deliver_dead(
    session: AsyncSession, message: outbox.OutboxMessage, error: Exception
) -> None:
    row = await _locked_row(session, message)
    if row is None or row.status != OutboundEmailStatus.PENDING.value:
        return
    row.attempts = message.attempts + 1
    transitions.mark_failed(row, dispatch.failure_reason(error), retry_at=None)


@outbox.handler(
    service.EMAIL_DELIVER,
    on_dead=_email_deliver_dead,
    priority=_delivery_priority(),
    retry=retry.rule,
)
async def deliver_email(session: AsyncSession, message: outbox.OutboxMessage) -> None:
    row = await _locked_row(session, message)
    # A row that is no longer pending was already settled (for example by an
    # older worker's drain during a deploy): nothing to send.
    if row is None or row.status != OutboundEmailStatus.PENDING.value:
        return
    if reason := message.held_reason:
        row.attempts = message.attempts + 1
        transitions.mark_skipped(row, reason)
        return
    await dispatch.send_outbound_row(
        session,
        row,
        attempts=message.attempts + 1,
        source=service.EMAIL_DELIVER,
        kind=message.payload.get("kind"),
        useless_after=usefulness.from_payload(message.payload),
    )
    await session.flush()
