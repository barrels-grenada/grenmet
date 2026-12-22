# Barrels Bookings (`@barrelsgd/web-bookings`) — agent context

Port **3015**, host `bookings.${BASE_DOMAIN}` (`bookings.barrels.gd` in production). Design lane: `docs/design/bookings.md` (read before UI work). Product decision: `docs/archive/product-and-hardening-handoff.md` (A1). Backend and domain: `apps/api/fastapi/src/bookings/AGENTS.md` and ADR-0024. Live on production; go-live order: `docs/operations/babydoll-cutover.md`.

This file holds the rules in short form. How each part works (public flow, host wiring, CSP detail, every studio screen, settings, billing plan, tests) is in [`docs/web/bookings-reference.md`](../../../docs/web/bookings-reference.md): read the section for the area you change before editing it, and update it in the same PR.

## Boundary

- `/` is public (businesses that opted in); `/[slug]` is the public booking page for one business (the name comes from the API, never typed here); `/studio` is staff only, behind a Barrels sign-in.
- Backend logic stays in FastAPI (`/bookings/public/*`, `/bookings/org/*`). Route handlers only validate, proxy or render. Never add database access or booking rules here.
- Server Components by default; Client Components only for interaction; React Query only for client mutations and polling. Types and clients come from `@barrelsgd/api-client`.
- Reserved paths `studio`, `signin`, `auth` and `api` win over `/[slug]`. `signup` is reserved only under `/studio` and does not win over `/[slug]`.

## Invariants

