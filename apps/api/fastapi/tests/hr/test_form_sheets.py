"""Every GAA form on the shared sheet: filled, draft and blank for printing."""

import base64
import io
import re
import uuid
from datetime import UTC, date, datetime
from decimal import Decimal

import pytest
import weasyprint
from PIL import Image, ImageDraw

from src.hr.attendance.pdf import render_week_pdf
from src.hr.attendance.schemas import AttendanceShiftPublic, AttendanceWeekPublic
from src.hr.models import Organisation
from src.hr.signatures import service
from tests.factories import (
    assign_role,
    make_department,
    make_employee,
    make_role_with_permission,
    make_user,
)
from tests.utils.user import user_authentication_headers_async

SIGNED_AT = "2026-12-14T13:00:00+00:00"
NAMES = {
    "employee_name": "Sample Employee",
    "supervisor_name": "Sample Supervisor",
    "department_name": "Meteorology",
}

# Ordinary values for each form, and what a reader must find on its sheet.
FORMS: dict[str, tuple[dict[str, object], list[str]]] = {
    "leave_request": (
        {
            "leave_type": "VACATION",
            "start_date": "2027-02-01",
            "end_date": "2027-02-12",
            "days_requested": "10",
            "professional_appointment_subtype": "DENTAL",
            "reason": "Family visit",
            "salary_in_advance": False,
            "leave_address": "Grenada",
            "travel_from_date": "2027-02-02",
            "travel_to_date": "2027-02-11",
            "requires_acting_appointment": True,
            "acting_officer_name": "Sample Colleague",
            "head_of_dept_comments": "Cover arranged",
            "expected_return_date": "2027-02-15",
        },
        [
            "APPLICATION FOR LEAVE OF ABSENCE",
            "Employee Name",
            "Employee request for leave (days)",
            "1 February 2027 / 12 February 2027",
            "Type of leave",
            "X Annual Vacation",
            "Maternity Leave",
            "Professional Appointment",
            "Family Bereavement",
            "Paternity Leave",
            "Jury Duty (provisional)",
            "Other",
            "Professional appointment (Bank / Medical / Legal / Dental)",
            "Dental",
            "Other / jury duty — state reason or summons reference",
            "Family visit",
            "Salary in advance",
            "Where is the leave to be spent?",
            "Travel From / To",
            "2 February 2027 / 11 February 2027",
            "Acting appointment required",
            "Sample Colleague",
            "Decision",
            "Not on this copy",
            "Cover arranged",
            "Sample Supervisor",
            "Department Manager",
            "Divisional Director of Operations",
            "CEO",
            "For Human Resources only",
            "Previous balance / Days requested / New balance",
            "Expected return to work",
            "15 February 2027",
            "HR signature",
        ],
    ),
    "shift_swap": (
        {
            "counterpart_name": "Sample Colleague",
            "source_date": "2027-02-01",
            "source_shift_code": "M",
            "target_date": "2027-02-03",
            "target_shift_code": "N",
            "reason": "Medical appointment",
        },
        [
            "SHIFT EXCHANGE REQUISITION FORM",
            "Name of employee requesting change",
            "Name of employee with whom change is desired",
            "Date & shift requested for change",
            "1 February 2027 — M",
            "Date & shift of return shift",
            "3 February 2027 — N",
            "Reason(s) for request",
            "Medical appointment",
            "Name / signature of requesting employee",
            "Name of employee agreeing to the change",
            "Submitted (Grenada local time)",
            "Supervisor’s recommendation",
            "Yes / No and reasons are recorded in the approval workflow.",
            "For official use only",
            "Approved: Yes / No · If No, reasons are recorded in the workflow.",
            "Signature: Manager of Department",
            "Human Resource Department: Signature",
            "Shift dates refer to the local shift start date, including overnight shifts.",
        ],
    ),
    "absentee_report": (
        {
            "report_date": "2027-02-01",
            "expected_shift_code": "M",
            "absence_start_time": "06:00",
            "absence_end_time": "14:00",
            "reason": "UNCERTIFIED_SICK",
            "notes": "Called in before the shift",
        },
        [
            "ABSENTEE REPORT",
            "Date of absence",
            "Expected shift / Absence from — to",
            "M / 06:00 — 14:00",
            "The above employee was absent from work on the above date for the reason checked:",
            "2. Reason",
            "X Uncertified Sick",
            "Illness (family member)",
            "Illness on the Job",
            "Time Off",
            "Reason(s)",
            "Called in before the shift",
            "Reported by",
            "Submitted (Grenada local time)",
            "Review status",
            "Supervisor",
            "Department Manager",
            "Please note: A reason must be provided by the employee for uncertified sick or illness on the job and documented on the form. Complete one report for each date of absence and submit it for supervisor review.",
        ],
    ),
    "parking_permit": (
        {
            "company_name": "Sample Company",
            "phone": "473-000-0000",
            "vehicle_registration_no": "P 0000",
            "fee_amount": "40.00",
            "vehicle_insurance_issue_date": "2027-01-01",
            "vehicle_insurance_expiry_date": "2027-12-31",
            "action_requested": "NEW_PERMIT",
            "action_other_detail": "None",
            "decal_number": "D-1",
            "received_by": "Sample Colleague",
            "valid_from": "2027-02-01",
            "valid_to": "2028-01-31",
            "issued_at": "2027-02-01T12:00:00",
            "created_at": "2027-02-01T12:00:00",
        },
        [
            "PARKING ACCESS APPLICATION",
            "Airport security",
            "Application date: 1 February 2027",
            "Company name",
            "Employee name",
            "Phone",
            "Vehicle registration",
            "Recorded fee",
            "$40.00",
            "Insurance issue date",
            "Insurance expiry date",
            "31 December 2027",
            "Action requested",
            "X New Permit",
            "Annual Renewal",
            "Replacement (Lost/Stolen)",
            "Information Change",
            "Other",
            "Applicant / reporter",
            "Company authorizing / department head",
            "Decal issuance",
            "Decal number",
            "Received by (print name)",
            "Valid from",
            "Valid to",
            "Date issued",
            "Airport use only",
            "Authorizing Security Manager: recorded through the configured approval workflow.",
            "Request processed by / date: recorded with decal issuance. No recipient signature is implied by a printed name.",
        ],
    ),
    "status_report": (
        {
            "report_date": "2027-02-01",
            "shift_code": "M",
            "personnel_summary": "All present",
            "all_personnel_reported_on_time": True,
            "personnel_explanation": "Nothing to add",
            "affected_operations": False,
            "affected_operations_explanation": "No effect",
            "all_equipment_operational": None,
            "equipment_issue_reason": "Awaiting check",
            "equipment_remedy_action": "Technician called",
            "incident_reports_submitted": True,
            "incident_explanation": "No incidents",
            "general_remarks": "Quiet shift",
            "entries": [
                {
                    "employee_name": "Sample Colleague",
                    "personnel_status": "ON_TIME",
                    "arrival_time": "06:00",
                    "departure_time": "14:00",
                    "notes": "Tower",
                }
            ],
        },
        [
            "DAILY AIRPORT STATUS REPORT",
            "Absenteeism",
            "Comments on operational areas which may affect the status or efficiency of the airport. Dates refer to the local shift start; scheduled staffing is not proof of attendance.",
            "Personnel",
            "Have all persons scheduled for the shift reported on time?",
            "Has this affected the status / efficiency of your operations?",
            "Equipment",
            "Is all equipment under your jurisdiction operational?",
            "Unconfirmed",
            "Action taken to remedy the situation:",
            "Technician called",
            "Have all incident / accident reports been prepared and submitted to management?",
            "Operational status comments:",
            "Shift personnel",
            "Reported status",
            "Arrival",
            "Departure",
            "On time",
            "Tower",
            "Report submitted by:",
            "Submission date:",
            "Supervisor’s signature / date",
            "Manager’s signature / date",
            "Signed submissions preserve the submitted values.",
        ],
    ),
    "timesheet": (
        {
            "period_start": "2027-02-01",
            "period_end": "2027-02-14",
            "entries": [
                {
                    "entry_date": f"2027-02-{number:02d}",
                    "shift_code": "M",
                    "roster_hours": "8.00",
                    "actual_hours": "8.50",
                    "total_hours": "8.50",
                    "overtime_hours": "0.50",
                    "break_hours": "0.50",
                    "hours_worked": "8.00",
                    "medical_certificate_attached": False,
                    "comments": "On site",
                }
                for number in range(1, 15)
            ],
        },
        [
            "OFFICIAL TIME SHEET",
            "Period start",
            "14 February 2027",
            "Roster hours",
            "Actual hours",
            "Total hours",
            "Overtime hours",
            "Break hours",
            "Hours worked",
            "Medical certificate attached",
            "Comments",
            "On site",
            "Signed and submitted by",
        ],
    ),
}


