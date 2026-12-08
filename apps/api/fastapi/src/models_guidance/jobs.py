"""Worker jobs of the models_guidance domain (listed in ``register.py``; #2873).

They moved here from ``src/worker/main.py`` unchanged; the worker reads them
from the manifest. Task dependencies are imported inside each job: the worker
health probe loads ``WorkerSettings`` (and so this module) without them.
"""

from typing import Any

from src import operational_metrics
from src.models_guidance.config import guidance_settings
from src.worker.cron_monitor import monitored


def fetch_model_guidance_schedule() -> dict[str, Any]:
    """Hourly at ``MODELS_GUIDANCE_POLL_MINUTE``; a run may take an hour."""
    return {
        "minute": {guidance_settings.POLL_MINUTE},
        "run_at_startup": False,
        "timeout": 3600,
    }


@monitored(
    schedule=f"{guidance_settings.POLL_MINUTE} * * * *",
    checkin_margin=10,
    max_runtime=60,
)
async def fetch_model_guidance(ctx: dict[str, Any]) -> dict[str, str]:
    """Store the newest ECMWF/GFS runs not yet held. No-op unless enabled."""
    from src.database import async_session_factory
    from src.models_guidance import ingest
    from src.models_guidance.config import guidance_settings

    if not guidance_settings.ENABLED:
        return {}
    outcomes = await ingest.refresh_all(async_session_factory)
    healthy = "error" not in outcomes.values()
    await operational_metrics.record_job(
        ctx.get("redis"),
        "fetch_model_guidance",
        str(ctx.get("job_id", "")),
        healthy,
    )
    if healthy:
        await operational_metrics.record_feed_success(
            ctx.get("redis"), "model_guidance"
        )
    return outcomes
