"""Worker jobs of the janitorial domain (listed in ``register.py``; #3590).

Task dependencies are imported inside each job: the worker health probe loads
``WorkerSettings`` (and so this module) without them.
"""

import logging
from typing import Any

from src import operational_metrics
from src.worker.cron_monitor import monitored

logger = logging.getLogger(__name__)


@monitored(schedule="40 * * * *", checkin_margin=30, max_runtime=300)
async def sweep_janitor_photos(ctx: dict[str, Any]) -> int:
    """Hourly sweep of unattached ``janitorial-photo`` uploads older than 24 hours
    (#3590); see ``src/janitorial/photo_sweep.py``. Idempotent and batched."""
    from src.database import async_session_factory
    from src.janitorial import database, photo_sweep

    job_id = str(ctx.get("job_id", ""))
    janitor = database.create_session()
    if janitor is None:
        return 0
    async with janitor, async_session_factory() as main:
        try:
            result = await photo_sweep.sweep_unattached_photos(main, janitor)
        except Exception:
            await operational_metrics.record_job(
                ctx.get("redis"), "sweep_janitor_photos", job_id, False
            )
            raise
    if result.skipped is not None:
        # Refused to run: deleting nothing is safe but the cause needs a person, so the
        # run counts as failed and the cron check-in alerts. The reason has no ids.
        await operational_metrics.record_job(
            ctx.get("redis"), "sweep_janitor_photos", job_id, False
        )
        raise RuntimeError(f"Janitor photo sweep skipped: {result.skipped}")
    if result.swept and result.objects_failed == result.swept:
        # Every delete failed: an outage (credentials, reachability), not a bad object.
        await operational_metrics.record_job(
            ctx.get("redis"), "sweep_janitor_photos", job_id, False
        )
        raise RuntimeError("Janitor photo sweep could not delete any file from storage")
    await operational_metrics.record_job(
        ctx.get("redis"), "sweep_janitor_photos", job_id, True
    )
    return result.swept
