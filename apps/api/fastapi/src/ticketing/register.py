"""What the printix domain adds to the app (ADR-0031 manifest).

Import paths only: ``src.database`` reads this file (see ``src/domain_manifest.py``).
"""

from src.domain_manifest import Domain, Mount, PermissionDef, WorkerJob

#: As ``src.auth.constants`` says it: this file may not import it (a loop), a test compares.
SCANNER_APP_NAME = "Scanner"

DOMAIN = Domain(
    name="ticketing",
    # Account deletion step (src/auth/account_deletion.py): Printix access the deletion ends is released (#1564).
    account_deletion=("src.ticketing.account_deletion:on_account_deleted",),
    mounts=(
        Mount("ticketing.admin", "src.ticketing.admin_router:router"),
        Mount("ticketing.scanner", "src.ticketing.scanner_router:router"),
        Mount("ticketing.org", "src.ticketing.org_router:router"),
        Mount("ticketing.me", "src.ticketing.me_router:router"),
    ),
    schemas=("printix",),
    model_modules=("src.ticketing.models",),
    # Audit tracking; its sign-in role follows organisation access (organisations
    # imports no Ticketing code, #2873).
    registrations=("src.ticketing.audit", "src.ticketing.access_watch"),
    jobs=(
        # Nightly scan-log retention (ADR-0060): 90 days after an event closes.
        WorkerJob(
            "src.ticketing.jobs:purge_scan_log", cron={"hour": {3}, "minute": {40}}
        ),
        # Scans exports built in the worker (#3061): one a run, so a 600 s build fits
        # the 900 s timeout. Also fails lost builds and deletes expired files.
        WorkerJob(
            "src.ticketing.jobs:build_scan_exports",
            cron={"second": {20, 50}, "timeout": 900, "run_at_startup": False},
        ),
    ),
    permissions=(
        # Printix ticket registry (ADR-0060). Only superusers with two-step sign-in
        # reach the routes; a role holding this key does not reach them.
        PermissionDef(
            "ticketing.manage",
            f"{SCANNER_APP_NAME} ticket registry: events, ticket import, gate pairings (superuser with two-step sign-in only)",
        ),
        # Printix organiser access (ADR-0060 amendment). The app key lets a person sign
        # in to the Printix app; the two organisation keys are held per organisation.
        PermissionDef("app.ticketing.access", f"Sign in to {SCANNER_APP_NAME}"),
        PermissionDef(
            "ticketing.events.manage",
            f"{SCANNER_APP_NAME}: set up events, import tickets, void and restore tickets, close events and read them",
            binding="organisation",
            entitlement="ticketing",
        ),
        PermissionDef(
            "ticketing.gates.manage",
            f"{SCANNER_APP_NAME}: make, list and cancel gate QR codes and read the live summary",
            binding="organisation",
            entitlement="ticketing",
        ),
        PermissionDef(
            "ticketing.team.manage",
            f"Give organisation members {SCANNER_APP_NAME} roles you hold yourself",
            binding="organisation",
            entitlement="ticketing",
        ),
    ),
)
