"""Keep database imports out of the worker health probe."""

import logging
from typing import Any

from src.worker.cron_monitor import monitored

logger = logging.getLogger(__name__)


@monitored(schedule="5 * * * *", checkin_margin=10, max_runtime=30)
async def generate_work_orders(_ctx: dict[str, Any]) -> int:
    from src.database import async_session_factory
    from src.utils.timezones import local_today

    from . import schedules

    async with async_session_factory() as session:
        created = await schedules.generate_due(session, today=local_today())
        await session.commit()
    logger.info("Preventive work orders created: %d", created)
    return created
