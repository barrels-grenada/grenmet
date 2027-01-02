# subscriptions domain — agent context

**Owner:** Barrels platform. Public mailing-list sign-up with double opt-in, reusable by any Barrels product through a list key (`constants.MAILING_LISTS`, origin in `SUBSCRIPTIONS_SITE_URLS`).

This file holds the rules in short form. How each part works (flow, newsletter, admin read, adding a list, app waitlist) is in
[`docs/api/subscriptions-reference.md`](../../../../../docs/api/subscriptions-reference.md): read the section for the
area you change before editing it, and update it in the same PR.

## Invariants

- **Never reveal whether an address exists.** Sign-up always answers 202 with the same message (new, pending, confirmed, unsubscribed, suppressed look alike); bad tokens get one generic 400. Never send mail from a request (queue it on the outbox). Redirect targets come only from config (`service.site_url_for`).
- **Resend:** a pending address is not mailed again inside `SUBSCRIPTIONS_RESEND_MINUTES`; an unsubscribed one restarts double opt-in.
- **Consent record:** `list_subscription` (unique `list_key` + lower-cased `email`); `requested_at`, `confirmed_at`, `unsubscribed_at` are the consent record. Never reuse another list's consent wording.
- **Turnstile** is verified first (`TURNSTILE_ENABLED`, fails closed). Public sign-up is 5/min per IP; the deprecated `POST /subscriptions` refuses every `app-open-*` key.
- **Email privacy:** `email_hash` (HMAC-SHA256, `EMAIL_HASH_PEPPER`) is written for every row; unsubscribing nulls the plaintext `email` and keeps the hash. Pending rows are purged by `src/worker/retention.py` once the confirmation link lapsed (`SUBSCRIPTIONS_CONFIRM_TTL_DAYS`, 7). An expired link confirms nothing.
- **Unsubscribe (ADR-0052):** `GET` changes nothing (it redirects to a confirm page); only `POST` unsubscribes, and only the one list the token names. Every list mail carries `List-Unsubscribe` and `List-Unsubscribe-Post`. The unsubscribe token has no expiry, as in mail, but acts only if made since the row's current sign-up began.
- **Spam complaints** suppress the address for every list (`_suppress`) without changing a list row. Suppressed addresses never get a row or an email.
- **Admin read** (`subscriptions.read`, superusers only today): every subscribers read writes a `mailing_list_read` audit entry (counts only); unsubscribed rows always have `email` null.
- **A new product needs no code:** a public site with `accepts_subscriptions` and `site_url`, or a `constants.MAILING_LISTS` entry plus its origin. A second daily newsletter is not generic (`newsletter_digest.py`, `newsletter.compose` are hard-wired to `gms-newsletter`).
- **Newsletter:** shown as "GMS Weather Brief" everywhere a person reads it; list key and routes keep `gms-newsletter`. Alerts and forecast come from the owning products' sources (CAP, wxProducts), so this module imports no product. The digest job is off until the `newsletter-digest` flag is on. The admin test send mails a **confirmed** address only (else 409). A post is mailed once.
- **`gms-alerts`** is the CAP list, mailed by the worker (`src/cap/publish/email_channel.py`).
- **App waitlist (`src/app_waitlists`):** this module keeps only the generic code and `list_hooks.py` and never imports it. `COMING_SOON_APP_NAMES` must match `packages/ui/src/lib/app-status.ts` (`scripts/guardrails/app-waitlist-parity.test.mjs`); a launch moves the app to `LAUNCHED_APPS` in the same change. One address may make 3 app sign-ups an hour (`APP_NOTICE_EMAIL_LIMIT`).
- **"Now open" mail:** needs `app_waitlists.app_open.send` plus a fresh step-up (`require_global_permission_step_up`); dry run is the default; 409 while a step is pending; every call is audited (counts, no address). Claim and mark are one transaction with the queued mail (`SKIP LOCKED`, dedupe key `app-open:<app>:<row>`), so there is no double send. Send-time re-check: `dispatch.send_outbound_row` skips an `app-open:` mail when `app_open.still_wanted` is false (the row is no longer confirmed on its list, or its address is suppressed now). Unsubscribing (and erasure, which unsubscribes) calls `release_queued_mail`: the row's unsent mail becomes `skipped` with no address and no content; a sent mail is never touched.

## Read before you change

| Area | Reference section |
| --- | --- |
| Table, consent record | Tables |
| Sign-up, confirm, unsubscribe, preferences, expiry, complaints | Flow |
| `newsletter.py`, digest, test send | GMS Weather Brief |
| `admin_lists.py` | Admin read |
| New list, `constants.py` | Invariants; Adding a mailing list |
| `email_hash`, retention | Email privacy |
| App waitlist, "now open" mail, `list_hooks.py` | Notify me when a coming-soon app opens (#2475) |

## Tests
`tests/subscriptions/`, `tests/webhooks/test_suppression.py`, `tests/worker/test_newsletter_digest.py`, `tests/worker/test_retention.py`; scope in the reference.
