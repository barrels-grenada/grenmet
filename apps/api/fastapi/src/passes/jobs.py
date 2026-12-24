"""Keep the worker health import light."""

import logging
from typing import Any

from src.worker.cron_monitor import monitored

logger = logging.getLogger(__name__)


@monitored(schedule="0 * * * *", checkin_margin=15, max_runtime=30)
async def process_pass_expiry(_ctx: dict[str, Any]) -> int:
    from src.database import async_session_factory
    from src.passes import expiry
    from src.utils.datetime import utc_now

    async with async_session_factory() as session:
        count = await expiry.process(session, now=utc_now())
        await session.commit()
    logger.info("Pass expiry sweep finished", extra={"count": count})
    return count
