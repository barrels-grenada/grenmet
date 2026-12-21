"""Keys of the money feature flags (story 5.5, story 8.7, ADR-0020).

Every money feature gates its routes and behaviours on one of these keys. The flag
rows are runtime data: the owner creates each one in admin with a success metric
before enabling it outside local (see ``src/feature_flags/AGENTS.md``). No migration
creates them. A key that has no row is off.

Keys are kebab-case (``KEY_PATTERN``). Add a key here, not inline, when a money
feature ships.
"""

#: Stripe Connect for New Zealand businesses (ADR-0027): onboarding, status, disputes,
#: the platform fee and the direct charge in ``src.payments.connect``.
PAYMENTS_STRIPE_CONNECT = "payments-stripe-connect"

#: Admin console roles (ADR-0070): while off, the admin-zone auth routes admit only
#: superusers; while on, they admit holders of the matching permission key. The ADR
#: calls it ``admin.console_roles``, but flag keys are kebab-case (``KEY_PATTERN``).
ADMIN_CONSOLE_ROLES = "admin-console-roles"

#: Passkeys (ADR-0082) opens the routes. Its audience must be ``everyone`` restricted by
#: ``environments``: the routes have no subject, so an environments-only audience
#: evaluates false.
PASSKEYS = "passkeys"
#: The passkey pilot, checked on the resolved user (after the assertion verifies, and on
#: registration with the session user): privileged staff plus the flag's ``user_ids``.
#: Hyphenated because ``KEY_PATTERN`` allows hyphens only.
PASSKEYS_PILOT = "passkeys-pilot"

#: OASIS CAP Event Terms (OETv1.2, #1308): while on, a published CAP message carries an
#: ``eventCode`` (``valueName`` ``OET:v1.2``) per info block, mapped from the event name
#: in ``src/cap/event_term_map.py``. Off by default: GMS reviews on staging first (owner
#: decision 2026-11-13). The owner creates the row by hand; no migration does.
CAP_OASIS_EVENT_TERMS = "cap-oasis-event-terms"

#: Business self sign-up on Bookings (ADR-0066, #2374). While the flag has no row,
#: ``BOOKINGS_SELF_SIGNUP_ENABLED`` answers; once the row exists the flag decides.
#: Audience: ``everyone`` restricted by ``environments`` (the routes have no subject).
BOOKINGS_SELF_SIGNUP = "bookings-self-signup"

#: The daily climate newsletter fan-out (ADR-0052, #2374). While the flag has no row,
#: ``NEWSLETTER_DIGEST_ENABLED`` answers; once the row exists the flag decides.
NEWSLETTER_DIGEST = "newsletter-digest"

#: Plain-language AI summary of the current TAF and METAR for TGPY on the public GMS
#: site (``src/aviationmet/summary.py``). Both this flag and ``AVIATIONMET_ANTHROPIC_API_KEY`` must be
#: set, or no call is made and the summary is null. Anonymous subject: audience
#: ``everyone`` restricted by ``environments``. The owner creates the row by hand with a
#: success metric (docs/operations/aviation-plain-summary.md); no migration does.
AVIATIONMET_PLAIN_SUMMARY = "aviationmet-plain-summary"

#: Barrels HR notification links (#4265): while off, HR notifications keep their portal
#: links; while on, a link goes to the page of the HR app (``HR_APP_URL``) where it has
#: one. Do not switch it on until the HR app answers on its own address. Subject is the
#: organisation; audience ``everyone`` restricted by ``environments``. The owner creates
#: the row by hand with a success metric; no migration does.
HR_APP_NOTIFICATION_LINKS = "hr-app-notification-links"
