"""HR's notification events, approval-workflow hooks and daily reminder sweeps.

Email bodies carry only a summary (type, person, dates): reasons, medical detail,
approver comments and restricted document titles stay behind the login.
"""

import logging
import uuid
from datetime import date, datetime, timedelta
from typing import Any
from urllib.parse import urlsplit

from sqlalchemy import DateTime, cast, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from src.auth import policy as auth_policy
from src.auth.config import auth_settings
from src.auth.models import Role, RoleAssignmentScope, User, UserRoleAssignment
from src.feature_flags import service as feature_flags
from src.feature_flags.keys import HR_APP_NOTIFICATION_LINKS
from src.notifications import events
from src.notifications import service as notification_service
from src.notifications.events import EventDef
from src.organisations.models import PlatformOrganisation
from src.utils.datetime import utc_now
from src.utils.timezones import GRENADA, local_today

from .absentee.models import AbsenteeReport
from .dailystatus.models import StatusReport
from .documents.models import DocumentSensitivity, EmployeeDocument
from .exchange.models import ShiftSwapRequest
from .leave.models import LeaveRequest
from .models import Department, EmploymentRecord, live_employment_clause
from .parking.models import ParkingPermit
from .read_sign.audience import in_audience, is_current, works_here_now
from .read_sign.models import ReadSignDocument, ReadSignReceipt, ReadSignVersion
from .roster.models import RosterPeriod
from .timesheet.models import Timesheet
from .training import validity
from .training.models import TrainingRecord, TrainingRequirement
from .workflow.models import (
    ApprovalActionLog,
    WorkflowAction,
    WorkflowInstance,
    WorkflowStatus,
    WorkflowStepInstance,
    WorkflowType,
)

logger = logging.getLogger(__name__)


REQUEST_TYPE_LABELS: dict[WorkflowType, str] = {
    WorkflowType.LEAVE_REQUEST: "Leave request",
    WorkflowType.SHIFT_SWAP: "Shift exchange",
    WorkflowType.ABSENTEE_REPORT: "Absentee report",
    WorkflowType.STATUS_REPORT: "Daily status report",
    WorkflowType.TIMESHEET: "Timesheet",
    WorkflowType.PARKING_PERMIT: "Parking permit",
    WorkflowType.PAYROLL_RUN: "Payroll inputs",
}

# Where the requester follows up on their own request in gaa-admin.
REQUESTER_LINKS: dict[str, str] = {
    "leave_request": "/hr/leave",
    "absentee_report": "/hr/absentee",
    "shift_swap": "/hr/shift",
    "status_report": "/hr/status",
    "timesheet": "/hr/timesheet",
    "attendance": "/hr/timesheet",
    "attendance_correction": "/hr/timesheet",
    "parking_permit": "/hr/parking",
    "pay_period": "/hr/payroll",
}
APPROVALS_LINK = "/hr/approvals"

# The page of the HR app (apps/web/hr, under ``/<org slug>``) that replaces a
# portal path. A portal path missing here has no HR page yet and keeps its portal
# link: approvals (the HR approvals inbox is not in dev yet; leave approvals are
# PR #4498) and the fallback ``/hr``.
HR_APP_PAGES: dict[str, str] = {
    "/hr/leave": "/me/leave",
    "/hr/absentee": "/forms/absentee",
    "/hr/shift": "/forms/shift-exchange",
    "/hr/status": "/forms/status",
    "/hr/timesheet": "/me/timesheets",
    "/hr/parking": "/me/parking",
    "/hr/payroll": "/payroll",
    "/hr/documents": "/me/documents",
    "/hr/training": "/training",
    "/roster": "/roster",
}


_LOCAL_HOSTS = frozenset({"localhost", "127.0.0.1", "::1", "0.0.0.0"})


def _usable_hr_app_url() -> str | None:
    """``HR_APP_URL`` without a trailing slash, or None when it cannot go in a
    notification: empty, or a local address outside local development (the worker
    falls back to the ``http://localhost:3016`` default when deploy omits it)."""
    base = auth_settings.HR_APP_URL.strip().rstrip("/")
    if not base:
        return None
    host = urlsplit(base).hostname or ""
    if auth_settings.ENVIRONMENT != "local" and host in _LOCAL_HOSTS:
        return None
    return base


async def hr_link(
    session: AsyncSession,
    organisation_id: str | None,
    portal_path: str,
    *,
    page: str | None = None,
) -> str:
    """Link for a notification: the HR app page when it has one, else the portal path.

    The HR app base URL is ``HR_APP_URL`` (the same setting the sign-in registry
    uses). The link is absolute because the notification email and the in-app
    list otherwise join a path to the portal address. The portal path is kept
    while the ``hr-app-notification-links`` flag is off for the organisation,
    when the URL is unusable (see ``_usable_hr_app_url``), when the organisation
    has no slug, or when the HR app has no such page. ``page`` names another HR
    page than the portal path's own (the person's page instead of the officers').
    """
    page = page or HR_APP_PAGES.get(portal_path)
    base = _usable_hr_app_url()
    if page is None or base is None or organisation_id is None:
        return portal_path
    if not await feature_flags.is_enabled(
        session, HR_APP_NOTIFICATION_LINKS, organisation_id=organisation_id
    ):
        return portal_path
    slug = await session.scalar(
        select(PlatformOrganisation.slug).where(
            PlatformOrganisation.id == organisation_id
        )
    )
    return f"{base}/{slug}{page}" if slug else portal_path


