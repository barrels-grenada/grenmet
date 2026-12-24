"""The supplied Vehicle Pass form, shared by previews, signed evidence and the blank."""

from src.hr.signatures import forms
from src.hr.signatures.service import DocumentSnapshot, _sheet
from src.utils.datetime import utc_now

RULES = (
    "A $40.00 fee is charged for each vehicle decal for one year, or any part thereof.",
    "The Decal MUST be affixed to the left side of the vehicle’s windscreen, above the Licence Disc.",
    "Any changes in the authorized vehicle or driver operating it under this permit shall be made by contacting the Airport Security Office.",
    "Lost or Stolen decals must be reported immediately.",
    "The applicant and permitee operating under this permit agree to indemnify and save forever harmless the Grenada Airports Authority, its Agents and employees from any and all loss, claim, damages, injury or death arising directly or indirectly out of the issuance of this decal or its use by any person.",
    "Any vehicle parked in an unauthorized area without the most recent vehicle decal affixed to the windscreen is in violation of applicable airport rules and regulations and will be subject to Impounding.",
    "If applicant intends to sell his/her vehicle or the vehicle is no longer owned by the applicant, the decal issued should be removed and returned to the Pass Control office immediately.",
    "Parking privilege is only extended to the applicant of the vehicle decal.",
)


def render_parking_pdf(snapshot: DocumentSnapshot, image: bytes | None) -> bytes:
    form = snapshot["form"]
    blank = snapshot.get("blank", False)

    def value(key: str) -> str:
        return forms.text(form.get(key))

    fee = value("fee_amount")
    options = forms.ticks(
        (label, form.get("action_requested") == code)
        for code, label in (
            ("NEW_PERMIT", "New Permit"),
            ("ANNUAL_RENEWAL", "Annual Renewal"),
            ("REPLACEMENT_LOST_STOLEN", "Replacement (Lost/Stolen)"),
            ("INFORMATION_CHANGE", "Information Change"),
            ("OTHER", "Other"),
        )
    )
    rules = "".join(f"<li>{forms.text(rule)}</li>" for rule in RULES)
    state = ""
    if not blank:
        state = forms.note(
            "Submitted evidence; later issuance does not alter this signed copy."
            if image
            else "Draft preview; no approval or signature is implied."
        )
    sections = (
        (
            "Airport security",
            forms.fields(
                ("Company name", value("company_name"), 3),
                ("Department", value("department_name"), 3),
                ("Employee name", value("employee_name"), 3),
                ("Phone", value("phone"), 3),
                ("Vehicle registration", value("vehicle_registration_no"), 3),
                ("Recorded fee", f"${fee}" if fee else "", 3),
                (
                    "Insurance issue date",
                    forms.day(form.get("vehicle_insurance_issue_date")),
                    3,
                ),
                (
                    "Insurance expiry date",
                    forms.day(form.get("vehicle_insurance_expiry_date")),
                    3,
                ),
                ("Action requested", options, 6),
                ("Other", value("action_other_detail"), 6),
            )
            + f"<ul>{rules}</ul>",
        ),
        (
            "Signatures",
            forms.signatures(
                forms.signed_row(
                    "Applicant / reporter",
                    snapshot["signer_name"],
                    image,
                    snapshot["signed_at"],
                    blank=blank,
                ),
                forms.other_row(
                    "Company authorizing / department head",
                    form.get("supervisor_name"),
                    blank=blank,
                ),
            ),
        ),
        (
            "Decal issuance",
            forms.fields(
                ("Decal number", value("decal_number"), 3),
                ("Received by (print name)", value("received_by"), 3),
                ("Valid from", forms.day(form.get("valid_from")), 2),
                ("Valid to", forms.day(form.get("valid_to")), 2),
                ("Date issued", forms.day(form.get("issued_at")), 2),
            ),
        ),
        (
            "Airport use only",
            (
                forms.fields(("Approved", forms.yes_no(None), 6), ("Reasons", "", 6))
                + forms.note("No recipient signature is implied by a printed name.")
                if blank
                else forms.note(
                    "Authorizing Security Manager: recorded through the configured approval workflow."
                )
                + forms.note(
                    "Request processed by / date: recorded with decal issuance. No recipient signature is implied by a printed name."
                )
            )
            + forms.signatures(
                forms.other_row("Authorizing Security Manager", blank=blank),
                forms.other_row("Request processed by", blank=blank),
            )
            + state,
        ),
    )
    return _sheet(
        snapshot,
        image,
        title="PARKING ACCESS APPLICATION",
        form_name="GAA parking access application",
        date_label="Application date",
        date_value=form.get("created_at")
        or snapshot["signed_at"]
        or (None if blank else utc_now()),
        sections=sections,
    )
