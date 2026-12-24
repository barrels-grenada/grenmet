"""Worker jobs of the carpark module (listed in ``register.py``).

Task dependencies are imported inside the job: the worker health probe loads
``WorkerSettings`` (and so this module) without them.
"""

import logging
from typing import Any

from src.worker.cron_monitor import monitored

logger = logging.getLogger(__name__)


@monitored(schedule="35 4 * * *", checkin_margin=30, max_runtime=30)
async def forget_car_park_recorders(_ctx: dict[str, Any]) -> int:
    """Remove who recorded how full a car park was, after 90 days. Safe to rerun."""
    from src.database import async_session_factory
    from src.utils.datetime import utc_now

    from . import service

    async with async_session_factory() as session:
        cleared = await service.forget_recorders(session, utc_now())
        await session.commit()
    logger.info("Car park recorder removal finished: %s", cleared)
    return cleared
