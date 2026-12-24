"""What the wxwatch module adds to the app (ADR-0031 manifest).

Its models and other registrations are still wired in ``src/database.py``.
Import paths only: ``src.database`` reads this file (see
``src/domain_manifest.py``).
"""

from src.domain_manifest import Domain, Mount, WorkerJob

DOMAIN = Domain(
    name="wxwatch",
    mounts=(
        Mount("wxwatch.wxwatch", "src.wxwatch.router:router"),
        Mount("wxwatch.public", "src.wxwatch.public_router:router"),
        Mount("wxwatch.ingestion", "src.wxwatch.ingestion:router"),
        Mount("wxwatch.receiver_alerts", "src.wxwatch.ingestion:receiver_router"),
        Mount("wxwatch.weather_images", "src.wxwatch.image_router:router"),
    ),
    # The archive as ``nhc`` and ``wxproducts`` use it (#2873).
    registrations=("src.wxwatch.archive_provider",),
    jobs=(
        # NHC job failures every 5 minutes; the 1-hour window stops repeat messages.
        WorkerJob(
            "src.wxwatch.jobs:check_nhc_failures", cron={"minute": set(range(0, 60, 5))}
        ),
        # Quiet weather image collectors, twice an hour; one message a day per source.
        WorkerJob("src.wxwatch.jobs:check_feed_freshness", cron={"minute": {12, 42}}),
    ),
    # Time-based GMS notifications, every five minutes (run_gms_notification_sweeps).
    notification_sweeps=("src.wxwatch.gms_sweeps:run",),
)
