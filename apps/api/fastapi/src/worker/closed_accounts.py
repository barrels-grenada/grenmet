"""The hourly job of closed accounts (#5140): end the closures of accounts that are
active again, remind the owners of the others, then wipe.

Imports are inside the job: the worker health probe loads this module without them."""

import logging
from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any

from src import operational_metrics
from src.worker.cron_monitor import monitored

if TYPE_CHECKING:
    from uuid import UUID

    from sqlalchemy.ext.asyncio import AsyncSession

logger = logging.getLogger(__name__)

#: A wipe this late means that somebody has to look: the person was promised a date.
OVERDUE = timedelta(days=2)
BATCH = 200


@monitored(schedule="52 * * * *", checkin_margin=10, max_runtime=30)
async def sweep_closed_accounts(ctx: dict[str, Any]) -> int:
    """Remind owners of closed accounts, and wipe the accounts whose final date has
    passed (#5140). Late or twice makes no difference: each account is read again under
    its lock, in its own transaction, and one that fails is tried in the next run."""
    from src.database import async_session_factory
    from src.utils.datetime import utc_now

    now = utc_now()
    failed = False
    wiped = 0
    async with async_session_factory() as session:
        active = await _find_active(session)
    for user_id in active:
        async with async_session_factory() as session:
            try:
                await _end_if_active(session, user_id, now)
            except Exception:
                failed = True
                logger.exception(
                    "Ending the closure of an active account failed",
                    extra={"user_id": str(user_id)},
                )
    async with async_session_factory() as session:
        reminders, due = await _find(session, now)
    for closure_id in reminders:
        async with async_session_factory() as session:
            try:
                await _remind(session, closure_id, now)
            except Exception:
                failed = True
                logger.exception(
                    "Reminder for a closed account failed",
                    extra={"closure_id": str(closure_id)},
                )
    for user_id, wipe_at in due:
        async with async_session_factory() as session:
            try:
                done = await _wipe(session, user_id, now)
            except Exception:
                done = False
                failed = True
                logger.exception(
                    "Wipe of a closed account failed", extra={"user_id": str(user_id)}
                )
        wiped += done
        if not done and now - wipe_at > OVERDUE:
            logger.error(
                "A closed account is past its final date and still not wiped",
                extra={"user_id": str(user_id)},
            )
    await operational_metrics.record_job(
        ctx.get("redis"),
        "sweep_closed_accounts",
        str(ctx.get("job_id", "")),
        not failed,
    )
    logger.info(
        "Closed accounts swept",
        extra={"reminders": len(reminders), "due": len(due), "wiped": wiped},
    )
    return wiped


async def _find_active(session: AsyncSession) -> list[UUID]:
    from sqlalchemy import select

    from src.auth.closure_models import AccountClosure
    from src.auth.models import User

    rows = await session.scalars(
        select(AccountClosure.user_id)
        .join(User, User.id == AccountClosure.user_id)
        .where(AccountClosure.ended_at.is_(None), User.is_active)
        .order_by(AccountClosure.wipe_at)
        .limit(BATCH)
    )
    return list(rows.all())


async def _end_if_active(session: AsyncSession, user_id: UUID, now: datetime) -> None:
    from src.auth import closures
    from src.auth.models import User

    closure = await closures.lock_pending(session, user_id)
    if closure is None:
        return
    user = await session.get_one(User, user_id)
    if await closures.end_if_active(session, user, closure, now):
        await session.commit()  # commit: one account per transaction


async def _find(
    session: AsyncSession, now: datetime
) -> tuple[list[UUID], list[tuple[UUID, datetime]]]:
    from sqlalchemy import select

    from src.auth.closure_models import AccountClosure
    from src.auth.closures import REMINDER_BEFORE

    open_ones = select(AccountClosure).where(AccountClosure.ended_at.is_(None))
    reminders = await session.scalars(
        open_ones.where(
            AccountClosure.reminder_sent_at.is_(None),
            AccountClosure.wipe_at > now,
            AccountClosure.wipe_at <= now + REMINDER_BEFORE,
        )
        .order_by(AccountClosure.wipe_at)
        .limit(BATCH)
    )
    due = await session.scalars(
        open_ones.where(AccountClosure.wipe_at <= now)
        .order_by(AccountClosure.wipe_at)
        .limit(BATCH)
    )
    return (
        [row.id for row in reminders.all()],
        [(row.user_id, row.wipe_at) for row in due.all()],
    )


async def _remind(session: AsyncSession, closure_id: UUID, now: datetime) -> None:
    from sqlalchemy import select

    from src.auth import closures
    from src.auth.closure_models import AccountClosure

    closure = await session.scalar(
        select(AccountClosure)
        .where(
            AccountClosure.id == closure_id,
            AccountClosure.ended_at.is_(None),
            AccountClosure.reminder_sent_at.is_(None),
            AccountClosure.wipe_at > now,
        )
        .with_for_update(skip_locked=True)
    )
    if closure is not None:
        await closures.queue_reminder(session, closure)
        await session.commit()  # commit: one reminder per transaction


async def _wipe(session: AsyncSession, user_id: UUID, now: datetime) -> bool:
    from src.auth import closures, service
    from src.auth.models import User

    closure = await closures.lock_pending(session, user_id)
    if closure is None or closure.wipe_at > now:
        # Restored or wiped since the list was made.
        return False
    user = await session.get_one(User, user_id)
    if service.is_anonymised(user):
        await closures.mark_wiped(session, user_id, now)
        await session.commit()  # commit: one account per transaction
        return True
    if user.is_active:
        # Opened since this run began, and not by a restore: the next run ends its closure.
        return False
    # Hired while the account was closed: refuses, and HR ends the employment first.
    await service.require_no_live_employment(session, user)
    await service.delete_user(
        session=session,
        user=user,
        erase_business_contacts=closure.erase_business_contacts,
    )
    return True
