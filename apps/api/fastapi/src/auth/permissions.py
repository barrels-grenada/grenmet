"""Permission catalogue and default roles.

Each module declares the permission keys it owns in its manifest
(``src/<module>/register.py``, ``Domain.permissions``); ``PERMISSIONS`` collects
them from the registered manifests (``src.domains.permission_catalogue``), so a
module left out of ``DOMAINS`` takes its keys with it (#2883, ADR-0078).

Authorization matches on ``Permission.key`` only (see ``src/auth/policy.py``); the
``action`` / ``entity`` / ``access`` columns on the row are descriptive metadata
derived from the key. Every permission string used anywhere in the code (via
``require_permission(..., permission_key=...)``) MUST appear in ``PERMISSIONS`` —
``tests/auth/test_permission_registry.py`` enforces this, and
``tests/test_permission_manifests.py`` that one module declares each key.

Seeders are idempotent and run from ``init_db`` / ``init_db_async`` (prestart path).
"""

from __future__ import annotations

from collections.abc import Sequence

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Session, selectinload

from src.auth.constants import SCANNER_APP_NAME
from src.auth.models import Permission, Role
from src.domain_manifest import PermissionDef
from src.domains import DOMAINS, declared_domains, permission_catalogue
from src.setup_steps import SetupStep

# --- Permission catalogue (declared by each module's manifest) ------------------

# Active: the keys of the modules registered in DOMAINS. Seeding, the API-key
# scopes and the staff operations keys use these.
PERMISSIONS: tuple[PermissionDef, ...] = permission_catalogue(DOMAINS)
# Declared: every manifest on disk, switched on or not. Bindings come from here so
# a switched-off module's organisation keys stay denied by the global checks, the
# staff role editor and the role guard (fail closed).
DECLARED_PERMISSIONS: tuple[PermissionDef, ...] = permission_catalogue(
    declared_domains()
)

ALL_PERMISSION_KEYS: frozenset[str] = frozenset(p.key for p in PERMISSIONS)
EVENTS_OPS_KEYS: tuple[str, ...] = tuple(
    p.key for p in PERMISSIONS if p.key.startswith("events.ops.")
)
ORGANISATION_BOUND_KEYS: frozenset[str] = frozenset(
    p.key for p in DECLARED_PERMISSIONS if p.binding == "organisation"
)
# Each declared key's entitlement (ADR-0080): what an organisation must have switched
# on for the key to resolve. Declared in the manifest, defaulting to the first segment.
ENTITLEMENT_OF_KEY: dict[str, str] = {
    p.key: p.entitlement_key for p in DECLARED_PERMISSIONS
}

# Keys whose holders must sign in with two-step verification (ADR-0080, S1): every
# key declared ``elevated`` or ``privileged``. Read from the declared manifests, not
# only the registered ones, so switching a module off never drops a requirement.
# ``auth.privileged_mfa`` enforces it; today it is the six keys that module used to
# list by hand (``tests/auth/test_two_step_keys.py`` proves the equality).
TWO_STEP_PERMISSION_KEYS: tuple[str, ...] = tuple(
    p.key for p in DECLARED_PERMISSIONS if p.risk != "standard"
)


