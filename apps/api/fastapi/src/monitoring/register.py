"""What the monitoring domain adds to the app (ADR-0031 manifest).

Import paths only: ``src.database`` reads this file (see ``src/domain_manifest.py``).
"""

from src.domain_manifest import Domain, Mount, PermissionDef, WorkerJob

DOMAIN = Domain(
    name="monitoring",
    mounts=(Mount("monitoring.admin", "src.monitoring.router:router"),),
    schemas=("monitoring",),
    model_modules=("src.monitoring.models",),
    jobs=(
        # Availability history for the GMS QMS targets, every five minutes.
        WorkerJob(
            "src.monitoring.jobs:check_uptime",
            cron={"minute": set(range(0, 60, 5))},
        ),
        # Drops rows past the retention window, 03:45 UTC daily.
        WorkerJob(
            "src.monitoring.jobs:purge_uptime_checks",
            cron={"hour": {3}, "minute": {45}},
        ),
    ),
    permissions=(
        # Platform — monitoring (ingest freshness and email backlog; counts and times only).
        # No default role holds it: superusers read it, and staff gain it only by assignment.
        PermissionDef(
            "monitoring.freshness.read",
            "Read ingest freshness and the email outbox backlog for uptime monitors and the staff monitoring screen",
        ),
    ),
)
