"""What the janitorial module adds to the app (ADR-0031 manifest).

Routers and permission keys so far (#2873): its models and registrations
are still wired in ``src/database.py``.
Import paths only: ``src.database`` reads this file (see
``src/domain_manifest.py``).
"""

from src.domain_manifest import Domain, EventDef, Mount, PermissionDef, WorkerJob

DOMAIN = Domain(
    name="janitorial",
    mounts=(Mount("janitorial.janitorial", "src.janitorial.router:router"),),
    # The notification for a new problem report (``notifications.py``).
    registrations=("src.janitorial.notifications",),
    # Published after the janitorial commit (``events.py``).
    events=(
        EventDef("janitorial.visit_recorded", "src.janitorial.events:VisitRecorded"),
        EventDef(
            "janitorial.problem_reported", "src.janitorial.events:ProblemReported"
        ),
    ),
    # Unattached photo uploads, hourly at :40 (#3590); see photo_sweep.py.
    jobs=(
        WorkerJob("src.janitorial.jobs:sweep_janitor_photos", cron={"minute": {40}}),
    ),
    permissions=(
        # Janitorial — cleaning programme (admin portal, janitor app). Where a user
        # may act is further limited by building grants (src/janitorial/access.py).
        PermissionDef("janitorial.view", "View the janitorial admin portal"),
        PermissionDef(
            "janitorial.catalogue.manage",
            "Edit cleaning buildings, sections, areas and tasks",
        ),
        PermissionDef(
            "janitorial.staff.manage", "Manage the cleaning contractor and staff list"
        ),
        PermissionDef(
            "janitorial.shifts.manage", "Manage shift patterns, zones and staff rosters"
        ),
        PermissionDef(
            "janitorial.scope.manage",
            "Grant buildings to supervisors; act on every building; link contractors "
            "to organisations and set a site's client organisation and contractor links",
            # Holders choose which organisation's members read the proof photos
            # (PUT /contractors/{id}/organisation) and which organisation is a
            # site's client (PUT /sites/{id}/client): two-step sign-in (ADR-0080).
            risk="elevated",
        ),
        PermissionDef("janitorial.work", "Record cleaning work in the janitor app"),
        # Opens the photo a cleaner attached to an area visit (#2892). Global key held
        # by no role by default; whoever manages global roles decides who may see
        # visit photos.
        PermissionDef(
            "janitorial.visit_photos.open",
            "Open the photos cleaners attach to area visits, in granted buildings",
            # Controls who sees proof photos, like janitorial.scope.manage.
            risk="elevated",
        ),
        # API key scopes every platform product has (ADR-0029): janitorial is one.
        PermissionDef(
            "janitorial.read",
            "API key: read Barrels Janitor data",
            binding="organisation",
            entitlement="janitorial",
        ),
        PermissionDef(
            "janitorial.write",
            "API key: change Barrels Janitor data",
            binding="organisation",
            entitlement="janitorial",
        ),
        # Organisation key of the contractor's organisation (#2892): who may read the
        # photo proof its cleaners upload.
        PermissionDef(
            "janitorial.photos.read",
            "Janitor: read the photo proof the organisation's cleaners upload",
            binding="organisation",
            entitlement="janitorial",
        ),
        # Sign-in to apps/pwa/janitor (ADR-0079, #2891); held through janitor-member.
        PermissionDef("app.janitor.access", "Sign in to the Janitor app"),
    ),
)
