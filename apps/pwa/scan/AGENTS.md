# Barrels Scan (`@barrelsgd/pwa-scan`, folder `apps/pwa/scan`)

Renamed from its earlier name to **Barrels Scan** on 14 Dec 2026 (ADR-0076, #2851): the
phone app for gate scanning, owned and run by Barrels Grenada, with Barrels branding. Never
add GAA or GMS marks or `--gm-*` tokens. Barrels Events sells online tickets;
this app does all gate scanning. Address `https://scan.barrels.gd` is kept.

Port **3064** (local dev only). React app built with Vite (app-first, no Next.js,
owner decision 16 Nov 2026), written to `out/` as files only. Entry `index.html`,
start `src/main.tsx`, manifest `public/manifest.webmanifest`, response headers
`public/_headers`. Hosted on Cloudflare Pages: `barrels-scan` (branch `main`) and
`barrels-scan-staging` (branch `staging`), both Git-connected and built from the
repository (no manual upload; `STAGING_GATE` comes from `CF_PAGES_BRANCH=staging`).
Until the first new build is live the domains still sit on the old projects
`printix-scanner` and `printix-scanner-staging`, which retire after the domain
move. Build with `VITE_API_URL=https://api.barrels.gd`; a build
without it shows "not connected" and checks nothing). Deploy, staging copy and
CORS steps: `docs/products/scan-app.md`. Lane spec
`docs/design/scan.md`; event-day steps
`docs/archive/scan-rehearsal-checklist.md`; ADR-0060, ADR-0076. Backend
rules: `apps/api/fastapi/src/ticketing/AGENTS.md`.

**Full behaviour specification (pairing, offline, organiser sign-in and session
rules, setup screens, gate QR codes, dashboard, large-event export):
`docs/products/scan-app.md`.** Read the matching section before changing
that screen.

## Invariants

- **Pairing:** the link is `https://<origin>/#pair=<secret>`. The secret is read
  from the fragment once, kept in this origin's `localStorage` under one fixed key
  and removed from the address bar. Never in a URL, log, `reportError` message,
  Sentry or analytics event. It is sent only as `Authorization: Bearer`.
- **Unpairing does not revoke on the server;** a pairing link works on any phone
  that opens it until it expires or is revoked. Treat it like a password.
- **Offline cache:** the service worker precaches built files only; API calls are never cached.
- **API:** generated client from `@barrelsgd/api-client` only; a response must
  pass the generated Zod schema or the answer is a failure, never a yes.
  `src/lib/scan-gate.ts` submits one ticket in view once. Server errors are
  recognised by name (`ResponseError`), not `instanceof`.
- **Offline:** the saved list holds keyed hashes, never barcodes, for one pairing
  only (data for another is deleted on load; unpairing deletes it all). A live
  check that fails for no signal or takes over 5 s falls back to the saved list.
  Typed numbers are never checked offline. Unsent admissions are never hidden:
  the unpair confirm says how many would be lost. Gate phones on iPhone must be
  on the Home Screen and opened online once in the week before an event.
- **No install card on iOS, and none on the scanning screen on any phone:**
  nothing may appear or move at a live gate (`gate-console.test.tsx`,
  `pairing-screens.test.tsx`). A pwa-kit change changes every phone app: run the
  kit's tests too.
- **Organiser** (`/organiser`, `src/organiser/`): signs in at `auth.barrels.gd`
  with PKCE (ADR-0086, #3753; public client `ticketing`, exact return address
  `<origin>/organiser`, authenticator checked there, 12-hour cap kept, scope `app`).
  The return address is scrubbed before any request and only this tab's own attempt
  is redeemed. The access token is in memory
  only, the session token in `sessionStorage` (`printix-organiser.session`), nothing
  in `localStorage` (except the not-secret `printix-organiser.fresh-sign-in` flag set by Sign out), IndexedDB, the service worker cache or a URL. A refresh the
  server refuses ends the session; a lost refresh response also signs the person
  out (server revokes the old token first). The server is the only judge of a
  rule; gate leads get no event-writing controls. A QR code for a new gate code is
  shown once, held only in component state, and never copied, stored or logged.
  A closed event offers no void, restore, import, new code or close.
- **Hosting:** `out/` must contain no `404.html` (Pages would not serve
  `index.html` for `/organiser`). The CSP `connect-src` names `api.barrels.gd`
  only (the build rewrites it from an https `VITE_API_URL`); never build
  staging from `main`.
- **Rules:** everything stays in the browser, no server code. `src/env.ts` is the
  only reader of `import.meta.env`. The camera needs https or `localhost`. Dark
  only; controls at least 44 px; inputs 16 px or more. Errors go to the API intake
  (`src/lib/error-intake.ts`, #1703), not a third party.

Tests: `pnpm --filter @barrelsgd/pwa-scan test`. Dev: `pnpm dev:pwa:scan`
(host only). Shared phone-app parts come from `packages/pwa-kit` (read its
`AGENTS.md`).
