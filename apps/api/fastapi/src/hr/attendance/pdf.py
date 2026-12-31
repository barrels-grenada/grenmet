"""Printable weekly collection of recorded shifts, rendered in Python."""

from datetime import datetime

from src.hr.signatures import forms

from .schemas import AttendanceShiftPublic, AttendanceWeekPublic

_HEADINGS = (
    "Employee",
    "Shift start date",
    "Shift",
    "Arrival",
    "Departure",
    "Break min.",
    "Elapsed h",
    "Recorded work h",
    "Supervisor / date",
    "Remarks",
)


def _row(shift: AttendanceShiftPublic) -> list[str]:
    def clock(value: datetime | None) -> str:
        return forms.moment(value) or "—"

    availability = (
        forms.plain(shift.availability.value)
        if shift.availability.value != "SCHEDULED"
        else ""
    )
    review = "<br>".join(
        (
            forms.plain(shift.review_status.value)
            if shift.review_status
            else "Not submitted",
            forms.text(shift.reviewer_name),
            forms.moment(shift.reviewed_at),
        )
    )
    return [
        forms.text(shift.employee_name),
        forms.day(shift.shift_date),
        f"{forms.text(shift.shift_code)}<br>{availability}",
        clock(shift.arrived_at),
        clock(shift.departed_at),
        forms.text(shift.break_minutes),
        forms.text(shift.elapsed_hours) or "—",
        forms.text(shift.actual_hours) or "—",
        review,
        forms.text(shift.notes),
    ]


def render_week_pdf(week: AttendanceWeekPublic | None) -> bytes:
    """``None`` prints the blank sheet."""
    start = forms.day(week.period_start) if week else ""
    end = forms.day(week.period_end) if week else ""
    body = forms.table(
        _HEADINGS,
        [_row(shift) for shift in week.shifts] if week else [],
        widths=(14, 10, 7, 11, 11, 6, 7, 8, 13, 13),
        blank_rows=0 if week else 12,
    )
    approved = forms.text(week.approved_hours) if week else "____"
    recorded = forms.text(week.recorded_hours) if week else "____"
    totals = (
        f"<p><strong>Supervisor-approved work: {approved} hours.</strong> "
        f"All recorded work: {recorded} hours.</p>"
    )
    footnotes = forms.note(
        "Each shift is reviewed separately. Pending, returned, rejected or cancelled records are excluded from the approved total. "
        "Overnight shifts remain with their scheduled start date; D attendance is counted once. "
        "Recorded break duration and hours do not determine pay, overtime or paid-break entitlement."
    )
    sections = [("Shifts", body + totals + footnotes)]
    if not week:
        sections.append(
            (
                "Signatures",
                forms.signatures(
                    forms.other_row("Employee", blank=True),
                    forms.other_row("Supervisor", blank=True),
                ),
            )
        )
    return forms.render(
        title="Weekly Shift Timesheet",
        form_name="GAA weekly timesheet",
        state="Recorded in Barrels HR" if week else "Blank form",
        meta=(
            (
                "Week",
                f"Sunday {start or forms.WRITE_HERE} through Saturday {end or forms.WRITE_HERE}",
            ),
            ("Time", "Grenada local time"),
        ),
        sections=sections,
        landscape=True,
    )
