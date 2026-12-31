"""What the inspections domain adds to the app (ADR-0031 manifest).

Import paths only: ``src.database`` reads this file (see ``src/domain_manifest.py``).
"""

from src.domain_manifest import (
    Domain,
    EventConsumer,
    EventDef,
    Mount,
    PermissionDef,
)


def _key(key: str, what: str) -> PermissionDef:
    return PermissionDef(
        key,
        f"Inspections: {what}",
        binding="organisation",
        entitlement="inspections",
    )


DOMAIN = Domain(
    name="inspections",
    mounts=(Mount("inspections.org", "src.inspections.router:router"),),
    schemas=("inspections",),
    model_modules=("src.inspections.models",),
    registrations=(
        "src.inspections.audit",
        "src.inspections.record_links",
        "src.inspections.holds",
    ),
    account_deletion=("src.inspections.account_deletion:on_account_deleted",),
    upload_references=("src.inspections.models:Photo.file_id",),
    events=(
        EventDef(
            "inspections.finding_solved", "src.inspections.messages:FindingSolved"
        ),
        EventDef(
            "inspections.finding_changed", "src.inspections.messages:FindingChanged"
        ),
        EventDef(
            "inspections.finding_accepted", "src.inspections.messages:FindingAccepted"
        ),
    ),
    consumes=(
        EventConsumer(
            "workorders.order_changed", "src.inspections.handlers:work_order_changed"
        ),
    ),
    # Organisation keys, one per action (ADR-0067). No API key reaches inspections.
    permissions=(
        _key("inspections.templates.read", "read checklist templates"),
        _key("inspections.templates.write", "create templates and edit drafts"),
        _key("inspections.templates.publish", "publish a template version"),
        _key("inspections.plans.read", "read inspection plans"),
        _key("inspections.plans.write", "create, change and pause plans"),
        _key("inspections.inspections.read", "read inspections, today and history"),
        _key("inspections.inspections.write", "start, answer and pause"),
        _key("inspections.inspections.finish", "finish and sign an inspection"),
        _key("inspections.inspections.correct", "correct a finished inspection"),
        _key("inspections.persons.read", "see whose work an inspection is about"),
        _key("inspections.findings.read", "read findings"),
        _key("inspections.findings.write", "raise and edit findings"),
        _key("inspections.findings.order", "ask for a work order"),
        _key("inspections.findings.verify", "record that a finding is solved"),
        _key("inspections.findings.accept", "accept a finding with a reason"),
        _key("inspections.results.read", "read failed results by criterion"),
        _key("inspections.team.manage", "give members roles you hold yourself"),
    ),
)
