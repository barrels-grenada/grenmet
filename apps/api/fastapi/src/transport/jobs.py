"""Worker jobs of the staff bus (listed in ``register.py``).

Task dependencies are imported inside each job: the worker health probe loads
``WorkerSettings`` (and so this module) without them.
"""

import logging
from datetime import timedelta
from typing import Any

from src.worker.cron_monitor import monitored

logger = logging.getLogger(__name__)


@monitored(schedule="20 4 * * *", checkin_margin=30, max_runtime=60)
async def purge_check_ins(ctx: dict[str, Any]) -> int:
    """Nightly: delete rider check-ins past retention. Off until
    ``TRANSPORT_CHECK_IN_PURGE_ENABLED``; returns how many were deleted."""
    from sqlalchemy import delete, select

    from src.transport import database
    from src.transport.config import transport_settings
    from src.transport.models import CheckIn, Run
    from src.transport.runs import service

    if not transport_settings.CHECK_IN_PURGE_ENABLED:
        return 0
    session = database.create_session()
    if session is None:
        return 0
    oldest_kept = service.now().date() - timedelta(
        days=transport_settings.CHECK_IN_RETENTION_DAYS
    )
    async with session:
        deleted = await session.execute(
            delete(CheckIn)
            .where(
                CheckIn.run_id.in_(select(Run.id).where(Run.service_date < oldest_kept))
            )
            .returning(CheckIn.run_id)
        )
        count = len(deleted.all())
        await session.commit()
    logger.info(
        "Bus check-ins purged",
        extra={"job_id": str(ctx.get("job_id", "")), "deleted": count},
    )
    return count


@monitored(schedule="25 4 * * *", checkin_margin=30, max_runtime=30)
async def purge_check_in_undos(ctx: dict[str, Any]) -> int:
    """Nightly: forget which check-ins were taken back once their message can no
    longer arrive (``service.UNDO_KEPT``). Returns how many were deleted."""
    from sqlalchemy import delete

    from src.transport import database
    from src.transport.models import CheckInUndo
    from src.transport.runs import service

    session = database.create_session()
    if session is None:
        return 0
    async with session:
        deleted = await session.execute(
            delete(CheckInUndo)
            .where(CheckInUndo.undone_at < service.now() - service.UNDO_KEPT)
            .returning(CheckInUndo.undone_at)
        )
        count = len(deleted.all())
        await session.commit()
    logger.info(
        "Bus check-in undos purged",
        extra={"job_id": str(ctx.get("job_id", "")), "deleted": count},
    )
    return count