REQUEST_VARIABLES = ("request_type", "requester_name", "department", "summary")
# Who can receive HR events (#2362): staff, and approvers who act through a role
# without an employment record (``pending_approvers`` requires this key). The
# events' configured roles (``hr-admin`` by default) are added by the service.
HR_RECEIVERS = events.Audience(
    employees=True, permissions=("workflow.instance.action",)
)
RETURNED_VARIABLES = (*REQUEST_VARIABLES, "reason")
# The events that can name who made the request, in our words or in an organisation's own
# (``variables``). Roles that an organisation adds get them too. The words of these notices
# go when that person deletes the account (``account_deletion.py``).
NAME_THE_REQUESTER = (
    "workflow.step_awaiting",
    "workflow.approved",
    "workflow.rejected",
    "workflow.returned",
    "workflow.cancelled",
    "workflow.final_approved_hr",
    "workflow.step_overdue",
    "workflow.step_escalated",
    "exchange.requested",
    "leave.acting_appointment",
)


# A person hears of changes to one roster period at most this often.
ROSTER_CHANGED_QUIET = timedelta(minutes=30)
# How long after their first day a newcomer is still told of waiting documents, when the
# daily job missed days; and how long a corrected start date tells nobody again.
NEWCOMER_WINDOW = timedelta(days=14)
NEWCOMER_QUIET = timedelta(days=60)


def _day(value: date | datetime | None) -> str:
    return value.strftime("%d %b %Y") if value else ""


def today() -> date:
    return datetime.now(GRENADA).date()


def register() -> None:
    for event in (
        EventDef(
            key="workflow.step_awaiting",
            label="Approval waiting for you",
            description="A request has reached a step you can approve.",
            audience="The approvers of the request's current step",
            title="{{ request_type }} waiting for your approval",
            body="{{ requester_name }} — {{ summary }}",
            variables=REQUEST_VARIABLES,
            receivers=HR_RECEIVERS,
            email_mutable=False,
        ),
        EventDef(
            key="workflow.approved",
            label="Your request was approved",
            description="Your request completed its approval chain.",
            audience="The person who made the request",
            title="Your {{ request_type | lower }} was approved",
            body="{{ summary }}",
            variables=REQUEST_VARIABLES,
            receivers=HR_RECEIVERS,
        ),
        EventDef(
            key="workflow.rejected",
            label="Your request was not approved",
            description="An approver rejected your request.",
            audience="The person who made the request",
            title="Your {{ request_type | lower }} was not approved",
            body="{{ summary }}. Open the portal to see the decision.",
            variables=REQUEST_VARIABLES,
            receivers=HR_RECEIVERS,
        ),
        EventDef(
            key="workflow.returned",
            label="Your request was returned",
            description="An approver sent your request back for changes.",
            audience="The person who made the request",
            title="Your {{ request_type | lower }} was returned for changes",
            body="{{ summary }}. Reason: {{ reason }}. Open the portal to update and resubmit it.",
            variables=RETURNED_VARIABLES,
            receivers=HR_RECEIVERS,
        ),
        EventDef(
            key="workflow.cancelled",
            label="Request cancelled",
            description="A request was cancelled during approval.",
            audience="The requester and the remaining approvers",
            title="{{ request_type }} cancelled",
            body="{{ requester_name }} — {{ summary }}",
            variables=REQUEST_VARIABLES,
            receivers=HR_RECEIVERS,
        ),
        EventDef(
            key="workflow.final_approved_hr",
            label="Approved request for HR records",
            description="A request was fully approved; HR records it.",
            audience="HR (configurable roles)",
            title="Approved: {{ request_type }} — {{ requester_name }}",
            body="{{ summary }}. No action needed; this is a record notification.",
            variables=REQUEST_VARIABLES,
            receivers=HR_RECEIVERS,
            default_roles=("hr-admin",),
        ),
        EventDef(
            key="workflow.step_overdue",
            label="Approval reminder",
            description="A request has waited too long for your approval.",
            audience="The approvers of the waiting step",
            title="Reminder: {{ request_type }} waiting {{ days_waiting }} days",
            body="{{ requester_name }} — {{ summary }}",
            variables=(*REQUEST_VARIABLES, "days_waiting", "step_label"),
            receivers=HR_RECEIVERS,
            email_mutable=False,
            default_params={"remind_after_days": 2},
        ),
        EventDef(
            key="workflow.step_escalated",
            label="Overdue approval escalation",
            description="An approval has been waiting past the escalation limit.",
            audience="The approvers' supervisors and HR (configurable roles)",
            title="Overdue approval: {{ request_type }} for {{ requester_name }}",
            body="Waiting {{ days_waiting }} days at “{{ step_label }}”. {{ summary }}",
            variables=(*REQUEST_VARIABLES, "days_waiting", "step_label"),
            receivers=HR_RECEIVERS,
            default_roles=("hr-admin",),
            default_params={"escalate_after_days": 5},
        ),
        EventDef(
            key="exchange.requested",
            label="Shift exchange with you",
            description="A colleague asked to exchange a shift with you.",
            audience="The colleague named on the exchange",
            title="{{ requester_name }} asked to exchange a shift with you",
            body="{{ summary }}",
            variables=REQUEST_VARIABLES,
            receivers=HR_RECEIVERS,
        ),
        EventDef(
            key="leave.acting_appointment",
            label="Acting appointment",
            description="You were named to act for a colleague on approved leave.",
            audience="The acting officer named on the leave request",
            title="You are acting for {{ requester_name }}",
            body="{{ start_date }} to {{ end_date }}.",
            variables=("requester_name", "start_date", "end_date"),
            receivers=HR_RECEIVERS,
        ),
        EventDef(
            key="roster.published",
            label="Roster published",
            description="A duty roster you are on was published.",
            audience="Staff with shifts on the roster",
            title="{{ department }} roster published",
            body="Your shifts for {{ period }} are available.",
            variables=("department", "period"),
            receivers=HR_RECEIVERS,
        ),
        EventDef(
            key="roster.changed",
            label="Roster changed",
            description="Your shifts on a published duty roster were changed.",
            audience="Staff whose shifts were changed on a published roster",
            title="{{ department }} roster changed",
            body="Your shifts for {{ period }} were changed. Check them.",
            variables=("department", "period"),
            receivers=HR_RECEIVERS,
        ),
        EventDef(
            key="document.expiring",
            label="Document expiring",
            description="An employee document is close to its expiry date.",
            audience="The employee and HR (configurable roles)",
            title="{{ document_title }} expires on {{ expiry_date }}",
            body="{{ employee_name }} — {{ days_left }} days left.",
            variables=("document_title", "employee_name", "expiry_date", "days_left"),
            receivers=HR_RECEIVERS,
            default_roles=("hr-admin",),
            default_params={"expiry_days_before": [30, 7]},
        ),
        EventDef(
            key="training.expiring",
            label="Training certificate expiring",
            description="Training that a person holds is close to its end date.",
            audience="The employee, their supervisor and HR (configurable roles)",
            title="{{ course_name }} expires on {{ expiry_date }}",
            body="{{ employee_name }} — {{ days_left }} days left.",
            variables=("course_name", "employee_name", "expiry_date", "days_left"),
            receivers=HR_RECEIVERS,
            default_roles=("hr-admin",),
            default_params={"expiry_days_before": [60, 30, 7]},
        ),
        EventDef(
            key="read_sign.requested",
            label="Document to read and sign",
            description="A document or a new version of one was put out for you to read and confirm.",
            audience="The staff who must read the document",
            title="Please read and sign: {{ document_title }}",
            body="Read it and confirm by {{ due_date }}.",
            variables=("document_title", "due_date"),
            receivers=HR_RECEIVERS,
        ),
        EventDef(
            key="read_sign.newcomer",
            label="Documents to read and sign for a newcomer",
            description="On your first day, documents already wait for you to read and confirm.",
            audience="Staff who start and have documents to read",
            title="You have {{ documents }} to read and sign",
            body="Open each one, read it, then confirm it under Read and sign.",
            variables=("documents",),
            receivers=HR_RECEIVERS,
        ),
        EventDef(
            key="read_sign.reminder",
            label="Reminder to read and sign",
            description="You have not yet confirmed a document you must read.",
            audience="The staff who have not confirmed the document",
            title="Reminder: please read and sign {{ document_title }}",
            body="It is waiting for you. Confirm by {{ due_date }}.",
            variables=("document_title", "due_date"),
            receivers=HR_RECEIVERS,
        ),
        EventDef(
            key="parking.insurance_expiring",
            label="Vehicle insurance expiring",
            description="Insurance for a vehicle with a parking decal is expiring.",
            audience="The permit holder and HR (configurable roles)",
            title="Vehicle insurance expires on {{ expiry_date }}",
            body="{{ employee_name }} — parking permit {{ decal_number }}, {{ days_left }} days left.",
            variables=("employee_name", "decal_number", "expiry_date", "days_left"),
            receivers=HR_RECEIVERS,
            default_roles=("hr-admin",),
            default_params={"expiry_days_before": [30, 7]},
        ),
    ):
        events.register(event)
    for sweep in (
        sweep_overdue_approvals,
        sweep_document_expiry,
        sweep_training_expiry,
        sweep_read_sign_newcomers,
        sweep_parking_insurance,
    ):
        events.register_sweep(sweep)


