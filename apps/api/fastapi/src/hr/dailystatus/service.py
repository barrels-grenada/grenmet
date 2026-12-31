import logging
import uuid
from datetime import date

from fastapi.concurrency import run_in_threadpool
from sqlalchemy import ColumnElement, and_, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.auth.policy import has_permission, require_permission
from src.hr.attendance.models import AttendanceRecord
from src.hr.constants import (
    ERROR_STATUS_REPORT_ACTION_NOT_ALLOWED,
    ERROR_STATUS_REPORT_NOT_DRAFT,
)
from src.hr.dependencies import get_status_report_or_404, lock_form
from src.hr.exceptions import (
    HRPermissionDeniedError,
    HRValidationError,
    StatusReportNotFoundError,
)
from src.hr.models import EDITABLE_STATUSES, EmploymentRecord, RequestStatus
from src.hr.organisations import (
    department_for,
    filed_in_organisation,
    permitted_departments,
    works_where_filed,
)
from src.hr.roster import service as roster_service
from src.hr.roster.models import (
    ROSTER_VISIBLE_PERIOD_STATUSES,
    RosterAssignment,
    RosterAvailability,
    RosterPeriod,
    ShiftCatalog,
)
from src.hr.signatures import service as signature_service
from src.hr.workflow import transitions as workflow_transitions
from src.hr.workflow.models import WorkflowInstance, WorkflowStatus, WorkflowType
from src.hr.workflow.service import start_workflow_for_entity, submit_draft_workflow
from src.organisations import grants
from src.utils.datetime import utc_now

from .models import PersonnelStatus, StatusReport, StatusReportEntry
from .schemas import (
    StatusReportCreate,
    StatusReportSubmit,
    StatusStaffingEntry,
    StatusStaffingPublic,
)

logger = logging.getLogger(__name__)


async def create_status_report(
    *, session: AsyncSession, current_user: User, payload: StatusReportCreate
) -> tuple[StatusReport, list[StatusReportEntry]]:
    require_permission(current_user=current_user, permission_key="status.report.create")
    await grants.refuse_deleted_account(session, current_user.id)
    await validate_payload(
        session, current_user, payload, submitting=not payload.as_draft
    )
    report = StatusReport(
        department_id=payload.department_id,
        report_date=payload.report_date,
        shift_code=payload.shift_code,
        shift_period=payload.shift_period,
        submitted_by_user_id=current_user.id,
        all_personnel_reported_on_time=payload.all_personnel_reported_on_time,
        personnel_explanation=payload.personnel_explanation,
        affected_operations=payload.affected_operations,
        affected_operations_explanation=payload.affected_operations_explanation,
        all_equipment_operational=payload.all_equipment_operational,
        equipment_issue_reason=payload.equipment_issue_reason,
        equipment_remedy_action=payload.equipment_remedy_action,
        incident_reports_submitted=payload.incident_reports_submitted,
        incident_explanation=payload.incident_explanation,
        weather_summary=payload.weather_summary,
        equipment_summary=payload.equipment_summary,
        personnel_summary=payload.personnel_summary,
        runway_status=payload.runway_status,
        navaids_status=payload.navaids_status,
        communications_status=payload.communications_status,
        general_remarks=payload.general_remarks,
        status=RequestStatus.DRAFT if payload.as_draft else RequestStatus.SUBMITTED,
    )
    # Flush to obtain the report id, add entries, start the workflow, then commit
    # once so the report, its entries, and its workflow instance are atomic.
    session.add(report)
    await session.flush()

    entries: list[StatusReportEntry] = []
    for entry_in in payload.entries:
        entry = StatusReportEntry(
            status_report_id=report.id,
            user_id=entry_in.user_id,
            personnel_status=entry_in.personnel_status,
            arrival_time=entry_in.arrival_time,
            departure_time=entry_in.departure_time,
            notes=entry_in.notes,
        )
        session.add(entry)
        entries.append(entry)

    report.workflow_instance_id = await start_workflow_for_entity(
        session=session,
        current_user=current_user,
        department_id=payload.department_id,
        workflow_type=WorkflowType.STATUS_REPORT,
        entity_type="status_report",
        entity_id=report.id,
        co_approver_user_ids=payload.co_approver_user_ids,
        submit=not payload.as_draft,
    )
    session.add(report)
    if not payload.as_draft:
        await signature_service.capture(
            session=session,
            actor=current_user,
            entity=report,
            entity_type="status_report",
            signature_version=payload.signature_version,
        )
    await session.commit()
    await session.refresh(report)
    # No per-row refresh: entry id/created_at/updated_at are Python-side
    # default_factory values and expire_on_commit=False keeps them after commit.
    logger.info(
        "Status report created",
        extra={"report_id": str(report.id), "user_id": str(current_user.id)},
    )
    return report, entries


