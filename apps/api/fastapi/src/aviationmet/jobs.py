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
