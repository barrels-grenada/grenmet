import base64
import binascii
import hashlib
import io
import json
import logging
import uuid
from collections.abc import Sequence
from datetime import datetime
from typing import NotRequired, TypedDict

from fastapi.concurrency import run_in_threadpool
from fastapi.encoders import jsonable_encoder
from PIL import Image, ImageChops, UnidentifiedImageError
from pydantic import JsonValue
from sqlalchemy import ColumnElement, and_, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.inspection import inspect

from src.auth.models import User
from src.auth.policy import require_permission
from src.exceptions import AppException
from src.hr.exceptions import HRPermissionDeniedError, HRValidationError
from src.hr.organisations import (
    department_for,
    permitted_departments,
    require_organisation_permission,
    working_in_department,
    works_where_filed,
)
from src.utils.datetime import utc_now

from . import forms
from .models import SavedSignature, SignedDocument
from .schemas import BlankFormType, SignaturePublic

logger = logging.getLogger(__name__)

TITLES = {
    "leave_request": "Application for Leave of Absence",
    "shift_swap": "Shift Exchange Requisition",
    "absentee_report": "Absentee Report",
    "status_report": "Daily Airport Status Report",
    "timesheet": "Official Time Sheet",
    "parking_permit": "Airport Security Parking Access",
}

# The key each form is filed with.
_FILING_KEYS = {
    "leave_request": "leave.request.create.self",
    "shift_swap": "shift_swap.request.create.self",
    "absentee_report": "absentee.report.create",
    "status_report": "status.report.create",
    "parking_permit": "parking.permit.create",
    "timesheet": "timesheet.submit.self",
}


def normalize_image(data_url: str) -> bytes:
    if not data_url.startswith("data:image/png;base64,"):
        raise HRValidationError("Upload or draw a PNG signature")
    try:
        raw = base64.b64decode(data_url.split(",", 1)[1], validate=True)
        if len(raw) > 256000:
            raise HRValidationError("Signature must be smaller than 250 KB")
        with Image.open(io.BytesIO(raw)) as source:
            if source.format != "PNG" or not (
                16 <= source.width <= 2000 and 16 <= source.height <= 1000
            ):
                raise HRValidationError(
                    "Signature dimensions must be 16–2000 by 16–1000 pixels"
                )
            rgba = source.convert("RGBA")
            image = Image.new("RGB", source.size, "white")
            image.paste(rgba, mask=rgba.getchannel("A"))
            if (
                ImageChops.difference(
                    image, Image.new("RGB", source.size, "white")
                ).getbbox()
                is None
            ):
                raise HRValidationError("Signature cannot be blank")
            image.thumbnail((800, 300))
            output = io.BytesIO()
            image.save(output, format="PNG")
            return output.getvalue()
    except (
        ValueError,
        binascii.Error,
        UnidentifiedImageError,
        OSError,
        Image.DecompressionBombError,
    ) as error:
        raise HRValidationError("Invalid PNG signature") from error


def public_signature(signature: SavedSignature) -> SignaturePublic:
    return SignaturePublic(
        version=signature.version,
        image_data_url="data:image/png;base64,"
        + base64.b64encode(signature.image).decode(),
        updated_at=signature.updated_at,
    )


async def save_signature(
    session: AsyncSession, actor: User, data_url: str
) -> SavedSignature:
    image = await run_in_threadpool(normalize_image, data_url)
    # The account lock first, as account deletion takes it: an upload that waited while
    # the deletion ran is refused, not saved after the signature was deleted.
    from src.organisations import grants

    await grants.refuse_deleted_account(session, actor.id)
    # Lock the user even for first upload, so two first uploads cannot race.
    await session.execute(select(User.id).where(User.id == actor.id).with_for_update())
    saved = await session.get(SavedSignature, actor.id, populate_existing=True)
    if saved is None:
        saved = SavedSignature(user_id=actor.id, image=image)
    else:
        saved.image = image
        saved.version = uuid.uuid4()
        saved.updated_at = utc_now()
    session.add(saved)
    await session.commit()
    logger.info("Saved signature updated", extra={"actor_id": str(actor.id)})
    return saved


