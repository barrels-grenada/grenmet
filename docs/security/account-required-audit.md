# Account-required audit

**Status:** Active reference
**Owner:** Barrels Grenada engineering
**Last updated:** 2026-12-19
**Issue:** #4067

Rule (owner, 15 Dec 2026): every Barrels product needs a Barrels account, there are no guest paths, and the aim is to maximise registration. Read-only information pages (marketing, published weather, public CAP alerts, docs, a public event or booking page that only shows information) stay public and indexed. A path where a person does something (books, buys, RSVPs, claims a ticket, joins a waitlist, submits a form that creates a record about them) needs an account.

Method (and its limits): every `POST`, `PUT`, `PATCH` and `DELETE` route that answers without a sign-in, taken from the `public` zone of `apps/api/fastapi/openapi.json` (ADR-0025) plus the routes outside that zone listed in `ALLOWED` in `apps/api/fastapi/tests/test_routes_require_auth.py`. That test calls every other write route with no credentials and requires 401 or 403, so the two lists cover anonymous writes that use the `public` zone or answer with no credential at all. They are not the complete set: see "Not covered by this method". Web and PWA callers were found by searching the apps for the generated client operations and the raw paths. Re-run the audit by reading both lists again; a new anonymous write must be justified in that test file.

Classes: **(a)** must stay account-less by nature, **(b)** guest path that breaks the rule, **(c)** unclear, needs an owner decision.

Totals: 72 anonymous write routes found. This PR fixes 1 (it was class (b)), leaving 71: (a) 54, (b) 11, (c) 6, now decided (see (c)).

## Fixed in this change

| Route | App | Change |
| --- | --- | --- |
| `POST /events/suggestions` | Events web | Needed no sign-in (`EventsViewer`). Now `EventsMember`: 401 for a visitor, removed from `ALLOWED`. The suggest form already sent a visitor to sign in and back (`useMemberAction`); the server action no longer skips the session check. No data migration: `submitted_by` is now always set for new rows, existing anonymous rows stay. Tests: `tests/events/test_events_api.py`, `tests/test_routes_require_auth.py`. |

## (a) Account-less by nature

| Routes | Why |
| --- | --- |
| 36 sign-in, session, recovery and handoff routes: `/auth/token`, `/auth/sessions*`, `/auth/password/*`, `/auth/email-code/*`, `/auth/google/*`, `/auth/passkeys/sign-in/*`, `/auth/apps/{app}/*` (login, email and phone code, Google, handoff), `/auth/onboarding/activate`, `/auth/users/signup` (retired, creates nothing), `/auth/superuser-invitations/{code,accept}`, `/auth/account/apps*` | Sign-in and sign-up themselves; each carries its own proof. Reasons in `ALLOWED`. |
| `POST /webhooks/resend`, `POST /billing/webhooks/stripe`, `POST /payments/public/webhooks/{provider}`, `POST /payments/public/webhooks/stripe-connect` | Provider webhooks, verified by signature. |
| `POST /subscriptions/unsubscribe`, `POST /subscriptions/preferences/unsubscribe`, `POST /auth/newsletter/confirm`, `POST /auth/newsletter/confirm/preview`, `POST /bookings/public/rebook-reminders/{token}/stop`, `POST /bookings/public/waitlist/{token}/leave`, `DELETE /push/subscriptions` | Undo or confirm links from an email; the signed token is the proof. |
| `POST /bookings/public/bookings/{token}/cancel`, `.../reschedule` | The manage link of a booking that already exists; the token is the proof. Stays while guest booking exists (see (b)); revisit when booking needs an account. |
| `POST /monitoring/public/client-errors` | Client error intake from web and PWAs: codes only, no personal data. |
| `POST /ticketing/public/admissions`, `.../offline-admissions`, `POST /organisations/public/push-agents/{pairings,heartbeats}` | Device credentials (scanner pairing, push agent pairing code): machines, not people. |
| Health and readiness (`GET`, listed for completeness) | Probes. |

## (b) Guest paths that break the rule

All need a build. Smallest proposed change for each is in "Needs a build".

