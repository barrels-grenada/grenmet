"""What the models_guidance module adds to the app (ADR-0031 manifest).

Import paths only: ``src.database`` reads this file (see
``src/domain_manifest.py``).
"""

from src.domain_manifest import Domain, Mount, PermissionDef, WorkerJob

DOMAIN = Domain(
    name="models_guidance",
    mounts=(
        Mount("models_guidance.models_guidance", "src.models_guidance.router:router"),
    ),
    # Its feed in the staff freshness report (monitoring imports no models_guidance
    # code) and its native IFS estimate for forecast verification (#2426).
    registrations=(
        "src.models_guidance.monitoring_feed",
        "src.models_guidance.verification_source",
    ),
    jobs=(
        # ECMWF IFS/AIFS and NOAA GFS point series: hourly at
        # MODELS_GUIDANCE_POLL_MINUTE, fetches only runs not stored yet; no-op
        # unless MODELS_GUIDANCE_ENABLED. The schedule is read from settings.
        WorkerJob(
            "src.models_guidance.jobs:fetch_model_guidance",
            cron="src.models_guidance.jobs:fetch_model_guidance_schedule",
        ),
    ),
    permissions=(
        PermissionDef(
            "gmsdash.guidance.view",
            "Read raw model guidance meteograms without an organisation entitlement",
        ),
        PermissionDef(
            "gmsdash.access.review",
            "Review and decide GMS Pro organisation access requests",
        ),
    ),
)