# Keys whose routes bound the action by the assignment's scope themselves (#4255):
# a DEPARTMENT or SELF assignment of one of these passes ``has_permission`` and the
# route then limits it to the department, the organisation or the person
# (``permitted_departments``, ``require_organisation_permission``,
# ``can_act_on_user``, the HR access modules, ``require_setup_organisation``,
# ``require_organisation_wide``, stores ``scoped_departments``; the budget deputy's key
# opens only requests that name the person). Every other key is
# organisation-wide: a scoped assignment of it grants nothing through
# ``has_permission`` / ``require_permission`` / ``can``. An explicit list on purpose:
# ``tests/auth/test_scoped_grants_strict.py`` pins it, so a new entry is a deliberate
# edit that must show its route reads the scope. Platform-wide keys (``user.read.all``,
# ``user.username.change``, ``user.date_of_birth.*``, ``user.support.manage``,
# ``hr.organisations.create``, ``app.*.access`` but ``account``, ``stores.view``)
# are not listed. ``app.account.access`` is held through the SELF ``account-member`` role.
SCOPE_BOUNDED_KEYS: frozenset[str] = frozenset(
    {
        "absentee.report.create",
        "absentee.report.read.department",
        "app.account.access",
        "attendance.punches.approve",
        "attendance.punches.reject",
        "attendance.sites.manage",
        "attendance.terminals.manage",
        "calendar.event.create",
        "calendar.manage",
        "calendar.view",
        "hr.approval_policy.weaken",
        "hr.catalogue.apply",
        "hr.departments.manage",
        "hr.document.create",
        "hr.document.manage",
        "hr.document.read.department",
        "hr.employment.end",
        "hr.employment.grade",
        "hr.employment.manage",
        "hr.employment.transfer",
        "hr.payroll.approve",
        "hr.payroll.export",
        "hr.payroll.prepare",
        "hr.payroll.rates.manage",
        "hr.payroll.read.amounts",
        "hr.payroll.read.department",
        "hr.payroll.read.self",
        "hr.payroll.tables.confirm",
        "hr.profile_photo.remove",
        "hr.read_sign.publish",
        "hr.read_sign.read",
        "hr.read_sign.remind",
        "hr.read_sign.withdraw",
        "hr.setup.manage",
        "hr.staff.approve_registration",
        "hr.staff.offboard",
        "hr.staff.read",
        "hr.training.manage",
        "hr.training.read.department",
        "hr.training_course.remove",
        "hr.training_course.set",
        "hr.training_levels.record",
        "hr.training_levels.withdraw",
        "hr.training_requirements.remove",
        "hr.training_requirements.set",
        "leave.request.action",
        "leave.request.create.self",
        "parking.permit.create",
        "parking.permit.issue",
        "parking.permit.read.department",
        "roster.import",
        "roster.manage",
        "roster.period.close",
        "roster.period.publish",
        "roster.rules.manage",
        "roster.view",
        "shift_swap.request.action",
        "shift_swap.request.create.self",
        "status.report.create",
        "status.report.read",
        "stores.approve",
        "stores.budget_request.approve_director",
        "stores.budget_request.approve_manager",
        "stores.budget_request.read",
        "stores.budget_request.read_as_deputy",
        "stores.budget_request.submit",
        "stores.budget_request.write",
        "stores.manage",
        "stores.request",
        "timesheet.approve",
        "timesheet.read.department",
        "timesheet.review.reject",
        "timesheet.review.return",
        "timesheet.submit.proxy",
        "timesheet.submit.self",
        "user.accounts.create",
        "user.accounts.deactivate",
        "user.manage",
        "user.roles.assign",
        "user.sign_in_setup.issue",
        "workflow.instance.action",
        "workflow.instance.view",
        "workflow.template.manage",
        "workflow.template.view",
    }
)

# Keys whose service checks read the assignment scope although the key is not in
# ``SCOPE_BOUNDED_KEYS`` (#4255): ``_organisation_assignment_grants`` needs an ALL
# assignment when no department is named (``require_organisation_permission``). A
# role holding one of them is never widened to ALL scope by Add Staff or the scope
# migration, because that would grant new power. Pinned by
# ``tests/auth/test_scoped_grants_strict.py``.
SCOPE_READING_KEYS: tuple[str, ...] = (
    "auth.roles.read",
    "notifications.manage",
    "notifications.notice.send",
)

# The single-action keys split from ``user.manage`` (#3424, D2). Every default role
# holding ``user.manage`` holds them, and migration usermanagesplits20261212 copies
# them to every existing role that holds it, so nobody gains or loses access.
USER_MANAGE_SPLIT_KEYS: tuple[str, ...] = (
    "user.accounts.create",
    "user.accounts.deactivate",
    "user.roles.assign",
    "user.sign_in_setup.issue",
    "hr.departments.manage",
)
# Single-action keys split from ``hr.employment.manage`` and ``roster.manage``
# (#3424, D3/D4). Holders of the broad key hold them in every default role, and
# migration hremploymentrostersplits20261217 copies them to existing roles.
EMPLOYMENT_SPLIT_KEYS: tuple[str, ...] = ("hr.employment.transfer", "hr.employment.end")
# Removing someone else's profile photo, split from ``hr.employment.manage`` (#3424).
# Held by every default role that holds the broad key; migration
# hrprofilephotoremove20270112 copies it to existing roles.
PROFILE_PHOTO_REMOVE_KEY = "hr.profile_photo.remove"
# Which training is needed (#1890): HR only. Department managers record training and
# remind people who have not confirmed a document, but do not decide what is required.
TRAINING_PLAN_KEYS: tuple[str, ...] = (
    "hr.training_requirements.set",
    "hr.training_requirements.remove",
)
# Lessons that colleagues teach each other (#1890): whoever records training, so HR and
# department managers; migration hrtraininglessonkeys20270115 copies them to existing
# roles. Somebody who can teach a lesson records colleagues without a key
# (``hr/training/levels.py``).
TRAINING_LESSON_KEYS: tuple[str, ...] = (
    "hr.training_course.set",
    "hr.training_course.remove",
    "hr.training_levels.record",
    "hr.training_levels.withdraw",
)
ROSTER_SPLIT_KEYS: tuple[str, ...] = ("roster.period.publish", "roster.period.close")
# Shift types and public holidays, shared by every organisation, split from
# ``roster.manage`` (#3424); migration rostersharedkeys20270113 copies them to existing
# roles. Only a grant without a scope reaches them, so they are not in
# ``SCOPE_BOUNDED_KEYS``, and the department authority roles (which always need a
# department appointment) could never use them and do not list them.
ROSTER_SHARED_SPLIT_KEYS: tuple[str, ...] = (
    "roster.shift_types.manage",
    "roster.holidays.manage",
    "roster.holidays.remove",
)
# Clock points and terminal punches, split from ``roster.manage`` (#3424); migration
# attendancekeysplits20270103 copies them to existing roles.
ATTENDANCE_SPLIT_KEYS: tuple[str, ...] = (
    "attendance.sites.manage",
    "attendance.terminals.manage",
)
# Single-action keys split from ``feature_flags.manage`` (#3424): read, write and
# delete. Holders of manage hold all three (migration featureflagkeysplits20261220
# copies existing roles).
FEATURE_FLAG_SPLIT_KEYS: tuple[str, ...] = (
    "feature_flags.flags.read",
    "feature_flags.flags.write",
    "feature_flags.flags.delete",
)
# Single-action keys split from ``timesheet.approve`` (#3424, D5): rejecting or
# returning a timesheet through its workflow, and approving or rejecting a phone clock
# punch. Every default role holding ``timesheet.approve`` holds them, and migration
# timesheetreviewsplits20261224 copies them to every existing role that holds it.
TIMESHEET_REVIEW_SPLIT_KEYS: tuple[str, ...] = (
    "timesheet.review.reject",
    "timesheet.review.return",
    "attendance.punches.approve",
    "attendance.punches.reject",
)
# Account-administration keys whose holders always need an authenticator and are
# never set up by another manager (sign-in setup ceiling, account security page).
USER_ADMIN_KEYS: tuple[str, ...] = ("user.manage", *USER_MANAGE_SPLIT_KEYS)


