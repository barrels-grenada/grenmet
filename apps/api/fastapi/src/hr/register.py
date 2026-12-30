"""What the hr module adds to the app (ADR-0031 manifest).

Import paths only: ``src.database`` reads this file (see
``src/domain_manifest.py``).
"""

from src.domain_manifest import Domain, Mount, PermissionDef, WorkerJob

DOMAIN = Domain(
    name="hr",
    schemas=("hr",),
    model_modules=(
        "src.hr.absentee.models",
        "src.hr.dailystatus.models",
        "src.hr.exchange.models",
        "src.hr.leave.models",
        "src.hr.models",
        "src.hr.read_sign.models",
        "src.hr.roster.models",
        "src.hr.signatures.models",
        "src.hr.timesheet.models",
        "src.hr.training.models",
        "src.hr.workflow.models",
    ),
    # The GMS duty roster that staff notifications ask (notifications.gms hook).
    # The bootstrap defaults baseline seeds (src.baseline.setup_hooks): GAA pay
    # items and each department's default approval workflows.
    registrations=(
        "src.hr.audit",
        "src.hr.notifications",
        "src.hr.roster.duty",
        "src.hr.baseline_setup",
        # Public holidays for the bus calendar (src.public_holidays hook).
        "src.hr.roster.public_holiday_source",
        # Shift hours for the Met Office shift handover (src.shift_records hook).
        "src.hr.roster.shift_source",
    ),
    # Account deletion step (src/auth/account_deletion.py): HR personal details are cleared (ADR-0058 section 7).
    account_deletion=("src.hr.account_deletion:on_account_deleted",),
    mounts=(
        Mount("hr.profile", "src.hr.routers.profile:router"),
        Mount("hr.workflow", "src.hr.workflow.router:router"),
        Mount("hr.roster", "src.hr.roster.router:router"),
        Mount("hr.calendar", "src.hr.calendar.router:router"),
        Mount("hr.timesheet", "src.hr.timesheet.router:router"),
        Mount("hr.clock", "src.hr.attendance.clock_router:router"),
        Mount("hr.attendance", "src.hr.attendance.router:router"),
        Mount("hr.terminal", "src.hr.attendance.terminal_router:router"),
        Mount("hr.payroll", "src.hr.payroll.router:router"),
        Mount("hr.training", "src.hr.training.router:router"),
        Mount("hr.read_sign", "src.hr.read_sign.router:router"),
        Mount("hr.signatures", "src.hr.signatures.router:router"),
        Mount("hr.leave", "src.hr.leave.router:router"),
        Mount("hr.absentee", "src.hr.absentee.router:router"),
        Mount("hr.exchange", "src.hr.exchange.router:router"),
        Mount("hr.dailystatus", "src.hr.dailystatus.router:router"),
        Mount("hr.parking", "src.hr.parking.router:router"),
        Mount("hr.documents", "src.hr.documents.router:router"),
        Mount("hr.dashboard", "src.hr.dashboard.router:router"),
        # HR setup leave balances, under /hr/setup/staff (moved from baseline, #2873).
        Mount("hr.staff_balances", "src.hr.leave.opening_balances_router:router"),
        # HR Setup > Workflows (moved from baseline governance, #2873).
        Mount("hr.workflow_setup", "src.hr.workflow.setup_router:router"),
    ),
    permissions=(
        # HR — employment & profile
        PermissionDef("hr.employment.manage", "Manage employment records"),
        # Split from hr.employment.manage (#3424, D3); every holder gets them.
        PermissionDef(
            "hr.employment.transfer",
            "Move a person to another department (ends their roles there; needs hr.employment.manage too)",
        ),
        PermissionDef(
            "hr.employment.end",
            "End or pause employment: set, move or clear an end date, or change the status (needs hr.employment.manage too)",
        ),
        # Split from hr.employment.manage (#3424); every holder gets it.
        PermissionDef(
            "hr.profile_photo.remove",
            "Remove an unsuitable profile photo of a person you manage in HR",
        ),
        # Split from user.manage (#3424, D2); copies its risk.
        PermissionDef(
            "hr.departments.manage",
            "Create and rename departments in the organisation you administer",
            risk="privileged",
        ),
        # Was superuser-only (#3424). A superuser holds every global key.
        PermissionDef(
            "hr.organisations.create",
            "Register an employer organisation in HR",
            risk="elevated",
        ),
        # Were superuser-only (#3424). A superuser holds every global key; no
        # default role holds these, so nobody gains access by this change.
        PermissionDef(
            "hr.organisations.update",
            "Rename an employer organisation in HR; also reads that organisation's change history",
            risk="elevated",
        ),
        PermissionDef(
            "hr.workflows.read",
            "Read the approval workflow stages and assignees of the organisations you belong to",
            risk="elevated",
        ),
        PermissionDef(
            "hr.workflows.manage",
            "Replace approval workflow stages and assignees of the organisations you belong to (weakening approval rules still needs hr.approval_policy.weaken)",
            risk="elevated",
        ),
        # HR — department calendar
        PermissionDef("calendar.view", "View the department calendar"),
        PermissionDef(
            "calendar.event.create",
            "Add an entry to the department calendar (author may edit their own)",
        ),
        PermissionDef(
            "calendar.manage",
            "Edit or cancel any department calendar entry, not only your own",
        ),
        # HR — roster
        PermissionDef("roster.view", "View rosters"),
        PermissionDef("roster.manage", "Create and manage rosters"),
        # Split from roster.manage (#3424, D4); every holder gets them.
        PermissionDef(
            "roster.period.publish", "Publish a draft roster period to staff"
        ),
        PermissionDef("roster.period.close", "Close a published roster period"),
        # Split from roster.manage (#3424). Shift types and public holidays are shared
        # by every organisation, so these work only through a grant without a scope
        # (roster/service.require_shared_catalogue).
        PermissionDef(
            "roster.shift_types.manage",
            "Add, edit and retire the shift types every organisation shares (only as a platform-wide grant)",
        ),
        PermissionDef(
            "roster.holidays.manage",
            "Add and edit the public holidays every organisation shares (only as a platform-wide grant; seeing the list needs roster.view)",
        ),
        PermissionDef(
            "roster.holidays.remove",
            "Remove a public holiday every organisation shares (only as a platform-wide grant; seeing the list needs roster.view)",
        ),
        PermissionDef("roster.import", "Import rosters from CSV"),
        # Split from roster.manage (#3424); every holder gets them.
        PermissionDef(
            "attendance.sites.manage",
            "List, create, rotate and deactivate clock points (needs roster.manage too)",
        ),
        PermissionDef(
            "attendance.terminals.manage",
            "Map terminal device users, import and reprocess terminal punches (needs roster.manage too)",
        ),
        PermissionDef("roster.rules.manage", "Edit roster rules and union coverage"),
        # HR — timesheet
        PermissionDef("timesheet.submit.self", "Submit own timesheet"),
        PermissionDef(
            "timesheet.submit.proxy", "Submit a timesheet on behalf of another"
        ),
        PermissionDef("timesheet.approve", "Approve timesheets"),
        PermissionDef(
            "timesheet.review.reject",
            "Reject a timesheet at its approval stage (split from timesheet.approve, #3424)",
        ),
        PermissionDef(
            "timesheet.review.return",
            "Return a timesheet to its author for changes (split from timesheet.approve, #3424)",
        ),
        PermissionDef(
            "attendance.punches.approve",
            "Approve a pending phone clock punch (split from timesheet.approve, #3424)",
        ),
        PermissionDef(
            "attendance.punches.reject",
            "Reject a pending phone clock punch (split from timesheet.approve, #3424)",
        ),
        PermissionDef(
            "timesheet.read.department", "Read timesheets across a department"
        ),
        # HR — payroll inputs (quantities only; HrPlus stays the payroll of record).
        # Granted to no default role: nobody gains access until the owner assigns them.
        PermissionDef(
            "hr.payroll.read.department",
            "Read payroll input quantities for employees in assigned departments",
        ),
        PermissionDef(
            "hr.payroll.prepare",
            "Prepare pay periods: compute quantities, add manual lines, submit (organisation-wide)",
        ),
        PermissionDef(
            "hr.payroll.approve",
            "Approve or return pay periods prepared by someone else; needs two-step verification",
        ),
        PermissionDef(
            "hr.payroll.export",
            "Export approved payroll inputs as CSV; needs two-step verification",
        ),
        PermissionDef(
            "hr.payroll.rates.manage",
            "Set dated pay rates and basic pay (organisation-wide); needs two-step verification",
        ),
        PermissionDef(
            "hr.payroll.tables.confirm",
            "Confirm tax, social insurance and deduction tables someone else created; needs two-step verification",
        ),
        PermissionDef(
            "hr.payroll.read.self",
            "See and confirm your own payroll records and issued payslips",
        ),
        PermissionDef(
            "hr.payroll.read.amounts",
            "See pay amounts, rates and basic pay (organisation-wide only)",
        ),
        # HR — leave
        PermissionDef("leave.request.create.self", "Create own leave request"),
        PermissionDef("leave.request.action", "Approve/reject leave requests"),
        # HR — absentee
        PermissionDef("absentee.report.create", "Create absentee reports"),
        PermissionDef(
            "absentee.report.read.department",
            "Read absentee reports across a department",
        ),
        # HR — shift exchange
        PermissionDef(
            "shift_swap.request.create.self", "Create own shift swap request"
        ),
        PermissionDef(
            "shift_swap.request.action", "Approve/reject shift swap requests"
        ),
        # HR — daily status report
        PermissionDef("status.report.create", "Create daily status reports"),
        PermissionDef("status.report.read", "Read daily status reports"),
        # HR — parking permit
        PermissionDef("parking.permit.create", "Create parking permit applications"),
        PermissionDef("parking.permit.issue", "Issue parking decals"),
        PermissionDef(
            "parking.permit.read.department", "Read parking permits across a department"
        ),
        PermissionDef(
            "hr.training.manage", "Record and archive employee training history"
        ),
        PermissionDef(
            "hr.training.read.department",
            "Read training history within assigned departments",
        ),
        # The training a department or position needs (#1890).
        PermissionDef(
            "hr.training_requirements.set",
            "Say which training a department or position needs and how long it counts",
        ),
        PermissionDef(
            "hr.training_requirements.remove",
            "Stop requiring a training of a department or position",
        ),
        # The lessons colleagues teach each other (#1890).
        PermissionDef(
            "hr.training_course.set",
            "Set the lessons of a department and the paths of people through them",
        ),
        PermissionDef(
            "hr.training_course.remove", "End a lesson or a path of a department"
        ),
        PermissionDef(
            "hr.training_levels.record",
            "Record how far somebody came in a lesson, and who may teach it",
        ),
        PermissionDef(
            "hr.training_levels.withdraw", "Withdraw a wrongly recorded lesson level"
        ),
        # HR — read and sign (#1890)
        PermissionDef(
            "hr.read_sign.publish",
            "Put out a document, or a new version of one, that staff must read and confirm",
        ),
        PermissionDef(
            "hr.read_sign.withdraw",
            "Withdraw a document that staff were asked to read and confirm",
        ),
        PermissionDef(
            "hr.read_sign.read",
            "See who has and has not confirmed a document, within assigned departments",
        ),
        PermissionDef(
            "hr.read_sign.remind",
            "Remind people who have not confirmed a document, within assigned departments",
        ),
        # HR — employee documents
        PermissionDef("hr.document.create", "Upload employee documents"),
        PermissionDef(
            "hr.document.read.department", "Read employee documents across a department"
        ),
        PermissionDef(
            "hr.document.read.restricted",
            "Read restricted employee documents (medical, disciplinary, appraisal)",
        ),
        PermissionDef("hr.document.manage", "Correct or archive any employee document"),
        # HR — workflow engine
        PermissionDef("workflow.template.manage", "Manage workflow templates"),
        PermissionDef("workflow.template.view", "View workflow templates"),
        PermissionDef("workflow.instance.action", "Act on workflow instances"),
        PermissionDef("workflow.instance.view", "View workflow instances"),
    ),
    jobs=(
        # Employment past its last day ends (roles with it), 00:10 Grenada (UTC-4);
        # idempotent. Access already stops on the date through the read-time gate.
        WorkerJob(
            "src.hr.jobs:end_due_employment_records", cron={"hour": 4, "minute": 10}
        ),
        # Former staff date of birth and address, 6 years after employment ends
        # (#1431), 03:50 UTC; idempotent and batched.
        WorkerJob(
            "src.hr.jobs:clear_former_staff_personal_details",
            cron={"hour": 3, "minute": 50},
        ),
    ),
)