# ── Approval workflow ─────────────────────────────────────────────────────────


async def _organisation_id(session: AsyncSession, department_id: str) -> str | None:
    organisation_id: str | None = await session.scalar(
        select(Department.organisation_id).where(Department.id == department_id)
    )
    return organisation_id


async def _name(session: AsyncSession, user_id: uuid.UUID | None) -> str:
    """As the database has it now: a loaded ``User`` can be older than a deletion that the
    caller has waited for (``grants.hold_accounts``, ``named_people.hold_for_a_sweep``).
    Without a name the address says whose request it is."""
    row = (
        await session.execute(
            select(User.first_name, User.last_name, User.email).where(
                User.id == user_id
            )
        )
    ).one_or_none()
    if row is None:
        return "A staff member"
    return " ".join(part for part in (row.first_name, row.last_name) if part) or str(
        row.email
    )


async def _summary(session: AsyncSession, instance: WorkflowInstance) -> str:
    entity_id = instance.entity_id
    match instance.entity_type:
        case "leave_request":
            leave = await session.get(LeaveRequest, entity_id)
            if leave:
                kind = leave.leave_type.value.replace("_", " ").capitalize()
                return f"{kind}, {_day(leave.start_date)} to {_day(leave.end_date)}"
        case "absentee_report":
            report = await session.get(AbsenteeReport, entity_id)
            if report:
                return f"Absence on {_day(report.report_date)}"
        case "shift_swap":
            swap = await session.get(ShiftSwapRequest, entity_id)
            if swap:
                return (
                    f"{swap.source_shift_code} on {_day(swap.source_date)} for "
                    f"{swap.target_shift_code} on {_day(swap.target_date)}"
                )
        case "status_report":
            status_report = await session.get(StatusReport, entity_id)
            if status_report:
                return f"Report for {_day(status_report.report_date)}"
        case "timesheet":
            timesheet = await session.get(Timesheet, entity_id)
            if timesheet:
                return f"{_day(timesheet.period_start)} to {_day(timesheet.period_end)}"
        case "attendance":
            from src.hr.attendance.models import AttendanceRecord
            from src.hr.roster.models import RosterAssignment

            attendance = await session.get(AttendanceRecord, entity_id)
            assignment = (
                await session.get(RosterAssignment, attendance.roster_assignment_id)
                if attendance
                else None
            )
            if assignment:
                return f"Shift {assignment.shift_code} on {_day(assignment.assignment_date)}"
        case "parking_permit":
            return "Parking decal application"
        case "pay_period":
            from src.hr.payroll.models import PayPeriod

            period = await session.get(PayPeriod, entity_id)
            if period:
                return (
                    f"Pay period {_day(period.start_date)} to {_day(period.end_date)}"
                )
    return REQUEST_TYPE_LABELS.get(instance.workflow_type, "Request")


