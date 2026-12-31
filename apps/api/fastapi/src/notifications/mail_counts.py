"""Outcomes of mail queued under one or more key prefixes."""

from dataclasses import dataclass
from datetime import datetime

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import ARRAY, aggregate_order_by
from sqlalchemy.ext.asyncio import AsyncSession

from src.outbox import Outbox, OutboxStatus

from . import service, transitions
from .models import OutboundEmail, OutboundEmailStatus


@dataclass(frozen=True)
class MailCounts:
    waiting: int
    accepted: int
    failed: int
    skipped: int
    last_sent_at: datetime | None
    last_failure_at: datetime | None
    last_error_class: str | None

    @property
    def total(self) -> int:
        return self.waiting + self.accepted + self.failed + self.skipped


def _under(prefix: str, *, include_nested: bool) -> sa.ColumnElement[bool]:
    key = OutboundEmail.dedupe_key
    clause = sa.func.starts_with(key, prefix)
    if include_nested:
        return clause
    # Only the subscriber key follows the prefix. A longer identifier
    # can start with this whole prefix and contain another colon.
    return clause & (sa.func.strpos(sa.func.substr(key, len(prefix) + 1), ":") == 0)


async def count_mail(
    session: AsyncSession, prefix: str, *more: str, include_nested: bool = False
) -> MailCounts:
    """Count one batch, or all batches under the prefixes with include_nested.

    Only the outbox records the final failure time. When it has gone, use
    queue order to choose the error but leave the failure time unknown.
    """
    status = OutboundEmail.status
    sent = status == OutboundEmailStatus.SENT.value
    final = transitions.gave_up(OutboundEmail)
    waiting = transitions.waiting(OutboundEmail)
    errors = sa.type_coerce(
        sa.func.array_agg(
            aggregate_order_by(
                OutboundEmail.last_error,
                Outbox.updated_at.desc().nulls_last(),
                OutboundEmail.created_at.desc(),
                OutboundEmail.id.desc(),
            )
        ).filter(final),
        ARRAY(sa.String),
    )
    query = (
        sa.select(
            sa.func.count().filter(waiting),
            sa.func.count().filter(sent),
            sa.func.count().filter(final),
            sa.func.count().filter(status == OutboundEmailStatus.SKIPPED.value),
            sa.func.max(OutboundEmail.sent_at).filter(sent),
            sa.func.max(Outbox.updated_at).filter(final),
            errors[1],
        )
        .select_from(OutboundEmail)
        .outerjoin(
            Outbox,
            sa.and_(
                final,
                Outbox.topic == service.EMAIL_DELIVER,
                Outbox.dedupe_key == sa.cast(OutboundEmail.id, sa.String),
                Outbox.status.in_((OutboxStatus.DONE.value, OutboxStatus.DEAD.value)),
            ),
        )
        .where(
            OutboundEmail.dedupe_key.is_not(None),
            sa.or_(
                *(_under(p, include_nested=include_nested) for p in (prefix, *more))
            ),
        )
    )
    pending, accepted, failures, skipped, sent_at, failed_at, error = (
        await session.execute(query)
    ).one()
    marker = "Delivery failed: "
    return MailCounts(
        pending,
        accepted,
        failures,
        skipped,
        sent_at,
        failed_at,
        error[len(marker) :] if error and error.startswith(marker) else None,
    )


async def any_failing(session: AsyncSession, *prefixes: str, tries: int) -> bool:
    """Whether a mail under the prefixes still waits after a failed try, and after at
    least ``tries`` counted ones (a short rate limit is not counted)."""
    found = await session.scalar(
        sa.select(OutboundEmail.id)
        .join(
            Outbox,
            sa.and_(
                Outbox.topic == service.EMAIL_DELIVER,
                Outbox.dedupe_key == sa.cast(OutboundEmail.id, sa.String),
            ),
        )
        .where(
            OutboundEmail.dedupe_key.is_not(None),
            sa.or_(*(_under(p, include_nested=False) for p in prefixes)),
            transitions.waiting(OutboundEmail),
            Outbox.status == OutboxStatus.PENDING.value,
            Outbox.last_error.is_not(None),
            Outbox.attempts >= tries,
        )
        .limit(1)
    )
    return found is not None


async def count_skipped(session: AsyncSession, reason: str, *prefixes: str) -> int:
    """How many mails under the prefixes were skipped for one reason."""
    query = sa.select(sa.func.count(OutboundEmail.id)).where(
        OutboundEmail.dedupe_key.is_not(None),
        sa.or_(*(_under(p, include_nested=False) for p in prefixes)),
        OutboundEmail.status == OutboundEmailStatus.SKIPPED.value,
        OutboundEmail.last_error == reason,
    )
    return await session.scalar(query) or 0
