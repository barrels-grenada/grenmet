"""Worker jobs of the eregister domain (listed in ``register.py``; #2873).

They moved here from ``src/worker/main.py`` unchanged; the worker reads them
from the manifest. Task dependencies are imported inside each job: the worker
health probe loads ``WorkerSettings`` (and so this module) without them.
"""

import logging
from typing import Any

from src import operational_metrics
from src.worker.cron_monitor import monitored

logger = logging.getLogger(__name__)


@monitored(
    schedule="* * * * *", checkin_margin=2, max_runtime=5, min_interval_seconds=60
)
async def send_wis2_publications(ctx: dict[str, Any]) -> int:
    """Move queued eRegister CSV files to wis2box; no-op unless configured."""
    from src.database import async_session_factory
    from src.eregister import publisher
    from src.eregister.config import wis2box_settings

    async with async_session_factory() as session:
        try:
            run = await publisher.run_due_publications(session=session)
        except Exception:
            await operational_metrics.record_job(
                ctx.get("redis"),
                "send_wis2_publications",
                str(ctx.get("job_id", "")),
                False,
            )
            raise
        await operational_metrics.record_job(
            ctx.get("redis"), "send_wis2_publications", str(ctx.get("job_id", "")), True
        )
        # Only a run in which every transfer landed counts as fresh. A row that
        # failed (retrying or dead) leaves the timestamp where it was.
        if wis2box_settings.sink is not None and run.failed == 0:
            await operational_metrics.record_feed_success(
                ctx.get("redis"), "wis2box_publications"
            )
        return run.handled


@monitored(schedule="7,37 * * * *", checkin_margin=10, max_runtime=5)
async def crosscheck_awc_metars(ctx: dict[str, Any]) -> int:
    """Advisory METAR cross-check against the Aviation Weather Center (#2424).

    Quiet on failure: the fetch is recorded in awc_fetch_failure, never alerted.
    """
    from src.eregister import crosscheck
    from src.eregister import database as register_database

    try:
        register = register_database.create_session()
        if register is None:
            return 0
        async with register:
            return await crosscheck.run(register=register, redis=ctx.get("redis"))
    except Exception as exc:  # advisory: never fail the job or alert (#2424)
        logger.info(
            "AWC METAR cross-check job skipped",
            extra={"area": "worker", "error_type": type(exc).__name__},
        )
        return 0


@monitored(schedule="3-59/10 * * * *", checkin_margin=5, max_runtime=5)
async def check_network_seen(ctx: dict[str, Any]) -> int:
    """Alert when an hour is not seen on WMO's network (#4756). Reads only.

    For hours eRegister sends: our own report. While sending is off, and for hours before
    ``send_from``: a report from anybody. Each has its flag, and only one of them looks
    for an hour.
    """
    from src.database import async_session_factory
    from src.eregister import database as register_database
    from src.eregister import network_seen, station_watch

    register = register_database.create_session()
    if register is None:
        return 0
    async with register, async_session_factory() as session:
        look = await network_seen.run(
            session=session, register=register, redis=ctx.get("redis")
        )
        await session.commit()
        await network_seen.remember(ctx.get("redis"), look)
        watched = await station_watch.run(session=session, register=register)
        await session.commit()
        return look.told + watched