async def _context(session: AsyncSession, instance: WorkflowInstance) -> dict[str, Any]:
    department = await session.get(Department, instance.department_id)
    return {
        "request_type": REQUEST_TYPE_LABELS.get(
            instance.workflow_type, instance.workflow_type.value
        ),
        "requester_name": await _name(session, instance.requested_by_user_id),
        "department": department.name if department else instance.department_id,
        "summary": await _summary(session, instance),
    }


async def pending_approvers(
    session: AsyncSession, instance: WorkflowInstance
) -> set[uuid.UUID]:
    """People who can act on the instance's current required steps right now.

    Named co-approvers, plus holders of a step's role whose grant covers the
    requester (ALL, their department, or SELF when they are the requester).
    Superusers can act anywhere but are not notified for everything.
    """
    if instance.status != WorkflowStatus.PENDING:
        return set()
    steps = list(
        (
            await session.execute(
                select(WorkflowStepInstance).where(
                    WorkflowStepInstance.workflow_instance_id == instance.id,
                    WorkflowStepInstance.step_order == instance.current_step_order,
                    WorkflowStepInstance.is_required.is_(True),
                    WorkflowStepInstance.action.is_(None),
                )
            )
        )
        .scalars()
        .all()
    )
    approvers = {step.required_user_id for step in steps if step.required_user_id}
    role_ids = {
        step.required_role_id
        for step in steps
        if step.required_user_id is None and step.required_role_id
    }
    if role_ids:
        role_ids = await auth_policy.approval_role_ids(session, role_ids)
        employment = await session.scalar(
            select(EmploymentRecord).where(
                EmploymentRecord.user_id == instance.requested_by_user_id
            )
        )
        if employment is not None:
            now = utc_now()
            rows = await session.execute(
                select(UserRoleAssignment)
                .join(User, User.id == UserRoleAssignment.user_id)
                .where(
                    UserRoleAssignment.role_id.in_(role_ids),
                    UserRoleAssignment.organisation_id == employment.organisation_id,
                    UserRoleAssignment.effective_from <= now,
                    UserRoleAssignment.effective_to.is_(None)
                    | (UserRoleAssignment.effective_to > now),
                    User.is_active.is_(True),
                )
            )
            for grant in rows.scalars():
                if (
                    grant.scope == RoleAssignmentScope.ALL
                    or (
                        grant.scope == RoleAssignmentScope.DEPARTMENT
                        and grant.department_id == employment.department_id
                    )
                    or (
                        grant.scope == RoleAssignmentScope.SELF
                        and grant.user_id == instance.requested_by_user_id
                    )
                ):
                    approvers.add(grant.user_id)
    # Reuse the action check so revoked named membership, stage scope and
    # distinct-approver rules also govern reminders and notification recipients.

    from src.auth import access as auth_access
    from src.auth.policy import has_permission
    from src.hr.workflow import service as workflow_service

    candidates = (
        (
            await session.execute(
                select(User)
                .where(User.id.in_(approvers), User.is_active.is_(True))
                .options(selectinload(User.roles).selectinload(Role.permissions))
            )
        )
        .scalars()
        .all()
    )
    permitted = set()
    for actor in candidates:
        await auth_access.load_effective_roles(session, actor)
        if not has_permission(
            current_user=actor, permission_key="workflow.instance.action"
        ):
            continue
        for step in steps:
            if await workflow_service._is_actor_allowed_for_step(
                session=session,
                current_user=actor,
                workflow_instance=instance,
                workflow_step=step,
            ):
                permitted.add(actor.id)
                break
    return permitted


