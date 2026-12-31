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
        Mount("baseline.job_roles", "src.baseline.job_roles_router:router"),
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
        # Split from hr.setup.manage (#4134): a same-department grade change on the
        # staff record; copied to every holder of hr.setup.manage by migration
        # hremploymentgrade20261227.
        PermissionDef(
            "hr.employment.grade",
            "Change a staff member's grade within their department in the organisation you administer (a move to another department needs hr.employment.transfer)",
        ),
        # Turning self-approval on or distinct approvers off weakens who may approve
        # leave and other requests (#3905). In no default role: a superuser holds it
        # implicitly, anyone else is given it on a role by hand. Also needs a step-up.
        PermissionDef(
            "hr.approval_policy.weaken",
            "Let people approve their own requests, or let one person approve at several stages, in the organisation you administer (also needs a fresh two-step check)",
        ),
        PermissionDef(
            "hr.catalogue.apply",
            "Import the missing GMS reference data (grades, approval policies, workflow templates) for a department",
        ),
        # Was superuser-only (#3424 B2). A superuser holds every global key; no default
        # role holds this one. A non-superuser holder needs an MFA session and a fresh step-up (read needs only the MFA session).
        PermissionDef(
            "wxproducts.access.manage",
            "Choose which GMS grades may author each weather product (needs two-step sign-in and a fresh step-up)",
            risk="elevated",
        ),
    ),
)
