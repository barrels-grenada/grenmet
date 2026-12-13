# Privacy policy and terms: gap list against what the code collects

**Status:** Draft for owner read; not legal advice  
**Owner:** Barrels Grenada engineering (legal wording: lawyer review, #934)  
**Last updated:** 2026-12-13 (rev. #3796)

Compares the public pages with the code, for #2354 (part of #2341). Pages checked: the shared Barrels policy and terms (`apps/web/barrels/privacy/index.html`, `apps/web/barrels/terms/index.html`) and the per-app policies of GMS, Events, Signal and MBIA. What the code holds is listed in [data-architecture.md](data-architecture.md) "Personal data inventory and vendors". The comparison below was read from the repository on 2 Dec 2026; nothing on a live host was checked.

## Applied in this change (plain factual corrections)

| Page | Change | Evidence |
| --- | --- | --- |
| Barrels policy, Technical data | Says each sign-in session keeps the browser and device details (user agent) and network (IP) address, and that the network address limits repeated sign-ups and sign-ins | `session.ip_address` and `user_agent` (`src/auth/models.py`); `src/rate_limit.py`; sign-in notice email in `src/auth/devices.py` |
| Barrels policy, Technical data and Sentry | "No personal data" becomes "no names or email addresses"; Sentry may carry an internal account number | `src/telemetry.py` (`send_default_pii` off, `user_id` and `org_id` allowed by ADR-0037) |
| Barrels policy, processors | PostHog named, consent-gated on public sites, cookieless in signed-in flows | `packages/ui/src/lib/analytics-runtime.ts` (no autocapture, no recording, GeoIP off, `localStorage`), `funnel-analytics.ts` |
| Events and Signal policies | Unconfirmed newsletter signups are deleted 7 days after the last confirmation email, not 30 days | `SUBSCRIPTIONS_CONFIRM_TTL_DAYS = 7`; the Barrels policy already said 7 |

The "Last updated" date on the Barrels pages is 13 December 2026 and a site test pins it; if the wording changes again, update the date and that test together when the owner approves.

Account fields (#3524): the Barrels policy now also lists the optional contact phone number and profile photo next to the date of birth and postal address that it already covered. The preferred name is now on the Barrels policy page (#3796): optional, what your account calls you, only you, and authorised Barrels staff in the account's change history, see it; removed when you delete your account. The onboarding skip time is a UI state with no personal content and is not listed. PR #3525 merged on 11 December 2026. The page date is 13 December 2026 (owner approved, 13 Dec 2026), the day these pages were last changed.

## Still open: facts the code makes true but the page does not say

| Gap | What the code does | Proposed text | Needs |
| --- | --- | --- | --- |
| Session retention | Live and expired session rows (IP, user agent) of accounts that still exist are never purged. Account deletion already hard-deletes a user's session rows | After a purge exists (proposed 90 days after expiry, expired sessions of existing accounts only, in `src/worker/retention.py`): "We keep the browser details and network address of each sign-in for 90 days after the session ends." Do not publish before the purge ships. | Owner decision on the period; code change |
| Backups | Daily dumps go to DigitalOcean Spaces as well as the production runner (30 days). The Spaces lifecycle is not set by code or checked | Replace "Local backup copies of our database are kept for 30 days." with "Daily backups of our databases are kept on our servers for 30 days and in DigitalOcean cloud storage for N days." Fill N from the confirmed bucket rule (infrastructure.md proposes 10). | Owner confirms bucket rule; lawyer |
| Web push | Browser push endpoints and keys are stored for GMS alert subscribers, with no account link; delivery goes through the browser vendor's push service (FCM for Chrome) | The GMS page already covers it. If the Barrels policy should list it: "If you turn on weather alert notifications, your browser gives us a delivery address. We send alerts through your browser's push service, for example Google's." | Owner decides whether it belongs on the Barrels page |
| Backups and deletion | A deleted account stays in older backups until they expire | "Copies in backups are removed when the backup expires." | Lawyer |
| Account deletion | The page says "ask us at support@barrels.gd"; the Account app now has a delete-my-account page, and deletion anonymises the account row | Mention the in-app route once the owner confirms it is live | Owner |
| "Cloudflare hosts our websites" | Static sites (Barrels, Elections, Babydoll, Commit) are on Cloudflare Pages; the docs, Signal and MBIA exports move there at the owner's cutover (`operations/pages-cutover.md`). App sites and the API run on DigitalOcean servers behind Cloudflare. The three Vercel projects are no longer serving (`operations/vercel-exit-plan.md`) | "Cloudflare serves our websites, checks forms for spam and counts visits without cookies. DigitalOcean runs our servers." (Vercel need not be named.) | Owner confirms the Vercel projects are deleted |
| PostHog gating | The shared provider starts only after consent, and it ignores any key passed by the auth app or `gaa-admin` ("staff mounts never collect browser analytics"), so neither collects browser analytics | The Barrels policy says "where it asks for your permission" | None |
| Google Analytics | Runs on barrels.gd and GMS after consent | Correct as written | None |
| Billing and payments data | Billing records (ids, amounts, dates) are kept as financial records, with no stated period | Add a retention sentence after the lawyer review | Lawyer (#934) |
| Account and booking records | "We do not yet set an automatic deletion date" is still true | Correct as written | None |
| Resend, Stripe, WiPay, DigitalOcean | Named | Correct; vendor retention is theirs, to confirm | None |
| Turnstile | Named only on the per-app pages, not on the Barrels page, though Barrels forms use it | The Cloudflare line already says "checks forms for spam" | None |

## Per-app pages

| App | Finding |
| --- | --- |
| GMS | Says PostHog runs "if you accept analytics cookies"; the consent-gated provider uses `localStorage` and sets no cookie, so "analytics cookies" is a choice of word, not a fact (to confirm with the owner). Covers push, units, theme cookie, Sentry, Turnstile and the sign-up network address. Has a "review before launch" comment in the source; it stays until the lawyer reviews. |
| Events | Mentions sign-in, RSVPs, messages and Turnstile. Does not mention that bookings-style cookieless funnel analytics run on ticket claim, the order and payment data that Stripe processes, or push. Add after the owner decides the wording (retention "while your account exists" matches the code). |
| Signal | Matches the code after the 7-day correction. Does not mention PostHog, but the app loads the consent-gated provider only if configured (to confirm). |
| MBIA | Matches the code (contact form, page feedback, Turnstile, 24 months). Names a GAA contact address; confirm with the client. |

## Terms

The terms say subscriptions are billed monthly through Stripe and that Barrels does not hold customers' money. The code matches for Stripe subscriptions; WiPay and Events card payments are described in the policy, not the terms. Terms changes (liability, refunds, governing law) are legal wording and wait for #934.

## What needs the lawyer review (#934)

Retention periods for billing and account records, backup deletion wording, the account-deletion promise, the controller and processor split for Bookings, and any change to liability or governing-law text. Engineering supplies the facts above; the lawyer owns the sentences.
