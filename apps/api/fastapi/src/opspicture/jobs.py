"""Worker job of the opspicture domain (listed in ``register.py``; #2887 slice 4).

Task dependencies are imported inside the job: the worker health probe loads
``WorkerSettings`` (and so this module) without them.
"""

from typing import Any

from src import operational_metrics
from src.worker.cron_monitor import monitored


@monitored(schedule="25 * * * *", checkin_margin=10, max_runtime=10)
async def maintain_opspicture(ctx: dict[str, Any]) -> int:
    """Catch up the picture's stored events, then prune rows past 48 hours.
    Idempotent. Returns the rows pruned."""
    from src.database import async_session_factory
    from src.opspicture import maintenance

    name, job_id = "maintain_opspicture", str(ctx.get("job_id", ""))
    try:
        async with async_session_factory() as session:
            await maintenance.catch_up(session)
            await session.commit()
            pruned = await maintenance.prune(session)
    except Exception:
        await operational_metrics.record_job(ctx.get("redis"), name, job_id, False)
        raise
    await operational_metrics.record_job(ctx.get("redis"), name, job_id, True)
    return pruned