- The page asks `loadVisitor(slug)` (`src/lib/signed-in-visitor.ts`) who is signed in (`getSession`; a fault counts as a guest and is reported). A signed-in person gets their own name (`fullName`, never the email stand-in), email and phone prefilled and still editable. The booking itself is unchanged: a signed-in booking with a verified matching email links the contact to the account (ADR-0058). The proxy sets `Cache-Control: private, no-store` on every response to a request that carries the session cookie, so a page with a person's details is never stored. Nothing personal goes to Sentry or logs.
- The account invite link is the auth app's `/signup?returnTo=<this app>/signin?returnTo=/<slug>` (`src/lib/sign-in-links.ts`; this app's origin comes from configuration, `NEXT_PUBLIC_SITE_URL`, never from request headers, and auth refuses an origin that is not on its return-host allow-list, `AUTH_ALLOWED_RETURN_HOSTS`). `AUTH_APP_URL` here and `AUTH_FRONTEND_URL` in the API (invitation emails) must name the same auth app.
- Turnstile site key is `NEXT_PUBLIC_TURNSTILE_SITE_KEY` (empty: no widget); the API enforces per-site policy and the honeypot. The page binds the slug into each action; actions re-check the slug.
- `/[slug]/booking/[token]`: the proxy asks the API whether the token is known (`src/lib/booking-link-exists.ts`, nothing kept, the token is a secret).
- **CSP (#2348):** Bookings is a `NONCE_APPS` app: `src/proxy.ts` sets a per-request nonce policy (enforcing, with a Report-Only copy that reports; `bookings` is in `ENFORCED_APPS`; rollback: remove it there) and `no-transform` on `Cache-Control`. Violation reports go to the same-origin `/csp-report` route handler (`@barrelsgd/ui/lib/csp-report`, #3462), never straight to Sentry: it keeps an allow-list of fields and cuts `document-uri`, `referrer`, `blocked-uri` and `source-file` to origin plus a path template, so a manage-link token (`/<slug>/booking/<token>`, `/reminders/stop/<token>`, `/waitlist/leave/<token>`) or a query string never reaches Sentry. The proxy leaves route handlers' own caching alone (`isHandlerPath`, an explicit list); every other path is a document, including dotted signed-token pages. An inline `<script>` must take the nonce (`scriptNonceFromHeaders`), as the studio layout does for `ThemeBootScript`.
- Backend logic stays in FastAPI (`/bookings/public/*`, `/bookings/org/*`). Route handlers may only validate, proxy or render. Never add database access or booking rules here.
- `/studio` is staff only, behind a Barrels sign-in. Server Components by default. Client Components only for interaction. React Query only for client-side mutations and polling; generated clients and types come from `@barrelsgd/api-client`.
- **Auth (ADR-0016/0017):** Registry key `bookings`; sign-in only completes where the API has both `BOOKINGS_APP_URL` and `BOOKINGS_SSO_CLIENT_SECRET` set. The sign-in links go straight to `/auth/start?returnTo=<safe path>`; the proxy sends a signed-out `/studio` visit to `/signin`, which redirects on to `/auth/start` with the same `returnTo` (default `/`, never `/studio` unasked). Do not point the proxy straight at `/auth/start`. `/auth/callback` redeems the code with `BOOKINGS_SSO_CLIENT_SECRET`; without it the callback returns 503. `POST /auth/logout` ends this app's session only and answers 303 to this app's own public home `/` (owner decision, 15 Dec 2026), never auth's `/signed-out`. Session cookie `bookings_session` (`__Host-bookings_session` when deployed), host-only. `src/proxy.ts` checks only that the cookie exists for `/studio`; `src/lib/session.ts` (`requireSession`) exchanges it on the server for an app-scoped access token (`app = "bookings"`).
- Bookings has no sign-in form of its own (the studio's step-up "Confirm it's you" form is separate, #3618).
- Studio calls to FastAPI: send that token as the bearer plus `X-Barrels-Organisation: <organisation id>`. Membership, role and entitlement are decided by FastAPI each call; this app never decides access. The organisation id always comes from the person's own list, never the URL. A 403 shows plain wording, not a retry.
- Reserved paths: `studio`, `signin`, `auth` and `api` are app routes and win over `/[slug]`, so a business with one of those slugs would be unreachable. `signup` under `/studio` is a reserved name too, so no organisation slug shadows it. The API currently rejects only `bookings` (`RESERVED_SLUGS` in `src/bookings/schemas.py`); extending it is pending.
- Never read `process.env` outside `src/env.ts` (plus the Sentry and `next.config` exceptions).
- Studio: the shell is the shared admin kit (`@barrelsgd/admin-kit`, ADR-0068). The studio is light only. The public pages carry the shared Barrels header (`SharedHeader`, ADR-0087); the studio never does.
- `customers`: The search `q` is personal data: keep it out of return addresses and reports (`redactRequestAndQuery`), and forward `visitorHeaders` for the API rate limit.
- Money and create actions carry an `Idempotency-Key` made on mount, kept after a timeout or server fault and rotated after a refusal (`rotatesKey` in `studio-view.ts`).
- `plan` is Plan & billing (ADR-0065), for owners and admins only. The nav link and the page check the role; a member gets the plain refusal before any billing call. The action redirects only to `https://checkout.stripe.com`. A 401 is reported and never sent to sign-in, because that would loop. The page holds no price: the API re-checks and bills from its own list.
- New clients only (service form, `new_clients_only`, lead time and categories) is staff-side only: `returning_client` (agenda tag, detail notice) never reaches a public page.
- **Confirm it's you (#3618):** a settings save that changes a payment field gets 403 `recent_sign_in_required`; `settingsFailure` maps it to kind `confirm_required` and `SettingsResult` shows `StudioConfirmItsYou` (password or emailed code, plus the authenticator code with two-step) which saves again once the proof passes. The proof inputs have no `name`, so they never reach the save.
- A page-level form with only an `onSubmit` handler disables its submit until `useHydrated()` (`src/lib/use-hydrated.ts`) is true. The Settings forms keep typed values with `keepTyped`; `useActionState` forms submit through `keepValuesOnSubmit` (`src/lib/keep-values.ts`) so a refusal keeps what was typed. Rules: `docs/agents/extended-rules.md`, Form patterns.
- A caught error that shows a fallback calls `reportError(error, "<area>")` from `src/lib/report-error.ts` in server code, and `reportClientError(error, "<area>")` from `src/lib/client-error-monitor.ts` in a `"use client"` file. Browser code never imports `@sentry/nextjs` or `@/lib/report-error`.
- View transitions: `src/app/page-transitions.css` is imported only by the public route entries. The root `globals.css` must not carry it, and no `studio/` file may import it (`view-transition-scope.test.ts` enforces this).
- Workers observability stays off because private booking links carry a token in the path. Runbook: `docs/operations/bookings-on-workers.md`.

## Read before you change

| Area | Reference section |
| --- | --- |
| Public `/[slug]` flow, prefill, account invite, host wiring, 404s, paused notice | Status: public booking flow and staff studio live |
| CSP, `/csp-report`, `isHandlerPath` | Content Security Policy (#2348) |
| Sign-in, session, studio token | Auth (ADR-0016/0017) |
| Studio shell, navigation, Today, agenda, booking detail, New booking | Studio (`/studio`) |
| Settings, brand, gallery, payments, closed days, waitlist | Studio (`/studio`) |
| Plan & billing | Studio (`/studio`) (`plan`) |
| Env, errors, tests (unit and the `e2e/` Playwright journey), view transitions | Env, errors and tests |
| Compose, monitor, secrets | Deployment |
| Workers | Cloudflare Workers |

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
