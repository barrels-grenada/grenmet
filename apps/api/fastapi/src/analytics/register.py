"""What the analytics module adds to the app (ADR-0031 manifest, ADR-0075).

Import paths only: ``src.database`` reads this file (see ``src/domain_manifest.py``).
"""

from src.domain_manifest import Domain, Mount, PermissionDef, WorkerJob

DOMAIN = Domain(
    name="analytics",
    mounts=(Mount("analytics.org", "src.analytics.router:router"),),
    schemas=("analytics",),
    model_modules=("src.analytics.models",),
    jobs=(
        # Daily counts from the service tables, 05:10 UTC (ADR-0075 slice 1).
        WorkerJob(
            "src.analytics.jobs:rollup_daily_counts",
            cron={"hour": {5}, "minute": {10}},
        ),
        # Deleted accounts' PostHog records, once a key is set.
        WorkerJob("src.analytics.jobs:erase_posthog_records", cron={"minute": {25}}),
    ),
    account_deletion=("src.analytics.erasure:on_account_deleted",),
    permissions=(
        # Organisation key (ADR-0044); owners and admins hold it.
        PermissionDef(
            "analytics.dashboard.view",
            "Analytics: see the organisation's own daily totals and export them",
            binding="organisation",
            entitlement="analytics",
        ),
    ),
)