def signature() -> bytes:
    image = Image.new("RGB", (320, 100), "white")
    ImageDraw.Draw(image).line((20, 70, 100, 20, 290, 30), fill="black", width=4)
    output = io.BytesIO()
    image.save(output, format="PNG")
    return output.getvalue()


def snapshot(kind: str, form: dict[str, object], *, signed: bool):
    return service.DocumentSnapshot(
        organisation="Grenada Airports Authority",
        entity_type=kind,
        entity_id="REF-1",
        signer_name="Sample Employee",
        signed_at=SIGNED_AT if signed else None,
        form={**NAMES, **form},
    )


@pytest.fixture
def sheets(monkeypatch):
    """The layouts WeasyPrint made; the last one is the sheet that was written."""
    made = []
    original = weasyprint.HTML.render

    def keep(self, *args, **kwargs):
        made.append(original(self, *args, **kwargs))
        return made[-1]

    monkeypatch.setattr(weasyprint.HTML, "render", keep)
    return made


def printed(page) -> str:
    """The words on one page, as laid out."""
    words = [getattr(box, "text", "") for box in page._page_box.descendants()]
    return " ".join(" ".join(words).split())


def whole(document) -> str:
    return " ".join(printed(page) for page in document.pages)


def squeezed(value: str) -> str:
    """Line breaks may fall inside a long word, so compare without spaces."""
    return "".join(value.split())


