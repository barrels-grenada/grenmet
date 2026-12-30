"""HR's change-history registrations: tracked models, sensitive fields, read checks.

Each read check answers "may this actor read the record?" the same way the owning
module does: the record's subject(s), holders of the module's department-read or
action permission scoped to that subject, and anyone named on its approval chain.
"""

import uuid

from sqlalchemy import Connection, and_, not_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import registry
from src.audit.registry import parse_uuid
from src.auth.models import User
from src.auth.policy import can_act_on_user, has_permission
from src.exceptions import AppException
from src.orm import Base

from .absentee.models import AbsenteeReport
from .attendance.models import (
    AttendanceCorrection,
    AttendanceRecord,
    ClockPunch,
    ClockSite,
    TerminalPunch,
    TerminalUser,
)
from .calendar.models import CalendarEvent
from .dailystatus.models import StatusReport, StatusReportEntry
from .documents.models import EmployeeDocument
from .exchange.models import ShiftSwapRequest
from .leave.models import LeaveRequest
from .models import (
    EDITABLE_STATUSES,
    Department,
    EmploymentRecord,
    Grade,
    Organisation,
    UserAddress,
    UserProfile,
)
from .organisations import permitted_departments, works_where_filed
from .parking.models import ParkingPermit
from .payroll.models import (
    DeductionType,
    EmployeeBasicPay,
    EmployeeDeduction,
    EmployeePayProfile,
    PayCalendar,
    PayDeductionLine,
    PayItem,
    PayItemRate,
    PayLine,
    PayPeriod,
    PayrollDepartmentSetting,
    PayrollExportSetting,
    Payslip,
    SocialInsuranceScheme,
    TaxTable,
)
from .read_sign.models import ReadSignDocument, ReadSignVersion
from .roster.models import PublicHoliday, RosterPeriod, RosterRuleSet
from .timesheet.models import DepartmentPolicy, Timesheet, TimesheetEntry
from .training.models import (
    TrainingCheckResult,
    TrainingLesson,
    TrainingLevelEntry,
    TrainingPath,
    TrainingRecord,
    TrainingRequirement,
)
from .workflow.models import (
    WorkflowInstance,
    WorkflowStepInstance,
    WorkflowStepTemplate,
    WorkflowTemplate,
)


async def _scoped_to_any(
    session: AsyncSession, actor: User, owners: list[uuid.UUID], keys: tuple[str, ...]
) -> bool:
    if actor.id in owners:
        return True
    for owner in owners:
        for key in keys:
            if await can_act_on_user(
                session=session,
                current_user=actor,
                target_user_id=owner,
                permission_key=key,
            ):
                return True
    return False


#: The forms that point to their own approval (``workflow_instance_id``), by the name
#: that approval carries. A timesheet does not: see ``_may_read_timesheet``.
APPROVAL_ENTITY_TYPES: dict[type[Base], str] = {
    AbsenteeReport: "absentee_report",
    AttendanceRecord: "attendance",
    LeaveRequest: "leave_request",
    ParkingPermit: "parking_permit",
    ShiftSwapRequest: "shift_swap",
    StatusReport: "status_report",
}


