"""Worker jobs of the forecast_verification module (listed in ``register.py``).

Task dependencies are imported inside the job: the worker health probe loads
``WorkerSettings`` (and so this module) without them.
"""

from typing import Any

from src.worker.cron_monitor import monitored


@monitored(schedule="20 6 * * *", checkin_margin=30, max_runtime=300)
async def score_forecasts(_ctx: dict[str, Any]) -> int:
    """Score the last 100 days of forecasts against approved MBIA observations.

    06:20 UTC is 02:20 in Grenada, after the day has closed. Safe to rerun."""
    from src.database import async_session_factory

    from . import service

    async with async_session_factory() as session:
        written = await service.score_recent(session, today=service.grenada_today())
        await session.commit()
        return written


@monitored(schedule="0 22 * * *", checkin_margin=30, max_runtime=60)
async def fetch_reference_forecast(ctx: dict[str, Any]) -> int:
    """Store Open-Meteo's forecast for MBIA. No-op unless OPEN_METEO_ENABLED.

    22:00 UTC is 18:00 in Grenada, the same calendar day. Safe to rerun."""
    from src import operational_metrics
    from src.database import async_session_factory

    from . import service
    from .config import reference_settings

    if not reference_settings.OPEN_METEO_ENABLED:
        return 0
    async with async_session_factory() as session:
        stored = await service.refresh_reference(session, today=service.grenada_today())
    await operational_metrics.record_feed_success(ctx.get("redis"), "open_meteo")
    return stored


@monitored(schedule="5 22 * * *", checkin_margin=30, max_runtime=60)
async def fetch_ecmwf_reference_forecast(ctx: dict[str, Any]) -> int:
    """Store ECMWF IFS's forecast for MBIA. No-op unless ECMWF_ENABLED and
    OPEN_METEO_ENABLED are both set.

    22:05 UTC is 18:05 in Grenada, just after the Open-Meteo job. Safe to rerun."""
    from src import operational_metrics
    from src.database import async_session_factory

    from . import service
    from .config import reference_settings

    if not (reference_settings.ECMWF_ENABLED and reference_settings.OPEN_METEO_ENABLED):
        return 0
    async with async_session_factory() as session:
        stored = await service.refresh_ecmwf(session, today=service.grenada_today())
    await operational_metrics.record_feed_success(ctx.get("redis"), "ecmwf_ifs")
    return stored
