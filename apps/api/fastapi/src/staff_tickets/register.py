"""What the staff tickets add to the app (ADR-0031 manifest).

Import paths only: ``src.database`` reads this file (see ``src/domain_manifest.py``).
"""

from src.domain_manifest import Domain, Mount, PermissionDef, WorkerJob

DOMAIN = Domain(
    name="staff_tickets",
    schemas=("staff_tickets",),
    model_modules=("src.staff_tickets.models",),
    registrations=("src.staff_tickets.notifications",),
    mounts=(Mount("staff_tickets.staff_tickets", "src.staff_tickets.router:router"),),
    jobs=(
        WorkerJob(
            "src.staff_tickets.jobs:remove_old_staff_tickets",
            cron={"hour": {4}, "minute": {35}},
        ),
    ),
    # One key for each team. Reporting needs none: every employed person can.
    permissions=(
        PermissionDef(
            "staff_tickets.computers.handle",
            "Tickets: handle what staff report about computers and phones",
        ),
        PermissionDef(
            "staff_tickets.other.handle",
            "Tickets: sort what staff report under Something else",
        ),
    ),
)