async def _named_on_current_approval(
    session: AsyncSession, actor: User, record: Base
) -> bool:
    """The approval the form points to now names the actor, who may open it.

    Earlier rounds do not count, and a name is not a grant: the approval's detail page
    decides. It must be this form's own approval, matched as a decision matches it
    (``workflow/finalize.py``). A form that is being written again is its author's: the
    approval that returned it opens nothing until it is sent."""
    from .workflow.service import read_workflow_instance_details

    entity_type = APPROVAL_ENTITY_TYPES.get(type(record))
    if entity_type is None or getattr(record, "status", None) in EDITABLE_STATUSES:
        return False
    record_id, department_id, approval_id = (
        getattr(record, attr)
        for attr in ("id", "department_id", "workflow_instance_id")
    )
    its_own = and_(
        WorkflowInstance.entity_type == entity_type,
        WorkflowInstance.entity_id == record_id,
    )
    if isinstance(record, AttendanceRecord):
        # An approved correction leaves the attendance pointing to its approval.
        its_own = or_(
            its_own,
            and_(
                WorkflowInstance.entity_type == "attendance_correction",
                WorkflowInstance.entity_id.in_(
                    select(AttendanceCorrection.id).where(
                        AttendanceCorrection.attendance_id == record_id,
                        AttendanceCorrection.workflow_instance_id == approval_id,
                    )
                ),
            ),
        )
    named = await session.scalar(
        select(WorkflowStepInstance.id)
        .join(
            WorkflowInstance,
            WorkflowInstance.id == WorkflowStepInstance.workflow_instance_id,
        )
        .where(
            WorkflowInstance.id == approval_id,
            its_own,
            WorkflowInstance.department_id == department_id,
            or_(
                WorkflowStepInstance.approver_user_id == actor.id,
                WorkflowStepInstance.required_user_id == actor.id,
            ),
        )
        .limit(1)
    )
    if named is None:
        return False
    try:
        await read_workflow_instance_details(
            session=session, workflow_instance_id=approval_id, current_user=actor
        )
    except AppException:
        return False
    return True


async def _may_read_timesheet(
    session: AsyncSession, actor: User, entity_id: str
) -> bool:
    """Whoever may open the timesheet now reads its history, and nobody else."""
    from .timesheet.service import read_timesheet_details

    timesheet_id = parse_uuid(entity_id)
    if timesheet_id is None:
        return False
    try:
        await read_timesheet_details(
            session=session, current_user=actor, timesheet_id=timesheet_id
        )
    except AppException:
        return False
    return True


def _owned(
    model: type[Base], owner_attrs: tuple[str, ...], keys: tuple[str, ...]
) -> registry.ReadCheck:
    async def check(session: AsyncSession, actor: User, entity_id: str) -> bool:
        record_id = parse_uuid(entity_id)
        if record_id is None:
            return False
        record = await session.get(model, record_id)
        if record is None:
            return False
        owners = [
            owner
            for owner in (getattr(record, attr) for attr in owner_attrs)
            if owner is not None
        ]
        if await _scoped_to_any(session, actor, owners, keys):
            return True
        return await _named_on_current_approval(session, actor, record)

    return check


def _permission(key: str) -> registry.ReadCheck:
    async def check(session: AsyncSession, actor: User, entity_id: str) -> bool:  # noqa: ARG001
        return has_permission(current_user=actor, permission_key=key)

    return check


def _department_permission(
    model: type[Base], *keys: str, uuid_id: bool = False
) -> registry.ReadCheck:
    async def check(session: AsyncSession, actor: User, entity_id: str) -> bool:
        record_id = parse_uuid(entity_id) if uuid_id else entity_id
        if record_id is None:
            return False
        record = await session.get(model, record_id)
        if record is None:
            return False
        department_id = getattr(
            record, "id" if model is Department else "department_id"
        )
        department = await session.get(Department, department_id)
        if department is None:
            return False
        return any(
            [
                department_id
                in await permitted_departments(
                    session, actor, department.organisation_id, key
                )
                for key in keys
            ]
        )

    return check


#: Either one lets its holder read a department's training.
_TRAINING_READ_KEYS = ("hr.training.read.department", "hr.training.manage")


def _training_entry(
    model: type[TrainingLevelEntry] | type[TrainingCheckResult],
) -> registry.ReadCheck:
    """The person, and who may read the training of the lesson's department. Where the
    person works now does not matter: the entry stays with the lesson."""

    async def check(session: AsyncSession, actor: User, entity_id: str) -> bool:
        entry_id = parse_uuid(entity_id)
        entry: TrainingLevelEntry | TrainingCheckResult | None = (
            await session.get(model, entry_id) if entry_id else None
        )
        if entry is None:
            return False
        if entry.user_id == actor.id:
            return True
        lesson = await session.get_one(TrainingLesson, entry.lesson_id)
        return any(
            [
                lesson.department_id
                in await permitted_departments(
                    session, actor, lesson.organisation_id, key
                )
                for key in _TRAINING_READ_KEYS
            ]
        )

    return check