async def workflow_transitioned(
    session: AsyncSession,
    *,
    instance: WorkflowInstance,
    action: WorkflowAction,
    actor_id: uuid.UUID,
    previous_status: WorkflowStatus,
    previous_order: int,
    comments: str | None = None,
) -> None:
    """Queue notifications for one approval-workflow action (same transaction)."""
    organisation_id = await _organisation_id(session, instance.department_id)
    context = await _context(session, instance)
    if action == WorkflowAction.RETURN:
        context["reason"] = (comments or "").strip()
    common: dict[str, Any] = {
        "organisation_id": organisation_id,
        "context": context,
        "entity_type": instance.entity_type,
        "entity_id": str(instance.entity_id),
        "department_id": instance.department_id,
        "exclude": (actor_id,),
    }
    requester = (instance.requested_by_user_id,)
    requester_link = await hr_link(
        session, organisation_id, REQUESTER_LINKS.get(instance.entity_type, "/hr")
    )
    # Payroll is approved on its own page (MFA), not in the approvals inbox.
    approvals_link = (
        requester_link if instance.entity_type == "pay_period" else APPROVALS_LINK
    )

    async def notify(event_key: str, recipients: Any, link: str) -> None:
        await notification_service.notify(
            session,
            event_key=event_key,
            recipients=recipients,
            link_path=link,
            **common,
        )

    status = instance.status
    if action == WorkflowAction.SUBMIT:
        await notify(
            "workflow.step_awaiting",
            await pending_approvers(session, instance),
            approvals_link,
        )
        if instance.entity_type == "shift_swap":
            swap = await session.get(ShiftSwapRequest, instance.entity_id)
            if swap:
                # The HR app has the form to file an exchange, not a page to answer one.
                await notify(
                    "exchange.requested", (swap.counterpart_user_id,), "/hr/shift"
                )
        return
    if status == previous_status and (
        status != WorkflowStatus.PENDING
        or instance.current_step_order == previous_order
    ):
        return  # Co-approval at the same step, or a non-blocking stage.
    if status == WorkflowStatus.PENDING:
        await notify(
            "workflow.step_awaiting",
            await pending_approvers(session, instance),
            approvals_link,
        )
    elif status == WorkflowStatus.APPROVED:
        await notify("workflow.approved", requester, requester_link)
        # Role holders (HR officers), not the requester: never the requester's own page.
        await notify(
            "workflow.final_approved_hr",
            (),
            REQUESTER_LINKS.get(instance.entity_type, "/hr"),
        )
        if instance.entity_type == "leave_request":
            await _acting_appointment(session, instance, organisation_id, context)
    elif status == WorkflowStatus.REJECTED:
        await notify("workflow.rejected", requester, requester_link)
    elif status == WorkflowStatus.RETURNED:
        await notify("workflow.returned", requester, requester_link)
    elif status == WorkflowStatus.CANCELLED:
        await notify("workflow.cancelled", requester, requester_link)


async def _acting_appointment(
    session: AsyncSession,
    instance: WorkflowInstance,
    organisation_id: str | None,
    context: dict[str, Any],
) -> None:
    leave = await session.get(LeaveRequest, instance.entity_id)
    if (
        not leave
        or not leave.requires_acting_appointment
        or not leave.acting_officer_id
    ):
        return
    from src.hr.workflow import service as workflow_service

    if (
        organisation_id is None
        or not await workflow_service._named_actor_in_organisation(
            session, leave.acting_officer_id, organisation_id, allow_superuser=False
        )
    ):
        return
    await notification_service.notify(
        session,
        event_key="leave.acting_appointment",
        organisation_id=organisation_id,
        recipients=(leave.acting_officer_id,),
        context={
            "requester_name": context["requester_name"],
            "start_date": _day(leave.start_date),
            "end_date": _day(leave.end_date),
        },
        link_path="/hr/leave",
        entity_type="leave_request",
        entity_id=str(leave.id),
    )


async def roster_published(
    session: AsyncSession,
    *,
    period: RosterPeriod,
    recipients: set[uuid.UUID],
    actor_id: uuid.UUID,
) -> None:
    department = await session.get(Department, period.department_id)
    await notification_service.notify(
        session,
        event_key="roster.published",
        organisation_id=department.organisation_id if department else None,
        recipients=recipients,
        context={
            "department": department.name if department else period.department_id,
            "period": f"{_day(period.period_start)} to {_day(period.period_end)}",
        },
        link_path=await hr_link(
            session, department.organisation_id if department else None, "/roster"
        ),
        entity_type="roster_period",
        entity_id=str(period.id),
        exclude=(actor_id,),
    )


async def roster_changed(
    session: AsyncSession,
    *,
    period: RosterPeriod,
    recipients: set[uuid.UUID],
    actor_id: uuid.UUID,
) -> None:
    """Tell staff whose shifts changed on a published roster (#3869). The body
    names no shifts or dates: the roster screen is behind the login."""
    department = await session.get(Department, period.department_id)
    await notification_service.notify(
        session,
        event_key="roster.changed",
        organisation_id=department.organisation_id if department else None,
        recipients=recipients,
        context={
            "department": department.name if department else period.department_id,
            "period": f"{_day(period.period_start)} to {_day(period.period_end)}",
        },
        link_path=await hr_link(
            session, department.organisation_id if department else None, "/roster"
        ),
        entity_type="roster_period",
        entity_id=str(period.id),
        exclude=(actor_id,),
        # Several saves in a row tell each person once (and email once).
        suppress_within=ROSTER_CHANGED_QUIET,
    )


# ── Daily sweeps ──────────────────────────────────────────────────────────────


async def _supervisors_of(
    session: AsyncSession, user_ids: set[uuid.UUID], organisation_id: str | None
) -> set[uuid.UUID]:
    """The supervisors of ``user_ids`` who work in the organisation today: the name
    stays on the employment record after the supervisor has left."""
    if not user_ids or organisation_id is None:
        return set()
    named = select(EmploymentRecord.supervisor_id).where(
        EmploymentRecord.user_id.in_(user_ids),
        EmploymentRecord.supervisor_id.is_not(None),
    )
    working = await session.scalars(
        select(EmploymentRecord.user_id).where(
            EmploymentRecord.user_id.in_(named),
            EmploymentRecord.organisation_id == organisation_id,
            live_employment_clause(local_today()),
        )
    )
    return set(working.all())


