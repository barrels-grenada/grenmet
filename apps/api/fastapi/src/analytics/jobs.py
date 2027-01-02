"""Worker jobs of the analytics domain (listed in ``register.py``).

Task dependencies are imported inside each job: the worker health probe loads
``WorkerSettings`` (and so this module) without them.
"""

from typing import Any

from src.worker.cron_monitor import monitored


class PartialRollupError(RuntimeError):
    """Fail the job check-in after the individual errors have been reported."""

    report_to_sentry = False


@monitored(schedule="10 5 * * *", checkin_margin=30, max_runtime=300)
async def rollup_daily_counts(_ctx: dict[str, Any]) -> int:
    """Count yesterday and the day before from the service tables (safe to rerun)."""
    from src.database import async_session_factory
    from src.utils.datetime import utc_now

    from . import service

    failed_sources: set[str] = set()
    async with async_session_factory() as session:
        # Fail here if the database is unreachable before the first savepoint.
        await session.connection()
        written = await service.rollup_recent(
            session, today=utc_now().date(), failed_sources=failed_sources
        )
        # commit: successful counts must survive a failed job check-in
        await session.commit()
    if failed_sources:
        raise PartialRollupError(
            f"Daily analytics rollup failed for: {', '.join(sorted(failed_sources))}"
        )
    return written


@monitored(schedule="25 * * * *", checkin_margin=30, max_runtime=300)
async def erase_posthog_records(_ctx: dict[str, Any]) -> int:
    """Ask PostHog to erase deleted accounts. A refusal keeps them for next hour."""
    from src.database import async_session_factory

    from . import erasure

    async with async_session_factory() as session:
        sent = await erasure.send_pending(session)
        # commit: PostHog has accepted these; drop them from the queue
        await session.commit()
    return sent