@pytest.mark.parametrize("signed", [True, False])
@pytest.mark.parametrize("kind", list(FORMS))
def test_filled_form_is_one_page_with_every_field_and_statement(sheets, kind, signed):
    form, expected = FORMS[kind]
    pdf = service.render_pdf(
        snapshot(kind, form, signed=signed), signature() if signed else None
    )

    assert pdf.startswith(b"%PDF-")
    document = sheets[-1]
    assert len(document.pages) == 1
    words = squeezed(whole(document))
    for wording in (*expected, "GRENADA AIRPORTS AUTHORITY", "Page 1 of 1"):
        assert squeezed(wording) in words, wording
    if kind != "timesheet":
        assert squeezed("Sample Supervisor") in words
    assert ("Draft, not signed" in whole(document)) is not signed
    assert ("Signed in Barrels HR" in whole(document)) is signed


# The form's own questions, statements and headings; none reports a decision.
PRINTED = (
    "Approved: Yes / No · If No, reasons are recorded in the workflow.",
    "Yes / No and reasons are recorded in the approval workflow.",
    "Authorizing Security Manager: recorded through the configured approval workflow.",
    "Request processed by / date: recorded with decal issuance.",
    "3. Approval",
    "Recorded fee",
    "Recorded work h",
)

CODE = r"\b[A-Z]+_[A-Z_]+\b"


@pytest.mark.parametrize("kind", list(FORMS))
def test_no_form_prints_a_stored_code(sheets, kind):
    codes = {"status": "IN_REVIEW", "action_requested": "ANNUAL_RENEWAL"}
    form = {**codes, **FORMS[kind][0]}
    service.render_pdf(snapshot(kind, form, signed=True), signature())

    assert not re.search(CODE, whole(sheets[-1]))


def test_weekly_timesheet_prints_no_stored_code(sheets):
    render_week_pdf(week(1))

    assert not re.search(CODE, whole(sheets[-1]))
    assert "NOT SUBMITTED" not in whole(sheets[-1])


@pytest.mark.parametrize("kind", list(FORMS))
def test_no_wording_claims_an_approval_that_the_copy_does_not_hold(sheets, kind):
    form, _ = FORMS[kind]
    service.render_pdf(snapshot(kind, form, signed=True), signature())

    words = whole(sheets[-1])
    for printed_on_the_form in PRINTED:
        words = words.replace(printed_on_the_form, "")
    suggests = r"\b(approved|approval|agreed|accepted|granted|recorded|see)\b"
    assert not re.search(suggests, words, re.IGNORECASE)
    if kind != "timesheet":
        assert "Not on this copy" in words


