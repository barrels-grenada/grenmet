"""Remove a deleted person's address from the email delivery log (issue #1629).

``OutboundEmail`` keeps the address, props (first name, signed links) and html of
every mail queued to the person, and the platform outbox keeps the same in an
``email.send`` payload until it is done or dead. Account deletion calls
``clear_address`` in its own transaction, so the log keeps its shape for the
delivery statistics (status, attempts, timestamps) but cannot identify the person.

Rules per row:

- ``to_email`` becomes the anonymised account's placeholder (same random token, so
  it is not the address and cannot be reversed).
- ``props``, ``html``, ``last_error`` and ``next_retry_at`` are cleared; ``subject``
  becomes a generic line, since subjects can carry names. ``dedupe_key`` becomes
  ``erased:<row id>`` (keys such as ``cap-job-failed:<job>:<address>`` carry the address).
- A mail not yet final (pending, or failed with a retry still scheduled) becomes
  ``skipped``, so it is never sent to the placeholder. Its ``email.deliver`` outbox
  row then finds nothing to send.
- ``email.send`` outbox rows for the address lose their payload; a pending one is
  marked done so it is never sent. A key that ends in the address becomes
  ``erased:<row id>`` too.

Ordering and races. The ``email.send`` outbox rows are locked first. A drain that
is sending one of them holds that row's lock until its handler commits, and that
handler writes a new delivery-log row with the real address (sent, or failed when
dead). Locking the outbox rows first makes this function wait for that commit, so
the log read below (a fresh statement, so it sees everything committed so far)
catches the new row. Once the outbox rows are locked, no new send for them can
start. The log is cleared a second time at the end as a safety net.

Address matching uses one rule on both sides: strip leading and trailing whitespace
(as ``normalise_email`` does in Python), then lower-case.

Bounce and complaint suppression stores only a keyed hash (ADR-0052) and is not
touched. Other tables that hold the address are listed in the notifications AGENTS
file, not handled here.
"""

from collections.abc import Sequence
from datetime import datetime
from typing import Final

from sqlalchemy import String, cast, false, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import InstrumentedAttribute
from sqlalchemy.sql.elements import ColumnElement

from src import outbox
from src.auth import placeholders
from src.outbox import Outbox, OutboxStatus
from src.utils.datetime import utc_now

from . import dispatch, outbox_handlers, service
from .models import OutboundEmail

DELETED_SUBJECT: Final = "Email to a deleted account"
ACCOUNT_DELETED_ERROR: Final = "Account deleted before sending"
# Same rule as ``str.strip()`` plus lower-casing in ``normalise_email``.
_EDGE_WHITESPACE: Final = r"^\s+|\s+$"


def _address_is(
    column: ColumnElement[str] | InstrumentedAttribute[str], clean: str
) -> ColumnElement[bool]:
    trimmed = func.regexp_replace(column, _EDGE_WHITESPACE, "", "g")
    return func.lower(trimmed) == clean


async def _clear_queued(session: AsyncSession, clean: str, now: datetime) -> int:
    queued = (
        await session.scalars(
            select(Outbox)
            .where(
                Outbox.topic == outbox_handlers.EMAIL_SEND,
                _address_is(Outbox.payload["to_email"].astext, clean),
            )
            .with_for_update()
        )
    ).all()
    for message in queued:
        outbox.erase_payload(message, now)
    # The key of a mail can end in the address too (``webhook-disabled:<endpoint>:<time>:
    # <address>``). Only the exact address after the last colon counts.
    await session.execute(
        update(Outbox)
        .where(
            Outbox.topic == outbox_handlers.EMAIL_SEND,
            func.lower(func.right(Outbox.dedupe_key, len(clean) + 1)) == f":{clean}",
        )
        .values(
            dedupe_key=func.concat("erased:", cast(Outbox.id, String)),
            updated_at=Outbox.updated_at,
        )
        .execution_options(synchronize_session=False)
    )
    return len(queued)


async def _clear_log(
    session: AsyncSession,
    clean: str,
    placeholder: str,
    keep_unsent: tuple[str, datetime] | None,
) -> int:
    changed = 0
    log_rows = (
        await session.scalars(
            select(OutboundEmail)
            .where(_address_is(OutboundEmail.to_email, clean))
            .with_for_update()
        )
    ).all()
    for row in log_rows:
        if (
            keep_unsent is not None
            and dispatch.is_unsent(row)
            and row.template == keep_unsent[0]
            and row.created_at > keep_unsent[1]
        ):
            continue
        changed += 1
        if dispatch.is_unsent(row):
            dispatch.skip_unsent(row, ACCOUNT_DELETED_ERROR)
        else:
            row.last_error = None
        row.to_email = placeholder
        if row.dedupe_key is not None:
            row.dedupe_key = f"erased:{row.id}"
        row.subject = DELETED_SUBJECT
        row.props = {}
        row.html = None
        row.next_retry_at = None
    return changed


