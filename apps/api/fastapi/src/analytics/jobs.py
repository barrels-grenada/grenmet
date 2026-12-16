"""Worker jobs of the analytics domain (listed in ``register.py``).

Task dependencies are imported inside each job: the worker health probe loads
``WorkerSettings`` (and so this module) without them.
"""

from typing import Any

from src.worker.cron_monitor import monitored


@monitored(schedule="10 5 * * *", checkin_margin=30, max_runtime=300)
async def rollup_daily_counts(_ctx: dict[str, Any]) -> int:
    """Count yesterday and the day before from the service tables (safe to rerun)."""
    from src.database import async_session_factory
    from src.utils.datetime import utc_now

    from . import service

    async with async_session_factory() as session:
        written = await service.rollup_recent(session, today=utc_now().date())
        await session.commit()
        return written