async def delete_signature(session: AsyncSession, actor: User) -> None:
    await session.execute(select(User.id).where(User.id == actor.id).with_for_update())
    saved = await session.get(SavedSignature, actor.id, populate_existing=True)
    if saved:
        await session.delete(saved)
    await session.commit()


class DocumentSnapshot(TypedDict):
    organisation: str
    entity_type: str
    entity_id: str
    signer_name: str
    signed_at: str | None
    form: dict[str, JsonValue]
    blank: NotRequired[bool]


async def build_document_snapshot(
    *,
    session: AsyncSession,
    actor: User,
    entity_type: str,
    entity_id: str,
    department_id: str,
    values: dict[str, object],
    signed_at: datetime | None,
) -> DocumentSnapshot:
    """Resolve identity and department labels for both previews and signed copies."""
    from src.hr.models import Organisation
    from src.staff.service import employment_for

    subject_id = uuid.UUID(
        str(values.get("user_id") or values.get("requesting_user_id") or actor.id)
    )
    subject = await session.get(User, subject_id)
    values["employee_name"] = subject.full_name if subject else str(subject_id)
    employment = await employment_for(session, subject_id)
    supervisor = (
        await session.get(User, employment.supervisor_id)
        if employment and employment.supervisor_id
        else None
    )
    values["supervisor_name"] = supervisor.full_name if supervisor else ""
    if entity_type == "shift_swap" and values.get("counterpart_user_id"):
        counterpart = await session.get(
            User, uuid.UUID(str(values["counterpart_user_id"]))
        )
        values["counterpart_name"] = counterpart.full_name if counterpart else ""
    acting_officer_id = values.get("acting_officer_id")
    if acting_officer_id:
        acting_officer = await session.get(User, uuid.UUID(str(acting_officer_id)))
        values["acting_officer_name"] = (
            acting_officer.full_name if acting_officer else ""
        )
    department = await department_for(session, department_id)
    values["department_name"] = department.name
    organisation = await session.get(Organisation, department.organisation_id)
    return {
        "entity_type": entity_type,
        "entity_id": entity_id,
        "organisation": organisation.name
        if organisation
        else department.organisation_id,
        "signer_name": actor.full_name,
        "signed_at": signed_at.isoformat() if signed_at else None,
        "form": jsonable_encoder(values),
    }


