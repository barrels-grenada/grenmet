"""Worker job of the tickets (listed in ``register.py``). Imports inside the job: the
worker health probe loads this module without the rest of the app."""

import logging
from typing import Any

from src.worker.cron_monitor import monitored

logger = logging.getLogger(__name__)


@monitored(schedule="35 4 * * *", checkin_margin=30, max_runtime=30)
async def remove_old_staff_tickets(_ctx: dict[str, Any]) -> int:
    """Remove tickets, with everything written on them, long after they closed. Never
    switched off with the feature: what people wrote must still go in time."""
    from datetime import timedelta

    from sqlalchemy import delete

    from src.database import async_session_factory
    from src.utils.datetime import utc_now

    from .kinds import KEEP_CLOSED_DAYS
    from .models import Ticket

    async with async_session_factory() as session:
        gone = await session.execute(
            delete(Ticket)
            .where(Ticket.closed_at < utc_now() - timedelta(days=KEEP_CLOSED_DAYS))
            .returning(Ticket.id)
        )
        removed = len(gone.all())
        await session.commit()
    logger.info("Old staff tickets removed: %s", removed)
    return removed
