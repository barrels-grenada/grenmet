# Admin reference

**Status:** Active reference  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-30

How the Admin console works, moved unchanged out of `apps/web/admin/AGENTS.md` so agents load it only when they work on that area. The AGENTS.md file keeps the rules in short form and says which section to read. Paths without a folder are under `apps/web/admin/`. Keep this file current in the PR that changes the behaviour.

The Barrels staff console runs on port **3012**.
Lane spec: `docs/design/admin.md`. Plan: slice C1/C2 in
`docs/exec-plans/barrels-foundations-plan.md`; product shape in
`docs/exec-plans/barrelsgd-transition.md` ("Barrels hub and administration").

## Boundary

- **Barrels staff only.** No GMS or GAA business modules here, and it never
  merges with the client portal (`apps/web/gaa-admin`). Do not import
  `gaa-admin` code or `@barrelsgd/gms`.
- **Organisation list (#2442).** Console staff with `organisations.platform.read`
  can open `/organisations`, search by name or slug, filter by status and kind,
  and page through results. Only that exact path accepts readers. Names appear
  as plain text for readers, and neither the header nor the empty states offer
  creation. Readers can still clear filters.
- **Organisation management (C2).** Creation, detail pages and write actions
  remain superuser-only in the console, even for holders of
  `organisations.platform.manage`. Superusers can create an organisation at
  `/organisations/new`. On the detail page they can verify or unverify it with
  a reason, edit it, confirm suspension or reactivation, toggle app entitlements,
  manage members and view change history. Plain forms post to server actions
  (`organisations/actions.ts`) that
  validate with `src/lib/organisation-form.ts`, proxy to FastAPI and redirect with
  a fixed `?notice=` code. Entitlement, suspend, verify, member, Scanner access and Parking access
  writes and moderation approve need step-up (ADR-0070 access rule): a 403
  `step_up_required` redirects to `?notice=step-up-required` and the page shows `StepUpPrompt`, which offers the authenticator code and "Use your passkey" (a passkey step-up of non-superuser staff: `startPasskeyStepUpAction` asks the API for a request and sends the person to the auth site's `/step-up`; `PasskeyStepUpReturn` on Overview redeems it once on return, #3095). Disclosures are native `<details>`; no client state.
  Never fake data.
- **Requests to join.** Above the list on `/organisations`, `components/join-requests-section.tsx`
  shows every open request to join an organisation: who, their address, the app they could not
  open, and the organisation or the words that matched none. The organisation's own owners and
  admins answer in the account app; Barrels answers here when there is none. Notice codes:
  `lib/join-request-form.ts`. A request for a staff app shows the API's `staff_setup_note` and link, only when it matched an organisation. Rules: `docs/api/organisations-reference.md`.
- **Scanner access (#1554).** When the organisation has `printix` on, the detail page shows
  "Scanner access" (`components/printix-access.tsx`): each member's level (none, gate lead,
  organiser), sign-in state, a save form and "Add person to Scanner". Server actions in
  `organisations/printix-actions.ts` proxy `/printix/admin/organisations/...`
  (`lib/printix-form.ts` for validation and notice codes). Guide:
  `docs/operations/printix-onboarding.md`.
- **Parking access.** When the organisation has `carpark` on, the detail page shows
  "Parking access" (`components/parking-access.tsx`): each member's level (none, attendant,
  manager), who can give access to others, sign-in state, a save form and "Add a person to
  Parking", 50 members a page (`?parking_page=`). Server actions in
  `organisations/parking-actions.ts` proxy `/carpark/admin/organisations/...`
  (`lib/parking-form.ts` for validation and notice codes). Rules:
  `docs/api/carpark-reference.md`, "Giving people access".
- **Bookings listings (ADR-0066).** `/bookings/listings` (queues Waiting, Approved, Flagged, All; paginated) lists `GET /bookings/admin/listing-reviews`; each row says whether the business is on the home page now and, if not, why (`on_home_page`, `not_shown_reasons`). Approve and Withdraw are confirmed server actions (`bookings/listings/actions.ts`) that proxy `/bookings/admin/businesses/{id}/listing/*`; 409 and 403 show written notices. Needs `bookings.listing.approve`.
- **Devices (#1314).** `/devices` lists one organisation's on-site push agents
  (`?organisation=`), with state and last contact in words (Grenada time; more than 15
  minutes without a heartbeat is "Lost contact"). The page and menu entry need
  `organisations.push_agents.read`; pairing and revoking need `.pair` and `.revoke`
  plus a step-up. No console role carries these keys yet, so only superusers see it.
  A console role given them also needs `organisations.platform.read`, for the
  organisation picker. The screen offers codes of at most 24 hours. A revoke answers
  the row and never redirects, so an open code survives it, unless a passkey confirmation leaves the page. A pairing code
  is the return value of `createPairingCodeAction` and lives only in
  `PairingCodeForm`'s memory: never put it in an address, cookie, log or report. The
  server answers 404 on code creation while `ORG_PUSH_AGENTS_ENABLED` is off. The form
  asks what the device sends: for weather station readings also the station number, and
  the code is made for both (`purpose` with `binding_id`). The other choice makes a
  device that can only report contact.
  "Unused pairing codes" lists the selected organisation's unused, unexpired
  codes by label and time. It never shows the code itself. Cancelling requires
  `organisations.push_agents.revoke` and a fresh two-step check. The row
  confirms the cancellation until the list is refreshed, and a matching code
  still open in the creation form closes.
- **Moderation (organiser verification).** `/moderation` (queue with
  Pending/Approved/Rejected tabs, paginated) and `/moderation/[id]` (case,
  owners, history), linked from the console nav. Reads and decisions proxy
  `/admin/moderation/organisers*` (`src/lib/moderation-api.ts`); Approve and
  Reject are server actions in `moderation/actions.ts` that re-check the staff
  gate, validate with `src/lib/moderation-form.ts` (reject needs a 3-500
  character reason) and redirect with a fixed `?notice=` code (`approved`,
  `rejected`, `already-decided`) or return a code (`invalid`, `mfa`,
  `not-allowed`, `suspended`, `missing`, `throttled`, `failed`) plus the typed
  reason. API 409 maps to `suspended` when the detail says so, else
  `already-decided` (decisions are transitions, never retried). Decisions need
  an MFA superuser: a superuser without MFA can read and gets the `mfa` guidance
  on a decision. A moderator who is not a superuser never reaches these pages
  (the staff gate is superuser-only, ADR-0039); FastAPI re-checks every call.
  Unexpected failures call `reportError(error, "admin-moderation")`.
- **Sites (C3).** The organisation detail page has a "Sites" section (streamed
  behind `Suspense`, with loading, empty and error states) for the organisation's
  public sites (`org.public_site`): list, create and edit via
  `organisations/site-actions.ts` and `src/lib/site-form.ts`. The key is permanent
  (a-z0-9 and hyphens, max 40). Edits are diffed against the stored site so
  `PATCH /organisations/admin/sites/{id}` only receives changed fields. The
  Turnstile secret is write-only: the form never has a value for it, an empty
  field means "keep", "Clear secret" sends `null`, and it never enters a redirect
  or report. A 503 means secret storage (`ORG_SECRET_ENCRYPTION_KEYS`) is not
  configured and shows an operator message. `bookings` and `rewards` entitlements
  arrive through `available_apps` and need no extra code.
- **Invoicing (P1-P3).** `/invoices` (list with status, search and overdue
  filters), `/invoices/new` and `/invoices/[id]` (draft editor with eight line
  rows, issue, delete draft, record payment, void with reason, PDF download via
  the proxy route `/invoices/[id]/pdf`), `/receivables` (ageing buckets) and
  `/customers`. Same plain-form pattern as C2: server actions in
  `invoices/actions.ts` validate with `src/lib/invoice-form.ts`, proxy through
  `src/lib/billing-api.ts` and redirect with a fixed `?notice=` code. Amounts are
  typed in dollars and converted to minor units by string parsing; this app never
  computes a total or tax figure, FastAPI does. Backend: `src/billing/AGENTS.md`.
- **Feature flags (PF7).** `/flags` lists flags (key, enabled, exposed, audience
  summary, owner, success metric, review/expiry, "Stale" badge from
  `GET /feature-flags/admin/stale`), with create, edit and delete. The form is a
  client component on `useActionState` (`flags/actions.ts`) so the API's 422
  (success metric required to enable outside local) is shown inline without
  going into a URL; edits send only changed fields (dates compare by day).
  Always show the warning that other API workers pick changes up within 30
  seconds. Needs `feature_flags.manage`; backend: `src/feature_flags/AGENTS.md`.
- **API keys (PF5).** The organisation detail page has an "API keys" section
  (Suspense, loading/empty/error): prefix, scopes, expiry, last used, state and a
  confirmed revoke (`organisations/api-key-actions.ts`). There is deliberately no
  create or rotate here: those are organisation-admin (org zone) actions because
  the one-time secret belongs to that admin. This app never has a key secret.
- **Payments (PF4).** `/payments`: balances per organisation, the ledger
  (paginated, filterable), reconciliation per period and organisation with the
  CSV through the proxy route `/payments/reconciliation.csv`, and "record
  payout" as two steps: `proposePayoutAction` keeps the payout in a 15-minute
  server-only cookie (`lib/payout-draft.ts`; amounts and references never go in
  the address, #2368), `?payout=review` shows the confirmation, and only
  `recordPayoutAction` (POST) writes; a step-up refusal returns to
  `#payout-step-up`. Amounts are typed in dollars, sent as
  integer minor units and shown as XCD with two decimals. A banner states the
  Stripe adapter is test mode only with no live card rail; do not remove it
  before the ADR-0027 gate. Backend: `src/payments/AGENTS.md`.
- **Superusers (ADR-0059).** `/superusers` (nav link "Superusers") invites a superuser by email and lists open invitations with Revoke (confirmed). Forms post to `app/(console)/superusers/actions.ts`; invite success clears the form, refusals keep it. 403 means set up or sign in again with the authenticator (not reported); `?notice=` codes are fixed (`superuserNoticeFor`). Backend: `apps/api/fastapi/src/auth/AGENTS.md`.
- **Key-aware console (ADR-0070 step 5).** `src/lib/console-access.ts` maps paths
  to keys for the sidebar, Overview, `requireGate(path)` and `getSectionGate(path)`.
  FastAPI re-checks every call. Moderation and payments remain superuser-only
  in the console. No console role grants `bookings.listing.approve`.
- **First HR administrator.** From a person, superusers open
  `/people/[id]/first-hr-admin`, choose an available employer and confirm with
  an authenticator code. The page reads back the appointment and links to Barrels HR
  for subsequent role changes.
- **Restoring a deleted account (#5140).** `/people/[id]` shows "Deleted by its owner" while `closed_until` is set. The form restores the account and can take a new email address and remove the authenticator; both need this console's step-up, so GMS Admin links here for them. A refusal keeps what was typed (`src/lib/restore-account-form.ts`).
- **Mailing lists (#2646).** `/mailing-lists` lists every mailing and Notify me list with counts; `/mailing-lists/[key]` shows the people (status filter, paged). Read only, `subscriptions.read`; the API audits every people read and never returns an unsubscribed address (`src/lib/mailing-lists-api.ts`).
- **Access reviews (#2274, moved from the GMS portal).** `/access-reviews` (the page is superuser-only; `GET /auth/access-reviews` itself needs `auth.access_reviews.read`, follow-up #2442) lists assignments with permissions, scope, expiry and review history; Retain and Revoke are plain forms posting to `access-reviews/actions.ts` (reason 5-1000 characters, fixed `?notice=` codes). The API needs `auth.access_reviews.decide`, refuses self-review (403 `review-refused`) and asks a step-up for a revoke (`StepUpPrompt`).
- **Audit log (ADR-0070).** `/audit` lists `GET /audit/admin/entries` (`audit.entries.read`); render changes exactly as the API masks them.
- Backend logic stays in FastAPI. This app validates, proxies and renders; it
  has no database access and no business rules.

## Auth (ADR-0017 single sign-on)

- Registry key `barrels-admin` in `apps/api/fastapi/src/auth/apps.py`:
  `scope="staff"` and `superuser_only=True`. While `admin-console-roles` is on,
  active holders of `app.barrels-admin.access` can also sign in.
- Flow: `/signin` -> `/auth/start` -> auth.barrels.gd `/continue` ->
  `/auth/callback` (redeems the code with `BARRELS_ADMIN_SSO_CLIENT_SECRET`).
  A failed callback lands on `/signin?sign_in=expired`, which explains instead
  of redirecting again (no loop).
- `src/proxy.ts` only checks that the cookie exists. The real check is
  `src/lib/staff-gate.ts`. After session exchange, `getStaffGate` reads
  `GET /auth/staff/me` for non-superusers to check their console keys.
  Each page calls `requireGate` itself because layouts and pages render in
  parallel. A refused account sees `<StaffOnly />`.
- Session cookie `barrels_admin_session` (host-only). Sign out
  (`POST /auth/logout`) ends the account session and every browser app opened here.

## API consumption

Server-side only, through `authApiFetch` with the session's access token and
Zod schemas from `@barrelsgd/api-client` (`src/lib/api.ts`):

- `GET /organisations` uses `organisations.platform.read` or superuser access.
- Superuser-only console pages use `GET /organisations/{id}`, `POST/PATCH /organisations`, `POST /organisations/{id}/verify|unverify`, `PUT /organisations/{id}/apps/{key}`, `GET /organisations/{id}/admin/members`, `GET /audit/platform_organisation/{id}` (see
  `apps/api/fastapi/src/organisations/AGENTS.md`).
- `/billing/customers`, `/billing/invoices` (+ `/issue`, `/void`, `/payments`, `/pdf`) and `/billing/receivables` (`billing.manage` or superuser; `src/lib/billing-api.ts`).
- Status probes (`src/lib/status.ts`): `GET /utils/health-check/` and
  `GET /utils/ready/`. The API has no worker heartbeat or deploy-history
  endpoint, so the worker tile says "Unknown" and the release shows in the
  page description. Add the endpoint first, then the tile.
- **Shell and Overview (#4450, ADR-0068).** The console sits in the shared
  `AdminShell` (`components/console-shell.tsx`; navigation `components/console-nav.tsx`,
  filtered per person with `filterNavigation`). Plain pages outside it (sign-in,
  root 404 and error, the refusal) use `PlainPage` for their own skip link and
  `main`; inside the shell `(console)/not-found.tsx` and `error.tsx` add none.
  Overview (`lib/dashboard-data.ts` reads, `lib/dashboard.ts` maps,
  `components/dashboard-panels.tsx` draws) shows, each only for the keys that
  open it: system status (OK, Problem, Unknown; `platform.health.read`), one
  merged "Needs a decision" list (pending organiser verifications for superusers,
  pending and flagged listings for `bookings.listing.approve`; oldest first,
  undated listings last), the last hour of audit (`audit.entries.read`) and
  billing (outstanding and overdue from receivables; `billing.manage`). A failed
  read says so; it never shows as empty. Left out, no data source yet: email
  delivery and worker queue status, access reviews due (no due date in the API),
  invoiced and received per month, usage per product.

## Env and tests

Typed env in `src/lib/env.ts` (see `docs/env.md` -> admin). Tests run in jsdom
with `SKIP_ENV_VALIDATION` and fixed values from `vitest.config.ts`.
`pnpm --filter @barrelsgd/web-admin test | type-check`.

If Sentry fails to load, the console starts and navigation continues without browser monitoring.

## Deployment

- CSP: this app sends an enforcing nonce-based Content-Security-Policy (`NONCE_APPS` in `packages/ui/src/lib/content-security-policy.ts`, set per request in `src/proxy.ts`; `script-src` has `'nonce-<n>' 'strict-dynamic'`, no `'unsafe-inline'`, so pages render dynamically; `style-src` keeps `'unsafe-inline'`). Never add an inline `<script>` without the nonce; the proxy adds `no-transform` to `Cache-Control` so Cloudflare injects no un-nonced script (Email Obfuscation, #2348). Do not add a third-party origin without listing it there; see `docs/security.md`.
  Compose service `web-admin` (image `barrelsgd-web-admin`, port 3012, health
  `/api/health`) serves it at `admin.${BASE_DOMAIN}`, in production once promoted to `main`. It is in
  `scripts/ci/release-scope.mjs`. The GMS/GAA portal moved to `gms.*`
  (service `web-gmsadmin`). Secret `BARRELS_ADMIN_SSO_CLIENT_SECRET` (GitHub
  environment secret, same value for the API and this app; empty keeps sign-in
  off). Host runbook, DNS and rollback: `docs/deployment.md`, "Admin
  host move". Still open: a Sentry DSN for the app and an availability monitor.

## Cloudflare Workers (ADR-0073, #2654)

Additive and off: `wrangler.jsonc`, `open-next.config.ts` and `scripts/build-for-workers.mjs` build a Worker (`pnpm run build:cf`, `preview:cf` on port 3012; `src/lib/wrangler-vars.test.ts` keeps observability off and the vars right). Docker `web-admin` stays the live service until the owner cuts the domain over; `.github/workflows/deploy-admin-workers.yml` deploys it. Workers observability stays off: staff pages and redirects carry user ids, emails and organisation ids. Secrets are `BARRELS_ADMIN_SSO_CLIENT_SECRET` and `TRUSTED_WEB_SECRET`. Runbook: `docs/operations/admin-on-workers.md`.

- Theme (#2506 audit): Light only for now: no dark palette. The root layout mounts `PreferencesStoreProvider` and `ThemeBootScript` (CSP nonce via `scriptNonceFromHeaders`) with `theme_mode: "light"` (`src/lib/display-defaults.ts`); the shell's theme switcher and layout controls are off, because "system" would let the shared `.dark` rules show through. Adding dark is a design task.
