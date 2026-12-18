"""Worker jobs of the monitoring module (listed in ``register.py``).

Task dependencies are imported inside the job: the worker health probe loads
``WorkerSettings`` (and so this module) without them.
"""

from typing import Any

from src.worker.cron_monitor import monitored


@monitored(schedule="*/5 * * * *", checkin_margin=3, max_runtime=2)
async def check_uptime(_ctx: dict[str, Any]) -> int:
    """Probe the public GMS website and CAP feed and record each result."""
    from src.database import async_session_factory

    from . import uptime

    async with async_session_factory() as session:
        recorded = await uptime.run_checks(session)
        await session.commit()
        return recorded


@monitored(schedule="45 3 * * *", checkin_margin=30, max_runtime=10)
async def purge_uptime_checks(_ctx: dict[str, Any]) -> int:
    """Delete uptime rows older than the retention window."""
    from src.database import async_session_factory

    from . import uptime

    async with async_session_factory() as session:
        deleted = await uptime.purge_old(session)
        await session.commit()
        return deleted
