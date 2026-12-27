"""What the transport module adds to the app (ADR-0031 manifest).

Routers and permission keys so far (#2873): its models and registrations
are still wired in ``src/database.py``.
Import paths only: ``src.database`` reads this file (see
``src/domain_manifest.py``).
"""

from src.domain_manifest import Domain, EventDef, Mount, PermissionDef, WorkerJob

DOMAIN = Domain(
    name="transport",
    mounts=(Mount("transport.transport", "src.transport.router:router"),),
    events=tuple(
        EventDef(f"transport.run.{what}", "src.transport.runs.events:RunEvent")
        for what in ("started", "stop.reached", "ended")
    ),
    jobs=(
        # Takes the people out of old runs; does nothing until switched on.
        WorkerJob(
            "src.transport.jobs:remove_people", cron={"hour": {4}, "minute": {20}}
        ),
        WorkerJob(
            "src.transport.jobs:purge_check_in_undos",
            cron={"hour": {4}, "minute": {25}},
        ),
    ),
    # Deletes the person's saved stop and check-ins.
    account_deletion=("src.transport.account_deletion:on_account_deleted",),
    worker_modules=("src.transport.outbox_handlers",),
    permissions=(
        # Transport — staff bus service (admin portal, driver app, staff app)
        # Sign-in to apps/pwa/bus (ADR-0079, #2894); held through bus-member.
        PermissionDef("app.bus.access", "Sign in to the Bus app"),
        PermissionDef("transport.view", "View the bus admin portal"),
        PermissionDef("transport.ride", "Register for and ride the staff bus"),
        PermissionDef("transport.drive", "Operate runs in the bus driver app"),
        PermissionDef(
            "transport.timetable.manage",
            "Edit routes, stops and timetable drafts",
        ),
        PermissionDef(
            "transport.timetable.publish",
            "Publish a timetable draft with an effective date",
        ),
        PermissionDef(
            "transport.fleet.manage", "Manage buses, drivers and inspections"
        ),
        PermissionDef(
            "transport.dispatch.manage", "Assign buses and drivers to runs; cancel runs"
        ),
        PermissionDef(
            "transport.riders.approve", "Approve or suspend rider registrations"
        ),
        PermissionDef(
            "transport.reports.manage", "Triage and resolve bus incident reports"
        ),
        PermissionDef("transport.alerts.post", "Post and end bus service alerts"),
        PermissionDef(
            "transport.analytics.view",
            "View bus analytics and the contractor scorecard",
        ),
    ),
)
