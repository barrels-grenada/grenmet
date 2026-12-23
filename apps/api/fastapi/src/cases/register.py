"""What the cases domain adds to the app (ADR-0031 manifest).

Import paths only: ``src.database`` reads this file (see ``src/domain_manifest.py``).
"""

from src.domain_manifest import Domain, Mount, PermissionDef, WorkerJob

DOMAIN = Domain(
    name="cases",
    mounts=(
        Mount("cases.org", "src.cases.router:router"),
        Mount("cases.public", "src.cases.report_public_router:router"),
    ),
    schemas=("cases",),
    model_modules=("src.cases.models", "src.cases.hazard_models"),
    upload_references=("src.cases.hazard_models:PublicReport.photo_file_id",),
    worker_modules=("src.cases.report_alerts",),
    registrations=(
        "src.cases.audit",
        "src.cases.record_links",
        "src.cases.notifications",
    ),
    jobs=(
        # Overdue corrective action reminders, 11:30 UTC (07:30 Grenada).
        WorkerJob(
            "src.cases.jobs:remind_overdue_case_actions",
            cron={"hour": {11}, "minute": {30}},
        ),
        # Name, contact and photo of sorted reports past their period, 03:20 UTC.
        WorkerJob(
            "src.cases.jobs:remove_expired_report_contacts",
            cron={"hour": {3}, "minute": {20}},
        ),
    ),
    permissions=(
        # Safety programme of the case engine (ADR-0069). Organisation keys; owners
        # and admins hold them all. API key scopes exist because every product has
        # them; no case route takes an API key.
        PermissionDef(
            "safety.read",
            "API key: read Barrels Safety data",
            binding="organisation",
            entitlement="safety",
        ),
        PermissionDef(
            "safety.write",
            "API key: change Barrels Safety data",
            binding="organisation",
            entitlement="safety",
        ),
        PermissionDef(
            "safety.cases.read",
            "Safety: read cases, risk assessments, corrective actions and the risk grid",
            binding="organisation",
            entitlement="safety",
        ),
        PermissionDef(
            "safety.cases.write",
            "Safety: report and work cases, assess risk, set and progress corrective actions",
            binding="organisation",
            entitlement="safety",
        ),
        PermissionDef(
            "safety.cases.approve",
            "Safety: the former combined approval key; no route checks it now, bundles still hold it",
            binding="organisation",
            entitlement="safety",
        ),
        PermissionDef(
            "safety.risk.accept",
            "Safety: accept a tolerable residual risk",
            binding="organisation",
            entitlement="safety",
        ),
        PermissionDef(
            "safety.investigation.approve",
            "Safety: approve or return an investigation, or record that none is needed",
            binding="organisation",
            entitlement="safety",
        ),
        PermissionDef(
            "safety.cases.close",
            "Safety: close and reopen cases",
            binding="organisation",
            entitlement="safety",
        ),
        PermissionDef(
            "safety.actions.verify",
            "Safety: verify a corrective action",
            binding="organisation",
            entitlement="safety",
        ),
        PermissionDef(
            "safety.settings.manage",
            "Safety: change the organisation's risk grid",
            binding="organisation",
            entitlement="safety",
        ),
        PermissionDef(
            "safety.hazards.read",
            "Safety: read the hazard register, its classes, risk history, controls and overdue reviews",
            binding="organisation",
            entitlement="safety",
        ),
        PermissionDef(
            "safety.hazards.write",
            "Safety: enter and change hazards, review them, and keep their controls and links to cases",
            binding="organisation",
            entitlement="safety",
        ),
        PermissionDef(
            "safety.hazards.retire",
            "Safety: retire a hazard, reopen a retired one, and end a hazard's control",
            binding="organisation",
            entitlement="safety",
        ),
        PermissionDef(
            "safety.report_places.manage",
            "Safety: set up the places and the settings for reports without sign-in, and replace a place's code",
            binding="organisation",
            entitlement="safety",
        ),
        PermissionDef(
            "safety.reports.read",
            "Safety: read the reports sent without sign-in and their photos (not the name or contact)",
            binding="organisation",
            entitlement="safety",
        ),
        PermissionDef(
            "safety.reports.sort",
            "Safety: sort a report sent without sign-in: make it a case, link an incident, or close it",
            binding="organisation",
            entitlement="safety",
        ),
        PermissionDef(
            "safety.reports.contact",
            "Safety: see the name and contact a person left on a report; each reading is recorded",
            binding="organisation",
            entitlement="safety",
            grant_only=True,
        ),
        PermissionDef(
            "safety.team.manage",
            "Give organisation members safety roles you hold yourself",
            binding="organisation",
            entitlement="safety",
        ),
    ),
)