async def sweep_overdue_approvals(session: AsyncSession) -> int:
    """Remind approvers after N days; escalate to their supervisors + HR after M."""
    waiting_since = (
        select(
            ApprovalActionLog.workflow_instance_id,
            func.max(ApprovalActionLog.created_at).label("since"),
        )
        .group_by(ApprovalActionLog.workflow_instance_id)
        .subquery()
    )
    rows = await session.execute(
        select(WorkflowInstance, waiting_since.c.since)
        .join(
            waiting_since, waiting_since.c.workflow_instance_id == WorkflowInstance.id
        )
        .where(WorkflowInstance.status == WorkflowStatus.PENDING)
    )
    now = utc_now()
    notified = 0
    for instance, since in rows.all():
        days = (now - since).days
        organisation_id = await _organisation_id(session, instance.department_id)
        remind = await notification_service.effective_setting(
            session, organisation_id, "workflow.step_overdue"
        )
        escalate = await notification_service.effective_setting(
            session, organisation_id, "workflow.step_escalated"
        )
        remind_after = int(remind.params.get("remind_after_days", 2))
        escalate_after = int(escalate.params.get("escalate_after_days", 5))
        if days < min(remind_after, escalate_after):
            continue
        approvers = await pending_approvers(session, instance)
        step_label = await session.scalar(
            select(WorkflowStepInstance.label)
            .where(
                WorkflowStepInstance.workflow_instance_id == instance.id,
                WorkflowStepInstance.step_order == instance.current_step_order,
            )
            .limit(1)
        )
        context = {
            **await _context(session, instance),
            "days_waiting": days,
            "step_label": step_label or "Approval",
        }
        stamp = f"{instance.id}:{instance.current_step_order}:{since.isoformat()}"
        common: dict[str, Any] = {
            "organisation_id": organisation_id,
            "context": context,
            "entity_type": instance.entity_type,
            "entity_id": str(instance.entity_id),
            "department_id": instance.department_id,
        }
        if days >= remind_after:
            notified += await notification_service.notify(
                session,
                event_key="workflow.step_overdue",
                recipients=approvers,
                link_path=APPROVALS_LINK,
                dedupe_key=f"workflow.step_overdue:{stamp}",
                **common,
            )
        if days >= escalate_after:
            supervisors = await _supervisors_of(session, approvers, organisation_id)
            notified += await notification_service.notify(
                session,
                event_key="workflow.step_escalated",
                recipients=supervisors - approvers,
                link_path=APPROVALS_LINK,
                dedupe_key=f"workflow.step_escalated:{stamp}",
                **common,
            )
    return notified


def reminder_lead(days_left: int, leads: list[int]) -> int | None:
    """The tightest reminder window ``days_left`` falls in, e.g. 5 → 7 of [30, 7].

    Keying the dedupe on the window sends each reminder once, even when a sweep
    is missed or a date is entered already inside the window.
    """
    if days_left < 0:
        return None
    windows = sorted(lead for lead in leads if lead >= days_left)
    return windows[0] if windows else None


async def _leads(
    session: AsyncSession, organisation_id: str | None, event_key: str
) -> list[int]:
    setting = await notification_service.effective_setting(
        session, organisation_id, event_key
    )
    if not setting.enabled:
        return []
    return [int(day) for day in setting.params.get("expiry_days_before", [])]


async def _department_id(session: AsyncSession, user_id: uuid.UUID) -> str | None:
    department_id: str | None = await session.scalar(
        select(EmploymentRecord.department_id).where(
            EmploymentRecord.user_id == user_id
        )
    )
    return department_id


async def _not_started(
    session: AsyncSession, user_ids: set[uuid.UUID], organisation_id: str | None
) -> set[uuid.UUID]:
    """Those of ``user_ids`` whose first day in the organisation is still to come.
    Somebody without a start date, or without an employment record here, is not."""
    ahead = await session.scalars(
        select(EmploymentRecord.user_id).where(
            EmploymentRecord.user_id.in_(user_ids),
            EmploymentRecord.organisation_id == organisation_id,
            EmploymentRecord.start_date > today(),
        )
    )
    return set(ahead.all())


async def _notify_owner_and_officers(
    session: AsyncSession,
    *,
    owner_id: uuid.UUID,
    owner_link: str,
    officer_link: str,
    organisation_id: str | None,
    event_key: str,
    department_id: str | None = None,
    also: set[uuid.UUID] | None = None,
    from_first_day: bool = False,
    **kwargs: Any,
) -> int:
    """Tell the record's owner and the event's role holders (HR officers) with the
    people in ``also`` (the owner's supervisor, who gets the officers' link), each
    with the link that suits them. The owner's own HR app page is wrong for an
    officer, and an officer's page may be refused to the owner, so the two get
    separate notifications. Equal links need only one. With ``from_first_day``
    nobody is told before their own first day, whichever way they are reached: the
    start dates are read after the list of people is complete. Nobody joins that list
    later, and a role holder who loses the role before the officers' notice drops out."""
    owner = {owner_id}
    named = set(also or ())
    others = named - owner

    async def role_holders() -> set[uuid.UUID]:
        setting = await notification_service.effective_setting(
            session, organisation_id, event_key
        )
        return await notification_service.users_with_roles(
            session,
            setting.roles,
            organisation_id=organisation_id,
            department_id=department_id,
        )

    if from_first_day:
        others |= await role_holders()
        waiting = await _not_started(session, owner | others, organisation_id)
        owner -= waiting
        others -= waiting
    if owner_link == officer_link:
        return await notification_service.notify(
            session,
            event_key=event_key,
            organisation_id=organisation_id,
            department_id=department_id,
            recipients=owner | others,
            link_path=owner_link,
            recipients_only=from_first_day,
            **kwargs,
        )
    notified = await notification_service.notify(
        session,
        event_key=event_key,
        organisation_id=organisation_id,
        department_id=department_id,
        recipients=owner,
        link_path=owner_link,
        recipients_only=True,
        **kwargs,
    )
    if from_first_day:
        others &= named | await role_holders()
    return notified + await notification_service.notify(
        session,
        event_key=event_key,
        organisation_id=organisation_id,
        department_id=department_id,
        recipients=others,
        link_path=officer_link,
        exclude={owner_id},
        recipients_only=from_first_day,
        **kwargs,
    )


