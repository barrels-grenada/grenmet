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
                ("tenancies.units.read", "Can see units and who rents them today"),
                ("tenancies.units.create", "Can add a unit"),
                ("tenancies.units.update", "Can change a unit"),
                ("tenancies.units.delete", "Can remove a unit that was never rented"),
                ("tenancies.tenants.read", "Can see companies, without their contacts"),
                ("tenancies.tenants.create", "Can add a company"),
                (
                    "tenancies.tenants.update",
                    "Can change a company, without its contacts",
                ),
                ("tenancies.contacts.read", "Can see the contact people of a company"),
                (
                    "tenancies.contacts.update",
                    "Can change the contact people of a company",
                ),
                ("tenancies.leases.read", "Can see tenancies"),
                ("tenancies.leases.create", "Can draft a tenancy"),
                ("tenancies.leases.activate", "Can start a tenancy"),
                ("tenancies.leases.notice", "Can record notice on a tenancy"),
                ("tenancies.leases.end", "Can end a tenancy"),
                ("tenancies.documents.read", "Can open tenancy documents"),
                ("tenancies.documents.attach", "Can add a tenancy document"),
                ("tenancies.documents.withdraw", "Can withdraw a tenancy document"),
                ("tenancies.templates.read", "Can see hand-over lists"),
                ("tenancies.templates.create", "Can make a hand-over list"),
                ("tenancies.handovers.read", "Can see hand-over checks"),
                ("tenancies.handovers.create", "Can start a hand-over check"),
                (
                    "tenancies.handovers.update",
                    "Can record conditions in a hand-over check",
                ),
                ("tenancies.handovers.confirm", "Can confirm a hand-over check"),
                ("tenancies.items.read", "Can see which keys and equipment are out"),
                ("tenancies.items.issue", "Can hand out a key or equipment"),
                ("tenancies.items.return", "Can take back a key or equipment"),
                ("tenancies.items.lost", "Can record a key or equipment as lost"),
                (
                    "tenancies.reminders.receive",
                    "Gets reminders about end dates and insurance",
                ),
                ("tenancies.people.export", "Can export what is held about a person"),
            )
        ),
        # Owners and admins hold it, like every product's. It opens no record: only an
        # owner with two-step sign-in may give a grant-only role (ADR-0069).
        PermissionDef(
            "tenancies.team.manage",
            "Can manage the tenancy roles, as an owner with two-step sign-in",
            binding="organisation",
            entitlement="tenancies",
        ),
    ),
)
