"""What the baseline module adds to the app (ADR-0031 manifest).

Routers and permission keys so far (#2873): its models and registrations
are still wired in ``src/database.py``.
Import paths only: ``src.database`` reads this file (see
``src/domain_manifest.py``).
"""

from src.domain_manifest import Domain, Mount, PermissionDef

DOMAIN = Domain(
    name="baseline",
    mounts=(
        Mount("baseline.staff_setup", "src.baseline.router:router"),
        Mount("baseline.organisation_setup", "src.baseline.router:setup_router"),
        Mount("baseline.registration_setup", "src.baseline.router:registration_router"),
        Mount("baseline.governance", "src.baseline.governance_router:router"),
        Mount(
            "baseline.governance_catalogue",
            "src.baseline.governance_router:catalogue_router",
        ),
    ),
    permissions=(
        # HR setup (baseline routes). Held by an organisation's HR admins, and used for
        # that organisation only (issue #1080); superusers keep every organisation.
        PermissionDef(
            "hr.setup.manage",
            "Set up HR for the organisation you administer: staff onboarding, grades, approval policies, leave balances and the GMS catalogue",
        ),
        # Split out of hr.setup.manage (#3424): one key per action, granted to every
        # holder of hr.setup.manage (default roles and migration hrsetupsplits20261211).
        PermissionDef(
            "hr.staff.offboard",
            "Offboard a staff member in the organisation you administer: invalidate the credential and revoke access",
        ),
        PermissionDef(
            "hr.staff.approve_registration",
            "Approve a verified staff registration in the organisation you administer (also needed to add a staff member in one step)",
        ),
        # Read side of the staff list and record on hr.barrels.gd (#3790); copied to
        # every holder of hr.setup.manage by migration hrstaffread20261218.
        PermissionDef(
            "hr.staff.read",
            "View the staff list and staff records of the organisation you administer (names, account email, employee number, department, grade, supervisor, employment type, service, probation and end dates, status, staff card number, service-details notes, account status flags); each read is audited",
            audit_reads=True,
        ),
        PermissionDef(
            "hr.catalogue.apply",
            "Import the missing GMS reference data (grades, approval policies, workflow templates) for a department",
        ),
    ),
)