def render_leave_pdf(snapshot: DocumentSnapshot, image: bytes | None) -> bytes:
    """Render the GAA leave sheet for the preview, the signed copy and the blank."""
    form = snapshot["form"]
    blank = snapshot.get("blank", False)
    signed_at = snapshot["signed_at"]

    def value(key: str) -> str:
        return forms.text(form.get(key))

    def period(start: str, end: str) -> str:
        parts = [forms.day(form.get(start)), forms.day(form.get(end))]
        return "" if blank else " / ".join(parts)

    leave_type = forms.ticks(
        (label, form.get("leave_type") == code)
        for label, code in (
            ("Annual Vacation", "VACATION"),
            ("Maternity Leave", "MATERNITY"),
            ("Professional Appointment", "PROFESSIONAL_APPOINTMENT"),
            ("Family Bereavement", "BEREAVEMENT"),
            ("Paternity Leave", "PATERNITY"),
            ("Jury Duty (provisional)", "JURY_DUTY"),
            ("Other", "OTHER"),
        )
    )
    sections = (
        (
            "Employee",
            forms.fields(
                ("Employee Name", value("employee_name"), 3),
                ("Department", value("department_name"), 3),
                ("Employee request for leave (days)", value("days_requested"), 2),
                ("Start Date / End Date", period("start_date", "end_date"), 4),
            ),
        ),
        (
            "Type of leave",
            forms.fields(
                ("Type of leave (tick one)", leave_type, 6),
                (
                    "Professional appointment (Bank / Medical / Legal / Dental)",
                    forms.plain(form.get("professional_appointment_subtype")),
                    3,
                ),
                (
                    "Other / jury duty — state reason or summons reference",
                    value("reason"),
                    3,
                ),
                (
                    "Salary in advance",
                    forms.yes_no(form.get("salary_in_advance")),
                    2,
                ),
                ("Where is the leave to be spent?", value("leave_address"), 2),
                ("Travel From / To", period("travel_from_date", "travel_to_date"), 2),
            ),
        ),
        (
            "Approval",
            forms.fields(
                (
                    "Acting appointment required",
                    forms.yes_no(form.get("requires_acting_appointment")),
                    2,
                ),
                ("Acting officer", value("acting_officer_name"), 2),
                ("Decision", forms.yes_no(None) if blank else forms.NOT_HERE, 2),
                ("Comments", value("head_of_dept_comments"), 6),
                *((("Reasons", "", 6),) if blank else ()),
            )
            + forms.signatures(
                forms.signed_row(
                    "Employee",
                    snapshot["signer_name"],
                    image,
                    signed_at,
                    blank=blank,
                ),
                forms.other_row("Supervisor", form.get("supervisor_name"), blank=blank),
                forms.other_row("Department Manager", blank=blank),
                forms.other_row("Divisional Director of Operations", blank=blank),
                forms.other_row("CEO", blank=blank),
            ),
        ),
        (
            "For Human Resources only",
            forms.fields(
                (
                    "Previous balance / Days requested / New balance",
                    "" if blank else f"— / {value('days_requested')} / —",
                    3,
                ),
                (
                    "Expected return to work",
                    forms.day(form.get("expected_return_date")),
                    3,
                ),
            )
            + forms.signatures(forms.other_row("HR signature", blank=blank)),
        ),
    )
    return _sheet(
        snapshot,
        image,
        title="APPLICATION FOR LEAVE OF ABSENCE",
        form_name="GAA leave form",
        date_label="Date of application",
        date_value=signed_at or (None if blank else utc_now()),
        sections=sections,
    )


def render_absentee_pdf(snapshot: DocumentSnapshot, image: bytes | None) -> bytes:
    """Preserve the original absentee fields and distinguish reporter from subject."""
    form = snapshot["form"]
    blank = snapshot.get("blank", False)

    def value(key: str) -> str:
        return forms.text(form.get(key))

    shift = (
        ""
        if blank
        else f"{value('expected_shift_code')} / {value('absence_start_time')} — {value('absence_end_time')}"
    )
    reasons = forms.ticks(
        (label, form.get("reason") == code)
        for code, label in (
            ("UNCERTIFIED_SICK", "Uncertified Sick"),
            ("ILLNESS_FAMILY_MEMBER", "Illness (family member)"),
            ("ILLNESS_ON_JOB", "Illness on the Job"),
            ("TIME_OFF", "Time Off"),
            ("OTHER", "Other"),
        )
    )
    sections = (
        (
            "Employee",
            forms.fields(
                ("Employee Name", value("employee_name"), 3),
                ("Date of absence", forms.day(form.get("report_date")), 3),
                ("Department", value("department_name"), 3),
                ("Expected shift / Absence from — to", shift, 3),
            ),
        ),
        (
            "Reason",
            forms.note(
                "The above employee was absent from work on the above date for the reason checked:"
            )
            + forms.fields(
                ("Reason", reasons, 6),
                ("Reason(s)", value("notes"), 6),
            ),
        ),
        (
            "Signatures",
            forms.signatures(
                forms.signed_row(
                    "Reported by",
                    snapshot["signer_name"],
                    image,
                    snapshot["signed_at"],
                    blank=blank,
                ),
                forms.other_row("Supervisor", form.get("supervisor_name"), blank=blank),
                forms.other_row("Department Manager", blank=blank),
            )
            + forms.fields(
                (
                    "Submitted (Grenada local time)",
                    ""
                    if blank
                    else forms.moment(snapshot["signed_at"]) or "Not submitted",
                    3,
                ),
                (
                    "Review status",
                    forms.yes_no(None) if blank else forms.NOT_HERE,
                    3,
                ),
                *((("Reasons", "", 6),) if blank else ()),
            )
            + forms.note(
                "Please note: A reason must be provided by the employee for uncertified sick or illness on the job and documented on the form. Complete one report for each date of absence and submit it for supervisor review."
            ),
        ),
    )
    return _sheet(
        snapshot,
        image,
        title="ABSENTEE REPORT",
        form_name="GAA absentee report",
        sections=sections,
    )


