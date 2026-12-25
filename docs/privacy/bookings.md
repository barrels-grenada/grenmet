# Barrels Bookings: data protection statement

**Status:** Draft for owner approval (#1318)
**Owner:** Barrels Grenada engineering
**Last updated:** 2026-12-19

Common parts (processing place, other companies, never collected, how to ask): [README.md](README.md). Code: `apps/api/fastapi/src/bookings/` (`models.py`, `AGENTS.md`), contacts in `src/contacts/`.

**Who is responsible.** Each business that takes bookings controls its own customers and bookings. Barrels runs the platform and processes the data for the business (ADR-0033 amendment, item 3).

| Data | Why | Kept |
| --- | --- | --- |
| Customer name, email, phone, marketing consent (held on the business's contact record, `contacts.*`) | To confirm, remind and change a booking | While the business keeps the contact; erased when the business erases it (below) |
| Booking: service, time, price, deposit, name on the booking, customer note, cancel reason, status history (`booking`, `booking_event`) | To run the appointment | Not yet set: no automatic purge |
| Staff notes on a customer, with every earlier version (`customer_note_version`); they can hold health details if staff type them | The business's private record | Not yet set; deleted with every version when the business erases the contact |
| Waitlist entry: wanted date, service, contact (`waitlist_entry`) | To offer a freed slot | Not yet set |
| Manage-link hashes on the booking | So the customer can view, cancel or move it | Cleared 90 days after the booking ends (daily job, `src/bookings/retention.py`) |
| Emails sent about the booking (`outbound_email`) | Delivery and fault finding | Final rows deleted after 90 days |
| Network address and browser details of a public request | Rate limits and spam checks (Turnstile) | Rate-limit counters expire within a day (data-architecture.md, Redis). The address also stays in proxy access logs (Docker rotation) and in session rows of signed-in customers |

**Who can see it.** Any member of the business can read its bookings. A business API key with the `bookings.read` scope can read them too, and one with `bookings.write` can change them (these two are API-key scopes, not staff roles); staff change them with `bookings.bookings.manage` and the related action keys. another organisation never sees it (its ids answer 404). A customer with an account sees their own bookings (`GET /bookings/me/bookings`). Barrels administrators need a separate global permission (`GET /contacts/admin/contacts`); those reads are not written to the audit log today.

**Other companies.** Resend (booking emails). Stripe in test mode and WiPay for deposits, where the business turned them on. PostHog cookieless funnel counts (service, slot, booking submitted and confirmed; no names or contact details; sent without asking, see the README). Plus the common list in the README. Customer names and booking notes never go to Sentry or analytics.

**Asking for deletion.** A customer with an account uses **Delete my account**: the contact is unlinked from the account, and the business keeps its booking record. A customer without an account, or one who wants the record gone, asks the business; the business uses contact erasure (`erase_contact`, route `/erase` under `/contacts`), which blanks name, email and phone, withdraws consent, keeps only a one-way hash so the person is not re-added, and deletes the staff notes and all their versions. What was typed on each booking goes too: the name, the note, the reason of a cancellation and the reference of a deposit, which is not kept later either. If the last owner of a business deletes their account, online booking is closed (`src/bookings/owner_leaves.py`). Copies: ask the business or support@barrels.gd.

**Not yet set:** how long a business keeps booking and waitlist records. Owner to decide when approving.
