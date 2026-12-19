"""What the opspicture module adds to the app (ADR-0031 manifest).

Import paths only: ``src.database`` reads this file (see ``src/domain_manifest.py``).
"""

from src.domain_manifest import Domain, EventConsumer, Mount, PermissionDef, WorkerJob

#: The aviationmet events the picture follows (``src.aviationmet.register``).
_STEPS = ("issued", "cancelled", "expired", "amended")
_WARNING_EVENTS = tuple(
    f"aviationmet.{noun}_{step}"
    for noun in ("aerodrome_warning", "wind_shear_warning")
    for step in _STEPS
)

#: The ops log event the picture follows (``src.opslog.register``).
_OPSLOG_ENTRY_POSTED = "opslog.entry_posted"
_OPSLOG_ENTRY_UPDATED = "opslog.entry_updated"

#: The incidents events the picture follows (``src.incidents.register``).
_INCIDENT_EVENTS = (
    "incidents.incident_opened",
    "incidents.incident_closed",
    "incidents.incident_reopened",
)
_CHECKLIST_UPDATED = "incidents.checklist_updated"

DOMAIN = Domain(
    name="opspicture",
    mounts=(Mount("opspicture.org", "src.opspicture.router:router"),),
    schemas=("opspicture",),
    model_modules=("src.opspicture.models",),
    consumes=(
        *(
            EventConsumer(event, "src.opspicture.handlers:on_aviationmet_warning")
            for event in _WARNING_EVENTS
        ),
        *(
            EventConsumer(event, "src.opspicture.handlers:on_incident")
            for event in _INCIDENT_EVENTS
        ),
        EventConsumer(_CHECKLIST_UPDATED, "src.opspicture.handlers:on_checklist"),
        EventConsumer(_OPSLOG_ENTRY_POSTED, "src.opspicture.handlers:on_opslog_entry"),
        EventConsumer(_OPSLOG_ENTRY_UPDATED, "src.opspicture.handlers:on_opslog_entry"),
    ),
    jobs=(
        # Catch-up replay of stored events and 48-hour pruning (#2887 slice 4).
        WorkerJob("src.opspicture.jobs:maintain_opspicture", cron={"minute": {25}}),
    ),
    permissions=(
        PermissionDef(
            "opspicture.read",
            "Ops picture: read the organisation's current operations picture",
            binding="organisation",
            entitlement="opspicture",
        ),
        PermissionDef(
            "opspicture.team.manage",
            "Give organisation members ops picture roles you hold yourself",
            binding="organisation",
            entitlement="opspicture",
        ),
    ),
)
