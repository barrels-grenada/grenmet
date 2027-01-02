"""Generic transactional outbox and runner (ADR-0026).

A domain writes a side effect with ``enqueue`` inside the transaction that causes
it, so the row commits or rolls back with the change. The ARQ job
``drain_outbox`` calls ``drain``, which runs the handler registered for each due
row's topic::

    @outbox.handler("email.send")
    async def send_email(session, message): ...

Delivery is at-least-once, one row per transaction: the handler's own writes and
the row's ``done`` status commit together, so a handler that only writes to the
main database runs exactly once. Handlers that touch anything else must be
idempotent. A failure backs off 1 minute doubling to 1 hour and the row is
``dead`` after ``MAX_ATTEMPTS`` failures, unless the topic registers a rule of its own
(``RetryPolicy``; mail does, ``notifications/retry.py``). A short mail rate limit costs warning
mail no attempt for the first hour. Payloads may hold personal data: a
finished (``done``) row's payload is cleared, ``src.worker.retention`` deletes
done and dead rows after 30 days, and nothing here logs payloads.

Rows whose topic has no registered handler are left alone, so a worker older than
the API never kills a message it cannot yet read.

A dead row goes back to pending only through ``rearm``: an operator's retry. It
resets the attempts (so the drain really retries it) and is capped at ``MAX_REARMS``.
"""

import logging
import time
import uuid
from collections import deque
from collections.abc import Awaitable, Callable, Collection, Iterator, Mapping
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from enum import Enum
from typing import Any

import sentry_sdk
import sqlalchemy as sa
from sqlalchemy import ForeignKey, String, select
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy.orm.attributes import flag_modified

from src import email as email_module
from src import operational_metrics
from src.orm import Base
from src.request_context import (
    bind_request_id,
    reset_request_id,
    storable_request_id,
)
from src.utils.datetime import utc_now
from src.utils.retry_state import RetryTable, backoff_seconds, is_exhausted

logger = logging.getLogger(__name__)

MAX_ATTEMPTS = 5
# Operator re-arms of one dead row. The count is kept on the row, so a refund that
# cannot succeed is not handed to its handler (and the provider) forever.
MAX_REARMS = 3


class TerminalFailure(Exception):
    """A handler failure that no retry can fix. The row is dead-lettered at once
    (the dead-letter signal fires) instead of after ``MAX_ATTEMPTS``."""


BATCH_SIZE = 50
# Leave the last handler a minute before the worker's 300 s timeout.
_RUN_SECONDS = 240
_BURST_SIZE = 10
_BURST_SECONDS = 30
_clock = time.monotonic
# A new run starts every 30 s and each holds one of the worker's job places, so
# only this many may go on past one batch of warnings; the others stay short and
# the jobs that queue the next warning keep a place.
_MAX_LONG_RUNS = 2
_long_runs: set[object] = set()
# The sender shares its cooldown across runs. Repeated refusals, or a provider that
# does not answer, also stop this run from working through the rest of the mail queue:
# the mails not tried stay due and spend no attempt.
_MAIL_STRIKES = 3
# How long after it was queued a warning mail is retried free under a short rate
# limit. Other mail never is: a sign-in or booking code must not arrive hours late.
_WARNING_FREE_RETRY = timedelta(minutes=60)
_RETRY_BASE_SECONDS = 60
_RETRY_MAX_SECONDS = 3600


class OutboxStatus(str, Enum):
    PENDING = "pending"
    DONE = "done"
    DEAD = "dead"


class RearmRefused(Exception):
    """A dead row was not re-armed because it has used its ``MAX_REARMS``."""


# A row is pending until its handler finishes (done) or it gives up (dead). A failed
# attempt that will be retried keeps the row pending, so it is not a status move.
# Dead to pending is the operator's re-arm (``rearm``), the only move out of dead.
STATUS_MOVES: RetryTable[OutboxStatus] = RetryTable(
    {
        OutboxStatus.PENDING: frozenset({OutboxStatus.DONE, OutboxStatus.DEAD}),
        OutboxStatus.DONE: frozenset(),
        OutboxStatus.DEAD: frozenset({OutboxStatus.PENDING}),
    }
)