def test_a_stored_agreement_is_shown(sheets):
    form = {
        **FORMS["shift_swap"][0],
        "counterpart_agreed": True,
        "counterpart_agreed_at": "2027-01-20T12:00:00",
    }
    service.render_pdf(snapshot("shift_swap", form, signed=True), signature())

    assert "Agreed 20 January 2027" in whole(sheets[-1])


@pytest.mark.parametrize("kind", list(FORMS))
def test_blank_form_is_one_page_to_write_on(sheets, kind):
    pdf = service.render_blank_pdf(kind)

    assert pdf.startswith(b"%PDF-")
    document = sheets[-1]
    assert len(document.pages) == 1
    words = whole(document)
    for claim in (
        "Sample",
        "Draft",
        "Signed in Barrels HR",
        "Not on this copy",
        "workflow",
        "Unconfirmed",
    ):
        assert claim not in words
    assert not re.search(r"\bX\b", words), "a blank form has no ticked box"
    if kind in {"leave_request", "shift_swap", "absentee_report", "parking_permit"}:
        assert "Yes No" in words
        assert "Reasons" in words


@pytest.mark.parametrize("kind", list(FORMS))
def test_every_value_is_escaped(sheets, kind):
    hostile = "A & <b>\"B\"</b> 'C'"
    form = {
        **FORMS[kind][0],
        "employee_name": hostile,
        "department_name": hostile,
        "supervisor_name": hostile,
        "notes": hostile,
        "reason": "OTHER" if kind == "absentee_report" else hostile,
    }
    if isinstance(form.get("entries"), list):
        form["entries"] = [{"notes": hostile, "comments": hostile}]
    service.render_pdf(snapshot(kind, form, signed=True), signature())

    assert squeezed(hostile) in squeezed(whole(sheets[-1]))


def test_a_long_answer_steps_down_and_is_printed_to_its_end(sheets):
    reason = "word " * 180 + "LASTWORD"
    form = {**FORMS["leave_request"][0], "reason": reason}
    service.render_pdf(snapshot("leave_request", form, signed=True), signature())

    assert "LASTWORD" in whole(sheets[-1])
    assert len(sheets[-1].pages) <= 2


def test_a_long_status_report_runs_on_with_its_table_heading(sheets):
    entries = [
        {"employee_name": f"Sample Employee {number}", "personnel_status": "ON_TIME"}
        for number in range(80)
    ]
    form = {**FORMS["status_report"][0], "entries": entries}
    service.render_pdf(snapshot("status_report", form, signed=True), signature())

    document = sheets[-1]
    assert len(document.pages) > 1
    assert "Reported status" in printed(document.pages[1])
    words = whole(document)
    for number in range(80):
        assert f"Sample Employee {number} " in words
    assert f"Page 2 of {len(document.pages)}" in printed(document.pages[1])


def week(count: int) -> AttendanceWeekPublic:
    shift = AttendanceShiftPublic(
        roster_assignment_id=uuid.uuid4(),
        user_id=uuid.uuid4(),
        employee_name="Sample <Employee>",
        department_id="met",
        shift_date=date(2027, 2, 1),
        shift_code="M",
        scheduled_start=datetime(2027, 2, 1, 10, tzinfo=UTC),
        scheduled_end=datetime(2027, 2, 1, 18, tzinfo=UTC),
        arrived_at=datetime(2027, 2, 1, 10, tzinfo=UTC),
        departed_at=datetime(2027, 2, 1, 18, tzinfo=UTC),
        break_minutes=30,
        actual_hours=Decimal("7.50"),
        elapsed_hours=Decimal("8.00"),
        notes="Tower",
    )
    return AttendanceWeekPublic(
        period_start=date(2027, 1, 31),
        period_end=date(2027, 2, 6),
        shifts=[shift] * count,
        approved_hours=Decimal("0"),
        recorded_hours=Decimal("7.50") * count,
    )


