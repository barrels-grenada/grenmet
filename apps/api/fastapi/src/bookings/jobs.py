"""Worker jobs of the bookings domain (listed in ``register.py``; #2873).

They moved here from ``src/worker/main.py`` unchanged; the worker reads them
from the manifest. Task dependencies are imported inside each job: the worker
health probe loads ``WorkerSettings`` (and so this module) without them.
"""

import logging
from typing import Any

from src import operational_metrics
from src.worker.cron_monitor import monitored

logger = logging.getLogger(__name__)


@monitored(schedule="7 * * * *", checkin_margin=10, max_runtime=10)
async def enqueue_booking_reminders(ctx: dict[str, Any]) -> int:
    """Queue one reminder per booking starting within 24 hours, and the reminders
    to book again that customers asked for (both idempotent)."""
    from src.bookings import reminders
    from src.database import async_session_factory

    async with async_session_factory() as session:
        try:
            result = await reminders.enqueue_due_reminders(session)
            result += await reminders.enqueue_due_rebook_reminders(session)
            await session.commit()
        except Exception:
            await operational_metrics.record_job(
                ctx.get("redis"),
                "enqueue_booking_reminders",
                str(ctx.get("job_id", "")),
                False,
            )
            raise
    await operational_metrics.record_job(
        ctx.get("redis"), "enqueue_booking_reminders", str(ctx.get("job_id", "")), True
    )
    return result


@monitored(schedule="3,18,33,48 * * * *", checkin_margin=5, max_runtime=14)
async def refresh_external_calendars(ctx: dict[str, Any]) -> int:
    """Read every enabled provider's external ICS calendar and store its busy time
    (#1977). The fetch is outbound-guarded and runs outside any database transaction."""
    from src.bookings import external_calendar
    from src.database import async_session_factory

    try:
        result = await external_calendar.refresh_due_feeds(async_session_factory)
    except Exception:
        await operational_metrics.record_job(
            ctx.get("redis"),
            "refresh_external_calendars",
            str(ctx.get("job_id", "")),
            False,
        )
        raise
    await operational_metrics.record_job(
        ctx.get("redis"), "refresh_external_calendars", str(ctx.get("job_id", "")), True
    )
    return result


@monitored(
    schedule="2,7,12,17,22,27,32,37,42,47,52,57 * * * *",
    checkin_margin=5,
    max_runtime=5,
)
async def expire_unpaid_bookings(ctx: dict[str, Any]) -> int:
    """Cancel deposit bookings left unpaid past the hold; frees the slot (idempotent)."""
    from src.bookings import deposits
    from src.database import async_session_factory

    async with async_session_factory() as session:
        try:
            result = await deposits.expire_unpaid(session)
            await session.commit()
        except Exception:
            await operational_metrics.record_job(
                ctx.get("redis"),
                "expire_unpaid_bookings",
                str(ctx.get("job_id", "")),
                False,
            )
            raise
    await operational_metrics.record_job(
        ctx.get("redis"), "expire_unpaid_bookings", str(ctx.get("job_id", "")), True
    )
    return result


@monitored(
    schedule="4,9,14,19,24,29,34,39,44,49,54,59 * * * *",
    checkin_margin=5,
    max_runtime=5,
)
async def expire_pending_bookings(ctx: dict[str, Any]) -> int:
    """Expire booking requests the business did not confirm in time (idempotent)."""
    from src.bookings import lifecycle
    from src.database import async_session_factory

    async with async_session_factory() as session:
        try:
            result = await lifecycle.expire_stale_requests(session)
            await session.commit()
        except Exception:
            await operational_metrics.record_job(
                ctx.get("redis"),
                "expire_pending_bookings",
                str(ctx.get("job_id", "")),
                False,
            )
            raise
    await operational_metrics.record_job(
        ctx.get("redis"), "expire_pending_bookings", str(ctx.get("job_id", "")), True
    )
    return result


@monitored(schedule="37 * * * *", checkin_margin=10, max_runtime=10)
async def sweep_booking_waitlist(ctx: dict[str, Any]) -> int:
    """Hourly: expire waitlist entries whose date ended, purge closed ones after 30
    days (#2054). Mails for freed slots are sent from the outbox, not here."""
    from src.bookings import waitlist
    from src.database import async_session_factory

    async with async_session_factory() as session:
        try:
            expired, purged = await waitlist.sweep(session)
            await session.commit()
        except Exception:
            await operational_metrics.record_job(
                ctx.get("redis"),
                "sweep_booking_waitlist",
                str(ctx.get("job_id", "")),
                False,
            )
            raise
    await operational_metrics.record_job(
        ctx.get("redis"), "sweep_booking_waitlist", str(ctx.get("job_id", "")), True
    )
    return expired + purged