# --- Default roles -> permission bundles -----------------------------------------
# Names and bundles are sensible starting points; adjust to taste. Superusers
# (``User.is_superuser``) bypass all checks and need no role.

# eRegister actions split from the broad keys (#3424): any register key admitted
# the decisions, and ``eregister.send`` both hand sends, so each holder keeps them.
EREGISTER_DECISION_KEYS = (
    "eregister.observations.accept",
    "eregister.observations.reject",
    "eregister.observations.reopen",
    "eregister.observations.review",
    "eregister.observations.correct",
)
EREGISTER_SEND_KEYS = ("eregister.observations.email", "eregister.observations.publish")

WXPRODUCT_ACTION_KEYS = (
    "wxproducts.products.draft",
    "wxproducts.products.publish",
    "wxproducts.products.withdraw",
    "wxproducts.systems.create",
    "nhc.pulls.create",
    "nhc.points.sample",
)

DEFAULT_ROLES: dict[str, tuple[str, tuple[str, ...]]] = {
    # Admin console roles (ADR-0070). Granted to nobody on seeding; a superuser
    # grants them as plain role links.
    "console-developer": (
        "Barrels admin console: platform health, logs, API key reads and feature flags",
        (
            "app.barrels-admin.access",
            "platform.health.read",
            "platform.logs.read",
            "organisations.api_keys.read",
            "feature_flags.manage",
            *FEATURE_FLAG_SPLIT_KEYS,
        ),
    ),
    "console-staff": (
        "Barrels admin console: organiser moderation, people lookup, support and invoice reads",
        (
            "app.barrels-admin.access",
            "moderation.organisers.read",
            "moderation.organisers.decide",
            "user.read.all",
            "user.support.manage",
            "billing.invoice.read",
        ),
    ),
    # Read-only, for the automated staging checks (#4343): a CI account whose password
    # sits in a GitHub secret must hold no write, manage, decide, revoke or support key.
    "console-auditor": (
        "Barrels admin console: read-only people and audit log, for automated staging checks",
        (
            "app.barrels-admin.access",
            "user.read.all",
            "audit.entries.read",
        ),
    ),
    "console-admin": (
        "Barrels admin console: organisations, API keys, audit log and billing",
        (
            "app.barrels-admin.access",
            "organisations.platform.manage",
            "organisations.platform.read",
            "organisations.sites.manage",
            "organisations.api_keys.read",
            "organisations.api_keys.revoke",
            "audit.entries.read",
            "billing.manage",
        ),
    ),
    "hr-recorder": (
        "Record approved HR requests; no approval authority unless separately configured",
        (
            "workflow.instance.view",
            "workflow.instance.action",
            # A timesheet workflow stage: it could reject or return before the
            # split, so it keeps those two (not the phone-punch keys).
            "timesheet.review.reject",
            "timesheet.review.return",
        ),
    ),
    "staff": (
        "General staff self-service",
        (
            "leave.request.create.self",
            "timesheet.submit.self",
            "absentee.report.create",
            "shift_swap.request.create.self",
            "status.report.create",
            "parking.permit.create",
            "hr.document.create",
            "calendar.view",
            "calendar.event.create",
            "roster.view",
            "workflow.instance.view",
            # Any staff member may be named a co-approver on a colleague's
            # request; step-level named-user checks still restrict which steps
            # they can actually act on.
            "workflow.instance.action",
        ),
    ),
    "hr-supervisor": (
        "Department supervisor: approvals and department reads",
        (
            "timesheet.approve",
            *TIMESHEET_REVIEW_SPLIT_KEYS,
            "timesheet.read.department",
            "timesheet.submit.proxy",
            "leave.request.action",
            "absentee.report.read.department",
            "shift_swap.request.action",
            "status.report.read",
            "parking.permit.issue",
            "parking.permit.read.department",
            "hr.document.create",
            "hr.document.read.department",
            "hr.training.read.department",
            "hr.read_sign.read",
            "calendar.view",
            "calendar.event.create",
            "calendar.manage",
            "roster.view",
            "workflow.instance.action",
            "workflow.instance.view",
        ),
    ),
    "management": (
        "Management: second-tier approval above the department supervisor",
        (
            "timesheet.approve",
            *TIMESHEET_REVIEW_SPLIT_KEYS,
            "timesheet.read.department",
            "leave.request.action",
            "absentee.report.read.department",
            "shift_swap.request.action",
            "status.report.read",
            "parking.permit.issue",
            "parking.permit.read.department",
            "hr.document.create",
            "hr.document.read.department",
            "hr.training.read.department",
            "hr.read_sign.read",
            "calendar.view",
            "calendar.event.create",
            "calendar.manage",
            "roster.view",
            "workflow.instance.action",
            "workflow.instance.view",
        ),
    ),
    "hr-admin": (
        "HR administrator: full HR + workflow management",
        (
            "user.manage",
            *USER_MANAGE_SPLIT_KEYS,
            "auth.roles.read",
            "hr.employment.manage",
            *EMPLOYMENT_SPLIT_KEYS,
            PROFILE_PHOTO_REMOVE_KEY,
            "hr.setup.manage",
            "hr.staff.offboard",
            "hr.staff.approve_registration",
            "hr.staff.read",
            "hr.employment.grade",
            "hr.catalogue.apply",
            "hr.document.create",
            "hr.document.read.department",
            "hr.training.read.department",
            "hr.document.read.restricted",
            "hr.document.manage",
            "hr.training.manage",
            *TRAINING_LESSON_KEYS,
            *TRAINING_PLAN_KEYS,
            "hr.read_sign.remind",
            "hr.read_sign.read",
            "hr.read_sign.publish",
            "hr.read_sign.withdraw",
            "calendar.view",
            "calendar.event.create",
            "calendar.manage",
            "roster.view",
            "roster.manage",
            *ROSTER_SPLIT_KEYS,
            *ROSTER_SHARED_SPLIT_KEYS,
            *ATTENDANCE_SPLIT_KEYS,
            "roster.import",
            "roster.rules.manage",
            "timesheet.approve",
            *TIMESHEET_REVIEW_SPLIT_KEYS,
            "timesheet.read.department",
            "timesheet.submit.proxy",
            "leave.request.action",
            "absentee.report.read.department",
            "shift_swap.request.action",
            "status.report.read",
            "parking.permit.issue",
            "parking.permit.read.department",
            "workflow.template.manage",
            "workflow.template.view",
            "workflow.instance.action",
            "workflow.instance.view",
            "audit.view_sensitive",
            "notifications.manage",
        ),
    ),
    "department-manager": (
        "Explicit department manager appointment; ordinary staff delegation only",
        (),
    ),
    "department-assistant-manager": (
        "Explicit assistant manager appointment; same departmental authority as manager",
        (),
    ),
    "cap-author": (
        "CAP author: draft and submit alerts",
        (
            "cap.alert.create",
            "cap.alert.import",
            "cap.alert.escalate",
            "cap.alert.edit",
            "cap.alert.submit",
            "cap.alert.read",
        ),
    ),
    "cap-approver": (
        "CAP approver: approve submitted alerts",
        ("cap.alert.approve", "cap.alert.review", "cap.alert.read"),
    ),
    "cap-publisher": (
        "CAP publisher: publish approved alerts",
        (
            "cap.alert.publish",
            "cap.alert.cancel",
            "cap.alert.expire",
            "cap.dissemination.record",
            "cap.postevent.record",
            "cap.alert.read",
        ),
    ),
    "cap-duty-supervisor": (
        "CAP duty supervisor: may emergency-publish without approval (reason required, always audited)",
        (
            "cap.alert.create",
            "cap.alert.import",
            "cap.alert.escalate",
            "cap.alert.edit",
            "cap.alert.submit",
            "cap.alert.publish",
            "cap.alert.cancel",
            "cap.alert.expire",
            "cap.alert.publish_emergency",
            "cap.dissemination.record",
            "cap.postevent.record",
            "cap.alert.read",
        ),
    ),
    "cap-admin": (
        "CAP administrator: full alert lifecycle + settings",
        (
            "cap.alert.create",
            "cap.alert.import",
            "cap.alert.escalate",
            "cap.alert.edit",
            "cap.alert.submit",
            "cap.alert.approve",
            "cap.alert.review",
            "cap.alert.publish",
            "cap.alert.cancel",
            "cap.alert.expire",
            "cap.delivery.retry",
            "cap.dissemination.record",
            "cap.postevent.record",
            "cap.alert.read",
            "cap.integrations.manage",
            "cap.integrations.read",
            "cap.webhooks.manage",
            "cap.settings.read",
            "cap.settings.manage",
            "cap.areas.manage",
            "cap.library.manage",
            "cap.library.approve",
            "cap.feed.read",
            "cap.feed.manage",
            "cap.feed.delete",
        ),
    ),
    "gms-lead": (
        "GMS lead: edits the hazard library and impact-based matrix and approves alerts and library versions",
        (
            "cap.alert.read",
            "cap.alert.approve",
            "cap.alert.review",
            "cap.library.manage",
            "cap.library.approve",
            # Split from wxproducts.systems.manage (#3424). In the default role, not
            # LATE_BUNDLE_KEYS: the seeder would hand a late key to an existing
            # gms-lead that an organisation had already narrowed. Existing roles got
            # them from migration wxsystemsplits20261214, only where manage was held.
            "wxproducts.systems.merge",
            "wxproducts.systems.close",
            # Authoring action keys (#3424 B1), on top of the grade policy.
            *WXPRODUCT_ACTION_KEYS,
        ),
    ),
    # Held by the people who could author before the split (migration
    # wxproductactions20261217 assigns it); the grade policy is still required.
    "gms-forecast-author": (
        "GMS forecast author: drafts, publishes and withdraws weather products, starts tropical systems and runs NHC pulls and point sampling (grade access is also needed)",
        WXPRODUCT_ACTION_KEYS,
    ),
    "events-member": (
        "Barrels Events member: self-service sign-up grants only this role",
        ("app.events.access", "events.member.write"),
    ),
    "events-organiser": (
        "Barrels Events organiser: publishes and manages events",
        ("app.events.access", "events.member.write", "events.organiser.manage"),
    ),
    "events-moderator": (
        "Barrels Events moderator: handles reports and suggestions",
        ("app.events.access", "events.member.write", "events.moderate"),
    ),
    "events-staff-door": (
        "Barrels Events staff: door scanning for any organiser's event",
        ("app.events.access", "events.member.write", "events.ops.door"),
    ),
    "events-staff-till": (
        "Barrels Events staff: till sales for any organiser's event",
        ("app.events.access", "events.member.write", "events.ops.till"),
    ),
    "events-staff-refunds": (
        "Barrels Events staff: refunds and order cancels for any organiser's event",
        (
            "app.events.access",
            "events.member.write",
            "events.ops.refunds",
            "events.ops.cancel",
        ),
    ),
    "events-staff-manager": (
        "Barrels Events staff manager: door, till, settlement and listings for any organiser's event",
        (
            "app.events.access",
            "events.member.write",
            "events.ops.door",
            "events.ops.till",
            "events.ops.settlement",
            "events.ops.listings",
        ),
    ),
    "eregister-observer": (
        "eRegister observer: records the hourly observations",
        ("eregister.observe", *EREGISTER_DECISION_KEYS),
    ),
    "eregister-sender": (
        "eRegister: email observations and queue them for WIS2",
        ("eregister.send", *EREGISTER_DECISION_KEYS, *EREGISTER_SEND_KEYS),
    ),
    "eregister-qc": (
        "eRegister QC: duty or senior forecaster who accepts observations",
        (
            "eregister.qc",
            "eregister.send",
            *EREGISTER_DECISION_KEYS,
            *EREGISTER_SEND_KEYS,
            "eregister.bufr.override",
            "eregister.stations.manage",
            "eregister.stations.sending",
            "eregister.days.review",
        ),
    ),
    "weather-member": (
        "Weather website member: granted on first sign-in",
        ("app.weather.access",),
    ),
    "mbia-member": (
        "MBIA website member: granted on first sign-in",
        ("app.mbia.access",),
    ),
    "signal-member": (
        "Signal member: granted on first sign-in",
        ("app.signal.access",),
    ),
    "docs-member": (
        "Docs member: granted on first sign-in",
        ("app.docs.access",),
    ),
    "gmsdash-member": (
        "GMS Pro member: granted on first sign-in",
        ("app.gmsdash.access",),
    ),
    # Printix app access. Not self-service (no sign-up): a Barrels admin grants it.
    "ticketing-member": (
        f"{SCANNER_APP_NAME} app member: sign in to {SCANNER_APP_NAME}; organisation roles are separate",
        ("app.ticketing.access",),
    ),
    # Shop Keeper app access (ADR-0063). Not self-service: a Barrels admin grants it.
    "shopkeeper-member": (
        "Shop Keeper app member: sign in to Shop Keeper; business roles are separate",
        ("app.shopkeeper.access",),
    ),
    # Salesbus app access (ADR-0063, #2670). Not self-service: a Barrels admin grants it.
    "salesbus-member": (
        "Salesbus app member: sign in to Salesbus; business roles are separate",
        ("app.salesbus.access",),
    ),
    # Janitor app access (ADR-0079, #2891). Not self-service: an administrator grants
    # it. Sign-in only: the janitorial keys and building grants are separate.
    "janitor-member": (
        "Janitor app member: sign in to the Janitor app; janitorial roles are separate",
        ("app.janitor.access",),
    ),
    # Bus app access (ADR-0079, #2894). Not self-service: an administrator grants it.
    # Sign-in only: driving and riding need the transport roles.
    "bus-member": (
        "Bus app member: sign in to the Bus app; transport roles are separate",
        ("app.bus.access",),
    ),
    # Barrels Parking access. Not self-service; sign-in only.
    "carpark-member": (
        "Barrels Parking: sign in to the app; organisation roles are separate",
        ("app.carpark.access",),
    ),
    "bookings-member": (
        "Barrels Bookings member: granted on first sign-in",
        ("app.bookings.access",),
    ),
    "account-member": (
        "Barrels account member: granted on first sign-in",
        ("app.account.access",),
    ),
    "gmsdash-operator": (
        "GMS Pro operator: reads model guidance and decides organisation access requests",
        ("gmsdash.guidance.view", "gmsdash.access.review"),
    ),
    "transport-officer": (
        "Transport officer: runs the staff bus service end to end",
        (
            "transport.view",
            "transport.timetable.manage",
            "transport.timetable.publish",
            "transport.fleet.manage",
            "transport.dispatch.manage",
            "transport.riders.approve",
            "transport.reports.manage",
            "transport.alerts.post",
            "transport.analytics.view",
        ),
    ),
    "transport-duty-manager": (
        "Duty Manager: monitors today's runs, handles reports and posts alerts",
        (
            "transport.view",
            "transport.dispatch.manage",
            "transport.reports.manage",
            "transport.alerts.post",
            "transport.analytics.view",
        ),
    ),
    "transport-contractor-supervisor": (
        "Bus contractor supervisor: manages the contractor's buses, drivers and run assignments",
        ("transport.view", "transport.fleet.manage", "transport.dispatch.manage"),
    ),
    "transport-viewer": (
        "Read-only view of the bus portal and analytics",
        ("transport.view", "transport.analytics.view"),
    ),
    "transport-driver": (
        "Bus driver: operates assigned runs in the driver app",
        ("transport.drive",),
    ),
    "transport-rider": (
        "Staff bus rider: registers and checks in through the staff app",
        ("transport.ride",),
    ),
    "janitorial-manager": (
        "GAA janitorial manager: cleaning catalogue, contractor staff, rosters and building grants",
        (
            "janitorial.view",
            "janitorial.catalogue.manage",
            "janitorial.staff.manage",
            "janitorial.shifts.manage",
            "janitorial.scope.manage",
        ),
    ),
    "janitorial-supervisor": (
        "GAA janitorial supervisor: monitors granted buildings and manages their rosters",
        ("janitorial.view", "janitorial.shifts.manage"),
    ),
    "janitorial-viewer": (
        "Read-only view of the janitorial portal for granted buildings",
        ("janitorial.view",),
    ),
    "janitorial-cleaner": (
        "Contract cleaner: records work in the janitor app",
        ("janitorial.work",),
    ),
    "janitorial-contractor-supervisor": (
        "Cleaning contractor supervisor: works in the janitor app",
        ("janitorial.work",),
    ),
    "stores-requester": (
        "Raises stores requisitions for own department",
        ("stores.view", "stores.request"),
    ),
    "stores-approver": (
        "Approves stores requisitions for the departments in scope",
        ("stores.view", "stores.request", "stores.approve"),
    ),
    "stores-keeper": (
        "Storekeeper: catalogue, locations, stock and deliveries",
        ("stores.view", "stores.request", "stores.manage"),
    ),
    "stores-budget-requester": (
        "Not in use yet. Asks for budget items for own department",
        (
            "stores.budget_request.read",
            "stores.budget_request.write",
            "stores.budget_request.submit",
        ),
    ),
    "stores-budget-manager": (
        "Not in use yet. Signs the department manager step of budget requests",
        ("stores.budget_request.read", "stores.budget_request.approve_manager"),
    ),
    "stores-budget-director": (
        "Not in use yet. Signs the director step of budget requests",
        ("stores.budget_request.read", "stores.budget_request.approve_director"),
    ),
    "stores-budget-general-manager": (
        "Not in use yet. Signs the general manager step of budget requests",
        ("stores.budget_request.read", "stores.budget_request.approve_general"),
    ),
    "stores-budget-accounts": (
        "Not in use yet. Accounts office: takes over approved budget requests",
        ("stores.budget_request.read", "stores.budget_request.receive"),
    ),
    "stores-budget-deputy": (
        "Not in use yet. Deputy who signs the last budget step when its holder asks",
        ("stores.budget_request.read_as_deputy",),
    ),
    "stores-budget-deputy-admin": (
        "Not in use yet. Names the budget deputy of the organisation",
        ("stores.budget_deputy.manage",),
    ),
    "staff-tickets-it": (
        "IT Services: handles tickets about computers and phones",
        ("staff_tickets.computers.handle",),
    ),
    "staff-tickets-duty-manager": (
        "Duty Manager: sorts the tickets that have no team of their own",
        ("staff_tickets.other.handle",),
    ),
    "workflow-admin": (
        "Workflow administrator",
        (
            "workflow.template.manage",
            "workflow.template.view",
            "workflow.instance.action",
            "workflow.instance.view",
        ),
    ),
}


