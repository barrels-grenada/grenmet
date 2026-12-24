"""What the incidents domain adds to the app (ADR-0031 manifest).

Import paths only: ``src.database`` reads this file (see ``src/domain_manifest.py``).
"""

from src.domain_manifest import Domain, EventDef, Mount, PermissionDef

PUBLISHER = "incidents"
OPENED = f"{PUBLISHER}.incident_opened"
CLOSED = f"{PUBLISHER}.incident_closed"
REOPENED = f"{PUBLISHER}.incident_reopened"
CHECKLIST_UPDATED = f"{PUBLISHER}.checklist_updated"
EVENTS = tuple(
    EventDef(name, "src.incidents.events:IncidentEvent")
    for name in (OPENED, CLOSED, REOPENED, CHECKLIST_UPDATED)
)

DOMAIN = Domain(
    name="incidents",
    mounts=(Mount("incidents.org", "src.incidents.router:router"),),
    events=EVENTS,
    schemas=("incidents",),
    model_modules=("src.incidents.models",),
    registrations=(
        "src.incidents.audit",
        "src.incidents.record_links",
        "src.incidents.notifications",
        "src.incidents.day_section",
    ),
    # Columns holding a storage upload id; the upload sweep keeps what they name.
    upload_references=("src.incidents.models:IncidentAttachment.file_id",),
    permissions=(
        # Incidents (ADR-0067). Organisation keys; owners and admins hold them all.
        # API key scopes (ADR-0029) every product has; no incidents route takes an API key yet.
        PermissionDef(
            "incidents.read",
            "API key: read Barrels Incidents data",
            binding="organisation",
            entitlement="incidents",
        ),
        PermissionDef(
            "incidents.write",
            "API key: change Barrels Incidents data",
            binding="organisation",
            entitlement="incidents",
        ),
        PermissionDef(
            "incidents.incidents.read",
            "Incidents: read incidents, categories and checklists (not private notes)",
            binding="organisation",
            entitlement="incidents",
        ),
        PermissionDef(
            "incidents.incidents.write",
            "Incidents: report, edit and open incidents, record actions and notes, tick checklists",
            binding="organisation",
            entitlement="incidents",
        ),
        PermissionDef(
            "incidents.incidents.private",
            "Incidents: see and write private notes",
            binding="organisation",
            entitlement="incidents",
        ),
        PermissionDef(
            "incidents.incidents.manage",
            "Incidents: the former combined close and reopen key; no route checks it now, bundles still hold it",
            binding="organisation",
            entitlement="incidents",
        ),
        PermissionDef(
            "incidents.incidents.close",
            "Incidents: close incidents",
            binding="organisation",
            entitlement="incidents",
        ),
        PermissionDef(
            "incidents.incidents.reopen",
            "Incidents: reopen closed incidents",
            binding="organisation",
            entitlement="incidents",
        ),
        PermissionDef(
            "incidents.department.comment",
            "Can write the department's comment on an incident",
            binding="organisation",
            entitlement="incidents",
        ),
        PermissionDef(
            "incidents.safety.comment",
            "Can write the safety office's comment on an incident",
            binding="organisation",
            entitlement="incidents",
        ),
        PermissionDef(
            "incidents.settings.manage",
            "Incidents: set up categories, their managers and checklists",
            binding="organisation",
            entitlement="incidents",
        ),
        PermissionDef(
            "incidents.team.manage",
            "Give organisation members incidents roles you hold yourself",
            binding="organisation",
            entitlement="incidents",
        ),
    ),
)