def render_shift_exchange_pdf(snapshot: DocumentSnapshot, image: bytes | None) -> bytes:
    """Original exchange fields, using the same renderer for preview and signing."""
    form = snapshot["form"]
    blank = snapshot.get("blank", False)

    def value(key: str) -> str:
        return forms.text(form.get(key))

    def shift(on: str, code: str) -> str:
        return "" if blank else f"{forms.day(form.get(on))} — {value(code)}"

    agreed = form.get("counterpart_agreed") is True
    sections = (
        (
            "Request",
            forms.fields(
                ("Department", value("department_name"), 6),
                ("Name of employee requesting change", value("employee_name"), 3),
                (
                    "Name of employee with whom change is desired",
                    value("counterpart_name"),
                    3,
                ),
                (
                    "Date & shift requested for change",
                    shift("source_date", "source_shift_code"),
                    3,
                ),
                (
                    "Date & shift of return shift",
                    shift("target_date", "target_shift_code"),
                    3,
                ),
                ("Reason(s) for request", value("reason"), 6),
                (
                    "Submitted (Grenada local time)",
                    ""
                    if blank
                    else forms.moment(snapshot["signed_at"]) or "Not submitted",
                    6,
                ),
            )
            + forms.signatures(
                forms.signed_row(
                    "Name / signature of requesting employee",
                    form.get("employee_name"),
                    image,
                    snapshot["signed_at"],
                    blank=blank,
                ),
                forms.other_row(
                    "Name of employee agreeing to the change",
                    form.get("counterpart_name"),
                    blank=blank,
                    decision="Agreed" if agreed else "",
                    when=form.get("counterpart_agreed_at") if agreed else "",
                ),
            ),
        ),
        (
            "Supervisor’s recommendation",
            (
                forms.fields(("Recommended", forms.yes_no(None), 6), ("Reasons", "", 6))
                if blank
                else forms.note(
                    "Yes / No and reasons are recorded in the approval workflow."
                )
            )
            + forms.signatures(
                forms.other_row("Supervisor", form.get("supervisor_name"), blank=blank)
            ),
        ),
        (
            "For official use only",
            (
                forms.fields(("Approved", forms.yes_no(None), 6), ("Reasons", "", 6))
                if blank
                else forms.note(
                    "Approved: Yes / No · If No, reasons are recorded in the workflow."
                )
            )
            + forms.signatures(
                forms.other_row("Signature: Manager of Department", blank=blank),
                forms.other_row("Human Resource Department: Signature", blank=blank),
            )
            + forms.note(
                "Shift dates refer to the local shift start date, including overnight shifts."
            ),
        ),
    )
    return _sheet(
        snapshot,
        image,
        title="SHIFT EXCHANGE REQUISITION FORM",
        form_name="GAA shift exchange form",
        sections=sections,
    )


def _sheet(
    snapshot: DocumentSnapshot,
    image: bytes | None,
    *,
    title: str,
    form_name: str,
    sections: Sequence[tuple[str, str]],
    date_label: str = "Date",
    date_value: object = None,
    organisation: str = "",
    reference_label: str = "Reference",
    landscape: bool = False,
) -> bytes:
    """The shared frame, with what the copy is: blank, a draft or signed."""
    blank = snapshot.get("blank", False)
    reference = forms.text(snapshot["entity_id"])
    if snapshot["organisation"] and not organisation:
        reference += f" · {forms.text(snapshot['organisation'])}"
    if blank:
        state = "Blank form"
    elif image:
        state = "Filled in and signed in Barrels HR"
    else:
        state = "Draft, not signed"
    return forms.render(
        title=title,
        form_name=form_name,
        state=state,
        meta=(
            (reference_label, reference),
            (date_label, forms.day(date_value or snapshot["signed_at"])),
        ),
        sections=sections,
        organisation=organisation,
        draft=not blank and image is None,
        landscape=landscape,
    )


