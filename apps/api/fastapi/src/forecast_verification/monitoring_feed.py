"""The Open-Meteo reference feed in the staff freshness report (#2426).

Installed by ``register()`` from the forecast_verification manifest's
``registrations`` so monitoring imports no forecast_verification code. On only
when ``OPEN_METEO_ENABLED`` is set.
"""

from datetime import timedelta

from src.monitoring.feeds import FeedRule, register_feed

from .config import reference_settings

OPEN_METEO = FeedRule(
    "open_meteo",
    timedelta(hours=reference_settings.OPEN_METEO_STALE_AFTER_HOURS),
    lambda: reference_settings.OPEN_METEO_ENABLED,
)


def register() -> None:
    register_feed(OPEN_METEO)
