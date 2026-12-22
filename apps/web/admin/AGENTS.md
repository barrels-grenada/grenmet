# admin (`@barrelsgd/web-admin`) — agent context

Port **3012**. The Barrels control plane: a Barrels-wide, superuser-only console. Lane spec: `docs/design/admin.md`. Plan: slice C1/C2 in `docs/exec-plans/barrels-foundations-plan.md`; product shape in `docs/exec-plans/barrelsgd-transition.md` ("Barrels hub and administration").

This file holds the rules in short form. How each console section works (organisations, moderation, invoicing, payments, flags, sites, API keys and the rest) is in [`docs/web/admin-reference.md`](../../../docs/web/admin-reference.md): read the section for the area you change before editing it, and update it in the same PR.

## Invariants

- **Barrels staff only.** No GMS or GAA business modules here, and it never merges with the client portal (`apps/web/gaa-admin`). Do not import `gaa-admin` code or `@barrelsgd/gms`.
- Backend logic stays in FastAPI. This app validates, proxies and renders; it has no database access and no business rules. Never fake data.
- **Step-up (ADR-0070 access rule):** Entitlement, suspend, verify, member and Printix access writes and moderation approve need step-up: a 403 `step_up_required` redirects to `?notice=step-up-required` and the page shows `StepUpPrompt`, which offers the authenticator code and "Use your passkey" (a passkey step-up of non-superuser staff: `startPasskeyStepUpAction` asks the API for a request and sends the person to the auth site's `/step-up`; `PasskeyStepUpReturn` on Overview redeems it once on return, #3095). Disclosures are native `<details>`; no client state.
- **Moderation:** Approve and Reject are server actions in `moderation/actions.ts` that re-check the staff gate. Decisions need an MFA superuser: a superuser without MFA can read and gets the `mfa` guidance on a decision. A moderator who is not a superuser never reaches these pages (the staff gate is superuser-only, ADR-0039); FastAPI re-checks every call. API 409 maps to `suspended` when the detail says so, else `already-decided` (decisions are transitions, never retried). Unexpected failures call `reportError(error, "admin-moderation")`.
- **Plain forms, fixed notices:** server actions validate with `src/lib/*-form.ts`, proxy to FastAPI and redirect with a fixed `?notice=` code.
- **Sites:** The Turnstile secret is write-only: the form never has a value for it, an empty field means "keep", "Clear secret" sends `null`, and it never enters a redirect or report. A 503 means secret storage (`ORG_SECRET_ENCRYPTION_KEYS`) is not configured and shows an operator message.
- **API keys:** There is deliberately no create or rotate here: those are organisation-admin (org zone) actions because the one-time secret belongs to that admin. This app never has a key secret.
- **Payments:** `proposePayoutAction` keeps the payout in a 15-minute server-only cookie (`lib/payout-draft.ts`; amounts and references never go in the address, #2368), `?payout=review` shows the confirmation, and only `recordPayoutAction` (POST) writes; a step-up refusal returns to `#payout-step-up`. A banner states the Stripe adapter is test mode only with no live card rail; do not remove it before the ADR-0027 gate.
- **Invoicing:** Amounts are typed in dollars and converted to minor units by string parsing; this app never computes a total or tax figure, FastAPI does.
- **Devices (#1314):** The pairing code is only the action's return value, held in client memory until closed or expired; never in an address, cookie, log or report.
- **Feature flags:** Always show the warning that other API workers pick changes up within 30 seconds. Needs `feature_flags.manage`.
- **Superusers (ADR-0059):** 403 means set up or sign in again with the authenticator (not reported); `?notice=` codes are fixed (`superuserNoticeFor`).
- **Key-aware console (ADR-0070 step 5):** `getStaffGate` admits a superuser, or an active holder of `app.barrels-admin.access` (keys from `GET /auth/staff/me`, only read for non-superusers). Display only: FastAPI re-checks every call. Organisations, moderation and payments are superuser-only until their API routes take a key (follow-up #2442).
- **Mailing lists (#2646):** Read only, `subscriptions.read`; the API audits every people read and never returns an unsubscribed address.
- **Access reviews:** the page is superuser-only (the API read takes `auth.access_reviews.read`, #2442); the API refuses self-review (403 `review-refused`) and asks a step-up for a revoke (`StepUpPrompt`).
- **Audit log (ADR-0070):** `/audit` lists `GET /audit/admin/entries` (`audit.entries.read`); render changes exactly as the API masks them.
- **Auth (ADR-0017):** Registry key `barrels-admin` in `apps/api/fastapi/src/auth/apps.py`: `scope="staff"` (ordinary staff tokens, so superuser routes work) plus `superuser_only=True`. Non-superusers are refused at the handoff on auth.barrels.gd ("Barrels staff only"), at session exchange and at account "Join"; there is no access-request path. A failed callback lands on `/signin?sign_in=expired`, which explains instead of redirecting again (no loop).
- `src/proxy.ts` only checks that the cookie exists. The real check is `src/lib/staff-gate.ts` (`getStaffGate`/`requireGate`): exchange the session for an access token and require `user.is_superuser`. Every page calls it itself, because layouts and pages render in parallel. A non-superuser gets `<StaffOnly />`; FastAPI re-checks on every call.
- Session cookie `barrels_admin_session` (host-only). Logout ends only this app's session (`POST /auth/logout`).
- API access is server-side only, through `authApiFetch` with the session's access token and Zod schemas from `@barrelsgd/api-client` (`src/lib/api.ts`). Typed env in `src/lib/env.ts`.
- **CSP:** this app sends an enforcing nonce-based Content-Security-Policy (`NONCE_APPS` in `packages/ui/src/lib/content-security-policy.ts`, set per request in `src/proxy.ts`; `script-src` has `'nonce-<n>' 'strict-dynamic'`, no `'unsafe-inline'`, so pages render dynamically; `style-src` keeps `'unsafe-inline'`). Never add an inline `<script>` without the nonce; the proxy adds `no-transform` to `Cache-Control` so Cloudflare injects no un-nonced script (Email Obfuscation, #2348). Do not add a third-party origin without listing it there; see `docs/security.md`.
- **Workers (ADR-0073, #2654):** Workers observability stays off: staff pages and redirects carry user ids, emails and organisation ids. Docker `web-admin` stays the live service until the owner cuts the domain over.
- Theme (#2506 audit): Light only for now: no dark palette; `theme_mode: "light"` (`src/lib/display-defaults.ts`) and the shell's theme switcher and layout controls stay off. Adding dark is a design task.
- **Shell (#4450, ADR-0068):** the console sits in the shared `AdminShell` from `@barrelsgd/admin-kit` (`components/console-shell.tsx`; never fork it). Pages inside it draw no skip link or `main`; plain pages outside it use `PlainPage`. A failed Overview read says so; it never shows as empty.

## Read before you change

| Area | Reference section |
| --- | --- |
| Organisations, entitlements, members, Printix access, sites, API keys | Boundary (Organisation management; Printix access; Sites; API keys) |
| `/moderation` | Boundary (Moderation) |
| `/bookings/listings` | Boundary (Bookings listings) |
| `/invoices`, `/receivables`, `/customers`, `/payments` | Boundary (Invoicing; Payments) |
| `/devices` | Boundary (Devices) |
| `/flags`, `/superusers`, `/mailing-lists`, `/access-reviews`, `/audit` | Boundary (Feature flags; Superusers; Mailing lists; Access reviews; Audit log) |
| `console-access.ts`, staff gate, sidebar | Boundary (Key-aware console); Auth |
| `console-shell.tsx`, `console-nav.tsx`, Overview | API consumption (Shell and Overview) |
| API calls, status probes | API consumption |
| Env, tests | Env and tests |
| Compose, CSP, SSO secret, Workers | Deployment; Cloudflare Workers |

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
