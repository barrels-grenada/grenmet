"""The second question for each personal table: "in the export?".

``tests/personal_data/map.py`` says which tables hold values about a person. Here each
column of a ``PERSON`` table is either exported or declared not exported with the reason.
``tests/auth/test_personal_export_map.py`` fails for a column in neither list, so the next
column cannot be forgotten, and ``test_personal_export.py`` looks for the mark of every
exported place. ``NAMED_IN_THE_FILE`` answers for the other tables that point at an account,
also those declared as an organisation's record: what the person reads about them.
"""

from tests.personal_data.map import PERSON

#: Table -> the columns the export holds.
EXPORTED: dict[str, tuple[str, ...]] = {
    "user": tuple(c for c in PERSON["user"] if c != "known_device_keys"),
    "session": ("app_name", "user_agent", "ip_address"),
    "passkey_credential": ("authenticator_name", "nickname"),
    "user_image": ("alt_text",),
    "username_rename": ("original_username", "renamed_to"),
    "passes.access_pass": ("applicant_name", "company", "phone", "note", "reason"),
    "events.member_profiles": PERSON["events.member_profiles"],
    "events.messages": ("body",),
    "events.announcements": ("body",),
    "events.reports": ("subject_type", "reason"),
    "events.suggestions": PERSON["events.suggestions"],
    "org.join_request": ("typed_name",),
    "rewards.leaderboard_opt_in": ("display_alias",),
}

_EMPLOYER = (
    "the employer's record (GAA and GMS control it, ADR-0033); staff ask their HR team"
)
_SECURITY = "a security or delivery record of the platform, not the person's own data"

#: "table" or "table.column" -> why the export does not hold it.
NOT_EXPORTED: dict[str, str] = {
    "user.known_device_keys": "the browsers seen before, kept to notice a new sign-in: a security record; the file lists where the person is signed in now",
    "bookings.provider": "the business's own record of its staff (ADR-0033 amendment 3); the person asks the business",
    "staff_push_subscription": "Browser delivery endpoints and authentication keys are secret.",
    "notification": "the words of a notice can be about other people or be an employer's record; the file has the kind and the times, and the person reads the words in the app",
    "auth_challenge": "a one-time sign-in token or the address typed before sign-in; never exported",
    "external_identity.subject": "the sign-in provider's id for the person is a credential; the file names the provider only",
    "passkey_credential.user_handle": "key material; never exported",
    "held_username": "an internal hold on a name, not the person's own data",
    "superuser_invitation": _SECURITY,
    "org.invitation": "the organisation's record of an invitation (ADR-0033)",
    "audit_entry": _SECURITY,
    "access_review": _SECURITY,
    "outbound_email": "the delivery log of the mail system (kept 90 days)",
    "platform.outbox": "the queue of the mail system",
    "platform.idempotency_key": "a stored answer that expires after 24 hours",
    "list_subscription.email": "the file names the confirmed lists; the address is the account's own, which it already holds",
    "list_subscription.email_hash": "a keyed hash of the address",
    "contact_message": "a form does not prove who typed the address; the file names forms as left out and says whom to ask",
    "contact_data_request": "a form does not prove who typed the address; the file names forms as left out and says whom to ask",
    "org.contact.email": "the account's own address is already in the file; the business's copy is left out",
    "org.contact.name": "the record does not show which account typed it; the file names it as left out and says whom to ask",
    "org.contact.phone": "the record does not show which account typed it; the file names it as left out and says whom to ask",
    "bookings.booking.booked_name": "the booking does not show which account typed it; the file names it as left out and says whom to ask",
    "bookings.booking.notes": "the booking does not show which account typed it; the file names it as left out and says whom to ask",
    "bookings.booking.cancel_reason": "the booking does not show which account typed it; the file names it as left out and says whom to ask",
    "email_suppression": "the bounce record of the mail system",
    "org.contact.email_hash": "a keyed hash of the address",
    "org.contact.email_variant_hash": "a keyed hash of the address",
    "bookings.booking.deposit_received_reference": "the business's own note of a payment it received (ADR-0033 amendment 3); the person asks the business",
    "bookings.booking_event": "the timeline text is written by the business's staff; the file holds the status changes and times",
    "bookings.customer": "the business's private notes (ADR-0033 amendment 3); the person asks the business",
    "bookings.customer_note_version": "the business's private notes (ADR-0033 amendment 3); the person asks the business",
    "events.reports.subject_id": "may name another person",
    "events.orders": "old cash-order columns with no link to the account (the owner drops them, #1986); orders the account holds are in the file without them",
    "requests.request": "a request form is the record of the organisation asked, and a form does not prove who typed the address; the file names request forms as left out and says whom to ask",
    "requests.request_event": "the history of a request is the organisation's own record; the file names request forms as left out and says whom to ask",
    "requests.found_item": "an item found at an airport is the organisation's own record; the file names request forms as left out and says whom to ask",
    "hr.read_sign_receipt": _EMPLOYER,
    "inspections.inspection": "an inspection is the organisation's own record of its work, and what was inspected may be another person's work; the file names the organisation's records as left out",
    "hr.user_profile": _EMPLOYER,
    "hr.user_address": _EMPLOYER,
    "hr.saved_signature": _EMPLOYER,
    "hr.signed_document": _EMPLOYER,
    "hr.leave_request": _EMPLOYER,
    "hr.parking_permit": _EMPLOYER,
    "hr.employment_record": _EMPLOYER,
    "hr.employee_document": _EMPLOYER,
}

#: Words of an entry in ``personal_export.NOT_INCLUDED`` -> the tables it stands for: they
#: point at an account or a business's contact, and the download does not read them. A
#: schema (``hr``) stands for all its tables.
NAMED_IN_THE_FILE: dict[str, tuple[str, ...]] = {
    "sign-in codes": ("auth_challenge",),
    "Records kept by your employer": (
        "aviationmet",
        "cap",
        "cases",
        "hr",
        "incidents",
        "opslog",
        "staff_tickets",
        "stores",
        "eregister_send",
        "notification_setting",
        "notification_snooze",
        "staff_credential",
    ),
    "private notes about you as its customer": ("bookings.customer_note_version",),
    "request forms such as lost property or assistance": ("requests",),
    "The organisation's own records of its work": (
        "workorders",
        "inspections",
        "fleet",
        "tenancies",
        "carpark",
        "guarding",
    ),
    "its sales routes": ("commerce.salesbus_route_stop",),
    "its own list of its staff": ("bookings.provider",),
    "The payments themselves": (
        "events.refunds",
        "payments.intent",
        "payments.ledger_entry",
        "payments.refund",
    ),
    "Files you uploaded for an organisation": ("org.upload", "org.api_key"),
    "An organisation's own records about its staff, members and helpers": (
        "access_review",
        "billing",
        "bookings.external_calendar_feed",
        "commerce",
        "events.scan_grants",
        "events.scan_jobs",
        "events.scan_volunteer_invites",
        "events.till_sessions",
        "model_guidance_access_request",
        "org.invitation",
        "org.membership_grant",
        "org.push_agent_device",
        "org.push_agent_pairing_code",
        "payments.merchant_account",
        "printix",
    ),
    "usernames that were given back": ("held_username",),
    "Security and audit records": (
        "staff_push_subscription",
        "account_closure",
        "audit_entry",
        "baseline_audit",
        "events.activity",
        "superuser_invitation",
    ),
    "our safety checks on your account": ("rewards.review_flag",),
}