@monitored(schedule="27 * * * *", checkin_margin=10, max_runtime=10)
async def complete_finished_bookings(ctx: dict[str, Any]) -> int:
    """Close bookings that ended more than 48 hours ago (idempotent; no rewards)."""
    from src.bookings import lifecycle
    from src.database import async_session_factory

    async with async_session_factory() as session:
        try:
            result = await lifecycle.complete_finished_bookings(session)
            await session.commit()
        except Exception:
            await operational_metrics.record_job(
                ctx.get("redis"),
                "complete_finished_bookings",
                str(ctx.get("job_id", "")),
                False,
            )
            raise
    await operational_metrics.record_job(
        ctx.get("redis"), "complete_finished_bookings", str(ctx.get("job_id", "")), True
    )
    return result


@monitored(schedule="40 * * * *", checkin_margin=10, max_runtime=10)
async def backfill_booking_references(ctx: dict[str, Any]) -> int:
    """Give a reference to any booking without one (#2118). Rolling-deploy inserts
    from the previous release have none. Idempotent: one business per transaction, and
    an empty backlog costs one query."""
    from src.bookings import references
    from src.database import async_session_factory

    numbered = await references.backfill_pending(async_session_factory)
    logger.info(
        "backfill_booking_references numbered=%s job_id=%s",
        numbered,
        ctx.get("job_id", ""),
    )
    return numbered


@monitored(schedule="17 5 * * *", checkin_margin=30, max_runtime=15)
async def evaluate_paused_businesses(ctx: dict[str, Any]) -> int:
    """Pause or resume Bookings businesses by their trial and subscription (ADR-0066
    item 6; idempotent). Does nothing while the switch is off, except resume."""
    from src.bookings import paused
    from src.database import async_session_factory

    async with async_session_factory() as session:
        try:
            result = await paused.evaluate_all(session)
            await session.commit()
        except Exception:
            await operational_metrics.record_job(
                ctx.get("redis"),
                "evaluate_paused_businesses",
                str(ctx.get("job_id", "")),
                False,
            )
            raise
    await operational_metrics.record_job(
        ctx.get("redis"), "evaluate_paused_businesses", str(ctx.get("job_id", "")), True
    )
    return result


@monitored(schedule="35 3 * * *", checkin_margin=30, max_runtime=30)
async def clear_old_booking_manage_tokens(ctx: dict[str, Any]) -> int:
    """Old manage links stop working: both hashes of bookings that ended over 90
    days ago are cleared (``retention.py``). Idempotent and batched; logs counts
    only."""
    from src.bookings import retention
    from src.database import async_session_factory

    async with async_session_factory() as session:
        try:
            cleared = await retention.clear_old_manage_tokens(session=session)
        except Exception:
            await operational_metrics.record_job(
                ctx.get("redis"),
                "clear_old_booking_manage_tokens",
                str(ctx.get("job_id", "")),
                False,
            )
            raise
    await operational_metrics.record_job(
        ctx.get("redis"),
        "clear_old_booking_manage_tokens",
        str(ctx.get("job_id", "")),
        True,
    )
    return cleared


@monitored(schedule="*/10 * * * *", checkin_margin=10, max_runtime=10)
async def sync_bookings_seats(ctx: dict[str, Any]) -> int:
    """Set each paying Bookings subscription's extra-login quantity to its active staff
    logins minus one (#2898; idempotent, see ``seat_sync``). A run in which any
    subscription failed raises, so the failure shows in Sentry Crons and the worker log;
    the next run retries it."""
    from src.billing import seat_sync
    from src.billing.config import billing_settings
    from src.billing.gateway import stripe_gateway
    from src.database import async_session_factory

    job_id = str(ctx.get("job_id", ""))
    if not billing_settings.SEAT_SYNC_ENABLED:
        logger.info(
            "sync_bookings_seats switched off (BILLING_SEAT_SYNC_ENABLED); nothing done"
            " job_id=%s",
            job_id,
        )
        return 0
    if not billing_settings.STRIPE_SECRET_KEY:
        logger.warning(
            "sync_bookings_seats not configured: no Stripe key in the worker;"
            " nothing done job_id=%s",
            job_id,
        )
        return 0
    async with async_session_factory() as session:
        result = await seat_sync.reconcile_bookings_seats(session, stripe_gateway)
    if result.failed:
        raise RuntimeError(f"{result.failed} seat syncs failed")
    if result.unconfigured:
        logger.warning(
            "sync_bookings_seats: %s subscriptions skipped, Stripe prices not"
            " configured in the worker job_id=%s",
            result.unconfigured,
            job_id,
        )
    logger.info(
        "sync_bookings_seats checked=%s changed=%s backed_off=%s job_id=%s",
        result.checked,
        result.changed,
        result.backed_off,
        job_id,
    )
    return result.changed