async def sweep_document_expiry(session: AsyncSession) -> int:
    start = today()
    documents = (
        await session.execute(
            select(EmployeeDocument).where(
                EmployeeDocument.archived_at.is_(None),
                EmployeeDocument.user_id.is_not(None),
                EmployeeDocument.expiry_date.is_not(None),
                EmployeeDocument.expiry_date >= start,
            )
        )
    ).scalars()
    notified = 0
    for document in documents:
        assert document.expiry_date is not None
        assert document.user_id is not None
        days_left = (document.expiry_date - start).days
        lead = reminder_lead(
            days_left,
            await _leads(session, document.organisation_id, "document.expiring"),
        )
        if lead is None:
            continue
        title = (
            "A restricted document"
            if document.sensitivity == DocumentSensitivity.RESTRICTED
            else document.title
        )
        notified += await _notify_owner_and_officers(
            session,
            event_key="document.expiring",
            organisation_id=document.organisation_id,
            owner_id=document.user_id,
            context={
                "document_title": title,
                "employee_name": await _name(session, document.user_id),
                "expiry_date": _day(document.expiry_date),
                "days_left": days_left,
            },
            owner_link=await hr_link(
                session, document.organisation_id, "/hr/documents"
            ),
            officer_link="/hr/documents",
            entity_type="employee_document",
            entity_id=str(document.id),
            department_id=await _department_id(session, document.user_id),
            dedupe_key=f"document.expiring:{document.id}:{document.expiry_date}:{lead}",
        )
    return notified


async def training_reminder_days(
    session: AsyncSession, organisation_id: str
) -> list[int]:
    """The days before its end that this organisation is reminded of training."""
    leads = await _leads(session, organisation_id, "training.expiring")
    return sorted(set(leads), reverse=True)


async def sweep_training_expiry(session: AsyncSession) -> int:
    """Remind the person, their supervisor and HR before training ends (#1890).

    Only people who work here today are reminded, and nobody hears of it before their
    own first day. The end is the one the training matrix
    shows: the certificate's own date or the organisation's period for that course,
    whichever comes first, on the record that counts longest. The dedupe key holds
    the record, its end and the lead, so each reminder goes out once however often
    the job runs, and after a missed day the current one still goes out.
    """
    start = today()
    rows = await session.execute(
        select(TrainingRecord, EmploymentRecord)
        .join(
            EmploymentRecord,
            (EmploymentRecord.user_id == TrainingRecord.user_id)
            & (EmploymentRecord.organisation_id == TrainingRecord.organisation_id),
        )
        .where(
            TrainingRecord.archived_at.is_(None),
            TrainingRecord.result == "completed",
            works_here_now(start),
        )
        .order_by(TrainingRecord.completed_on, TrainingRecord.id)
    )
    people: dict[uuid.UUID, EmploymentRecord] = {}
    courses: dict[tuple[uuid.UUID, str], list[TrainingRecord]] = {}
    for record, employment in rows:
        people[record.user_id] = employment
        key = (record.user_id, validity.text_key(record.course_name))
        courses.setdefault(key, []).append(record)
    required: dict[str, list[TrainingRequirement]] = {}
    for requirement in await session.scalars(
        select(TrainingRequirement).where(TrainingRequirement.ended_at.is_(None))
    ):
        required.setdefault(requirement.organisation_id, []).append(requirement)
    leads: dict[str, list[int]] = {}
    notified = 0
    for (user_id, course), records in courses.items():
        employment = people[user_id]
        organisation_id = employment.organisation_id
        need = validity.needs_for(
            required.get(organisation_id, []),
            department_id=employment.department_id,
            position=employment.position,
        ).get(course)
        held = validity.best_record(records, need.valid_months if need else None)
        if held is None or held.ends_on is None:
            continue
        if organisation_id not in leads:
            leads[organisation_id] = await _leads(
                session, organisation_id, "training.expiring"
            )
        days_left = (held.ends_on - start).days
        lead = reminder_lead(days_left, leads[organisation_id])
        if lead is None:
            continue
        notified += await _notify_owner_and_officers(
            session,
            event_key="training.expiring",
            organisation_id=organisation_id,
            owner_id=user_id,
            also=await _supervisors_of(session, {user_id}, organisation_id),
            from_first_day=True,
            context={
                "course_name": held.record.course_name,
                "employee_name": await _name(session, user_id),
                "expiry_date": _day(held.ends_on),
                "days_left": days_left,
            },
            owner_link=await hr_link(
                session, organisation_id, "/hr/training", page="/me/training"
            ),
            officer_link=await hr_link(session, organisation_id, "/hr/training"),
            entity_type="training_record",
            entity_id=str(held.record.id),
            department_id=employment.department_id,
            dedupe_key=f"training.expiring:{held.record.id}:{held.ends_on}:{lead}",
        )
    return notified


# ── Read and sign ─────────────────────────────────────────────────────────────


