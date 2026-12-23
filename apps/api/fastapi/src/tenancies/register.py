"""Tenancies manifest (ADR-0031). No default roles or API key scopes."""

from src.domain_manifest import Domain, EventDef, Mount, PermissionDef, WorkerJob

PUBLISHER = "tenancies"
KEY_HANDED_OUT = f"{PUBLISHER}.key_handed_out"
KEY_TAKEN_BACK = f"{PUBLISHER}.key_taken_back"

DOMAIN = Domain(
    name=PUBLISHER,
    events=tuple(
        EventDef(name, "src.tenancies.events:KeyEvent")
        for name in (KEY_HANDED_OUT, KEY_TAKEN_BACK)
    ),
    mounts=(Mount("tenancies.org", "src.tenancies.router:router"),),
    schemas=("tenancies",),
    model_modules=("src.tenancies.models",),
    registrations=("src.tenancies.audit", "src.tenancies.reminders"),
    jobs=(
        WorkerJob(
            "src.tenancies.jobs:send_tenancy_reminders",
            cron={"hour": {10}, "minute": {15}},
        ),
    ),
    account_deletion=("src.tenancies.privacy:on_account_deleted",),
    upload_references=("src.tenancies.models:TenancyDocument.file_id",),
    permissions=(
        *(
            PermissionDef(
                key,
                description,
                binding="organisation",
                entitlement="tenancies",
                grant_only=True,
            )
            for key, description in (
                ("tenancies.units.read", "Read units and their present tenants"),
                ("tenancies.units.create", "Register a unit"),
                ("tenancies.units.update", "Change a unit"),
                ("tenancies.tenants.read", "Read tenants and their contacts"),
                ("tenancies.tenants.create", "Register a tenant"),
                ("tenancies.tenants.update", "Change a tenant and its contacts"),
                ("tenancies.leases.read", "Read tenancies"),
                ("tenancies.leases.create", "Draft a tenancy"),
                ("tenancies.documents.read", "Read tenancy documents"),
                ("tenancies.documents.attach", "Attach a tenancy document"),
                ("tenancies.templates.read", "Read handover templates"),
                ("tenancies.handovers.read", "Read handover checks"),
                ("tenancies.handovers.create", "Start a handover check"),
                ("tenancies.handovers.update", "Record handover conditions"),
                ("tenancies.handovers.sign", "Record both handover signatures"),
                ("tenancies.items.read", "Read issued items"),
                ("tenancies.items.issue", "Issue keys or equipment"),
                ("tenancies.items.return", "Record an item return"),
                (
                    "tenancies.reminders.receive",
                    "Receive tenancy and insurance expiry reminders",
                ),
                ("tenancies.units.delete", "Remove an unused unit"),
                ("tenancies.leases.activate", "Activate a tenancy"),
                ("tenancies.leases.notice", "Record notice of termination"),
                ("tenancies.leases.end", "End a tenancy"),
                ("tenancies.templates.create", "Create a handover template"),
                ("tenancies.people.export", "Export what is held about a contact"),
            )
        ),
        # Owners and admins hold it, like every product's. It opens no record: only an
        # owner with two-step sign-in may give a grant-only role (ADR-0069).
        PermissionDef(
            "tenancies.team.manage",
            "Manage tenancy roles",
            binding="organisation",
            entitlement="tenancies",
        ),
    ),
)