async def _own_report_to_change(
    session: AsyncSession, current_user: User, report_id: uuid.UUID
) -> StatusReport:
    await grants.refuse_deleted_account(session, current_user.id)
    report = await lock_form(
        session, StatusReport, report_id, StatusReportNotFoundError
    )
    if report.submitted_by_user_id != current_user.id:
        raise HRPermissionDeniedError(ERROR_STATUS_REPORT_ACTION_NOT_ALLOWED)
    return report


async def submit_status_report(
    *,
    session: AsyncSession,
    current_user: User,
    status_report_id: uuid.UUID,
    payload: StatusReportSubmit,
) -> StatusReport:
    """Submit a previously-saved DRAFT status report into the approval chain."""
    require_permission(current_user=current_user, permission_key="status.report.create")
    report = await _own_report_to_change(session, current_user, status_report_id)
    if report.status not in EDITABLE_STATUSES:
        raise HRValidationError(ERROR_STATUS_REPORT_NOT_DRAFT)

    stored_entries = list(
        (
            await session.scalars(
                select(StatusReportEntry).where(
                    StatusReportEntry.status_report_id == report.id
                )
            )
        ).all()
    )
    await validate_payload(
        session, current_user, report, submitting=True, stored_entries=stored_entries
    )

    if report.workflow_instance_id:
        await submit_draft_workflow(
            session=session,
            current_user=current_user,
            workflow_instance_id=report.workflow_instance_id,
            co_approver_user_ids=payload.co_approver_user_ids,
            commit=False,
        )
    else:
        # Drafted before a template existed for the department — start fresh.
        workflow_id = await start_workflow_for_entity(
            session=session,
            current_user=current_user,
            department_id=report.department_id,
            workflow_type=WorkflowType.STATUS_REPORT,
            entity_type="status_report",
            entity_id=report.id,
            co_approver_user_ids=payload.co_approver_user_ids,
            submit=True,
        )
        if workflow_id:
            report.workflow_instance_id = workflow_id

    workflow_transitions.submit_request(report)
    report.updated_at = utc_now()
    session.add(report)
    await signature_service.capture(
        session=session,
        actor=current_user,
        entity=report,
        entity_type="status_report",
        signature_version=payload.signature_version,
    )
    await session.commit()
    await session.refresh(report)
    logger.info(
        "Status report submitted from draft",
        extra={"report_id": str(report.id), "user_id": str(current_user.id)},
    )
    return report


async def update_status_report(
    *,
    session: AsyncSession,
    current_user: User,
    report_id: uuid.UUID,
    payload: StatusReportCreate,
) -> StatusReport:
    """Edit a still-DRAFT status report in place (no new record is created)."""
    require_permission(current_user=current_user, permission_key="status.report.create")
    report = await _own_report_to_change(session, current_user, report_id)
    if report.status not in EDITABLE_STATUSES:
        raise HRValidationError(ERROR_STATUS_REPORT_NOT_DRAFT)

    if report.department_id != payload.department_id:
        raise HRValidationError("A saved report cannot change department")
    await validate_payload(session, current_user, payload, submitting=False)
    report.department_id = payload.department_id
    report.report_date = payload.report_date
    report.shift_code = payload.shift_code
    report.shift_period = payload.shift_period
    report.all_personnel_reported_on_time = payload.all_personnel_reported_on_time
    report.personnel_explanation = payload.personnel_explanation
    report.affected_operations = payload.affected_operations
    report.affected_operations_explanation = payload.affected_operations_explanation
    report.all_equipment_operational = payload.all_equipment_operational
    report.equipment_issue_reason = payload.equipment_issue_reason
    report.equipment_remedy_action = payload.equipment_remedy_action
    report.incident_reports_submitted = payload.incident_reports_submitted
    report.incident_explanation = payload.incident_explanation
    report.weather_summary = payload.weather_summary
    report.equipment_summary = payload.equipment_summary
    report.personnel_summary = payload.personnel_summary
    report.runway_status = payload.runway_status
    report.navaids_status = payload.navaids_status
    report.communications_status = payload.communications_status
    report.general_remarks = payload.general_remarks
    report.updated_at = utc_now()
    session.add(report)

    # Replace child entries: drop the existing rows and recreate from payload.
    existing = await session.execute(
        select(StatusReportEntry).where(StatusReportEntry.status_report_id == report.id)
    )
    for entry in existing.scalars().all():
        await session.delete(entry)
    for entry_in in payload.entries:
        session.add(
            StatusReportEntry(
                status_report_id=report.id,
                user_id=entry_in.user_id,
                personnel_status=entry_in.personnel_status,
                arrival_time=entry_in.arrival_time,
                departure_time=entry_in.departure_time,
                notes=entry_in.notes,
            )
        )

    await session.commit()
    await session.refresh(report)
    return report


