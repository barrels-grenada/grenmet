"""Worker jobs of the aviationmet module (listed in ``register.py``).

Task dependencies are imported inside the job: the worker health probe loads
``WorkerSettings`` (and so this module) without them.
"""

from typing import Any

from src.worker.cron_monitor import monitored


@monitored(schedule="*/5 * * * *", checkin_margin=3, max_runtime=2)
async def expire_warnings(_ctx: dict[str, Any]) -> int:
    """Move issued warnings whose validity has ended to ``expired``."""
    from src.aviationmet import service
    from src.database import async_session_factory

    async with async_session_factory() as session:
        expired = await service.expire_overdue(session)
        await session.commit()
        return expired


@monitored(schedule="50 5 * * *", checkin_margin=30, max_runtime=10)
async def remove_handover_names(_ctx: dict[str, Any]) -> int:
    """Remove who signed a shift handover, or recorded a sent report, two years later."""
    from src.aviationmet import service_handover, service_sent
    from src.database import async_session_factory

    async with async_session_factory() as session:
        removed = await service_handover.remove_old_names(session)
        removed += await service_sent.remove_old_names(session)
        await session.commit()
        return removed


@monitored(schedule="6-59/10 * * * *", checkin_margin=5, max_runtime=2)
async def look_for_reports(_ctx: dict[str, Any]) -> int:
    """Look our METARs, SPECIs and TAFs up at the public aviation weather site."""
    from src.aviationmet import report_lookup
    from src.database import async_session_factory
    from src.feature_flags.releases import MET_SHIFT_PAGE
    from src.feature_flags.service import is_enabled
    from src.utils.datetime import utc_now

    async with async_session_factory() as session:
        if not await is_enabled(session, MET_SHIFT_PAGE.key):
            return 0
        # Nothing waits in the database while the site is asked.
        await session.commit()
        found = await report_lookup.run(session, now=utc_now())
        await session.commit()
        return found


@monitored(
    schedule="* * * * *", checkin_margin=2, max_runtime=3, min_interval_seconds=60
)
async def generate_summaries(ctx: dict[str, Any]) -> int:
    """Write the plain-language summaries queued by the public route (no-op while off)."""
    from src.aviationmet import summary
    from src.database import async_session_factory

    async with async_session_factory() as session:
        tried = await summary.generate_queued(session)
    del ctx
    return tried