DEPARTMENT_AUTHORITY_KEYS = tuple(
    dict.fromkeys(
        (
            *DEFAULT_ROLES["staff"][1],
            *DEFAULT_ROLES["hr-supervisor"][1],
            "user.manage",
            *USER_MANAGE_SPLIT_KEYS,
            "auth.roles.read",
            "hr.employment.manage",
            *EMPLOYMENT_SPLIT_KEYS,
            PROFILE_PHOTO_REMOVE_KEY,
            "roster.manage",
            *ROSTER_SPLIT_KEYS,
            *ATTENDANCE_SPLIT_KEYS,
            "roster.import",
            "hr.training.manage",
            *TRAINING_LESSON_KEYS,
            "hr.read_sign.remind",
        )
    )
)
for _name in ("department-manager", "department-assistant-manager"):
    DEFAULT_ROLES[_name] = (DEFAULT_ROLES[_name][0], DEPARTMENT_AUTHORITY_KEYS)

# Keys added to a default role after deployed databases first seeded it. Seeding
# never re-touches an existing role, so each (role, key) is granted once, tracked by
# a ``bundle:<role>:<key>`` SetupStep marker. An owner's later removal then sticks.
LATE_BUNDLE_KEYS: tuple[tuple[str, str], ...] = (
    ("hr-admin", "hr.setup.manage"),
    # Tropical system edits: GMS leads hold it; everyone else needs a grant.
    ("gms-lead", "wxproducts.systems.manage"),
    # Data exports (#2906): GMS leads only; everyone else needs a grant.
    ("gms-lead", "wxproducts.products.export"),
    ("gms-lead", "eregister.observations.export"),
    # QMS metrics: GMS leads only; everyone else needs a grant.
    ("gms-lead", "eregister.qms.read"),
    # Automatic value-check limits (#1310): GMS leads only; everyone else needs a grant.
    ("gms-lead", "eregister.qc_limits.read"),
    ("gms-lead", "eregister.qc_limits.set"),
    # Missing-hour view (#1309): GMS leads only; everyone else needs a grant.
    ("gms-lead", "eregister.missing_hours.read"),
    ("gms-lead", "eregister.missing_hours.recover"),
)


