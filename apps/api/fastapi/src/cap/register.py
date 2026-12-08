"""What the cap module adds to the app (ADR-0031 manifest).

Routers and permission keys so far (#2873): its models and registrations
are still wired in ``src/database.py``.
Import paths only: ``src.database`` reads this file (see
``src/domain_manifest.py``).
"""

from src.domain_manifest import Domain, Mount, PermissionDef, WorkerJob

DOMAIN = Domain(
    name="cap",
    mounts=(
        Mount("cap.cap", "src.cap.router:router"),
        Mount("cap.public", "src.cap.router:public_router", versioned=False),
    ),
    jobs=(
        # Expire published warnings whose every info block has ended, every 5 minutes.
        WorkerJob(
            "src.cap.jobs:expire_cap_alerts",
            cron={"minute": set(range(0, 60, 5)), "run_at_startup": False},
        ),
        # Poll external CAP feeds every 5 minutes.
        WorkerJob(
            "src.cap.jobs:ingest_cap_feeds",
            cron={"minute": set(range(0, 60, 5)), "run_at_startup": False},
        ),
        # Plain CAP webhook secrets sealed in batches (#2112); a no-op once none remain.
        WorkerJob(
            "src.cap.jobs:backfill_cap_webhook_secrets",
            cron={"minute": set(range(3, 60, 10)), "run_at_startup": False},
        ),
    ),
    permissions=(
        # CAP — alert lifecycle
        PermissionDef("cap.alert.create", "Create CAP alerts"),
        PermissionDef("cap.alert.edit", "Edit CAP alerts"),
        PermissionDef("cap.alert.submit", "Submit CAP alerts for approval"),
        PermissionDef("cap.alert.approve", "Approve CAP alerts"),
        PermissionDef("cap.alert.publish", "Publish CAP alerts"),
        PermissionDef(
            "cap.alert.publish_emergency",
            "Emergency-publish CAP alerts without approval (duty supervisor; audited)",
        ),
        PermissionDef("cap.alert.read", "Read CAP alerts"),
        # CAP — administration
        PermissionDef("cap.integrations.manage", "Manage CAP integrations"),
        PermissionDef("cap.settings.manage", "Manage CAP settings"),
        PermissionDef(
            "cap.library.manage",
            "Edit the hazard library and impact-based matrix (impacts, responses, thresholds); approval needs a different reviewer holding cap.library.manage and cap.alert.approve",
        ),
        PermissionDef("cap.feed.manage", "Manage external CAP feed sources"),
    ),
)
