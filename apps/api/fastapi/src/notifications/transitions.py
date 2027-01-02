"""The states of an outgoing email and the steps between them. No database access.

One table for both mail tables, ``outbound_email`` and ``notification_delivery``. Five
states are stored in four words; ``failed`` is two states, told apart by the retry time:

    QUEUED     ``pending``                     not tried yet, or put back by the outbox
    RETRYING   ``failed`` with a retry time    a drain tries it again
    SENT       ``sent``                        the provider accepted it
    SKIPPED    ``skipped``                     must not or need not be sent
    GAVE_UP    ``failed``, no retry time       refused, or no attempt left

QUEUED and RETRYING wait (``WAITING``) and may go to any state but QUEUED. The other
three are final: no step leaves them, so a mail that left is never sent again.

``mark_sent``, ``mark_skipped`` and ``mark_failed`` are the only steps after a
row is created (``service`` creates it as QUEUED or SKIPPED). Each checks the table and writes every field of the state together; a final
``outbound_email`` keeps no content, because links in it carry tokens.

Call ``require_waiting`` BEFORE the provider is called. A step that is first refused
after the provider accepted a mail is a failed attempt to the outbox, which sends the
mail again. With the row locked and the check done, the step after the send cannot be
refused.
"""

from datetime import datetime
from enum import StrEnum

import sqlalchemy as sa

from src.utils.datetime import utc_now
from src.utils.retry_state import RetryTable, RetryTransitionError

from .models import NotificationDelivery, OutboundEmail, OutboundEmailStatus

type MailRow = OutboundEmail | NotificationDelivery
type MailTable = type[OutboundEmail] | type[NotificationDelivery]


class MailState(StrEnum):
    QUEUED = "queued"
    RETRYING = "retrying"
    SENT = "sent"
    SKIPPED = "skipped"
    GAVE_UP = "gave_up"


_OUTCOMES = frozenset(
    {MailState.SENT, MailState.SKIPPED, MailState.RETRYING, MailState.GAVE_UP}
)

MAIL_TRANSITIONS: RetryTable[MailState] = RetryTable(
    {
        MailState.QUEUED: _OUTCOMES,
        MailState.RETRYING: _OUTCOMES,
        MailState.SENT: frozenset(),
        MailState.SKIPPED: frozenset(),
        MailState.GAVE_UP: frozenset(),
    }
)

WAITING = frozenset({MailState.QUEUED, MailState.RETRYING})

# Both tables store the same four words (``DeliveryStatus`` has the same members).
_PENDING = OutboundEmailStatus.PENDING.value
_FAILED = OutboundEmailStatus.FAILED.value
_SENT = OutboundEmailStatus.SENT.value
_SKIPPED = OutboundEmailStatus.SKIPPED.value


def _state(row: MailRow) -> MailState | None:
    # A new row has no status until it is saved; the column default is ``pending``.
    if row.status is None or row.status == _PENDING:
        return MailState.QUEUED
    if row.status == _FAILED:
        waits = row.next_retry_at is not None
        return MailState.RETRYING if waits else MailState.GAVE_UP
    return {_SENT: MailState.SENT, _SKIPPED: MailState.SKIPPED}.get(row.status)


def state_of(row: MailRow) -> MailState:
    """The state a row is in. A word outside the four raises ``ValueError``."""
    state = _state(row)
    if state is None:
        raise ValueError(f"Unknown email status {row.status!r}")
    return state


def is_waiting(row: MailRow) -> bool:
    """Not sent yet, and may still be."""
    return _state(row) in WAITING


def require_waiting(row: MailRow) -> None:
    """Refuse to send a mail that is final. Call it before the provider is called."""
    if state_of(row) not in WAITING:
        raise RetryTransitionError(f"A {state_of(row).value} email cannot be sent")


# ── The steps ─────────────────────────────────────────────────────────────────


def mark_sent(row: MailRow) -> None:
    MAIL_TRANSITIONS.require(state_of(row), MailState.SENT)
    row.status = _SENT
    row.sent_at = utc_now()
    row.last_error = None
    _close(row)


def mark_skipped(row: MailRow, reason: str) -> None:
    MAIL_TRANSITIONS.require(state_of(row), MailState.SKIPPED)
    row.status = _SKIPPED
    row.last_error = reason
    _close(row)


def mark_failed(row: MailRow, error: str, *, retry_at: datetime | None) -> None:
    """Record a failed send: RETRYING with a time, GAVE_UP with None."""
    target = MailState.GAVE_UP if retry_at is None else MailState.RETRYING
    MAIL_TRANSITIONS.require(state_of(row), target)
    row.status = _FAILED
    row.last_error = error
    if retry_at is None:
        _close(row)
    else:
        row.next_retry_at = retry_at


def _close(row: MailRow) -> None:
    row.next_retry_at = None
    if not isinstance(row, NotificationDelivery):
        row.props = {}
        row.html = None


# ── The same states in SQL ────────────────────────────────────────────────────


def retrying(table: MailTable) -> sa.ColumnElement[bool]:
    return sa.and_(table.status == _FAILED, table.next_retry_at.is_not(None))


def skipped(table: MailTable) -> sa.ColumnElement[bool]:
    return table.status == _SKIPPED


def gave_up(table: MailTable) -> sa.ColumnElement[bool]:
    return sa.and_(table.status == _FAILED, table.next_retry_at.is_(None))


def waiting(table: MailTable) -> sa.ColumnElement[bool]:
    return sa.or_(table.status == _PENDING, retrying(table))


def final(table: MailTable) -> sa.ColumnElement[bool]:
    return sa.or_(table.status.in_([_SENT, _SKIPPED]), gave_up(table))


def due(
    table: MailTable, *, now: datetime, max_attempts: int | sa.ColumnElement[int]
) -> sa.ColumnElement[bool]:
    """What a 30 second drain may claim: queued, or a retry whose time has come."""
    return sa.or_(
        sa.and_(
            table.status == _PENDING,
            sa.or_(table.next_retry_at.is_(None), table.next_retry_at <= now),
        ),
        sa.and_(
            retrying(table),
            table.attempts < max_attempts,
            table.next_retry_at <= now,
        ),
    )


def used_up(
    table: MailTable, *, max_attempts: int | sa.ColumnElement[int]
) -> sa.ColumnElement[bool]:
    """RETRYING with no attempt left: nothing claims it, so it has to be given up.

    Rows written before this table, or by an older server during a deploy."""
    return sa.and_(retrying(table), table.attempts >= max_attempts)