def _derive_columns(key: str) -> tuple[str, str, str]:
    """Derive descriptive (entity, action, access) from a dotted permission key.

    These columns are descriptive only — authorization uses the key.
    """
    parts = key.split(".")
    entity = parts[0]
    action = parts[1] if len(parts) > 1 else "manage"
    access = ".".join(parts[2:]) if len(parts) > 2 else "any"
    return entity, action, access


def _granted(keys: Sequence[str], known: dict[str, Permission]) -> list[Permission]:
    """The catalogue rows for ``keys``, skipping keys no registered module declares.

    A key is missing only while its module is left out of ``DOMAINS``; the role
    then gets the keys that exist. With every module registered nothing is skipped.
    """
    return [known[key] for key in keys if key in known]


# A default role seeded while some of its keys' modules were switched off gets a
# ``role-pending:<role>:<key>`` SetupStep per missing key. Each later seed grants a
# pending key once its module is back and then deletes the marker, so the role is
# topped up exactly once and an owner's later removal sticks. A marker whose key never
# returns (its module retired, or the key removed from its manifest) stays in
# ``baseline_step`` for good; that is harmless: it grants nothing, and each seed only
# skips it.
_PENDING = "role-pending:"


def _pending_markers(
    role_name: str, keys: Sequence[str], known: dict[str, Permission]
) -> list[SetupStep]:
    return [
        SetupStep(key=f"{_PENDING}{role_name}:{key}")
        for key in keys
        if key not in known
    ]


