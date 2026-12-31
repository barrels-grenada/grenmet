"""What the forecast_verification module adds to the app (ADR-0031 manifest, #4102).

Import paths only: ``src.database`` reads this file (see ``src/domain_manifest.py``).
"""

from src.domain_manifest import Domain, Mount, PermissionDef, WorkerJob

DOMAIN = Domain(
    name="forecast_verification",
    mounts=(
        Mount("forecast_verification.org", "src.forecast_verification.router:router"),
    ),
    schemas=("forecast_verification",),
    model_modules=("src.forecast_verification.models",),
    # Its Open-Meteo feed in the staff freshness report (monitoring imports no
    # forecast_verification code).
    registrations=("src.forecast_verification.monitoring_feed",),
    jobs=(
        # Scores the last 100 days against approved observations, 06:20 UTC (02:20 Grenada).
        WorkerJob(
            "src.forecast_verification.jobs:score_forecasts",
            cron={"hour": {6}, "minute": {20}},
        ),
        # Open-Meteo reference forecast, 22:00 UTC (18:00 Grenada); no-op unless
        # OPEN_METEO_ENABLED is set (#2426).
        WorkerJob(
            "src.forecast_verification.jobs:fetch_reference_forecast",
            cron={"hour": {22}, "minute": {0}},
        ),
        # ECMWF IFS through the same endpoint, 22:05 UTC; no-op unless ECMWF_ENABLED
        # and OPEN_METEO_ENABLED are set (#2426).
        WorkerJob(
            "src.forecast_verification.jobs:fetch_ecmwf_reference_forecast",
            cron={"hour": {22}, "minute": {5}},
        ),
    ),
    permissions=(
        PermissionDef(
            "gaa-admin.forecast-verification.read",
            "Forecast verification: read the daily scores and summary of published forecasts against approved MBIA observations, and the scores of the organisation's TAFs",
            binding="organisation",
            entitlement="gaa-admin",
        ),
    ),
)
