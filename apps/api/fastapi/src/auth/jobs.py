"""Worker jobs of the auth domain (listed in ``register.py``).

Task dependencies are imported inside each job: the worker health probe loads
``WorkerSettings`` (and so this module) without them.
"""

from typing import Any

from src import operational_metrics
from src.worker.cron_monitor import monitored


@monitored(schedule="40 4 * * *", checkin_margin=30, max_runtime=30)
async def expire_unverified_email_first_accounts(ctx: dict[str, Any]) -> int:
    """Anonymise email-first accounts never verified within the expiry window (#3976).

    Idempotent and batched; logs counts and ids only, never an address."""
    from src.auth import email_first
    from src.database import async_session_factory

    job = "expire_unverified_email_first_accounts"
    async with async_session_factory() as session:
        try:
            expired = await email_first.expire_unverified(session)
        except Exception:
            await operational_metrics.record_job(
                ctx.get("redis"), job, str(ctx.get("job_id", "")), False
            )
            raise
        await operational_metrics.record_job(
            ctx.get("redis"), job, str(ctx.get("job_id", "")), True
        )
        return expired
