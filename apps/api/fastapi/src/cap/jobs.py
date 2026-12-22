"""Worker jobs of the cap domain (listed in ``register.py``; #2873).

They moved here from ``src/worker/main.py`` unchanged; the worker reads them
from the manifest. Task dependencies are imported inside each job: the worker
health probe loads ``WorkerSettings`` (and so this module) without them.
"""

import logging
from typing import Any

from src import operational_metrics
from src.worker.config import worker_settings
from src.worker.cron_monitor import monitored

logger = logging.getLogger(__name__)


@monitored(schedule="*/5 * * * *", checkin_margin=5, max_runtime=5)
async def expire_cap_alerts(ctx: dict[str, Any]) -> int:
    """Expire published CAP warnings whose every info block has ended (idempotent),
    then queue a redraw of any picture that still shows an old state."""
    from src.cap import expiry
    from src.cap.publish import pictures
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
        try:
            await pictures.queue_stale_pictures(session=session)
            await session.commit()
        except Exception as exc:  # pictures never fail the expiry that was done
            logger.exception(
                "CAP stale picture check failed",
                extra={"error_type": type(exc).__name__},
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


def process_cap_jobs_schedule() -> dict[str, Any]:
    """Drain the publish outbox every ``CAP_JOB_POLL_SECONDS`` (default 10 s)."""
    return {
        "second": set(range(0, 60, worker_settings.CAP_JOB_POLL_SECONDS)),
        "run_at_startup": True,
    }


@monitored(
    schedule="* * * * *", checkin_margin=2, max_runtime=5, min_interval_seconds=60
)
async def process_cap_jobs(ctx: dict[str, Any]) -> int:
    """Run due publish side effects (``cap.job_event``, ``src/cap/publish``)."""
    from src.cap.publish import dispatch
    from src.database import async_session_factory

    async with async_session_factory() as session:
        try:
            result = await dispatch.process_due_jobs(
                session=session,
                limit=worker_settings.CAP_JOB_BATCH_SIZE,
                max_attempts=worker_settings.CAP_JOB_MAX_ATTEMPTS,
            )
        except Exception:
            await operational_metrics.record_job(
                ctx.get("redis"), "process_cap_jobs", str(ctx.get("job_id", "")), False
            )
            raise
        await operational_metrics.record_job(
            ctx.get("redis"), "process_cap_jobs", str(ctx.get("job_id", "")), True
        )
        await operational_metrics.worker_completed(ctx.get("redis"))
        return result


@monitored(schedule="7,22,37,52 * * * *", checkin_margin=5, max_runtime=5)
async def check_cap_job_failures(ctx: dict[str, Any]) -> int:
    """Log an error once per exhausted CAP job (nothing retries it).

    The error is raised only for jobs not reported before (``failure_reported_at``
    in the job result), so a job that stays failed does not repeat it every run.
    The return value is the current exhausted count. Counts and job kinds only: no
    recipients, payloads or error text.
    """
    from datetime import timedelta

    _ = ctx  # arq passes the job context; this check needs none of it

    from src.cap.publish import dispatch, failure_mail
    from src.database import async_session_factory
    from src.utils.datetime import utc_now

    async with async_session_factory() as session:
        jobs = await dispatch.exhausted_jobs(
            session=session,
            max_attempts=worker_settings.CAP_JOB_MAX_ATTEMPTS,
            window=timedelta(days=7),
        )
        if jobs:
            now = utc_now()
            new_jobs = [job for job in jobs if not dispatch.failure_reported(job)]
            if new_jobs:
                logger.error(
                    "CAP jobs failed on every attempt",
                    extra={
                        "count": len(new_jobs),
                        "kinds": sorted({job.kind for job in new_jobs}),
                    },
                )
            # Emails are deduplicated per job and recipient, so queuing for every
            # exhausted job still reaches a recipient configured after the failure.
            await failure_mail.queue_failure_emails(session=session, jobs=jobs)
            for job in new_jobs:
                dispatch.mark_failure_reported(job, at=now)
            await session.commit()
    return len(jobs)