async def clear_address(
    session: AsyncSession,
    *,
    email: str,
    placeholder: str,
    keep_unsent: tuple[str, datetime] | None = None,
) -> int:
    """Anonymise every delivery-log and queued email row addressed to ``email``.

    Matches the normalised address exactly (never a prefix or pattern). Runs in the
    caller's transaction and does not commit. Returns the number of rows changed.
    A second run finds nothing, because the rows no longer hold the address.

    ``keep_unsent`` is a template and a moment: mail of that template queued after it
    still leaves. The person asked for it after closing the account (#5140)."""
    clean = service.normalise_email(email)
    now = utc_now()
    changed = await _clear_queued(session, clean, now)
    changed += await _clear_log(session, clean, placeholder, keep_unsent)
    # Safety net: a row that arrived after the first pass (it cannot, once the queued
    # rows above are locked, but the check costs one query) is anonymised too.
    changed += await _clear_log(session, clean, placeholder, keep_unsent)
    return changed


CONTACT_ERASED_SUBJECT: Final = "Email to an erased contact"


async def clear_contact_mail(
    session: AsyncSession,
    *,
    organisation_id: str,
    email: str,
    key_prefixes: Sequence[str] | None = None,
    before: datetime | None = None,
) -> int:
    """Erase one business's mail to a contact who asked it to forget them (#1963), in
    the caller's transaction. Returns the number of rows changed.

    Scoped to the erasing organisation: rows are matched on the address AND
    ``organisation_id``. Another business's mail to the same address is that business's
    record and is never touched. Rows with a NULL organisation (written before the
    column, or queued by no business) are not attributable and are left to the
    retention purge.

    A queued mail is deleted outright (not kept as skipped or done): it must never go
    to this person. A sent or final row keeps its delivery record (status, attempts,
    timestamps) and loses its address, subject, html and props. The address is the
    contact's own, matched on the same normalised form the tombstone hash uses, and
    nothing else (no name, no phone). Locks follow the drain's order (outbox rows, then
    the delivery log), so a send in flight finishes first and its log row is then
    redacted. A second run finds nothing.

    ``key_prefixes`` limits it to the mail whose ``dedupe_key`` starts with one of
    them: the mail about some records of one module, for example. The organisation's
    other mail to the address then stays.

    ``before``: since then the address is another contact's, whose mail is not touched."""
    clean = service.normalise_email(email)
    now = utc_now()
    logged_before = [] if before is None else [OutboundEmail.created_at < before]
    queued_before = [] if before is None else [Outbox.created_at < before]
    placeholder = placeholders.placeholder_email(placeholders.new_placeholder_token())
    changed = 0
    # Delivery-log rows of this organisation at this address.
    logged = [
        _address_is(OutboundEmail.to_email, clean),
        OutboundEmail.organisation_id == organisation_id,
        *logged_before,
    ]
    if key_prefixes is not None:
        starts = [
            OutboundEmail.dedupe_key.startswith(prefix, autoescape=True)
            for prefix in key_prefixes
        ]
        logged.append(or_(false(), *starts))
    logged_ids = select(cast(OutboundEmail.id, String)).where(*logged)
    # The outbox first, the order the drain takes its locks in.
    deliver_rows = (
        await session.scalars(
            select(Outbox)
            .where(
                Outbox.topic == service.EMAIL_DELIVER,
                Outbox.payload["outbound_email_id"].astext.in_(logged_ids),
            )
            .order_by(Outbox.id)
            .with_for_update()
        )
    ).all()
    for message in deliver_rows:
        if message.status == OutboxStatus.PENDING.value:
            await session.delete(message)
            changed += 1
    # These rows carry no key, so a limited run cannot tell whose they are.
    send_rows = (
        (
            await session.scalars(
                select(Outbox)
                .where(
                    Outbox.topic == outbox_handlers.EMAIL_SEND,
                    Outbox.organisation_id == organisation_id,
                    _address_is(Outbox.payload["to_email"].astext, clean),
                    *queued_before,
                )
                .order_by(Outbox.id)
                .with_for_update()
            )
        ).all()
        if key_prefixes is None
        else ()
    )
    for message in send_rows:
        if message.status == OutboxStatus.PENDING.value:
            await session.delete(message)
        else:
            outbox.erase_payload(message, now)
        changed += 1
    # Then the delivery log: an unsent mail is deleted, a final one redacted.
    log_rows = (
        await session.scalars(select(OutboundEmail).where(*logged).with_for_update())
    ).all()
    for row in log_rows:
        if dispatch.is_unsent(row):
            await session.delete(row)
        else:
            row.to_email = placeholder
            row.subject = CONTACT_ERASED_SUBJECT
            row.props = {"erased": "contact"}
            row.html = None
            row.last_error = None
            row.next_retry_at = None
            if row.dedupe_key is not None:
                row.dedupe_key = f"erased:{row.id}"
        changed += 1
    await session.flush()
    return changed