async def read_sign_requested(
    session: AsyncSession,
    *,
    organisation_id: str,
    version_id: uuid.UUID,
    title: str,
    due_on: date,
    recipients: set[uuid.UUID],
) -> int:
    """Ask the audience to read a new document or version (same transaction)."""
    return await _read_sign_notify(
        session,
        event_key="read_sign.requested",
        organisation_id=organisation_id,
        version_id=version_id,
        title=title,
        due_on=due_on,
        recipients=recipients,
    )


async def read_sign_reminder(
    session: AsyncSession,
    *,
    organisation_id: str,
    version_id: uuid.UUID,
    title: str,
    due_on: date,
    recipients: set[uuid.UUID],
    quiet: timedelta,
) -> int:
    return await _read_sign_notify(
        session,
        event_key="read_sign.reminder",
        organisation_id=organisation_id,
        version_id=version_id,
        title=title,
        due_on=due_on,
        recipients=recipients,
        suppress_within=quiet,
    )


async def _read_sign_notify(
    session: AsyncSession,
    *,
    event_key: str,
    organisation_id: str,
    version_id: uuid.UUID,
    title: str,
    due_on: date,
    recipients: set[uuid.UUID],
    suppress_within: timedelta | None = None,
) -> int:
    return await notification_service.notify(
        session,
        event_key=event_key,
        organisation_id=organisation_id,
        recipients=recipients,
        context={"document_title": title, "due_date": _day(due_on)},
        link_path=await hr_link(
            session, organisation_id, "/hr", page="/me/read-and-sign"
        ),
        entity_type="read_sign_version",
        entity_id=str(version_id),
        suppress_within=suppress_within,
        recipients_only=True,
    )


async def sweep_read_sign_newcomers(session: AsyncSession) -> int:
    """Tell a newcomer once which documents wait for them, on their first day (#1890).

    The first day is the start of employment, or the day HR entered the person when
    that was later. Only what was already out by then counts: the audience of a later
    document is told when it is put out. After missed days the message still goes out
    within ``NEWCOMER_WINDOW``. The dedupe key holds the start date, so somebody who
    comes back later is told again; a corrected start date alone tells nobody twice.
    """
    start = today()
    first_day = func.greatest(
        EmploymentRecord.created_at,
        # Midnight in Grenada as naive UTC, like every stored time.
        func.timezone(
            "UTC",
            func.timezone(GRENADA.key, cast(EmploymentRecord.start_date, DateTime)),
        ),
    )
    confirmed = (
        select(ReadSignReceipt.id)
        .where(
            ReadSignReceipt.version_id == ReadSignVersion.id,
            ReadSignReceipt.user_id == EmploymentRecord.user_id,
            ReadSignReceipt.confirmed_at.is_not(None),
        )
        .correlate(ReadSignVersion, EmploymentRecord)
        .exists()
    )
    rows = await session.execute(
        select(EmploymentRecord, func.count(ReadSignVersion.id))
        .join(
            ReadSignDocument,
            ReadSignDocument.organisation_id == EmploymentRecord.organisation_id,
        )
        .join(ReadSignVersion, ReadSignVersion.document_id == ReadSignDocument.id)
        .where(
            works_here_now(start),
            first_day >= utc_now() - NEWCOMER_WINDOW,
            ReadSignDocument.withdrawn_at.is_(None),
            is_current(),
            ReadSignVersion.published_at < first_day,
            in_audience(EmploymentRecord.department_id),
            ~confirmed,
        )
        .group_by(EmploymentRecord.id)
    )
    notified = 0
    for employment, waiting in rows.all():
        notified += await notification_service.notify(
            session,
            event_key="read_sign.newcomer",
            organisation_id=employment.organisation_id,
            recipients={employment.user_id},
            context={
                "documents": "1 document" if waiting == 1 else f"{waiting} documents"
            },
            link_path=await hr_link(
                session, employment.organisation_id, "/hr", page="/me/read-and-sign"
            ),
            entity_type="employment_record",
            entity_id=str(employment.id),
            dedupe_key=f"read_sign.newcomer:{employment.id}:{employment.start_date}",
            suppress_within=NEWCOMER_QUIET,
            recipients_only=True,
        )
    return notified


async def sweep_parking_insurance(session: AsyncSession) -> int:
    start = today()
    permits = (
        await session.execute(
            select(ParkingPermit, Department.organisation_id)
            .join(Department, Department.id == ParkingPermit.department_id)
            .where(
                ParkingPermit.issued_at.is_not(None),
                ParkingPermit.vehicle_insurance_expiry_date.is_not(None),
                ParkingPermit.vehicle_insurance_expiry_date >= start,
            )
        )
    ).all()
    notified = 0
    for permit, organisation_id in permits:
        if permit.valid_to and permit.valid_to < start:
            continue
        expiry = permit.vehicle_insurance_expiry_date
        assert expiry is not None
        days_left = (expiry - start).days
        lead = reminder_lead(
            days_left,
            await _leads(session, organisation_id, "parking.insurance_expiring"),
        )
        if lead is None:
            continue
        notified += await _notify_owner_and_officers(
            session,
            event_key="parking.insurance_expiring",
            organisation_id=organisation_id,
            owner_id=permit.user_id,
            context={
                "employee_name": await _name(session, permit.user_id),
                "decal_number": permit.decal_number or "",
                "expiry_date": _day(expiry),
                "days_left": days_left,
            },
            owner_link=await hr_link(session, organisation_id, "/hr/parking"),
            officer_link="/hr/parking",
            entity_type="parking_permit",
            entity_id=str(permit.id),
            department_id=permit.department_id,
            dedupe_key=f"parking.insurance_expiring:{permit.id}:{expiry}:{lead}",
        )
    return notified