_HIDDEN = {"workflow_instance_id", "created_at", "updated_at"}
# Fields of a record that hold stored codes rather than what somebody typed.
_CODES = {
    "status",
    "leave_type",
    "swap_type",
    "action_requested",
    "personnel_status",
    "professional_appointment_subtype",
    "submission_mode",
}


def _label(key: str) -> str:
    return key.replace("_", " ").capitalize()


def _shown(key: str, value: object) -> str:
    if isinstance(value, bool):
        return "Yes" if value else "No"
    if key.endswith(("_date", "_start", "_end")):
        return forms.day(value)
    if key.endswith("_at"):
        return forms.moment(value)
    if key in _CODES:
        return forms.plain(value)
    return forms.text(value)


def _printable(values: dict[str, JsonValue]) -> dict[str, JsonValue]:
    """What a reader can use: stored identifiers are resolved to names elsewhere."""
    return {
        key: value
        for key, value in values.items()
        if value is not None
        and key not in _HIDDEN
        and key != "id"
        and not key.endswith("_id")
    }


def _entries(values: list[JsonValue]) -> str:
    rows = [_printable(value) for value in values if isinstance(value, dict)]
    keys = list(dict.fromkeys(key for row in rows for key in row))
    out = ""
    if keys:
        # Free text and dates get more room than a number.
        weights = [
            4 if key in {"comments", "notes"} else 3 if key.endswith("_date") else 2
            for key in keys
        ]
        out = forms.table(
            [_label(key) for key in keys],
            [[_shown(key, row.get(key)) for key in keys] for row in rows],
            widths=[weight * 100 // sum(weights) for weight in weights],
        )
    loose = [[forms.text(value)] for value in values if not isinstance(value, dict)]
    return out + (forms.table(("Entry",), loose) if loose else "")


def render_record_pdf(snapshot: DocumentSnapshot, image: bytes | None) -> bytes:
    """Any form without its own sheet: every stored value, with a signature row."""
    values = _printable(snapshot["form"])
    scalars = [
        (_label(key), _shown(key, value), 6 if len(str(value)) > 60 else 2)
        for key, value in values.items()
        if not isinstance(value, (list, dict))
    ]
    sections: list[tuple[str, str]] = []
    if scalars:
        sections.append(("Details", forms.fields(*scalars)))
    for key, value in values.items():
        if isinstance(value, list):
            sections.append((_label(key), _entries(value)))
    confirmation = (
        forms.note("I confirm this submission and apply my saved signature.")
        if image
        else ""
    )
    sections.append(
        (
            "Signature",
            forms.signatures(
                forms.signed_row(
                    "Signed and submitted by",
                    snapshot["signer_name"],
                    image,
                    snapshot["signed_at"],
                    blank=False,
                )
            )
            + confirmation,
        )
    )
    return _sheet(
        snapshot,
        image,
        title=TITLES[snapshot["entity_type"]],
        form_name=f"GAA {TITLES[snapshot['entity_type']].lower()}",
        sections=sections,
        organisation=snapshot["organisation"],
        reference_label="Document reference",
        landscape=snapshot["entity_type"] == "timesheet",
    )


def render_pdf(snapshot: DocumentSnapshot, image: bytes | None) -> bytes:
    if snapshot["entity_type"] == "parking_permit":
        from src.hr.parking.pdf import render_parking_pdf

        return render_parking_pdf(snapshot, image)
    if snapshot["entity_type"] == "shift_swap":
        return render_shift_exchange_pdf(snapshot, image)
    if snapshot["entity_type"] == "status_report":
        from src.hr.dailystatus.pdf import render_status_pdf

        return render_status_pdf(snapshot, image)
    if snapshot["entity_type"] == "leave_request":
        return render_leave_pdf(snapshot, image)
    if snapshot["entity_type"] == "absentee_report":
        return render_absentee_pdf(snapshot, image)
    return render_record_pdf(snapshot, image)


def render_blank_pdf(entity_type: str) -> bytes:
    """The same sheet with no values, to print and fill in by hand."""
    if entity_type == "timesheet":
        from src.hr.attendance.pdf import render_week_pdf

        return render_week_pdf(None)
    return render_pdf(
        {
            "organisation": "",
            "entity_type": entity_type,
            "entity_id": "",
            "signer_name": "",
            "signed_at": None,
            "form": {},
            "blank": True,
        },
        None,
    )


async def blank_form_pdf(
    session: AsyncSession, actor: User, form_type: BlankFormType, department_id: str
) -> bytes:
    """Print an empty form: the key that files it, in the person's own department."""
    require_permission(current_user=actor, permission_key=_FILING_KEYS[form_type.value])
    await department_for(session, department_id)
    if actor.id not in await working_in_department(session, [actor.id], department_id):
        raise HRPermissionDeniedError("Blank forms are limited to your department")
    return await run_in_threadpool(render_blank_pdf, form_type.value)


async def capture(
    *,
    session: AsyncSession,
    actor: User,
    entity: object,
    entity_type: str,
    signature_version: uuid.UUID | None,
) -> None:
    """Called only after the form service authorizes submission; never commits."""
    await session.execute(select(User.id).where(User.id == actor.id).with_for_update())
    inspected_entity = inspect(entity)
    assert inspected_entity is not None
    values = {
        attribute.key: getattr(entity, attribute.key)
        for attribute in inspected_entity.mapper.column_attrs
    }
    entity_id = uuid.UUID(str(values["id"]))
    existing = await session.scalar(
        select(SignedDocument)
        .where(
            SignedDocument.entity_type == entity_type,
            SignedDocument.entity_id == entity_id,
        )
        .order_by(SignedDocument.revision.desc())
        .limit(1)
    )
    if existing:
        from src.hr.workflow.models import WorkflowInstance, WorkflowStatus

        workflow_id = values.get("workflow_instance_id")
        workflow = (
            await session.get(WorkflowInstance, workflow_id) if workflow_id else None
        )
        if (
            workflow is None
            or workflow.entity_id != entity_id
            or workflow.entity_type != entity_type
            or workflow.status != WorkflowStatus.PENDING
            or workflow.submitted_at is None
            or workflow.submitted_at <= existing.signed_at
        ):
            raise HRValidationError("This submission has already been signed")
        if signature_version is None:
            raise HRValidationError(
                "Review and sign the corrected form before resubmitting"
            )
    if signature_version is None:
        return
    saved = await session.get(SavedSignature, actor.id, populate_existing=True)
    if saved is None or saved.version != signature_version:
        raise HRValidationError(
            "Your saved signature changed or was deleted. Review it again before signing."
        )
    if entity_type == "timesheet":
        from src.hr.timesheet.models import TimesheetEntry

        entries = (
            (
                await session.execute(
                    select(TimesheetEntry)
                    .where(TimesheetEntry.timesheet_id == entity_id)
                    .order_by(TimesheetEntry.entry_date, TimesheetEntry.id)
                )
            )
            .scalars()
            .all()
        )
        values["entries"] = [
            {
                attribute.key: getattr(entry, attribute.key)
                for attribute in inspect(entry).mapper.column_attrs
            }
            for entry in entries
        ]
    elif entity_type == "status_report":
        from src.hr.dailystatus.models import StatusReportEntry

        status_entries = (
            (
                await session.execute(
                    select(StatusReportEntry)
                    .where(StatusReportEntry.status_report_id == entity_id)
                    .order_by(StatusReportEntry.id)
                )
            )
            .scalars()
            .all()
        )
        name_rows = await session.execute(
            select(
                User.id, func.trim(func.concat(User.first_name, " ", User.last_name))
            ).where(User.id.in_([entry.user_id for entry in status_entries]))
        )
        status_names = {user_id: str(name) for user_id, name in name_rows}
        values["entries"] = [
            {
                "employee_name": status_names[entry.user_id],
                **{
                    attribute.key: getattr(entry, attribute.key)
                    for attribute in inspect(entry).mapper.column_attrs
                },
            }
            for entry in status_entries
        ]
    signed_at = utc_now()
    snapshot = await build_document_snapshot(
        session=session,
        actor=actor,
        entity_type=entity_type,
        entity_id=str(entity_id),
        department_id=str(values["department_id"]),
        values=values,
        signed_at=signed_at,
    )
    pdf = await run_in_threadpool(render_pdf, snapshot, saved.image)
    subject_id = uuid.UUID(
        str(values.get("user_id") or values.get("requesting_user_id") or actor.id)
    )
    department = await department_for(session, str(values["department_id"]))
    session.add(
        SignedDocument(
            entity_type=entity_type,
            entity_id=entity_id,
            revision=existing.revision + 1 if existing else 1,
            supersedes_document_id=existing.id if existing else None,
            signer_id=actor.id,
            subject_id=subject_id,
            department_id=department.id,
            signer_name=actor.full_name,
            signature_version=saved.version,
            signed_at=signed_at,
            snapshot=json.dumps(snapshot, sort_keys=True),
            pdf=pdf,
            sha256=hashlib.sha256(pdf).hexdigest(),
        )
    )
    await session.flush()
    logger.info(
        "HR document signed",
        extra={"actor_id": str(actor.id), "entity_id": str(entity_id)},
    )


def _own_copies(actor: User) -> ColumnElement[bool]:
    """Copies about the actor, and those they signed about somebody else while they
    work where it was filed."""
    return or_(
        SignedDocument.subject_id == actor.id,
        and_(
            SignedDocument.signer_id == actor.id,
            works_where_filed(actor, SignedDocument.department_id),
        ),
    )


async def get_document(
    session: AsyncSession, actor: User, document_id: uuid.UUID
) -> SignedDocument:
    record = await session.get(SignedDocument, document_id)
    if record is None:
        raise AppException("Signed document not found", 404)
    if record.entity_type == "shift_swap":
        # The colleague named on this signed copy, whoever a later version names.
        form = json.loads(record.snapshot)["form"]
        if form.get("counterpart_user_id") == str(actor.id):
            return record
    own = await session.scalar(
        select(SignedDocument.id).where(
            SignedDocument.id == document_id, _own_copies(actor)
        )
    )
    if own is None:
        department = await department_for(session, record.department_id)
        for key in ("hr.document.read.department", "hr.document.manage"):
            departments = await permitted_departments(
                session, actor, department.organisation_id, key
            )
            if record.department_id not in departments:
                continue
            try:
                # SELF grants never confer access to another employee's evidence.
                await require_organisation_permission(
                    session,
                    actor,
                    department.organisation_id,
                    key,
                    record.department_id,
                )
            except AppException as error:
                if error.status_code != 403:
                    raise
            else:
                break
        else:
            raise AppException("Not allowed to read this signed document", 403)
    return record


async def list_documents(
    session: AsyncSession,
    actor: User,
    skip: int,
    limit: int,
    entity_type: str | None = None,
) -> tuple[list[SignedDocument], int]:
    query = select(SignedDocument).where(_own_copies(actor))
    if entity_type is not None:
        query = query.where(SignedDocument.entity_type == entity_type)
    count = await session.scalar(select(func.count()).select_from(query.subquery()))
    rows = (
        (
            await session.execute(
                query.order_by(SignedDocument.signed_at.desc(), SignedDocument.id)
                .offset(skip)
                .limit(limit)
            )
        )
        .scalars()
        .all()
    )
    return list(rows), count or 0
