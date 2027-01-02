"""Worker jobs of the requests module (listed in ``register.py``).

Task dependencies are imported inside the job: the worker health probe loads
``WorkerSettings`` (and so this module) without them.
"""

import logging
from typing import Any

from src.worker.cron_monitor import monitored

logger = logging.getLogger(__name__)


@monitored(schedule="20 4 * * *", checkin_margin=30, max_runtime=30)
async def remove_expired_request_contacts(_ctx: dict[str, Any]) -> int:
    """Remove senders' details once their organisation's retention period is over.

    Safe to rerun: a cleared request is not selected again."""
    from src.database import async_session_factory
    from src.utils.datetime import utc_now

    from . import privacy

    now = utc_now()
    total = 0
    async with async_session_factory() as session:
        while (removed := await privacy.remove_expired_batch(session, now)) is not None:
            await session.commit()
            total += removed
    logger.info("Request contact removal finished: %s", total)
    return total