async def delete_status_report(
    *, session: AsyncSession, current_user: User, report_id: uuid.UUID
) -> None:
    """Delete an own DRAFT status report (and its unstarted workflow)."""
    require_permission(current_user=current_user, permission_key="status.report.create")
    report = await _own_report_to_change(session, current_user, report_id)
    if report.status != RequestStatus.DRAFT:
        raise HRValidationError(ERROR_STATUS_REPORT_NOT_DRAFT)
    # As when it is edited: the department must still be open to its author.
    await require_report_scope(
        session, current_user, report.department_id, "status.report.create"
    )

    # Remove child entries first (they FK the report), then the report, then the
    if report.workflow_instance_id:
        instance = await session.get(WorkflowInstance, report.workflow_instance_id)
        if instance is not None and instance.status != WorkflowStatus.DRAFT:
            raise HRValidationError(
                "Previously submitted forms and approval history must be retained"
            )
    # DRAFT workflow instance (a draft has no step rows to clean up).
    existing = await session.execute(
        select(StatusReportEntry).where(StatusReportEntry.status_report_id == report.id)
    )
    for entry in existing.scalars().all():
        await session.delete(entry)
    workflow_instance_id = report.workflow_instance_id
    await session.delete(report)
    if workflow_instance_id:
        instance = await session.get(WorkflowInstance, workflow_instance_id)
        if instance:
            await session.delete(instance)
    await session.commit()


def _written_by(actor: User) -> ColumnElement[bool]:
    """Reports the actor wrote, while they work for the organisation they are for."""
    return and_(
        StatusReport.submitted_by_user_id == actor.id,
        works_where_filed(actor, StatusReport.department_id),
    )


async def read_status_report_details(
    *, session: AsyncSession, current_user: User, report_id: uuid.UUID
) -> tuple[StatusReport, list[StatusReportEntry]]:
    reads = has_permission(
        current_user=current_user, permission_key="status.report.read"
    )
    if not reads:
        # Whoever writes reports can open their own again, to finish or correct it.
        require_permission(
            current_user=current_user, permission_key="status.report.create"
        )
    report = await get_status_report_or_404(
        session=session,
        report_id=report_id,
    )
    if not reads:
        own = await session.scalar(
            select(StatusReport.id).where(
                StatusReport.id == report_id, _written_by(current_user)
            )
        )
        if own is None:
            raise HRPermissionDeniedError(ERROR_STATUS_REPORT_ACTION_NOT_ALLOWED)
    elif report.submitted_by_user_id != current_user.id:
        # A SELF grant covers the holder's own reports only.
        await require_report_scope(
            session, current_user, report.department_id, "status.report.read"
        )
    result = await session.execute(
        select(StatusReportEntry).where(StatusReportEntry.status_report_id == report_id)
    )
    entries = list(result.scalars().all())
    name_rows = (
        await session.execute(
            select(
                User.id, func.trim(func.concat(User.first_name, " ", User.last_name))
            ).where(User.id.in_([entry.user_id for entry in entries]))
        )
    ).all()
    names: dict[uuid.UUID, str] = {user_id: str(name) for user_id, name in name_rows}
    for entry in entries:
        entry.employee_name = names.get(entry.user_id)
    return report, entries


