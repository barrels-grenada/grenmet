"""Worker jobs of the wxwatch domain (listed in ``register.py``; #2873).

They moved here from ``src/worker/main.py`` unchanged; the worker reads them
from the manifest. Task dependencies are imported inside each job: the worker
health probe loads ``WorkerSettings`` (and so this module) without them.
"""

from typing import Any

from src import operational_metrics
from src.worker.cron_monitor import missing_database, monitored


@monitored(schedule="*/5 * * * *", checkin_margin=5, max_runtime=5)
async def check_nhc_failures(ctx: dict[str, Any]) -> int:
    from src.database import async_session_factory
    from src.wxwatch import alerts, database

    archive = database.create_session()
    if archive is None:
        await missing_database("check_nhc_failures", "WXWATCH_DATABASE_URL", ctx)
        return 0
    async with archive, async_session_factory() as session:
        try:
            result = await alerts.notify_failed_jobs(session=session, archive=archive)
        except Exception:
            await operational_metrics.record_job(
                ctx.get("redis"),
                "check_nhc_failures",
                str(ctx.get("job_id", "")),
                False,
            )
            raise
        await operational_metrics.record_job(
            ctx.get("redis"), "check_nhc_failures", str(ctx.get("job_id", "")), True
        )
        return result


@monitored(schedule="12,42 * * * *", checkin_margin=10, max_runtime=5)
async def check_feed_freshness(ctx: dict[str, Any]) -> int:
    """Tell people when a weather image collector has stopped finishing runs."""
    from src.database import async_session_factory
    from src.wxwatch import alerts, database

    archive = database.create_session()
    if archive is None:
        await missing_database("check_feed_freshness", "WXWATCH_DATABASE_URL", ctx)
        return 0
    async with archive, async_session_factory() as session:
        try:
            result = await alerts.notify_stale_feeds(session=session, archive=archive)
        except Exception:
            await operational_metrics.record_job(
                ctx.get("redis"),
                "check_feed_freshness",
                str(ctx.get("job_id", "")),
                False,
            )
            raise
        await operational_metrics.record_job(
            ctx.get("redis"), "check_feed_freshness", str(ctx.get("job_id", "")), True
        )
        return result