| Route | App | What a visitor can do |
| --- | --- | --- |
| `POST /bookings/public/{slug}/bookings`, `.../email-code`, `.../email-code/confirm` | Bookings web (`/{slug}`) | Book with an email address proved by an emailed code, no account (documented studio decision, 14 Nov 2026). |
| `POST /bookings/public/{slug}/waitlist`, `.../waitlist/email-code`, `.../waitlist/email-code/confirm` | Bookings web | Join a waitlist with an emailed code. |
| `POST /auth/newsletter/subscribe`, `POST /subscriptions`, `POST /subscriptions/public/{site_key}` | GMS site (newsletter, email alerts), Signal | Mailing-list sign-up by email address only (double opt-in). |
| `POST /subscriptions/public/apps/{app_id}/notify` | Store "notify me when open" | Waitlist by email address only. No in-repo web caller found. |
| `POST /events/scan-volunteer/open` | Events Scanner PWA (`/volunteer#invite=`) | A volunteer scans tickets at the door with an invite link and a device id, no account. |

## (c) Decided (lead, 19 Dec 2026)

Owner delegated reversible calls on 17 Dec; owner rules applied: every action that creates a record about a person needs an account, safety first, maximise registration. Source: #4067 comment.

| Route | Decision | Why |
| --- | --- | --- |
| `POST /contact/data-requests` (GMS climate data request) | **Account required.** Build: sign-in step, `me`-zone route, prefill name and email, deprecate the public route per ADR-0025 step 4. | Creates a named request that gets a reply; GMS Pro needs sign-in; registration driver. |
| `POST /contact/public/{site_key}/messages`, `POST /contact/messages` (deprecated) | **Stays open** (Turnstile stays). | An organisation's "contact us" is an information request to a client, not a Barrels product action. |
| `POST /feedback` | **Stays open.** | Anonymous yes/no, no personal data. |
| `POST /janitorial/public/problems` | **Stays open.** | Passers-by scanning a QR label; no reporter stored. |
| `POST /push/subscriptions` | **Stays open.** | Weather and CAP safety alerts must reach people without accounts. |

## Signed-in already (checked, no change)

Events RSVP, save, follow, group join, connections, blocks, reports, threads, ticket claim and orders (`EventsMember`), Bookings Studio, GMS portals, HR, stores, rewards and the Janitor, Salesbus and Shopkeeper PWAs all need a session. Read-only pages (event listings, forecasts, CAP, docs, public booking page) stay public.

## Needs a build

Not changed here: each is a product flow or widens or removes a public endpoint, so it needs its own task. Follow-up issues to be filed by the lead.

| Route / flow | App | Smallest proposed change |
| --- | --- | --- |
| Booking and waitlist guest paths | Bookings web | Add a sign-in step before the slot form (reuse the one front door at `auth.barrels.gd`), move writes to a `me`-zone route, keep the public availability and business pages read-only. The claim-guest-bookings flow (#2225) covers existing guest bookings. Deprecate the public writes per ADR-0025 step 4 (new path, deprecated alias, move consumers, delete). |
| Newsletter and email alert sign-up | GMS, Signal | Replace the box with "sign in to get alerts" and store the preference on the account (`subscriptions` already has list keys); keep the unsubscribe and confirm links. |
| App "notify me" waitlist | Store | Same as above: waitlist entry from a signed-in account. |
| Scan volunteer invite | Events Scanner | Require the invitee to sign in on first open, then bind the invite to the account instead of the device id. |
| Data request form | GMS | **Done in #4067 (first slice).** New `POST /contact/me/data-requests` (account or GMS site session; name and email from the account); the form shows "Sign in to request data" through the one front door and locks name and email. `POST /contact/data-requests` is deprecated, not yet deleted: remove it once the GMS site has shipped on it (ADR-0025 step 4). |
| Contact form, feedback, QR problem report, browser push | Various | None: decided to stay open (see (c)). |

## Not covered by this method

These were not enumerated and need a follow-up pass:

| Case | Why the method misses it |
| --- | --- |
| Writes behind a non-account credential outside the `public` zone: organisation API-key routes, `POST /events/scan-volunteer/open` (invite and device id) | They refuse a request with no credential, so the no-credential test passes them, yet no person account is involved. Only the volunteer route is classified above, in (b). The API-key routes are machine access by design but were not reviewed one by one. |
| Hidden `/printix/public/*` aliases | Excluded from `openapi.json`, so the public-zone listing cannot see them. They need a source search of the legacy Printix router. |
| `GET` routes that change state, such as `GET /subscriptions/confirm` and `GET /payments/public/returns/wipay` | The audit lists only `POST`, `PUT`, `PATCH` and `DELETE`. These are link and provider-return endpoints (likely class (a)), but not verified. |
| Web routes that write without calling the API (CMS, Next.js route handlers) | Only API routes and their generated-client callers were searched. |
