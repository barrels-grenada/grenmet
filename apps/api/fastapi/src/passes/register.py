"""Airport passes (ADR-0067). No API key or default member access.

Applying is not confidential: its keys are ordinary, so owners and administrators hold
them. The keys of the security team are grant-only.
"""

from src.domain_manifest import Domain, Mount, PermissionDef, WorkerJob

DOMAIN = Domain(
    name="passes",
    mounts=(Mount("passes.org", "src.passes.router:router"),),
    schemas=("passes",),
    model_modules=("src.passes.models",),
    registrations=(
        "src.passes.audit",
        "src.passes.day_section",
        "src.passes.expiry",
    ),
    account_deletion=("src.passes.account_deletion:on_account_deleted",),
    personal_data="src.passes.personal_data:about",
    jobs=(WorkerJob("src.passes.jobs:process_pass_expiry", cron={"minute": {0}}),),
    permissions=(
        PermissionDef(
            "passes.levels.read",
            "List access levels",
            binding="organisation",
            entitlement="passes",
        ),
        PermissionDef(
            "passes.levels.save",
            "Save access levels and publish the conditions",
            binding="organisation",
            entitlement="passes",
            grant_only=True,
        ),
        PermissionDef(
            "passes.applications.submit",
            "Apply for a pass",
            binding="organisation",
            entitlement="passes",
        ),
        PermissionDef(
            "passes.applications.export",
            "Export my applications",
            binding="organisation",
            entitlement="passes",
        ),
        PermissionDef(
            "passes.applications.read",
            "Search pass applications",
            binding="organisation",
            entitlement="passes",
            grant_only=True,
        ),
        PermissionDef(
            "passes.applications.resubmit",
            "Resubmit a corrected application",
            binding="organisation",
            entitlement="passes",
        ),
        PermissionDef(
            "passes.applications.approve",
            "Approve an application",
            binding="organisation",
            entitlement="passes",
            grant_only=True,
        ),
        PermissionDef(
            "passes.applications.refuse",
            "Refuse an application",
            binding="organisation",
            entitlement="passes",
            grant_only=True,
        ),
        PermissionDef(
            "passes.applications.return",
            "Return an application for corrections",
            binding="organisation",
            entitlement="passes",
            grant_only=True,
        ),
        PermissionDef(
            "passes.cards.lost",
            "Report a lost pass",
            binding="organisation",
            entitlement="passes",
            grant_only=True,
        ),
        PermissionDef(
            "passes.cards.revoke",
            "Revoke an issued pass",
            binding="organisation",
            entitlement="passes",
            grant_only=True,
        ),
        PermissionDef(
            "passes.cards.return",
            "Record a returned card",
            binding="organisation",
            entitlement="passes",
            grant_only=True,
        ),
        PermissionDef(
            "passes.cards.issue",
            "Issue an approved pass",
            binding="organisation",
            entitlement="passes",
            grant_only=True,
        ),
        PermissionDef(
            "passes.cards.check",
            "Check a pass number",
            binding="organisation",
            entitlement="passes",
            grant_only=True,
        ),
        PermissionDef(
            "passes.visitors.issue",
            "Issue a visitor pass",
            binding="organisation",
            entitlement="passes",
            grant_only=True,
        ),
        PermissionDef(
            "passes.visitors.return",
            "Record a visitor pass return",
            binding="organisation",
            entitlement="passes",
            grant_only=True,
        ),
        PermissionDef(
            "passes.visitors.read",
            "List visitor passes that are out",
            binding="organisation",
            entitlement="passes",
            grant_only=True,
        ),
        PermissionDef(
            "passes.history.read",
            "Read the change history of passes",
            binding="organisation",
            entitlement="passes",
            grant_only=True,
        ),
        PermissionDef(
            "passes.team.manage",
            "Manage explicit pass roles",
            binding="organisation",
            entitlement="passes",
        ),
    ),
)