async def list_status_reports(
    *,
    session: AsyncSession,
    current_user: User,
    department_id: str | None = None,
    organisation_id: str | None = None,
    skip: int = 0,
    limit: int = 100,
) -> tuple[list[StatusReport], int]:
    statement = select(StatusReport)
    if not has_permission(
        current_user=current_user, permission_key="status.report.read"
    ):
        require_permission(
            current_user=current_user, permission_key="status.report.create"
        )
        statement = statement.where(_written_by(current_user))
    elif not current_user.is_superuser:
        from src.hr.organisations import organisation_choices

        allowed: set[str] = set()
        for org in await organisation_choices(session, current_user):
            allowed.update(
                await permitted_departments(
                    session, current_user, org.id, "status.report.read"
                )
            )
        statement = statement.where(
            or_(
                StatusReport.department_id.in_(allowed),
                StatusReport.submitted_by_user_id == current_user.id,
            )
        )
    if department_id:
        await require_report_scope(
            session, current_user, department_id, "status.report.read"
        )
        statement = statement.where(StatusReport.department_id == department_id)
    if organisation_id is not None:
        statement = statement.where(
            filed_in_organisation(StatusReport.department_id, organisation_id)
        )
    total = await session.scalar(select(func.count()).select_from(statement.subquery()))
    result = await session.execute(
        statement.order_by(StatusReport.created_at.desc()).offset(skip).limit(limit)
    )
    return list(result.scalars().all()), total or 0


async def require_report_scope(
    session: AsyncSession, actor: User, department_id: str, key: str
) -> None:
    require_permission(current_user=actor, permission_key=key)
    department = await department_for(session, department_id)
    allowed = await permitted_departments(
        session, actor, department.organisation_id, key
    )
    if department_id not in allowed:
        raise HRPermissionDeniedError("Status report department access denied")


async def validate_payload(
    session: AsyncSession,
    actor: User,
    payload: StatusReportCreate | StatusReport,
    *,
    submitting: bool,
    stored_entries: list[StatusReportEntry] | None = None,
) -> None:
    await require_report_scope(
        session, actor, payload.department_id, "status.report.create"
    )
    # AM/PM/D are retained for old clients and drafts; the working editor uses M/E/N.
    if payload.shift_code not in {"M", "E", "N", "AM", "PM", "D"}:
        raise HRValidationError("Choose a morning, evening or night report shift")
    entries = (
        payload.entries
        if isinstance(payload, StatusReportCreate)
        else (stored_entries or [])
    )
    ids = [entry.user_id for entry in entries]
    if len(ids) != len(set(ids)):
        raise HRValidationError("An employee can appear only once in a shift report")
    staff_ids = set(
        (
            await session.scalars(
                select(EmploymentRecord.user_id).where(
                    EmploymentRecord.department_id == payload.department_id,
                    EmploymentRecord.user_id.in_(ids),
                )
            )
        ).all()
    )
    if set(ids) != staff_ids:
        raise HRValidationError(
            "Personnel entries must belong to the report department"
        )
    if submitting:
        if payload.shift_code in {"M", "E", "N"} and any(
            value is None
            for value in (
                payload.all_personnel_reported_on_time,
                payload.affected_operations,
                payload.all_equipment_operational,
                payload.incident_reports_submitted,
            )
        ):
            raise HRValidationError(
                "Confirm the personnel, operations, equipment and incident answers"
            )
        if any(
            entry.personnel_status == PersonnelStatus.UNCONFIRMED for entry in entries
        ):
            raise HRValidationError(
                "Confirm each employee's shift status before submitting"
            )
        required = [
            (
                payload.all_personnel_reported_on_time is False,
                payload.personnel_explanation,
                "Explain personnel who did not report on time",
            ),
            (
                payload.affected_operations is True,
                payload.affected_operations_explanation,
                "Explain the affected operations",
            ),
            (
                payload.all_equipment_operational is False,
                payload.equipment_issue_reason,
                "Explain the equipment issue",
            ),
            (
                payload.all_equipment_operational is False,
                payload.equipment_remedy_action,
                "Record the equipment remedy or action pending",
            ),
            (
                payload.incident_reports_submitted is False,
                payload.incident_explanation,
                "Explain why incident reports are outstanding",
            ),
        ]
        for needed, value, message in required:
            if needed and not (value or "").strip():
                raise HRValidationError(message)


