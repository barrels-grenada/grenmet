"""What the cap module adds to the app (ADR-0031 manifest).

Routers and permission keys so far (#2873): its models and registrations
are still wired in ``src/database.py``.
Import paths only: ``src.database`` reads this file (see
``src/domain_manifest.py``).
"""

from src.domain_manifest import Domain, EventDef, Mount, PermissionDef, WorkerJob

PUBLISHER = "cap"

DOMAIN = Domain(
    name="cap",
    events=(
        EventDef("cap.alert_issued", "src.cap.events:AlertEvent"),
        EventDef("cap.alert_updated", "src.cap.events:AlertEvent"),
        EventDef("cap.alert_cancelled", "src.cap.events:AlertEvent"),
    ),
    mounts=(
        Mount("cap.cap", "src.cap.router:router"),
        Mount("cap.public", "src.cap.router:public_router", versioned=False),
    ),
    # The publish pipeline loads at worker startup, so a broken import stops the
    # worker before it takes jobs.
    worker_modules=("src.cap.publish.dispatch",),
    jobs=(
        # Drain the publish outbox (PDF, images, webhooks, email, push, saved copy)
        # every CAP_JOB_POLL_SECONDS; the schedule is read from worker settings.
        WorkerJob(
            "src.cap.jobs:process_cap_jobs",
            cron="src.cap.jobs:process_cap_jobs_schedule",
        ),
        # Publish jobs that used all their attempts (logged as an error for Sentry,
        # and emailed to CAP_DELIVERY_FAILURE_RECIPIENTS).
        WorkerJob(
            "src.cap.jobs:check_cap_job_failures",
            cron={"minute": {7, 22, 37, 52}, "run_at_startup": False},
        ),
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
        PermissionDef("cap.alert.approve", "Approve CAP alerts", risk="elevated"),
        PermissionDef(
            "cap.alert.review",
            "Record a review of a CAP alert (split from cap.alert.approve, #3424)",
            risk="elevated",
        ),
        PermissionDef("cap.alert.publish", "Publish CAP alerts", risk="elevated"),
        PermissionDef("cap.alert.import", "Import a CAP alert from XML or a URL"),
        PermissionDef(
            "cap.alert.escalate",
            "Raise a saved GMS alert revision to a CAP warning draft",
        ),
        PermissionDef(
            "cap.alert.cancel",
            "Cancel a published CAP alert (withdraw a false or superseded warning)",
            risk="elevated",
        ),
        PermissionDef(
            "cap.alert.expire",
            "Expire a published CAP alert by hand before its expiry time",
            risk="elevated",
        ),
        PermissionDef(
            "cap.alert.publish_emergency",
            "Emergency-publish CAP alerts without approval (duty supervisor; audited)",
            risk="elevated",
        ),
        PermissionDef("cap.alert.read", "Read CAP alerts"),
        PermissionDef(
            "cap.delivery.retry",
            "Retry a failed delivery channel of a published CAP warning (#907)",
            risk="elevated",
        ),
        PermissionDef(
            "cap.dissemination.record",
            "Record a channel a CAP warning was disseminated on (#4104)",
        ),
        PermissionDef(
            "cap.postevent.record",
            "Add a post-event review note to a closed CAP warning (#4104)",
        ),
        # CAP — administration
        PermissionDef("cap.integrations.manage", "Manage CAP integrations"),
        PermissionDef("cap.integrations.read", "Read the CAP integrations status page"),
        PermissionDef(
            "cap.webhooks.manage", "Register, change and disable CAP webhooks"
        ),
        PermissionDef("cap.settings.read", "Read CAP sender settings"),
        PermissionDef("cap.settings.manage", "Manage CAP settings"),
        PermissionDef("cap.areas.manage", "Manage the saved CAP predefined areas"),
        PermissionDef(
            "cap.library.manage",
            "Edit the hazard library and impact-based matrix (impacts, responses, thresholds); approval is cap.library.approve",
            risk="elevated",
        ),
        PermissionDef(
            "cap.library.approve",
            "Approve a hazard library version written by someone else",
            risk="elevated",
        ),
        PermissionDef("cap.feed.read", "List external CAP feed sources"),
        PermissionDef("cap.feed.manage", "Manage external CAP feed sources"),
        PermissionDef("cap.feed.delete", "Delete an external CAP feed source"),
    ),
    # Time-based GMS notifications, every five minutes (run_gms_notification_sweeps).
    notification_sweeps=("src.cap.gms_sweeps:run",),
    # The alerts in the daily newsletter (subscriptions imports no CAP code).
    registrations=(
        "src.cap.newsletter_source",
        # The warnings in force for wxproducts advisories (#3249).
        "src.cap.advisory_source",
        # Alerts submitted for approval, for the approvals inbox (#4445).
        "src.cap.approval_source",
    ),
)
