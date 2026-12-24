"""The delete page names every place that keeps something of a deleted account.

``test_deletion_leaves_nothing.py`` holds the list of these places against the database.
Here the same list is held against what the person reads before deleting: each place has
its words on the page (``apps/web/account/src/lib/delete-account.ts``). A new place needs a
sentence there first.
"""

from pathlib import Path

from tests.auth.test_deletion_leaves_nothing import (
    AUDIT_KEPT,
    FOR_LATER,
    FOR_LATER_AUDIT,
    KEPT,
    UNDECIDED,
    UNDECIDED_AUDIT,
)

PAGE = (
    Path(__file__).parents[5] / "apps/web/account/src/lib/delete-account.ts"
).read_text()

#: What the page says -> the places it speaks of: "table.column", or for a copy in the
#: audit trail "audit: record type".
ON_THE_PAGE: dict[str, tuple[str, ...]] = {
    "Each business you booked or bought from keeps its own record of you": (
        "org.contact.name",
        "org.contact.email",
        "org.contact.phone",
        "org.contact_consent.source",
        "audit: contact_consent",
        "bookings.booking.booked_name",
        "bookings.booking.notes",
        "bookings.booking.cancel_reason",
        "bookings.booking.deposit_received_reference",
        "bookings.booking_event.note",
        "bookings.customer.staff_notes",
        "bookings.customer_note_version.staff_notes",
        "events.orders.buyer_name",
        "events.orders.buyer_phone",
    ),
    "keeps your name in its own list of staff": ("bookings.provider.name",),
    "its employment, pay, leave, attendance, training, permit and document records": (
        "hr.leave_request.reason",
        "audit: leave_request",
        "hr.parking_permit.company_name",
        "hr.parking_permit.vehicle_registration_no",
        "hr.parking_permit.action_other_detail",
        "audit: parking_permit",
        "hr.employee_document.title",
        "hr.employee_document.description",
        "hr.employee_document.original_filename",
        "hr.employee_document.object_key",
        "hr.employee_document.issuing_authority",
        "hr.employee_document.reference_number",
        "audit: employee_document",
    ),
    "Your date of birth and the addresses in them are kept with them for six years": (
        "hr.user_profile.date_of_birth",
        "audit: user_profile",
        "hr.leave_request.leave_address",
        "hr.user_address.line_1",
        "hr.user_address.line_2",
        "hr.user_address.city",
        "hr.user_address.postal_code",
        "audit: user_address",
    ),
    "Forms you already signed keep it, and keep what was written in them": (
        "hr.signed_document.signer_name",
        "hr.signed_document.snapshot",
        "hr.signed_document.pdf",
    ),
    "Documents you confirmed at work keep your name": (
        "hr.read_sign_receipt.signer_name",
    ),
    "a note from a check on who has access": ("access_review.reason",),
    "A message or a data request you sent through a contact form": (
        "contact_message.name",
        "contact_message.email",
        "contact_message.subject",
        "contact_message.message",
        "contact_data_request.name",
        "contact_data_request.email",
        "contact_data_request.organisation",
        "contact_data_request.purpose",
    ),
    "if a mail to it came back or was reported as spam": ("email_suppression.email",),
    "A report you made on Events": ("events.reports.reason",),
    "An event you suggested stays without your name": (
        "events.suggestions.title",
        "events.suggestions.notes",
    ),
    "for a day in our record of recent requests": (
        "platform.idempotency_key.response",
    ),
    "for 90 days an ended invitation to manage Barrels itself, with your address": (
        "superuser_invitation.email",
    ),
    "the reason typed for an invitation to manage Barrels itself": (
        "superuser_invitation.reason",
        "audit: superuser_invitation",
        "audit: account",
    ),
}
#: What the list of the main database cannot show: another database, a file, a name that is
#: not the person's own, or a copy outside the tables.
ALSO_ON_THE_PAGE = (
    "Your name on what you wrote for the weather service",
    "A request you sent through a form on an organisation's website",
    "a found item that was handed over without a request, or not yet",
    "an uploaded list such as a roster, a log entry, a report",
    "the name of whoever collected the decal, unless it is your name",
    "an address you used earlier and the subject of a mail to somebody else that names",
    "in our backups until each one expires",
)


def test_the_page_speaks_of_every_place_that_keeps_something() -> None:
    audit = {
        f"audit: {record}"
        for _, record in (*AUDIT_KEPT, *UNDECIDED_AUDIT, *FOR_LATER_AUDIT)
    }
    places = [place for named in ON_THE_PAGE.values() for place in named]
    assert sorted(places) == sorted({*KEPT, *UNDECIDED, *FOR_LATER} | audit), (
        "Say on the delete page what stays there, then name the sentence here."
    )


def test_every_sentence_is_on_the_page() -> None:
    missing = [
        words for words in (*ON_THE_PAGE, *ALSO_ON_THE_PAGE) if words not in PAGE
    ]
    assert not missing
