"""What the opslog domain adds to the app (ADR-0031 manifest).

Import paths only: ``src.database`` reads this file (see ``src/domain_manifest.py``).
"""

from src.domain_manifest import (
    Domain,
    EventConsumer,
    EventDef,
    Mount,
    PermissionDef,
    WorkerJob,
)

PUBLISHER = "opslog"
ENTRY_POSTED = f"{PUBLISHER}.entry_posted"
ENTRY_UPDATED = f"{PUBLISHER}.entry_updated"

#: The aviationmet warning steps that write an automatic entry (``warning_handlers``).
_WARNING_EVENTS = tuple(
    f"aviationmet.{noun}_{step}"
    for noun in ("aerodrome_warning", "wind_shear_warning")
    for step in ("issued", "amended", "cancelled")
)

#: The CAP events that write an automatic entry (``warning_handlers.on_cap_alert``).
_CAP_EVENTS = ("cap.alert_issued", "cap.alert_updated", "cap.alert_cancelled")

DOMAIN = Domain(
    name="opslog",
    mounts=(Mount("opslog.org", "src.opslog.router:router"),),
    events=(
        EventDef(ENTRY_POSTED, "src.opslog.events:OpsLogEntryEvent"),
        EventDef(ENTRY_UPDATED, "src.opslog.events:OpsLogEntryEvent"),
    ),
    consumes=(
        *(
            EventConsumer(event, "src.opslog.warning_handlers:on_aviationmet_warning")
            for event in _WARNING_EVENTS
        ),
        *(
            EventConsumer(event, "src.opslog.warning_handlers:on_cap_alert")
            for event in _CAP_EVENTS
        ),
    ),
    schemas=("opslog",),
    model_modules=("src.opslog.models",),
    registrations=(
        "src.opslog.audit",
        "src.opslog.summary",
        "src.opslog.category_follow",
    ),
    worker_modules=("src.opslog.outbox_handlers",),
    jobs=(
        # Daily summaries at 10:05 UTC, just after 06:00 in the Eastern Caribbean.
        WorkerJob(
            "src.opslog.jobs:send_opslog_daily_summaries",
            cron={"hour": {10}, "minute": {5}},
        ),
    ),
    # Columns holding a storage upload id; the upload sweep keeps what they name.
    upload_references=("src.opslog.models:OpsLogAttachment.file_id",),
    permissions=(
        # Operations log (ADR-0067). Organisation keys; owners and admins hold them all.
        # API key scopes (ADR-0029) every product has; no opslog route takes an API key yet.
        PermissionDef(
            "opslog.read",
            "API key: read Barrels Operations Log data",
            binding="organisation",
            entitlement="opslog",
        ),
        PermissionDef(
            "opslog.write",
            "API key: change Barrels Operations Log data",
            binding="organisation",
            entitlement="opslog",
        ),
        PermissionDef(
            "opslog.entries.read",
            "Operations log: read logs, categories and entries (not private ones)",
            binding="organisation",
            entitlement="opslog",
        ),
        PermissionDef(
            "opslog.entries.write",
            "Operations log: write entries and add comments",
            binding="organisation",
            entitlement="opslog",
        ),
        PermissionDef(
            "opslog.entries.edit",
            "Operations log: edit your own entries under the log's rule (split from write, #3424)",
            binding="organisation",
            entitlement="opslog",
        ),
        PermissionDef(
            "opslog.entries.private",
            "Operations log: see and write private entries",
            binding="organisation",
            entitlement="opslog",
        ),
        PermissionDef(
            "opslog.settings.manage",
            "Operations log: create and change logs and their categories",
            binding="organisation",
            entitlement="opslog",
        ),
        PermissionDef(
            "opslog.team.manage",
            "Give organisation members operations log roles you hold yourself",
            binding="organisation",
            entitlement="opslog",
        ),
    ),
)
