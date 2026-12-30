# bookings domain — agent context

**Owner:** Barrels platform (Barrels Bookings; [ADR-0024](../../../../../docs/adr/0024-bookings-domain.md); plan: B-series in `docs/exec-plans/barrels-foundations-plan.md`). A shared capability for every app and client site, not a GAA/GMS module. Pilot tenant: Babydoll Beauty Bar.

**Clean-room rule:** the model follows Easy!Appointments' concepts (services, providers, weekly working plans, exceptions). It is GPL-3: never copy its code, schema files or text.

**Frontend-agnostic (owner rule):** this is an HTTP/JSON API for any client (web, mobile, kiosk, bot). Times are naive UTC in the database and `Z` UTC on the wire, with the profile's IANA `timezone` for display; money is minor units plus `currency`. No HTML, no framework assumptions, no hard-coded site URLs: links to a business's own pages come from profile settings (`manage_url_template` with `{token}`). Public endpoints are keyed by `public_slug`, never by origin.

This file holds the rules in short form. How each part works (tables, routes, flows, jobs, keys, tests) is in
[`docs/api/bookings-reference.md`](../../../../../docs/api/bookings-reference.md): read the section for the
area you change before editing it, and update it in the same PR.

## Invariants

- **Scope:** every row is scoped by `organisation_id`; the `bookings` schema is in `TRACKED_SCHEMAS`. Organisation routes (`/bookings/org/*`) use `OrgContext` (`OrgMember` reads, `OrgAdmin` writes; the setup writes need their own keys), require the `bookings` entitlement (`require_org_app`; the tenant seed grants it), and answer another organisation's ids with 404. Public routes (`/bookings/public/{slug}`) need no sign-in, are rate limited and answer the same 404 for unknown and disabled profiles; availability spans at most 14 days. Routers commit; services flush. Schema and enum names are prefixed `Booking*`.
- **No double-booking:** the `booking_no_overlap` exclusion constraint rejects overlaps per provider; map `service.is_overlap_violation` (and the `40P01` deadlock) to 409 or try the next provider. `availability.py` is pure; keep business rules there.
- **App session (ADR-0016):** the bookings app session (`app = "bookings"`) is accepted on `/bookings/org/*` only through the `session_app="bookings"` aliases; it needs `app.bookings.access` and an active membership in the header organisation; other apps' tokens are 401; an API key (`bk_`) works only on the `org_or_key` routes. Do not add a second way to accept app tokens.
- **Public create:** `Idempotency-Key` required (400 without; same key and another body 409); order: profile and entitlement (uniform 404), honeypot `website` (decoy 201, nothing stored), `idempotency.find_stored` (a key with a finished answer asks nobody and replays; tokens are single-use), Turnstile with `session=` (the transaction ends before Cloudflare is asked, #2842), then the idempotent handler, which only judges the answer it was given (refused, or unreachable without a proof) and never calls out with the claim held. Same order for `POST /bookings/me/organisations`: Cloudflare is asked before `prepare_organisation` locks the account. A second request with the same key and a token Cloudflare refuses (the first used it) waits at the claim and gets the first one's answer. Customers are upserted by `hash_email`.
- **Manage tokens:** `<REFERENCE>-<secret>`; only SHA-256s are stored; the plaintext appears only in the 201 body, the idempotency row (24 hours) and the creation mail's outbox payload: never log or persist it elsewhere. Retention clears both hashes 90 days after the booking ends. Signed links (`manage_link.py`) are minted on demand, stored nowhere, expire at the booking's end plus 7 days, and appear only in outbox payloads and HTML, never in a log line. Unknown, expired, tampered, cleared and unentitled tokens answer one 404. Rotating `SECRET_KEY` ends signed links.
- **Status changes** go only through `public.transition` (`transitions.py` table), which writes a `BookingEvent`; studio actions use it too. Cancel and reschedule honour `profile.cancel_cutoff_hours` (409 inside it).
- **Studio keys (#3424 B7):** the seven lifecycle routes need `bookings.bookings.{create,confirm,reschedule,decline,cancel,no_show,complete}` for a member (owners and admins hold all; a member gets a role bundle `bookings-bookings-<action>`); notes need `bookings.notes.read`/`.write`; the customer list needs `bookings.customers.read`; each of the 22 setup routes needs its own key through `_setup_key`; manual deposits need `bookings.deposits.manage`. API keys use `bookings.read`/`bookings.write` only (`org_or_key`). Members hold `bookings-member` through a grant written by `grants.ensure_default_grants`.
- **Payment settings:** `PUT /org/profile` (and a service's `deposit_minor` or `new_clients_only`) that changes `PAYMENT_SETTINGS_FIELDS` or moves an existing `public_slug` needs `bookings.payment_settings.update` (in no default bundle) and a fresh "Confirm it's you" on its own session (403 `recent_sign_in_required`), so a member with only `bookings.profile.update` cannot redirect deposits, change what is charged or harvest manage tokens.
- **Deposits and payments:** confirmation comes only from the signed webhook (`checkout.session.completed` to ledger charge to outbox `bookings.deposit_paid` to `deposits.confirm_paid`), idempotent by the ledger key and outbox dedupe key; a payment after the hold expired is refunded in full; a failed refund never undoes a cancel; nothing personal goes to Stripe (return URLs hold the booking id only). New payment links need `PAYMENTS_PAYMENT_LINK_HOSTS` (422). Manual deposits need the `bookings.deposits.manage` key (owners and admins hold it; a plain member needs a grant), a session (no API key), entitlement `payments` and `Idempotency-Key`; they are audited as `manual_deposit` (the reference is sensitive).
- **Emails** go through `public.build_mail` and the outbox (`booking-<kind>:<id>` dedupe keys), never inline; cancellation mails carry no manage link; mail to a customer has the kind `requested` only at a proven address (`public.address_proven`); do not add logging of mail bodies. Calendar feeds store the token hash only and show first names only; external calendar feeds are read as busy time only.
- **Waitlist notices** require an active entry whose `expires_at` is still in the future at send time. The expiry check applies before the sweep closes the entry.
- **My bookings and claims:** `/bookings/me/*` reads only bookings whose contact is linked to the caller; a verified account may claim a guest booking made under its own address (`claims.py`); an unknown or disabled slug is the public 404.
- **Business rules:** Premium (`require_premium`) gates only `PREMIUM_FEATURES`, never email reminders, brand colour or the waitlist. `login` slots (`require_login_slot`, 402 `LOGINS_REQUIRED`) run through `product_hooks.guard_invitations`; organisations imports no Bookings code. Self sign-up needs a verified email, `Idempotency-Key`, Turnstile outside `local`, 3 an hour per visitor address, and the go-live gate (409 `SETUP_INCOMPLETE`). Account deletion calls `owner_leaves.on_account_deleted`.
- **Released addresses (#3619):** a moved `public_slug` is held 90 days (`bookings.held_address`); another business gets 409; at most 5 live per business; availability, booking, email code and waitlist routes keep the plain 404 for a released address.
- **Counts only:** business events and retention state carry counts, never a customer or personal data. Services are deactivated, never deleted. Contact options are public by design (`BookingBusinessContact`): the booking's own business, never the one in the address.
- **Jobs:** `enqueue_booking_reminders` and `expire_unpaid_bookings` are `@monitored` and listed in `operational_metrics.JOBS`; schedules match `src/worker/main.py` (`tests/worker/test_cron_monitor.py`).
- **Seed:** `seed.py` never runs at startup; `--notify-email` is validated, has no default and is never read from the environment.

## Read before you change

| Area | Reference section |
| --- | --- |
| Tables, availability, route zones | Tables, availability and routes |
| Bookings app session | App session on organisation routes (ADR-0016 amendment) |
| Public create, manage, cancel, reschedule, emails, ICS, calendars | B3: public create, manage, cancel, reschedule (built on PF2, ADR-0026) |
| API keys, contacts, claims, my bookings | Wiring (PF3, PF5, PF8) |
| `studio.py` actions, staff create and reschedule | B5: studio actions (`studio.py`) |
| Deposits, refunds, manual deposit, payment at booking | B6: deposits; Take payment at booking; Business deposit rule |
| `manage_link.py` | Signed manage links (`manage_link.py`, owner decision 21 Nov 2026) |
| Add-ons, jobs, seed, contact options, settings screen, sign-up | Add-ons; Monitoring; B4: Babydoll tenant seed; Business contact options; A1.2: settings screen (`settings.py`); Self sign-up |
| Studio keys, payment settings, brand, Turnstile | Tests |
| Released addresses, business events, retention state | Released addresses (#3619); Business events and retention state |

## Tests
`tests/bookings/` per feature (`test_public_bookings.py` is the flow base); `tests/worker/test_platform_jobs.py` for jobs.
