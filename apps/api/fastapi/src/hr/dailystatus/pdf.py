"""One sheet for daily status previews, signed copies and the blank."""

from src.hr.signatures import forms
from src.hr.signatures.service import DocumentSnapshot, _sheet


def render_status_pdf(snapshot: DocumentSnapshot, image: bytes | None) -> bytes:
    form = snapshot["form"]
    blank = snapshot.get("blank", False)

    def value(key: str) -> str:
        return forms.text(form.get(key))

    def answer(key: str, explanation: str) -> str:
        raw = form.get(key)
        unconfirmed = "" if blank or isinstance(raw, bool) else "Unconfirmed "
        return f"{forms.yes_no(raw)} {unconfirmed}<br>{value(explanation)}"

    def question(label: str, key: str, explanation: str) -> forms.Cell:
        return (label, answer(key, explanation), 6)

    rows: list[list[str]] = []
    entries = form.get("entries")
    if isinstance(entries, list):
        rows = [
            [
                forms.text(entry.get("employee_name") or entry.get("user_id")),
                forms.text(entry.get("personnel_status")),
                forms.text(entry.get("arrival_time")),
                forms.text(entry.get("departure_time")),
                forms.text(entry.get("notes")),
            ]
            for entry in entries
            if isinstance(entry, dict)
        ]
    if not rows and not blank:
        rows = [["No personnel entries recorded", "", "", "", ""]]
    submitted = forms.moment(snapshot["signed_at"]) or "Draft — not submitted"
    sections = (
        (
            "Report",
            forms.fields(
                ("Department", value("department_name"), 3),
                ("Date", forms.day(form.get("report_date")), 2),
                ("Shift", value("shift_code"), 1),
                ("Absenteeism", value("personnel_summary"), 6),
            )
            + forms.note(
                "Comments on operational areas which may affect the status or efficiency of the airport. Dates refer to the local shift start; scheduled staffing is not proof of attendance."
            ),
        ),
        (
            "PERSONNEL",
            forms.fields(
                question(
                    "Have all persons scheduled for the shift reported on time?",
                    "all_personnel_reported_on_time",
                    "personnel_explanation",
                ),
                question(
                    "Has this affected the status / efficiency of your operations?",
                    "affected_operations",
                    "affected_operations_explanation",
                ),
            ),
        ),
        (
            "EQUIPMENT",
            forms.fields(
                question(
                    "Is all equipment under your jurisdiction operational?",
                    "all_equipment_operational",
                    "equipment_issue_reason",
                ),
                (
                    "Action taken to remedy the situation:",
                    value("equipment_remedy_action"),
                    6,
                ),
                question(
                    "Have all incident / accident reports been prepared and submitted to management?",
                    "incident_reports_submitted",
                    "incident_explanation",
                ),
                ("Operational status comments:", value("general_remarks"), 6),
            ),
        ),
        (
            "SHIFT PERSONNEL",
            forms.table(
                ("Employee", "Reported status", "Arrival", "Departure", "Notes"),
                rows,
                widths=(28, 18, 12, 12, 30),
                blank_rows=5 if blank else 0,
            ),
        ),
        (
            "Signatures",
            forms.fields(("Submission date:", "" if blank else submitted, 6))
            + forms.signatures(
                forms.signed_row(
                    "Report submitted by:",
                    snapshot["signer_name"],
                    image,
                    snapshot["signed_at"],
                    blank=blank,
                ),
                forms.other_row(
                    "Supervisor’s signature / date",
                    form.get("supervisor_name"),
                    blank=blank,
                ),
                forms.other_row("Manager’s signature / date", blank=blank),
            )
            + forms.note(
                "Signed submissions preserve the submitted values. Approval evidence is retained in the workflow."
            ),
        ),
    )
    return _sheet(
        snapshot,
        image,
        title="DAILY AIRPORT STATUS REPORT",
        form_name="GAA daily status report",
        reference_label="Document reference",
        sections=sections,
    )
