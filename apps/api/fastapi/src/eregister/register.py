"""What the eregister module adds to the app (ADR-0031 manifest).

Import paths only: ``src.database`` reads this file (see
``src/domain_manifest.py``).
"""

from src.domain_manifest import Domain, Mount, PermissionDef, WorkerJob

DOMAIN = Domain(
    name="eregister",
    mounts=(Mount("eregister.eregister", "src.eregister.router:router"),),
    permissions=(
        # eRegister
        PermissionDef(
            "eregister.observe",
            "Record register observations and read the register (the observer)",
        ),
        PermissionDef(
            "eregister.send",
            "Read the register and its send history (hand sends need the email and publish keys)",
        ),
        PermissionDef(
            "eregister.qc",
            "Read the register and review a whole day at once (QC)",
        ),
        # Actions split from the keys above (#3424); every holder got them.
        PermissionDef(
            "eregister.observations.accept",
            "Accept a register observation (acceptance sends it to WIS2 and email)",
        ),
        PermissionDef("eregister.observations.reject", "Reject a register observation"),
        PermissionDef(
            "eregister.observations.reopen",
            "Reopen an accepted or rejected register observation",
        ),
        PermissionDef(
            "eregister.observations.review",
            "Record a review of another observer's register observation",
        ),
        PermissionDef(
            "eregister.observations.correct",
            "Save a correction that supersedes a register observation",
        ),
        PermissionDef(
            "eregister.observations.email", "Email a register observation by hand"
        ),
        PermissionDef(
            "eregister.observations.publish",
            "Queue a register observation for WIS2 by hand",
        ),
        PermissionDef(
            "eregister.bufr.override",
            "Let a failed BUFR check of another observer's observation be sent anyway",
        ),
        PermissionDef(
            "eregister.stations.manage",
            "Add and edit register stations and change their pressure settings",
        ),
        PermissionDef(
            "eregister.stations.sending",
            "Turn the WIS2 and email sends on approval on or off for a station",
        ),
        PermissionDef(
            "eregister.days.review",
            "Mark every observation of a station day as reviewed at once",
        ),
        PermissionDef(
            "eregister.observations.export",
            "Download register observations as CSV or JSON for a date range (no observer initials)",
        ),
        PermissionDef(
            "eregister.qms.read",
            "Read the GMS quality targets measured from the register (QMS metrics)",
        ),
        PermissionDef(
            "eregister.qc_limits.read",
            "Read the automatic value-check limits and the values they flagged",
        ),
        PermissionDef(
            "eregister.missing_hours.read",
            "Read which hours of a station are recorded, sent, late or missing",
        ),
        PermissionDef(
            "eregister.missing_hours.recover",
            "Check a missing hour of a station and queue its accepted SYNOP for WIS2",
        ),
        PermissionDef(
            "eregister.qc_limits.set",
            "Set the automatic value-check limits per element and station",
        ),
    ),
    # Its feed in the staff freshness report (monitoring imports no eRegister code).
    registrations=(
        "src.eregister.audit",
        "src.eregister.monitoring_feed",
        # A waiting observation email is dropped once its report is replaced.
        "src.eregister.mail_check",
        # Approved MBIA days for forecast verification (#4102).
        "src.eregister.verification_source",
        # Hours done and the newest METAR for the Met Office shift handover.
        "src.eregister.shift_source",
    ),
    # Imported at worker startup so a broken publisher stops the worker early.
    worker_modules=("src.eregister.publisher",),
    jobs=(
        # Observations queued for wis2box (retries live on the row).
        WorkerJob(
            "src.eregister.jobs:send_wis2_publications", cron={"second": {20, 50}}
        ),
        # Advisory METAR cross-check against the Aviation Weather Center (#2424), at
        # :07 and :37 so it sees each hour's report once AWC has posted it.
        WorkerJob(
            "src.eregister.jobs:crosscheck_awc_metars",
            cron={"minute": {7, 37}, "timeout": 60},
        ),
        # Is each approved hour on WMO's network? Behind a flag, off by default (#4756).
        WorkerJob(
            "src.eregister.jobs:check_network_seen",
            cron={"minute": {3, 13, 23, 33, 43, 53}, "timeout": 240},
        ),
    ),
    # Time-based GMS notifications, every five minutes (run_gms_notification_sweeps).
    notification_sweeps=("src.eregister.gms_sweeps:run",),
)