async def staffing_for_shift(
    *,
    session: AsyncSession,
    actor: User,
    department_id: str,
    report_date: date,
    shift_code: str,
) -> StatusStaffingPublic:
    await require_report_scope(session, actor, department_id, "status.report.create")
    if shift_code not in {"M", "E", "N"}:
        raise HRValidationError("Staffing requires M, E or N")
    codes = [shift_code, "D"] if shift_code in {"M", "E"} else [shift_code]
    rows = (
        await session.execute(
            select(
                RosterAssignment,
                func.trim(func.concat(User.first_name, " ", User.last_name)),
                ShiftCatalog,
            )
            .join(RosterPeriod, RosterPeriod.id == RosterAssignment.roster_period_id)
            .join(User, User.id == RosterAssignment.user_id)
            .join(ShiftCatalog, ShiftCatalog.code == RosterAssignment.shift_code)
            .where(
                RosterPeriod.department_id == department_id,
                RosterPeriod.status.in_(ROSTER_VISIBLE_PERIOD_STATUSES),
                RosterAssignment.assignment_date == report_date,
                RosterAssignment.shift_code.in_(codes),
            )
            .order_by(
                func.trim(func.concat(User.first_name, " ", User.last_name)), User.id
            )
        )
    ).all()
    availability = await roster_service.assignment_availability(
        session, [assignment.id for assignment, _, _ in rows]
    )
    # Recorded times follow the attendance rule, not the report's: the department's
    # attendance readers see them, anyone else only their own.
    department = await department_for(session, department_id)
    reads_attendance = department_id in await permitted_departments(
        session, actor, department.organisation_id, "timesheet.read.department"
    )
    actual_rows = (
        await session.execute(
            select(AttendanceRecord, WorkflowInstance.status)
            .outerjoin(
                WorkflowInstance,
                WorkflowInstance.id == AttendanceRecord.workflow_instance_id,
            )
            .where(
                AttendanceRecord.roster_assignment_id.in_(
                    [
                        assignment.id
                        for assignment, _, _ in rows
                        if reads_attendance or assignment.user_id == actor.id
                    ]
                )
            )
        )
    ).all()
    actual_by_assignment = {
        record.roster_assignment_id: (record, review_status)
        for record, review_status in actual_rows
    }
    entries = []
    for assignment, name, catalog in rows:
        actual = actual_by_assignment.get(assignment.id)
        available = availability.get(assignment.id, RosterAvailability.SCHEDULED)
        personnel = PersonnelStatus.UNCONFIRMED
        if available == RosterAvailability.ABSENT:
            personnel = PersonnelStatus.ABSENT
        elif available == RosterAvailability.LEAVE:
            personnel = PersonnelStatus.ON_LEAVE
        entries.append(
            StatusStaffingEntry(
                roster_assignment_id=assignment.id,
                user_id=assignment.user_id,
                employee_name=name,
                scheduled_shift_code=assignment.shift_code,
                scheduled_start_time=catalog.start_time,
                scheduled_end_time=catalog.end_time,
                ends_next_day=catalog.ends_next_day,
                availability=available,
                personnel_status=personnel,
                attendance_id=actual[0].id if actual else None,
                arrived_at=actual[0].arrived_at if actual else None,
                departed_at=actual[0].departed_at if actual else None,
                attendance_review_status=actual[1] if actual else None,
            )
        )
    return StatusStaffingPublic(
        department_id=department_id,
        report_date=report_date,
        shift_code=shift_code,
        entries=entries,
    )


async def preview_status_report_pdf(
    *, session: AsyncSession, actor: User, payload: StatusReportCreate
) -> bytes:
    await validate_payload(session, actor, payload, submitting=False)
    values = payload.model_dump(
        exclude={"signature_version", "co_approver_user_ids", "as_draft"}
    )
    name_rows = (
        await session.execute(
            select(
                User.id, func.trim(func.concat(User.first_name, " ", User.last_name))
            ).where(User.id.in_([entry.user_id for entry in payload.entries]))
        )
    ).all()
    names: dict[uuid.UUID, str] = {user_id: str(name) for user_id, name in name_rows}
    values["entries"] = [
        {**entry.model_dump(), "employee_name": names[entry.user_id]}
        for entry in payload.entries
    ]
    snapshot = await signature_service.build_document_snapshot(
        session=session,
        actor=actor,
        entity_type="status_report",
        entity_id="DRAFT",
        department_id=payload.department_id,
        values=values,
        signed_at=None,
    )
    from .pdf import render_status_pdf

    return await run_in_threadpool(render_status_pdf, snapshot, None)