def _pending_grant(marker: str) -> tuple[str, str]:
    """``(role name, key)`` of a pending marker (neither contains a colon)."""
    role_name, _, key = marker.removeprefix(_PENDING).partition(":")
    return role_name, key


def _upsert_permissions(
    existing: dict[str, Permission], catalogue: Sequence[PermissionDef]
) -> tuple[dict[str, Permission], list[Permission]]:
    """Catalogue rows by key, and the rows to add or update."""
    key_to_perm: dict[str, Permission] = {}
    changed: list[Permission] = []
    for pdef in catalogue:
        perm = existing.get(pdef.key)
        if perm is None:
            entity, action, access = _derive_columns(pdef.key)
            perm = Permission(
                key=pdef.key,
                entity=entity,
                action=action,
                access=access,
                description=pdef.description,
            )
            changed.append(perm)
        elif perm.description != pdef.description:
            perm.description = pdef.description
            changed.append(perm)
        key_to_perm[pdef.key] = perm
    return key_to_perm, changed


def seed_permissions_and_roles(
    session: Session, *, catalogue: Sequence[PermissionDef] | None = None
) -> None:
    """Idempotently upsert the permission catalog and default roles (sync).

    ``catalogue`` defaults to ``PERMISSIONS``. A default role whose every key
    belongs to modules left out of ``DOMAINS`` is not created, a role missing only
    some keys records them as pending, and a late key of such a module is not
    marked as granted, so all of them arrive once the module is back.

    Commits at the end so no locks are held open (important: ``init_db`` runs from a
    long-lived, session-scoped fixture in tests — an uncommitted transaction here
    would block every table-truncating test).
    """
    existing = {p.key: p for p in session.execute(select(Permission)).scalars().all()}
    key_to_perm, changed = _upsert_permissions(
        existing, PERMISSIONS if catalogue is None else catalogue
    )
    session.add_all(changed)
    session.flush()

    for role_name, (description, keys) in DEFAULT_ROLES.items():
        marker = f"role:{role_name}"
        if session.get(SetupStep, marker):
            continue
        role = session.execute(
            select(Role).where(Role.name == role_name)
        ).scalar_one_or_none()
        if role is not None:
            session.add(SetupStep(key=marker))
            continue
        granted = _granted(keys, key_to_perm)
        if keys and not granted:
            continue
        role = Role(name=role_name, description=description)
        session.add(role)
        session.flush()
        current = {p.key for p in role.permissions}
        for perm in granted:
            if perm.key not in current:
                role.permissions.append(perm)
        session.add(role)
        session.add(SetupStep(key=marker))
        session.add_all(_pending_markers(role_name, keys, key_to_perm))
    session.flush()
    for role_name, key in LATE_BUNDLE_KEYS:
        bundle_marker = f"bundle:{role_name}:{key}"
        if session.get(SetupStep, bundle_marker) or key not in key_to_perm:
            continue
        role = session.execute(
            select(Role).where(Role.name == role_name)
        ).scalar_one_or_none()
        if role is not None and key not in {p.key for p in role.permissions}:
            role.permissions.append(key_to_perm[key])
            session.add(role)
        session.add(SetupStep(key=bundle_marker))
    pending = session.execute(
        select(SetupStep).where(SetupStep.key.startswith(_PENDING))
    ).scalars()
    for step in pending.all():
        role_name, key = _pending_grant(step.key)
        if key not in key_to_perm:
            continue
        role = session.execute(
            select(Role).where(Role.name == role_name)
        ).scalar_one_or_none()
        if role is not None and key not in {p.key for p in role.permissions}:
            role.permissions.append(key_to_perm[key])
            session.add(role)
        session.delete(step)
    session.commit()


