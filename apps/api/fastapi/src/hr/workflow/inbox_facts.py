"""What an approver reads about a form before deciding, for the inbox.

One query for each kind of form on the page, and one for the names. Only for
instances the inbox already returned, so nobody reads a form they may not act on.
Left out on purpose: the free notes of an absence and phone numbers.
"""

import uuid
from collections.abc import Sequence
from datetime import date
from typing import cast

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.hr.absentee.models import AbsenteeReport
from src.hr.dailystatus.models import StatusReport
from src.hr.exchange.models import ShiftSwapRequest
from src.hr.parking.models import ParkingPermit
from src.hr.workflow.models import WorkflowInstance
from src.hr.workflow.schemas import WorkflowInboxFact

Form = ShiftSwapRequest | AbsenteeReport | StatusReport | ParkingPermit
Names = dict[uuid.UUID, str]
FORMS: dict[str, type[Form]] = {
    "shift_swap": ShiftSwapRequest,
    "absentee_report": AbsenteeReport,
    "status_report": StatusReport,
    "parking_permit": ParkingPermit,
}


def _text(label: str, value: object) -> WorkflowInboxFact | None:
    if value is None or value == "":
        return None
    if isinstance(value, bool):
        value = "Yes" if value else "No"
    return WorkflowInboxFact(label=label, value=str(value))


def _date(label: str, value: date | None) -> WorkflowInboxFact | None:
    if value is None:
        return None
    return WorkflowInboxFact(label=label, value=value.isoformat(), kind="date")


def _code(label: str, value: str | None) -> WorkflowInboxFact | None:
    if value is None:
        return None
    return WorkflowInboxFact(label=label, value=value, kind="code")


def _facts(form: Form, names: Names) -> list[WorkflowInboxFact]:
    if isinstance(form, ShiftSwapRequest):
        found = [
            _text("Asked by", names.get(form.requesting_user_id)),
            _text("Exchange with", names.get(form.counterpart_user_id)),
            _text("Colleague has agreed", form.counterpart_agreed),
            _code("Kind of exchange", form.swap_type.value),
            _date("Date to give away", form.source_date),
            _text("Shift to give away", form.source_shift_code),
            _date("Date to work instead", form.target_date),
            _text("Shift to work instead", form.target_shift_code),
            _date("Starts on", form.effective_date),
            _date("Goes back on", form.restoration_date),
            _text("Reason", form.reason),
        ]
    elif isinstance(form, AbsenteeReport):
        replacement = form.replacement_user_id
        found = [
            _text("Absent person", names.get(form.user_id)),
            _date("Date", form.report_date),
            _text("Expected shift", form.expected_shift_code),
            _text("Absent from", form.absence_start_time),
            _text("Absent until", form.absence_end_time),
            _code("Reason", form.reason.value),
            _text("Replacement arranged", form.replacement_arranged),
            _text("Replacement", names.get(replacement) if replacement else None),
        ]
    elif isinstance(form, StatusReport):
        found = [
            _date("Date", form.report_date),
            _text("Shift", form.shift_code),
            _text("Everybody reported on time", form.all_personnel_reported_on_time),
            _text("About the staff", form.personnel_explanation),
            _text("Operations affected", form.affected_operations),
            _text("About the operations", form.affected_operations_explanation),
            _text("All equipment working", form.all_equipment_operational),
            _text("About the equipment", form.equipment_issue_reason),
            _text("What was done about it", form.equipment_remedy_action),
            _text("Incident reports sent", form.incident_reports_submitted),
            _text("About the incidents", form.incident_explanation),
            _text("Weather", form.weather_summary),
            _text("Equipment", form.equipment_summary),
            _text("Staff", form.personnel_summary),
            _text("Runway", form.runway_status),
            _text("Navigation aids", form.navaids_status),
            _text("Communications", form.communications_status),
            _text("Remarks", form.general_remarks),
        ]
    else:
        found = [
            _text("Permit for", names.get(form.user_id)),
            _code("Asked for", form.action_requested.value),
            _text("Details", form.action_other_detail),
            _text("Vehicle", form.vehicle_registration_no),
            _text("Company", form.company_name),
            _date("Insurance from", form.vehicle_insurance_issue_date),
            _date("Insurance until", form.vehicle_insurance_expiry_date),
        ]
    return [fact for fact in found if fact is not None]


def _people(form: Form) -> list[uuid.UUID]:
    if isinstance(form, ShiftSwapRequest):
        return [form.requesting_user_id, form.counterpart_user_id]
    if isinstance(form, AbsenteeReport):
        replacement = form.replacement_user_id
        return [form.user_id, *([replacement] if replacement else [])]
    return [form.user_id] if isinstance(form, ParkingPermit) else []


async def inbox_facts(
    session: AsyncSession, instances: Sequence[WorkflowInstance]
) -> dict[uuid.UUID, list[WorkflowInboxFact]]:
    """The facts of each instance that has a form listed in ``FORMS``."""
    forms: dict[uuid.UUID, Form] = {}
    for entity_type, model in FORMS.items():
        wanted = {
            instance.entity_id: instance.id
            for instance in instances
            if instance.entity_type == entity_type
        }
        if not wanted:
            continue
        rows = await session.execute(select(model).where(model.id.in_(wanted)))
        for form in cast(Sequence[Form], rows.scalars().all()):
            # A form that has moved to another approval is not this one's to show.
            if form.workflow_instance_id == wanted[form.id]:
                forms[wanted[form.id]] = form
    people = {person for form in forms.values() for person in _people(form)}
    names: Names = {}
    if people:
        named = await session.execute(
            select(
                User.id, func.trim(func.concat(User.first_name, " ", User.last_name))
            ).where(User.id.in_(people))
        )
        names = {user_id: str(name) for user_id, name in named.all()}
    return {instance_id: _facts(form, names) for instance_id, form in forms.items()}
