"""Worker jobs of the forecast_verification module (listed in ``register.py``).

Task dependencies are imported inside the job: the worker health probe loads
``WorkerSettings`` (and so this module) without them.
"""

from typing import Any

from src.worker.cron_monitor import monitored


@monitored(schedule="20 6 * * *", checkin_margin=30, max_runtime=300)
async def score_forecasts(_ctx: dict[str, Any]) -> int:
    """Score the last week of forecasts against approved MBIA observations.

    06:20 UTC is 02:20 in Grenada, after the day has closed. Safe to rerun."""
    from src.database import async_session_factory

    from . import service

    async with async_session_factory() as session:
        written = await service.score_recent(session, today=service.grenada_today())
        await session.commit()
        return written