async def _employee(session: AsyncSession, actor: User, entity_id: str) -> bool:
    user_id = parse_uuid(entity_id)
    if user_id is None:
        return False
    return await _scoped_to_any(session, actor, [user_id], ("hr.employment.manage",))


async def _document(session: AsyncSession, actor: User, entity_id: str) -> bool:
    from .documents.service import ensure_can_read

    document_id = parse_uuid(entity_id)
    document = await session.get(EmployeeDocument, document_id) if document_id else None
    if document is None:
        return False
    try:
        await ensure_can_read(session=session, current_user=actor, document=document)
    except AppException:
        return False
    return True


async def _read_sign_document(
    session: AsyncSession, actor: User, entity_id: str
) -> bool:
    from .read_sign.service import may_read_history

    return await may_read_history(session, actor, entity_id)


def _read_sign_organisation(
    connection: Connection, version: ReadSignVersion
) -> str | None:
    organisation_id: str | None = connection.scalar(
        select(ReadSignDocument.organisation_id).where(
            ReadSignDocument.id == version.document_id
        )
    )
    return organisation_id


#: Payroll history is organisation-wide data: department visibility never reads it.
PAYROLL_HISTORY_KEYS = (
    "hr.payroll.prepare",
    "hr.payroll.approve",
    "hr.payroll.read.amounts",
)


async def _payroll_period(session: AsyncSession, actor: User, entity_id: str) -> bool:
    from .payroll.access import holds_organisation_wide

    period_id = parse_uuid(entity_id)
    period = await session.get(PayPeriod, period_id) if period_id else None
    if period is None:
        return False
    return await holds_organisation_wide(
        session, actor, period.organisation_id, PAYROLL_HISTORY_KEYS
    )


async def _payroll_settings(session: AsyncSession, actor: User, entity_id: str) -> bool:
    from .payroll.access import holds_organisation_wide

    return await holds_organisation_wide(
        session, actor, entity_id, PAYROLL_HISTORY_KEYS
    )


async def _payroll_money(session: AsyncSession, actor: User, entity_id: str) -> bool:
    """Basic pay and rates history: organisation-wide hr.payroll.read.amounts only."""
    from .payroll.access import holds_organisation_wide

    return await holds_organisation_wide(
        session, actor, entity_id, ("hr.payroll.read.amounts",)
    )


async def _organisation_admin(
    session: AsyncSession, actor: User, entity_id: str
) -> bool:
    """Organisation history: a holder of ``hr.organisations.update`` in that organisation.

    The key must be held at ALL scope there (superusers are admitted by the caller)."""
    from src.baseline.service import setup_organisation_ids

    return entity_id in await setup_organisation_ids(
        session, actor, "hr.organisations.update"
    )


#: The one phone number is the person's Account number (#2732): only that column of
#: the user row is recorded for the employee history; every other user column is out.
_OTHER_USER_COLUMNS = tuple(
    attr.key for attr in User.__mapper__.column_attrs if attr.key != "contact_phone"
)


async def _reads_where_filed(
    session: AsyncSession,
    actor: User,
    record: AttendanceRecord | ShiftSwapRequest | StatusReport,
    keys: tuple[str, ...],
) -> bool:
    """Holders of a key over the department the form was filed in (not the one its
    owner works in now), and whoever its current approval names."""
    department = await session.get(Department, record.department_id)
    if department is not None:
        for key in keys:
            if department.id in await permitted_departments(
                session, actor, department.organisation_id, key
            ):
                return True
    return await _named_on_current_approval(session, actor, record)


def _filed(
    model: type[AttendanceRecord | StatusReport],
    owner_attr: str,
    keys: tuple[str, ...],
) -> registry.ReadCheck:
    """A form read by its owner and by those who read it where it was filed."""

    async def check(session: AsyncSession, actor: User, entity_id: str) -> bool:
        record_id = parse_uuid(entity_id)
        if record_id is None:
            return False
        record: AttendanceRecord | StatusReport | None = await session.get(
            model, record_id
        )
        if record is None:
            return False
        if getattr(record, owner_attr) == actor.id:
            return True
        return await _reads_where_filed(session, actor, record, keys)

    return check


