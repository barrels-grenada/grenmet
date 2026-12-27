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
    worker_modules=("src.cases.report_alerts", "src.cases.photo_discard"),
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
        # Name and contact of reports past their period, 03:20 UTC. The photo stays
        # until staff remove it.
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
            "Can see the hazard register",
            binding="organisation",
            entitlement="safety",
        ),
        PermissionDef(
            "safety.hazards.write",
            "Can add and change hazards, reviews and controls",
            binding="organisation",
            entitlement="safety",
        ),
        PermissionDef(
            "safety.hazards.retire",
            "Can retire and reopen a hazard, and end a control",
            binding="organisation",
            entitlement="safety",
        ),
        PermissionDef(
            "safety.report_places.manage",
            "Can set up places and settings for public reports",
            binding="organisation",
            entitlement="safety",
        ),
        PermissionDef(
            "safety.reports.read",
            "Can read reports from the public form",
            binding="organisation",
            entitlement="safety",
        ),
        PermissionDef(
            "safety.reports.sort",
            "Can sort reports from the public form",
            binding="organisation",
            entitlement="safety",
        ),
        PermissionDef(
            "safety.reports.delete",
            "Can remove the content of a public report",
            binding="organisation",
            entitlement="safety",
        ),
        PermissionDef(
            "safety.reports.contact",
            "Can see who sent a public report",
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
