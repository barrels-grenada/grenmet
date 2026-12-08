"""Worker jobs of the hr domain (listed in ``register.py``; #2873).

They moved here from ``src/worker/main.py`` unchanged; the worker reads them
from the manifest. Task dependencies are imported inside each job: the worker
health probe loads ``WorkerSettings`` (and so this module) without them.
"""

from typing import Any

from src import operational_metrics
from src.worker.cron_monitor import monitored


@monitored(schedule="10 4 * * *", checkin_margin=30, max_runtime=30)
async def end_due_employment_records(ctx: dict[str, Any]) -> int:
    """End employment whose last day has passed; its roles end with it (#797).

    Uses the Grenada calendar date. Idempotent: only ACTIVE records are ended.
    """
    from src.database import async_session_factory
    from src.hr import employment_status
    from src.utils.timezones import local_today

    async with async_session_factory() as session:
        try:
            result = await employment_status.end_due_employments(
                session, today=local_today()
            )
        except Exception:
            await operational_metrics.record_job(
                ctx.get("redis"),
                "end_due_employment_records",
                str(ctx.get("job_id", "")),
                False,
            )
            raise
        await operational_metrics.record_job(
            ctx.get("redis"),
            "end_due_employment_records",
            str(ctx.get("job_id", "")),
            True,
        )
        return result


@monitored(schedule="50 3 * * *", checkin_margin=30, max_runtime=60)
async def clear_former_staff_personal_details(ctx: dict[str, Any]) -> int:
    """Remove date of birth and address of anonymised former staff past the retention
    period (#1431). Idempotent and batched; logs counts only."""
    from src.database import async_session_factory
    from src.hr import retention

    async with async_session_factory() as session:
        try:
            cleared = await retention.clear_expired_personal_details(session)
        except Exception:
            await operational_metrics.record_job(
                ctx.get("redis"),
                "clear_former_staff_personal_details",
                str(ctx.get("job_id", "")),
                False,
            )
            raise
    await operational_metrics.record_job(
        ctx.get("redis"),
        "clear_former_staff_personal_details",
        str(ctx.get("job_id", "")),
        True,
    )
    return cleared
