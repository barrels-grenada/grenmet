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
async def remove_people(ctx: dict[str, Any]) -> int:
    """Nightly: runs older than the retention keep the trip, the stops, the times and
    how many boarded, and lose who. Off until ``TRANSPORT_PEOPLE_REMOVAL_ENABLED``.

    The account id of a check-in or a driver's mark is part of a key, so a random id
    takes its place, another one in every row: no two rows show the same person.
    Returns how many check-ins and marks lost their person."""
    from sqlalchemy import func, select, update

    from src.transport import database
    from src.transport.config import transport_settings
    from src.transport.models import CheckIn, Run, RunStep
    from src.transport.runs import service

    if not transport_settings.PEOPLE_REMOVAL_ENABLED:
        return 0
    session = database.create_session()
    if session is None:
        return 0
    # Days of the trip in Grenada's time.
    oldest_kept = service.now().date() - timedelta(
        days=transport_settings.PEOPLE_RETENTION_DAYS
    )
    old_runs = select(Run.id).where(Run.service_date < oldest_kept)
    stand_in, removed_at = func.gen_random_uuid(), service.now()
    async with session:
        check_ins = await session.execute(
            update(CheckIn)
            .where(CheckIn.run_id.in_(old_runs), CheckIn.person_removed_at.is_(None))
            .values(rider_user_id=stand_in, person_removed_at=removed_at)
            .returning(CheckIn.run_id)
            .execution_options(synchronize_session=False)
        )
        marks = await session.execute(
            update(RunStep)
            .where(RunStep.run_id.in_(old_runs), RunStep.person_removed_at.is_(None))
            .values(actor_user_id=stand_in, person_removed_at=removed_at)
            .returning(RunStep.id)
            .execution_options(synchronize_session=False)
        )
        count = len(check_ins.all()) + len(marks.all())
        await session.execute(
            update(Run)
            .where(Run.service_date < oldest_kept, Run.driver_user_id.is_not(None))
            .values(driver_user_id=None)
            .execution_options(synchronize_session=False)
        )
        await session.commit()
    logger.info(
        "People removed from old bus runs",
        extra={"job_id": str(ctx.get("job_id", "")), "removed": count},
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