async def _may_read_exchange(
    session: AsyncSession, actor: User, entity_id: str
) -> bool:
    """While it is being written (a draft, or returned for changes) an exchange is its
    author's alone. Once sent it is also read by the colleague it names and by those
    who read it where it was filed."""
    record_id = parse_uuid(entity_id)
    exchange = await session.get(ShiftSwapRequest, record_id) if record_id else None
    if exchange is None:
        return False
    if exchange.requesting_user_id == actor.id:
        return True
    if exchange.status in EDITABLE_STATUSES:
        return False
    if exchange.counterpart_user_id == actor.id:
        return True
    return await _reads_where_filed(
        session, actor, exchange, ("shift_swap.request.action",)
    )


def register() -> None:
    # Employee record: profile, address and employment all
    # read as one history under the person's user id.
    registry.register_entity("employee", _employee)
    registry.track(
        UserProfile,
        record_type="user_profile",
        entity_type="employee",
        entity_id_attr="user_id",
        label="Profile",
        sensitive=(
            "phone",
            "date_of_birth",
            "emergency_contact_name",
            "emergency_contact_phone",
            "emergency_contact_relationship",
        ),
    )
    registry.track(
        User,
        record_type="account_contact",
        entity_type="employee",
        label="Account contact",
        exclude=_OTHER_USER_COLUMNS,
        sensitive=("contact_phone",),
        # A new user row (sign-up, seeds, the test factory) is not an Account number
        # change: only later changes to the number are recorded (#2732).
        record_create=False,
    )
    registry.track(
        UserAddress,
        record_type="user_address",
        entity_type="employee",
        entity_id_attr="user_id",
        label="Address",
        sensitive=("line_1", "line_2", "city", "parish", "postal_code"),
    )
    registry.track(
        EmploymentRecord,
        record_type="employment_record",
        entity_type="employee",
        entity_id_attr="user_id",
        label="Employment",
        # Union coverage is read with ``roster.rules.manage``, not with the right to
        # manage employment.
        sensitive=("service_details_source", "union_covered", "rule_worker_type"),
    )

    registry.register_entity(
        "leave_request",
        _owned(LeaveRequest, ("user_id",), ("leave.request.action",)),
    )
    registry.track(
        LeaveRequest,
        record_type="leave_request",
        label="Leave request",
        sensitive=("reason", "contact_phone", "leave_address"),
    )

    registry.register_entity(
        "absentee_report",
        _owned(AbsenteeReport, ("user_id",), ("absentee.report.read.department",)),
    )
    registry.track(
        AbsenteeReport,
        record_type="absentee_report",
        label="Absentee report",
        sensitive=("reason", "notes"),
    )

    registry.register_entity("shift_swap", _may_read_exchange)
    registry.track(
        ShiftSwapRequest,
        record_type="shift_swap",
        label="Shift exchange",
        sensitive=("reason",),
    )

    registry.register_entity(
        "status_report",
        _filed(StatusReport, "submitted_by_user_id", ("status.report.read",)),
    )
    registry.track(
        StatusReport, record_type="status_report", label="Daily status report"
    )
    registry.track(
        StatusReportEntry,
        record_type="status_report_entry",
        entity_type="status_report",
        entity_id_attr="status_report_id",
        label="Daily status personnel entry",
        sensitive=("notes",),
    )

    registry.register_entity("timesheet", _may_read_timesheet)
    registry.track(Timesheet, record_type="timesheet", label="Timesheet")
    attendance_check = _filed(
        AttendanceRecord,
        "user_id",
        ("timesheet.read.department", "timesheet.approve"),
    )
    registry.register_entity("attendance", attendance_check)

    # Roster rule overrides on a correction (#380) are recorded under the
    # correction; whoever may read the attendance may read them.
    async def _correction(session: AsyncSession, actor: User, entity_id: str) -> bool:
        correction_id = parse_uuid(entity_id)
        if correction_id is None:
            return False
        correction = await session.get(AttendanceCorrection, correction_id)
        if correction is None:
            return False
        return await attendance_check(session, actor, str(correction.attendance_id))

    registry.register_entity("attendance_correction", _correction)
    registry.track(
        AttendanceRecord,
        record_type="attendance",
        label="Shift attendance",
        sensitive=("notes",),
    )
    registry.track(
        AttendanceCorrection,
        record_type="attendance_correction",
        entity_type="attendance",
        entity_id_attr="attendance_id",
        label="Attendance correction",
        sensitive=("reason",),
    )
    registry.track(
        TimesheetEntry,
        record_type="timesheet_entry",
        entity_type="timesheet",
        entity_id_attr="timesheet_id",
        label="Timesheet entry",
        sensitive=("comments",),
    )

    permit_check = _owned(
        ParkingPermit,
        ("user_id", "submitted_by_user_id"),
        ("parking.permit.read.department",),
    )

    # Filed for somebody else: as long as it is in the filer's own list.
    async def _permit(session: AsyncSession, actor: User, entity_id: str) -> bool:
        left_the_list = await session.scalar(
            select(ParkingPermit.id).where(
                ParkingPermit.id == parse_uuid(entity_id),
                ParkingPermit.submitted_by_user_id == actor.id,
                ParkingPermit.user_id != actor.id,
                not_(works_where_filed(actor, ParkingPermit.department_id)),
            )
        )
        return left_the_list is None and await permit_check(session, actor, entity_id)

    registry.register_entity("parking_permit", _permit)
    registry.track(
        ParkingPermit,
        record_type="parking_permit",
        label="Parking permit",
        sensitive=("phone",),
    )

    registry.register_entity(
        "training_record",
        _owned(
            TrainingRecord,
            ("user_id",),
            ("hr.training.read.department", "hr.training.manage"),
        ),
    )
    registry.track(
        TrainingRecord,
        record_type="training_record",
        label="Training record",
        sensitive=("notes",),
    )

    registry.register_entity(
        "training_requirement",
        _department_permission(
            TrainingRequirement, "hr.training.read.department", uuid_id=True
        ),
    )
    registry.track(
        TrainingRequirement,
        record_type="training_requirement",
        label="Required training",
        exclude=("position_key", "course_key"),
    )

    registry.register_entity(
        "training_lesson",
        _department_permission(TrainingLesson, *_TRAINING_READ_KEYS, uuid_id=True),
    )
    # The questions hold their right answers, which nobody reads before answering.
    registry.track(
        TrainingLesson,
        record_type="training_lesson",
        label="Lesson",
        exclude=("questions",),
    )
    registry.register_entity(
        "training_path",
        _department_permission(TrainingPath, *_TRAINING_READ_KEYS, uuid_id=True),
    )
    # TrainingPathMember is not tracked: its rows are replaced as a whole, so
    # ``lessons._fill_path`` writes who was put on or taken off into the history of
    # the path, for the same readers.
    registry.track(
        TrainingPath,
        record_type="training_path",
        label="Lesson path",
        exclude=("name_key",),
    )
    registry.register_entity(
        "training_level_entry",
        _training_entry(TrainingLevelEntry),
    )
    registry.track(
        TrainingLevelEntry,
        record_type="training_level_entry",
        label="Lesson level",
        # How far somebody came is masked for who only reads the audit trail. The
        # reason is free text about a person and must not outlive the account.
        sensitive=("level", "withdraw_reason"),
        without_values=("withdraw_reason",),
    )
    registry.register_entity(
        "training_check_result", _training_entry(TrainingCheckResult)
    )
    registry.track(
        TrainingCheckResult,
        record_type="training_check_result",
        label="Lesson questions answered",
        exclude=("questions_version",),
        # How well somebody answered is masked like the level.
        sensitive=("correct",),
    )

    registry.register_entity("read_sign_document", _read_sign_document)
    registry.track(
        ReadSignDocument,
        record_type="read_sign_document",
        label="Read and sign document",
        exclude=("title",),
    )
    registry.track(
        ReadSignVersion,
        record_type="read_sign_version",
        entity_type="read_sign_document",
        entity_id_attr="document_id",
        label="Read and sign version",
        exclude=("change_note",),
        organisation_of=_read_sign_organisation,
    )

    registry.register_entity("employee_document", _document)
    registry.track(
        EmployeeDocument,
        record_type="employee_document",
        label="Document",
        # Title and file name can name a person or a case: keep them out of history.
        exclude=("object_key", "title", "original_filename"),
        sensitive=("description", "reference_number"),
    )

    # Employer registration is platform-admin owned; no membership is inferred.
    registry.register_entity("organisation", _organisation_admin, require_mfa=True)
    registry.track(Organisation, record_type="organisation", label="Organisation")
    # Roster rule sets (#380), organisation default and department rows alike:
    # who changed which limit and when. Overrides are logged separately in
    # hr.roster_rule_override and in the saved record's history.
    registry.track(
        RosterRuleSet,
        record_type="roster_rule_set",
        entity_type="organisation",
        entity_id_attr="organisation_id",
        label="Roster rules",
    )

    # Setup records: readable by whoever may manage or view that setup area.
    registry.register_entity(
        "department", _department_permission(Department, "hr.employment.manage")
    )
    registry.track(Department, record_type="department", label="Department")
    registry.register_entity(
        "grade", _department_permission(Grade, "hr.employment.manage")
    )
    registry.track(Grade, record_type="grade", label="Grade")
    registry.register_entity(
        "workflow_template",
        _department_permission(
            WorkflowTemplate, "workflow.template.view", uuid_id=True
        ),
    )
    registry.track(
        WorkflowTemplate, record_type="workflow_template", label="Approval workflow"
    )
    registry.track(
        WorkflowStepTemplate,
        record_type="workflow_step_template",
        entity_type="workflow_template",
        entity_id_attr="workflow_template_id",
        label="Approval step",
    )
    registry.register_entity(
        "calendar_event",
        _department_permission(CalendarEvent, "calendar.view", uuid_id=True),
    )
    registry.track(CalendarEvent, record_type="calendar_event", label="Calendar entry")
    registry.register_entity("public_holiday", _permission("calendar.view"))
    registry.track(PublicHoliday, record_type="public_holiday", label="Public holiday")

    # Roster period history: publish and published-roster changes saved despite
    # roster rule warnings (#380), for the department's roster managers.
    registry.register_entity(
        "roster_period",
        _department_permission(RosterPeriod, "roster.manage", uuid_id=True),
    )

    # Roster rule limits share a row with the timesheet submission policy; both are
    # history under the department, readable by those who manage its roster.
    registry.register_entity(
        "roster_rules", _department_permission(Department, "roster.manage")
    )
    registry.track(
        DepartmentPolicy,
        record_type="department_policy",
        entity_type="roster_rules",
        entity_id_attr="department_id",
        label="Roster rules and timesheet policy",
    )

    # Clock points: who created, rotated or deactivated them. The token hash is
    # never exposed.
    registry.register_entity(
        "clock_site",
        _department_permission(ClockSite, "roster.manage", uuid_id=True),
    )
    registry.track(
        ClockSite,
        record_type="clock_site",
        label="Clock point",
        exclude=("token_hash",),
    )

    # Phone punches: who punched, who approved or rejected, and when.
    registry.register_entity(
        "clock_punch",
        _owned(
            ClockPunch,
            ("user_id",),
            ("timesheet.read.department", "timesheet.approve"),
        ),
    )
    registry.track(
        ClockPunch,
        record_type="clock_punch",
        label="Phone clock punch",
        sensitive=("review_note",),
    )

    # Terminal import (ADR-0040): who is mapped to which device ID, and what became
    # of each imported punch. The device user ID is recorded; no biometric data is.
    registry.register_entity(
        "terminal_user",
        _department_permission(TerminalUser, "roster.manage", uuid_id=True),
    )
    registry.track(
        TerminalUser,
        record_type="terminal_user",
        label="Terminal user mapping",
        sensitive=("device_user_id",),
    )
    registry.register_entity(
        "terminal_punch",
        _department_permission(TerminalPunch, "roster.manage", uuid_id=True),
    )
    registry.track(
        TerminalPunch,
        record_type="terminal_punch",
        label="Terminal punch",
        sensitive=("device_user_id",),
    )

    # Payroll inputs: periods (status, approval, export count) and lines entered
    # by hand under the period; calendars, the catalogue, pay profiles and
    # department defaults under the organisation. Computed lines are bulk
    # writes summarised by one "compute" entry per computation.
    registry.register_entity("pay_period", _payroll_period)
    registry.track(PayPeriod, record_type="pay_period", label="Pay period")
    registry.track(
        PayLine,
        record_type="pay_line",
        entity_type="pay_period",
        entity_id_attr="period_id",
        label="Pay line",
        sensitive=("reason",),
        # Money never enters change history: amounts are read from the period.
        exclude=("amount_minor", "hourly_rate", "multiplier", "fixed_amount_minor"),
    )
    registry.track(
        EmployeeBasicPay,
        record_type="employee_basic_pay",
        entity_type="payroll_money",
        entity_id_attr="organisation_id",
        label="Basic pay",
        sensitive=("reason",),
        exclude=("amount_minor", "standard_monthly_hours"),
    )
    # Statutory tables and enrolments: organisation-wide read.amounts only, and
    # no money values in history (they are read from the tables themselves).
    for model, record_type, label, money in (
        (TaxTable, "tax_table", "Income tax table", ("annual_allowance_minor",)),
        (
            SocialInsuranceScheme,
            "social_insurance_scheme",
            "Social insurance scheme",
            (
                "monthly_ceiling_minor",
                "weekly_ceiling_minor",
                "fortnightly_ceiling_minor",
            ),
        ),
        (
            DeductionType,
            "deduction_type",
            "Deduction type",
            ("employee_amount_minor", "employer_amount_minor", "premium_minor"),
        ),
    ):
        registry.track(
            model,
            record_type=record_type,
            entity_type="payroll_money",
            entity_id_attr="organisation_id",
            label=label,
            exclude=money,
        )
    registry.track(
        Payslip,
        record_type="payslip",
        entity_type="pay_period",
        entity_id_attr="period_id",
        label="Payslip",
        # B5: history keeps id, period and hash only; the snapshot holds pay.
        exclude=("snapshot", "net_minor", "user_id", "issued_by_user_id"),
    )
    registry.track(
        PayrollExportSetting,
        record_type="payroll_export_setting",
        entity_type="payroll_settings",
        entity_id_attr="organisation_id",
        label="Bank and GL export settings",
    )
    registry.track(
        EmployeeDeduction,
        record_type="employee_deduction",
        entity_type="payroll_money",
        entity_id_attr="organisation_id",
        label="Employee deduction",
        sensitive=("authorisation_reference",),
        exclude=("employee_amount_minor",),
    )
    registry.track(
        PayDeductionLine,
        record_type="pay_deduction_line",
        entity_type="pay_period",
        entity_id_attr="period_id",
        label="Deduction line",
        exclude=("base_minor", "employee_minor", "employer_minor"),
    )
    registry.track(
        PayItemRate,
        record_type="pay_item_rate",
        entity_type="payroll_money",
        entity_id_attr="organisation_id",
        label="Pay item rate",
        exclude=(
            "amount_minor",
            "multiplier",
            "guaranteed_hours",
            "guaranteed_multiplier",
        ),
    )
    registry.register_entity("payroll_money", _payroll_money)
    registry.register_entity("payroll_settings", _payroll_settings)
    registry.track(
        PayCalendar,
        record_type="pay_calendar",
        entity_type="payroll_settings",
        entity_id_attr="organisation_id",
        label="Pay calendar",
    )
    registry.track(
        PayItem,
        record_type="pay_item",
        entity_type="payroll_settings",
        entity_id_attr="organisation_id",
        label="Pay item",
    )
    # The override reason is free text about pay: stored, but masked on read
    # unless the reader holds audit.view_sensitive (N3: the gate for the value
    # itself stays organisation-wide hr.payroll.read.amounts).
    registry.track(
        EmployeePayProfile,
        record_type="employee_pay_profile",
        entity_type="payroll_settings",
        entity_id_attr="organisation_id",
        label="Employee pay profile",
        sensitive=("calendar_override_reason",),
    )
    registry.track(
        PayrollDepartmentSetting,
        record_type="payroll_department_setting",
        entity_type="payroll_settings",
        entity_id_attr="organisation_id",
        label="Payroll department default",
    )