class Outbox(Base):
    __tablename__ = "outbox"
    __table_args__ = (
        sa.UniqueConstraint("topic", "dedupe_key", name="outbox_topic_dedupe_key_key"),
        sa.CheckConstraint("status IN ('pending', 'done', 'dead')", name="status"),
        sa.Index("outbox_due_idx", "status", "next_attempt_at"),
        # Pending rows by the order they are about (``pending_for_order``), e.g.
        # the Events check for a refund already waiting on an order.
        sa.Index(
            "outbox_pending_order_idx",
            "topic",
            sa.text("(payload ->> 'order_id')"),
            postgresql_where=sa.text("status = 'pending'"),
        ),
        {"schema": "platform"},
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    organisation_id: Mapped[str | None] = mapped_column(
        String(100), ForeignKey("org.organisation.id", ondelete="SET NULL")
    )
    topic: Mapped[str] = mapped_column(String(80))
    payload: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict)
    dedupe_key: Mapped[str] = mapped_column(String(200))
    attempts: Mapped[int] = mapped_column(default=0)
    rearms: Mapped[int] = mapped_column(default=0, server_default="0")
    next_attempt_at: Mapped[datetime] = mapped_column(default=utc_now)
    status: Mapped[str] = mapped_column(String(10), default=OutboxStatus.PENDING.value)
    last_error: Mapped[str | None] = mapped_column(String(300))
    # The request or job that queued the row, so its handler logs the same ID.
    # Only a random ID is kept (storable_request_id).
    request_id: Mapped[str | None] = mapped_column(
        String(64), default=storable_request_id
    )
    created_at: Mapped[datetime] = mapped_column(default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(default=utc_now, onupdate=utc_now)


_HELD_DUE_AT = "held_due_at"
_HELD_REASON = "held_reason"
_HELD_UNTIL = datetime.fromisoformat("9999-12-31")


def hold_for_old_workers(row: Outbox, reason: str) -> None:
    """Hide a pending row from old workers. This worker can still settle it."""
    if _HELD_DUE_AT not in row.payload:
        row.payload = {**row.payload, _HELD_DUE_AT: row.next_attempt_at.isoformat()}
        row.next_attempt_at = _HELD_UNTIL
    row.payload = {**row.payload, _HELD_REASON: reason}


def release_for_old_workers(row: Outbox) -> None:
    """Restore the schedule of a held row if it still waits."""
    if _HELD_DUE_AT in row.payload:
        payload = dict(row.payload)
        row.next_attempt_at = datetime.fromisoformat(payload.pop(_HELD_DUE_AT))
        payload.pop(_HELD_REASON, None)
        row.payload = payload


@dataclass(frozen=True)
class OutboxMessage:
    """What a handler receives. Treat ``payload`` as personal data."""

    id: uuid.UUID
    organisation_id: str | None
    topic: str
    payload: dict[str, Any]
    dedupe_key: str
    attempts: int

    @classmethod
    def from_row(cls, row: Outbox) -> OutboxMessage:
        return cls(
            row.id,
            row.organisation_id,
            row.topic,
            dict(row.payload),
            row.dedupe_key,
            row.attempts,
        )

    @property
    def held_reason(self) -> str | None:
        reason = self.payload.get(_HELD_REASON)
        return reason if isinstance(reason, str) else None


@dataclass(frozen=True)
class RetryPolicy:
    """How long a failing message is tried. ``until``: no try is planned at or after it.
    ``remember`` is saved before the handler, so it also survives a crash."""

    max_attempts: int = MAX_ATTEMPTS
    max_pause_seconds: int = _RETRY_MAX_SECONDS
    until: datetime | None = None
    remember: Mapping[str, Any] = field(default_factory=dict)

    def next_try(self, attempts: int, moment: datetime) -> datetime | None:
        """When to try again after the ``attempts``-th failure; None to give up.

        A pause that would pass ``until`` becomes half of what is left, so the last
        part of that time is used too, while the half is at least the first pause."""
        if is_exhausted(attempts, self.max_attempts):
            return None
        pause = timedelta(seconds=retry_delay_seconds(attempts, self.max_pause_seconds))
        if self.until is not None and moment + pause >= self.until:
            pause = (self.until - moment) / 2
            if pause < timedelta(seconds=_RETRY_BASE_SECONDS):
                return None
        return moment + pause


Handler = Callable[[AsyncSession, OutboxMessage], Awaitable[None]]
DeadHandler = Callable[[AsyncSession, OutboxMessage, Exception], Awaitable[None]]

#: The policy of one message, from the message and its rank (WARNING, ACCOUNT, ORDINARY).
RetryRule = Callable[[OutboxMessage, int], RetryPolicy]

_HANDLERS: dict[str, Handler] = {}
_RETRY_RULES: dict[str, RetryRule] = {}
_DEAD_HANDLERS: dict[str, DeadHandler] = {}
_PRIORITIES: dict[str, sa.ColumnElement[int]] = {}

WARNING = 0
ACCOUNT = 1
ORDINARY = 2


def handler(
    topic: str,
    *,
    on_dead: DeadHandler | None = None,
    priority: sa.ColumnElement[int] | None = None,
    retry: RetryRule | None = None,
) -> Callable[[Handler], Handler]:
    """Register the function that performs ``topic``'s side effect.

    ``priority`` is a SQL expression returning WARNING, ACCOUNT or ORDINARY
    for a due row of this topic. Unranked topics are ordinary.

    ``retry`` replaces the default ``RetryPolicy``. It must not raise.

    ``on_dead`` runs in the transaction that marks a row ``dead`` (a read model
    can record the give-up there); if it raises, its writes are discarded and the
    row is still marked dead."""

    def register(function: Handler) -> Handler:
        if topic in _HANDLERS and _HANDLERS[topic] is not function:
            raise ValueError(f"Outbox topic already has a handler: {topic}")
        _HANDLERS[topic] = function
        if on_dead is not None:
            _DEAD_HANDLERS[topic] = on_dead
        if priority is not None:
            _PRIORITIES[topic] = priority
        if retry is not None:
            _RETRY_RULES[topic] = retry
        return function

    return register


def registered_topics() -> list[str]:
    return sorted(_HANDLERS)


def retry_delay_seconds(
    attempts: int, max_pause_seconds: int = _RETRY_MAX_SECONDS
) -> int:
    """Delay after the ``attempts``-th failure: 60 s, 120 s, ... capped at 1 h."""
    return backoff_seconds(
        attempts, base_seconds=_RETRY_BASE_SECONDS, max_seconds=max_pause_seconds
    )


async def enqueue(
    session: AsyncSession,
    *,
    topic: str,
    payload: dict[str, Any],
    dedupe_key: str,
    organisation_id: str | None = None,
    run_at: datetime | None = None,
    settled: bool = False,
) -> bool:
    """Add a row to the caller's transaction (no commit).

    A repeated ``(topic, dedupe_key)`` is ignored; returns True when a row was
    added. A ``settled`` row is final from the start: it only keeps the key."""
    now = utc_now()
    result = await session.execute(
        pg_insert(Outbox)
        .values(
            id=uuid.uuid4(),
            organisation_id=organisation_id,
            topic=topic,
            payload=payload,
            dedupe_key=dedupe_key[:200],
            attempts=0,
            rearms=0,
            next_attempt_at=run_at or now,
            status=(OutboxStatus.DONE if settled else OutboxStatus.PENDING).value,
            created_at=now,
            updated_at=now,
        )
        .on_conflict_do_nothing(index_elements=["topic", "dedupe_key"])
    )
    return bool(getattr(result, "rowcount", 0))


def rearm(row: Outbox, now: datetime) -> None:
    """Send a dead row back to pending so the drain retries it (the dead-to-pending
    move of ``STATUS_MOVES``). Resets the attempts and the backoff, and counts the
    re-arm. A row that has used ``MAX_REARMS`` stays dead and raises ``RearmRefused``.
    The caller commits."""
    STATUS_MOVES.require(row.status, OutboxStatus.PENDING)
    if row.rearms >= MAX_REARMS:
        raise RearmRefused(f"dead row already re-armed {MAX_REARMS} times")
    row.status = OutboxStatus.PENDING.value
    row.rearms += 1
    row.attempts = 0
    row.next_attempt_at = now
    row.last_error = None
    row.updated_at = now


async def free_key(session: AsyncSession, message: OutboxMessage) -> None:
    """Let the ``dedupe_key`` of the message being handled be used again. For a handler
    that dropped it because what it says is over. Commits with the handler's work."""
    await session.execute(
        sa.update(Outbox)
        .where(Outbox.id == message.id)
        .values(dedupe_key=f"dropped:{message.id}")
    )


def erase_payload(row: Outbox, now: datetime) -> None:
    """Empty a row's payload and dedupe key because they hold personal data that is no
    longer wanted (issue #1629). The dedupe key becomes ``erased:<row id>``: still
    unique (the row id is), and it no longer carries the address. A pending row also
    moves to done, so its handler never runs on the erased payload. The move is the
    pending-to-done entry of ``STATUS_MOVES``. A final row keeps its time: the monitor
    reads from it when a mail was lost."""
    if row.status == OutboxStatus.PENDING.value:
        STATUS_MOVES.require(row.status, OutboxStatus.DONE)
        row.status = OutboxStatus.DONE.value
        row.updated_at = now
    else:
        flag_modified(row, "updated_at")  # written as it is, not by ``onupdate``
    row.payload = {}
    row.dedupe_key = f"erased:{row.id}"


def pending_for_order(topic: str, order_id: str) -> sa.ColumnElement[bool]:
    """Pending rows of ``topic`` whose payload names ``order_id``.

    The status and the payload key are written as SQL constants, not bound
    parameters, so the planner matches ``outbox_pending_order_idx`` (its
    expression and partial predicate) even under a generic prepared plan."""
    return sa.and_(
        Outbox.topic == topic,
        Outbox.status == sa.literal_column(f"'{OutboxStatus.PENDING.value}'"),
        Outbox.payload.op("->>")(sa.literal_column("'order_id'")) == order_id,
    )


type _Candidate = tuple[uuid.UUID, str]


def is_stale(cutoff: datetime) -> sa.ColumnElement[bool]:
    """A pending row is overdue: due before ``cutoff``, or refused free of charge
    since before it (put off again and again, such a row is never long past due)."""
    return sa.or_(
        Outbox.next_attempt_at <= cutoff,
        sa.and_(
            Outbox.last_error.is_not(None),
            Outbox.attempts == 0,
            Outbox.created_at <= cutoff,
        ),
    )


def _claim_order(queues: list[deque[_Candidate]]) -> Iterator[tuple[int, _Candidate]]:
    """Give each lower priority a turn between bursts of higher-priority work."""
    for rank in (WARNING, ACCOUNT):
        queue = queues[rank]
        while queue:
            until = _clock() + _BURST_SECONDS
            for _ in range(_BURST_SIZE):
                yield rank, queue.popleft()
                if not queue or _clock() >= until:
                    break
            if queue:
                for lower in range(rank + 1, len(queues)):
                    if queues[lower]:
                        yield lower, queues[lower].popleft()
    for key in queues[ORDINARY]:
        yield ORDINARY, key


async def drain(
    session: AsyncSession,
    *,
    limit: int | None = None,
    now: datetime | None = None,
    only_topics: Collection[str] | None = None,
) -> int:
    """Run handlers for due rows, one transaction per row. Returns rows finished.

    Warnings can continue past the normal batch until the deadline, in at most
    ``_MAX_LONG_RUNS`` runs of this process at once. An explicit ``limit`` still
    caps all attempts. ``now`` decides which rows are due
    and when a failed row is next tried; ``only_topics`` keeps a test from running
    other tests' rows."""
    deadline = _clock() + _RUN_SECONDS
    moment = now or utc_now()
    topics = [
        topic
        for topic in registered_topics()
        if only_topics is None or topic in only_topics
    ]
    if not topics:
        return 0
    due = (
        Outbox.status == OutboxStatus.PENDING.value,
        sa.or_(
            Outbox.next_attempt_at <= moment,
            (Outbox.next_attempt_at == _HELD_UNTIL)
            & (sa.cast(Outbox.payload[_HELD_DUE_AT].astext, sa.DateTime) <= moment),
        ),
        Outbox.topic.in_(topics),
    )
    ranks = {topic: _PRIORITIES[topic] for topic in topics if topic in _PRIORITIES}
    priority = (
        sa.case(ranks, value=Outbox.topic, else_=ORDINARY)
        if ranks
        else sa.literal(ORDINARY)
    )
    # Rank the pending, due range of outbox_due_idx once per run. Recheck
    # eligibility under the row lock in case another worker beat us to it.
    candidates = await session.execute(
        select(Outbox.id, Outbox.topic, priority)
        .where(*due)
        .order_by(Outbox.next_attempt_at, Outbox.created_at)
    )
    queues: list[deque[_Candidate]] = [deque(), deque(), deque()]
    # Keep due order within each group, but create notices before sending mail.
    warning_mail: deque[_Candidate] = deque()
    for row_id, topic, rank in candidates:
        queue = (
            warning_mail
            if rank == WARNING and topic.startswith("email.")
            else queues[rank]
        )
        queue.append((row_id, topic))
    queues[WARNING].extend(warning_mail)
    mail_strikes = 0
    finished = attempts = regular = 0
    run = object()
    run_info = dict(session.info)
    try:
        for rank, (row_id, topic) in _claim_order(queues):
            if _clock() >= deadline or (limit is not None and attempts >= limit):
                break
            if (
                limit is None
                and rank == WARNING
                and attempts - regular >= BATCH_SIZE
                and run not in _long_runs
            ):
                if len(_long_runs) >= _MAX_LONG_RUNS:
                    break
                _long_runs.add(run)
            if limit is None and rank != WARNING and regular >= BATCH_SIZE:
                if not queues[WARNING]:
                    break
                continue
            if mail_strikes >= _MAIL_STRIKES and topic.startswith("email."):
                continue
            _forget_message(session, run_info)
            claim = (
                select(Outbox)
                .where(Outbox.id == row_id, *due)
                .with_for_update(skip_locked=True)
                .execution_options(populate_existing=True)
            )
            row = await session.scalar(claim)
            if row is None:
                continue
            attempts += 1
            regular += int(rank != WARNING)
            message = OutboxMessage.from_row(row)
            policy = _retry_policy(message, rank)
            accepted = email_module.send_counts["accepted"]
            with _logged_as(row.request_id):
                try:
                    if policy.remember:
                        row.payload = {**row.payload, **policy.remember}
                        # Keep the cutoff if the provider accepts and this run crashes.
                        # Reclaim the row before running the handler.
                        await session.commit()
                        row = await session.scalar(claim)
                        if row is None:
                            continue
                        message = OutboxMessage.from_row(row)
                        policy = _retry_policy(message, rank)
                    await _HANDLERS[message.topic](session, message)
                    STATUS_MOVES.require(row.status, OutboxStatus.DONE)
                    row.status = OutboxStatus.DONE.value
                    row.attempts += 1
                    row.last_error = None
                    row.payload = {}
                    row.updated_at = now or utc_now()
                    # Inside the try: a write that the database refuses only now is a
                    # failure of this message, not of the run and the messages behind it.
                    await session.commit()
                except Exception as exc:
                    # Handlers are arbitrary: any failure rolls back and retries. Read
                    # ``message`` here: a refused write leaves ``row`` unreadable.
                    logger.error(
                        "Outbox handler failed",
                        **_failure_log(
                            exc, topic=message.topic, attempts=message.attempts
                        ),
                    )
                    await session.rollback()
                    _forget_message(session, run_info)
                    await _record_failure(
                        session,
                        message,
                        exc,
                        now or utc_now(),
                        warning=rank == WARNING,
                        policy=policy,
                    )
                    if email_module.is_provider_failure(exc):
                        mail_strikes += 1
                else:
                    finished += 1
                    logger.info(
                        "Outbox message done topic=%s",
                        message.topic,
                        extra={"outbox_id": str(message.id)},
                    )
                    if email_module.send_counts["accepted"] > accepted:
                        mail_strikes = 0
    finally:
        _long_runs.discard(run)
        _forget_message(session, run_info)
    return finished


@contextmanager
def _logged_as(request_id: str | None) -> Iterator[None]:
    """A message's lines and Sentry events carry the ID that queued it.

    A row queued outside a request or job keeps the drain run's own ID."""
    if not request_id:
        yield
        return
    token = bind_request_id(request_id)
    try:
        with sentry_sdk.new_scope() as scope:
            scope.set_tag("request_id", request_id)
            yield
    finally:
        reset_request_id(token)


def _retry_policy(message: OutboxMessage, rank: int) -> RetryPolicy:
    rule = _RETRY_RULES.get(message.topic)
    return RetryPolicy() if rule is None else rule(message, rank)


def _forget_message(session: AsyncSession, run_info: dict[Any, Any]) -> None:
    """Put ``session.info`` back as the run found it. The whole run shares one session;
    what a handler notes there (the actor of the audit trail) is of its message only."""
    session.info.clear()
    session.info.update(run_info)


def _failure_log(error: Exception, **fields: Any) -> dict[str, Any]:
    """Log by class where provider or database errors can quote a message."""
    extra = {**fields, "error_type": type(error).__name__}
    if fields.get("topic", "").startswith(
        ("email.", "event:notifications:aviationmet.")
    ) or email_module.is_mail_provider_error(error):
        return {"extra": extra}
    return {"extra": extra, "exc_info": error}


async def _run_dead_handler(
    session: AsyncSession, message: OutboxMessage, error: Exception
) -> None:
    hook = _DEAD_HANDLERS.get(message.topic)
    if hook is None:
        return
    try:
        async with session.begin_nested():
            await hook(session, message, error)
    except Exception as exc:
        logger.error(
            "Outbox dead handler failed",
            **_failure_log(exc, outbox_id=str(message.id), topic=message.topic),
        )


async def _record_failure(
    session: AsyncSession,
    message: OutboxMessage,
    error: Exception,
    moment: datetime,
    *,
    warning: bool = False,
    policy: RetryPolicy | None = None,
) -> None:
    policy = policy or RetryPolicy()
    row = await session.scalar(
        select(Outbox)
        .where(Outbox.id == message.id, Outbox.status == OutboxStatus.PENDING.value)
        .with_for_update(skip_locked=True)
    )
    if row is None:
        await session.rollback()
        return
    # Age only ends the free retries: an older row still gets the normal attempts.
    if (
        warning
        and email_module.is_short_rate_limit(error)
        and moment < row.created_at + _WARNING_FREE_RETRY
    ):
        next_try: datetime | None = moment + timedelta(seconds=_RETRY_BASE_SECONDS)
    else:
        row.attempts += 1
        next_try = policy.next_try(row.attempts, moment)
        if isinstance(error, TerminalFailure):
            next_try = None
    # The exception type only: messages can quote the payload's personal data.
    row.last_error = type(error).__name__
    row.updated_at = moment
    if next_try is None:
        STATUS_MOVES.require(row.status, OutboxStatus.DEAD)
        row.status = OutboxStatus.DEAD.value
        await _run_dead_handler(session, message, error)
    else:
        if _HELD_DUE_AT in row.payload:
            row.payload = {**row.payload, _HELD_DUE_AT: next_try.isoformat()}
            row.next_attempt_at = _HELD_UNTIL
        else:
            row.next_attempt_at = next_try
        logger.warning(
            "Outbox handler failed; will retry",
            extra={
                "outbox_id": str(row.id),
                "topic": row.topic,
                "attempts": row.attempts,
            },
        )
    attempts = row.attempts
    await session.commit()
    if next_try is None:
        # After the commit, so the signal only fires for a row that is really dead.
        await operational_metrics.outbox_dead_lettered(
            "platform", message.topic, outbox_id=message.id, attempts=attempts
        )
