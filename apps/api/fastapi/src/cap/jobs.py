"""Worker jobs of the cap domain (listed in ``register.py``; #2873).

They moved here from ``src/worker/main.py`` unchanged; the worker reads them
from the manifest. Task dependencies are imported inside each job: the worker
health probe loads ``WorkerSettings`` (and so this module) without them.
"""

import logging
from typing import Any

from src import operational_metrics
from src.worker.cron_monitor import monitored

logger = logging.getLogger(__name__)


@monitored(schedule="*/5 * * * *", checkin_margin=5, max_runtime=5)
async def expire_cap_alerts(ctx: dict[str, Any]) -> int:
    """Expire published CAP warnings whose every info block has ended (idempotent)."""
    from src.cap import expiry
    from src.database import async_session_factory

    async with async_session_factory() as session:
        try:
            result = await expiry.expire_due_alerts(session=session)
        except Exception:
            await operational_metrics.record_job(
                ctx.get("redis"), "expire_cap_alerts", str(ctx.get("job_id", "")), False
            )
            raise
        await operational_metrics.record_job(
            ctx.get("redis"), "expire_cap_alerts", str(ctx.get("job_id", "")), True
        )
        return result


@monitored(schedule="*/5 * * * *", checkin_margin=5, max_runtime=5)
async def ingest_cap_feeds(ctx: dict[str, Any]) -> int:
    from src.cap import service as cap_service
    from src.database import async_session_factory

    async with async_session_factory() as session:
        try:
            result = await cap_service.ingest_all_active_feeds(session=session)
        except Exception:
            await operational_metrics.record_job(
                ctx.get("redis"), "ingest_cap_feeds", str(ctx.get("job_id", "")), False
            )
            raise
        await operational_metrics.record_job(
            ctx.get("redis"), "ingest_cap_feeds", str(ctx.get("job_id", "")), True
        )
        await operational_metrics.record_feed_success(ctx.get("redis"), "cap_feeds")
        return result


@monitored(schedule="3-59/10 * * * *", checkin_margin=5, max_runtime=5)
async def backfill_cap_webhook_secrets(ctx: dict[str, Any]) -> int:
    """Seal a bounded batch of plain CAP webhook signing secrets (#2112).

    Idempotent: only plain rows are selected, and a run that dies before its
    commit is redone. Never logs a secret, only the count."""
    from src.cap import webhook_secrets
    from src.database import async_session_factory

    async with async_session_factory() as session:
        sealed = await webhook_secrets.backfill_batch(session, limit=100)
        await session.commit()
    logger.info(
        "backfill_cap_webhook_secrets sealed=%s job_id=%s",
        sealed,
        ctx.get("job_id", ""),
    )
    return sealed