async def seed_permissions_and_roles_async(
    session: AsyncSession, *, catalogue: Sequence[PermissionDef] | None = None
) -> None:
    """Idempotent async variant of :func:`seed_permissions_and_roles`."""
    perm_result = await session.execute(select(Permission))
    existing = {p.key: p for p in perm_result.scalars().all()}
    key_to_perm, changed = _upsert_permissions(
        existing, PERMISSIONS if catalogue is None else catalogue
    )
    session.add_all(changed)
    await session.flush()

    for role_name, (description, keys) in DEFAULT_ROLES.items():
        marker = f"role:{role_name}"
        if await session.get(SetupStep, marker):
            continue
        role_result = await session.execute(
            select(Role)
            .where(Role.name == role_name)
            .options(selectinload(Role.permissions))
        )
        role = role_result.scalars().first()
        if role is None:
            granted = _granted(keys, key_to_perm)
            if keys and not granted:
                continue
            role = Role(name=role_name, description=description, permissions=granted)
            session.add(role)
            session.add_all(_pending_markers(role_name, keys, key_to_perm))
        session.add(SetupStep(key=marker))
    # The session does not autoflush: write the new roles so the late keys below
    # find them (without this a fresh database never got its late keys).
    await session.flush()
    for role_name, key in LATE_BUNDLE_KEYS:
        bundle_marker = f"bundle:{role_name}:{key}"
        if await session.get(SetupStep, bundle_marker) or key not in key_to_perm:
            continue
        role_result = await session.execute(
            select(Role)
            .where(Role.name == role_name)
            .options(selectinload(Role.permissions))
        )
        role = role_result.scalars().first()
        if role is not None and key not in {p.key for p in role.permissions}:
            role.permissions.append(key_to_perm[key])
            session.add(role)
        session.add(SetupStep(key=bundle_marker))
    pending = await session.execute(
        select(SetupStep).where(SetupStep.key.startswith(_PENDING))
    )
    for step in pending.scalars().all():
        role_name, key = _pending_grant(step.key)
        if key not in key_to_perm:
            continue
        role_result = await session.execute(
            select(Role)
            .where(Role.name == role_name)
            .options(selectinload(Role.permissions))
        )
        role = role_result.scalars().first()
        if role is not None and key not in {p.key for p in role.permissions}:
            role.permissions.append(key_to_perm[key])
            session.add(role)
        await session.delete(step)
    await session.commit()