def test_weekly_timesheet_is_one_landscape_page_with_its_pay_notes(sheets):
    render_week_pdf(week(5))

    document = sheets[-1]
    assert len(document.pages) == 1
    assert document.pages[0].width > document.pages[0].height
    words = squeezed(whole(document))
    for wording in (
        "WEEKLY SHIFT TIMESHEET",
        "Sunday 31 January 2027 through Saturday 6 February 2027",
        "Grenada local time",
        "Sample <Employee>",
        "1 February 2027",
        "06:00",
        "14:00",
        "Not submitted",
        "Supervisor-approved work: 0 hours. All recorded work: 37.50 hours.",
        "Each shift is reviewed separately. Pending, returned, rejected or cancelled records are excluded from the approved total.",
        "Overnight shifts remain with their scheduled start date; D attendance is counted once.",
        "Recorded break duration and hours do not determine pay, overtime or paid-break entitlement.",
    ):
        assert squeezed(wording) in words, wording


def test_long_weekly_timesheet_repeats_its_heading(sheets):
    render_week_pdf(week(60))

    document = sheets[-1]
    assert len(document.pages) > 1
    assert "Remarks" in printed(document.pages[1])


def test_blank_weekly_timesheet_is_one_page(sheets):
    render_week_pdf(None)

    assert len(sheets[-1].pages) == 1
    words = whole(sheets[-1])
    assert "Remarks" in words
    assert "Sample" not in words


KEYS = {
    "leave_request": "leave.request.create.self",
    "shift_swap": "shift_swap.request.create.self",
    "absentee_report": "absentee.report.create",
    "status_report": "status.report.create",
    "parking_permit": "parking.permit.create",
    "timesheet": "timesheet.submit.self",
}


async def employee(db_async, async_client, department, *keys):
    user = await make_user(db_async)
    await make_employee(db_async, user=user, department_id=department.id)
    if keys:
        role, _ = await make_role_with_permission(db_async, *keys)
        await assign_role(db_async, user=user, role=role)
    return await user_authentication_headers_async(
        client=async_client, email=user.email, password="password123"
    )


def blank_url(kind: str, department_id: str) -> str:
    return f"/api/v1/hr/forms/{kind}/blank-pdf?department_id={department_id}"


@pytest.mark.asyncio
@pytest.mark.parametrize("kind", list(KEYS))
async def test_blank_route_serves_the_person_who_may_file_the_form(
    db_async, async_client, kind
):
    department = await make_department(db_async)
    headers = await employee(db_async, async_client, department, KEYS[kind])

    response = await async_client.get(blank_url(kind, department.id), headers=headers)

    assert response.status_code == 200, response.text
    assert response.content.startswith(b"%PDF-")
    assert response.headers["content-type"] == "application/pdf"
    assert response.headers["cache-control"] == "private, no-store"
    assert "Blank" in response.headers["content-disposition"]


@pytest.mark.asyncio
async def test_blank_route_refusals(db_async, async_client):
    department = await make_department(db_async)
    db_async.add(Organisation(id="other", code="OTHER", name="Other organisation"))
    await db_async.commit()
    elsewhere = await make_department(db_async, organisation_id="other")
    url = blank_url("leave_request", department.id)
    assert (await async_client.get(url)).status_code == 401

    without_key = await employee(db_async, async_client, department)
    assert (await async_client.get(url, headers=without_key)).status_code == 403
    other_key = await employee(
        db_async, async_client, department, "parking.permit.create"
    )
    assert (await async_client.get(url, headers=other_key)).status_code == 403

    holder = await employee(
        db_async, async_client, department, "leave.request.create.self"
    )
    for department_id, status in ((elsewhere.id, 403), ("no-such-department", 404)):
        response = await async_client.get(
            blank_url("leave_request", department_id), headers=holder
        )
        assert response.status_code == status, response.text
    unknown = await async_client.get(
        blank_url("payslip", department.id), headers=holder
    )
    assert unknown.status_code == 422
    assert (
        await async_client.get(
            "/api/v1/hr/forms/leave_request/blank-pdf", headers=holder
        )
    ).status_code == 422


def test_signature_image_is_on_the_signed_copy_only(monkeypatch):
    captured: list[str] = []
    original = weasyprint.HTML.__init__

    def keep(self, *args, **kwargs):
        captured.append(kwargs["string"])
        original(self, *args, **kwargs)

    monkeypatch.setattr(weasyprint.HTML, "__init__", keep)
    form = FORMS["leave_request"][0]
    service.render_pdf(snapshot("leave_request", form, signed=False), None)
    unsigned = captured[-1]
    service.render_pdf(snapshot("leave_request", form, signed=True), signature())

    encoded = base64.b64encode(signature()).decode()
    assert encoded not in unsigned
    assert encoded in captured[-1]
