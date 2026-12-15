"""Worker jobs of the events domain (listed in ``register.py``; #2873).

They moved here from ``src/worker/main.py`` unchanged; the worker reads them
from the manifest. Task dependencies are imported inside each job: the worker
health probe loads ``WorkerSettings`` (and so this module) without them.
"""

import logging
from typing import Any

from src import operational_metrics
from src.worker.cron_monitor import monitored

logger = logging.getLogger(__name__)


@monitored(schedule="12 * * * *", checkin_margin=10, max_runtime=10)
async def enqueue_event_reminders(ctx: dict[str, Any]) -> int:
    """Queue 24-hour reminders for Events ticket holders (idempotent)."""
    from src.database import async_session_factory
    from src.events import reminders

    async with async_session_factory() as session:
        try:
            result = await reminders.enqueue_due_reminders(session)
            await session.commit()
        except Exception:
            await operational_metrics.record_job(
                ctx.get("redis"),
                "enqueue_event_reminders",
                str(ctx.get("job_id", "")),
                False,
            )
            raise
    await operational_metrics.record_job(
        ctx.get("redis"), "enqueue_event_reminders", str(ctx.get("job_id", "")), True
    )
    return result


@monitored(
    schedule="3,8,13,18,23,28,33,38,43,48,53,58 * * * *",
    checkin_margin=5,
    max_runtime=5,
)
async def expire_unpaid_event_orders(ctx: dict[str, Any]) -> int:
    """Cancel paid-tier orders left unpaid past the hold; releases stock (idempotent)."""
    from src.database import async_session_factory
    from src.events import order_fulfilment

    async with async_session_factory() as session:
        try:
            result = await order_fulfilment.expire_unpaid(session)
        except Exception:
            await operational_metrics.record_job(
                ctx.get("redis"),
                "expire_unpaid_event_orders",
                str(ctx.get("job_id", "")),
                False,
            )
            raise
    await operational_metrics.record_job(
        ctx.get("redis"), "expire_unpaid_event_orders", str(ctx.get("job_id", "")), True
    )
    return result


@monitored(schedule="*/10 * * * *", checkin_margin=5, max_runtime=5)
async def backfill_event_buyer_contacts(ctx: dict[str, Any]) -> int:
    """Link event orders to buyer contacts in bounded pages (#1986 slices 1 to 3).
    Cash walk-ins and verified online buyers. Idempotent: a page that dies before its
    commit is redone, and an empty backlog costs two queries. Logs counts only."""
    from src.database import async_session_factory
    from src.events import buyer_contacts

    page = await buyer_contacts.backfill_all(
        async_session_factory, page_size=200, max_pages=10
    )
    logger.info(
        "backfill_event_buyer_contacts linked=%s examined=%s refused=%s job_id=%s",
        page.linked,
        page.examined,
        page.refused,
        ctx.get("job_id", ""),
    )
    return page.linked


@monitored(schedule="40 3 * * *", checkin_margin=30, max_runtime=30)
async def purge_scan_grants(ctx: dict[str, Any]) -> int:
    """Delete used and expired Scan grant links (#4002). Idempotent and batched."""
    from src.database import async_session_factory
    from src.events.service import scan_jobs

    async with async_session_factory() as session:
        try:
            deleted = await scan_jobs.purge_grants(session)
        except Exception:
            await operational_metrics.record_job(
                ctx.get("redis"), "purge_scan_grants", str(ctx.get("job_id", "")), False
            )
            raise
    await operational_metrics.record_job(
        ctx.get("redis"), "purge_scan_grants", str(ctx.get("job_id", "")), True
    )
    return deleted
