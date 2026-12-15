# Barrels Events Scanner (`@barrelsgd/pwa-printix`, folder `apps/pwa/printix`)

The package and folder keep the Printix name until the code rename lands
(ADR-0076, #2851). The brand was retired on 7 Dec 2026: this is the **Barrels
Events Scanner**, owned and run by Barrels Grenada, with Barrels branding. Never
add GAA or GMS marks or `--gm-*` tokens. Barrels Events sells online tickets;
this app does all gate scanning. Address `https://scan.barrels.gd` is kept.

Port **3064** (local dev only). React app built with Vite (app-first, no Next.js,
owner decision 16 Nov 2026), written to `out/` as files only. Entry `index.html`,
start `src/main.tsx`, manifest `public/manifest.webmanifest`, response headers
`public/_headers`. Hosted on Cloudflare Pages project `printix-scanner` (direct
upload of `out/`; build with `VITE_API_URL=https://api.barrels.gd`; a build
without it shows "not connected" and checks nothing). Deploy, staging copy and
CORS steps: `docs/products/events-scanner-app.md`. Lane spec
`docs/design/printix.md`; event-day steps
`docs/archive/printix-rehearsal-checklist.md`; ADR-0060, ADR-0076. Backend
rules: `apps/api/fastapi/src/ticketing/AGENTS.md`.

**Full behaviour specification (pairing, offline, organiser sign-in and session
rules, setup screens, gate QR codes, dashboard, large-event export):
`docs/products/events-scanner-app.md`.** Read the matching section before changing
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
  `<origin>/organiser`, authenticator checked there, everyday session rule, no cap of its own (#3757), scope `app`).
  The return address is scrubbed before any request and only this tab's own attempt
  is redeemed. The access token is in memory
  only, the session token in `sessionStorage` (`printix-organiser.session`), nothing
  in `localStorage` (except the not-secret `printix-organiser.fresh-sign-in` flag set by Sign out), IndexedDB, the service worker cache or a URL. A refresh the
  server refuses ends the session; a lost refresh response also signs the person
  out (server revokes the old token first). The server is the only judge of a
  rule; gate leads get no event-writing controls. A QR code for a new gate code is
  shown once, held only in component state, and never copied, stored or logged.
  A closed event offers no void, restore, import, new code or close.
- **Scan link** (`/open#grant=<token>`, `src/scan-job/`, ADR-0076 amendment 2, #4002): the token is read from the fragment once, removed from the address bar and held only in this tab's `sessionStorage` (`printix-scan.pending-grant`) while the person signs in at `/organiser` (the registry's one return address), which sends them back to `/open`. Redeem goes through the generated client and its Zod schema; the verification key stays in memory. 410 (expired or used) and 403 (other organisation or no door role) are the API's own answers and are not split further.
- **Volunteer link** (`/volunteer#invite=<secret>`, `src/volunteer/`, #4003): no account. The secret is read from the fragment once, removed from the address at once and kept in this origin's `localStorage` (`printix-volunteer.invite`) with a random device id (`printix-volunteer.device`, made once); both go only in headers `X-Scan-Invite`/`X-Scan-Device` to `POST /events/scan-volunteer/open` (generated client and Zod schema). 403 = open on another phone (link kept), 410 = ended (link forgotten), no signal and 429 keep the link and offer Try again. Never in a URL, log, `reportError` or analytics. After opening, `volunteer-scanner.tsx` scans with the pwa-kit engine (`createScanEngine`, `createScanQueue`, the invite key in memory) so scans work with no signal; the saved list (`printix-volunteer.list`: code, token, admitted flag, no names) and queue sync to `/events/scan-volunteer/scans` and `/ticket-list` on open, `online`, every 30 s and "Sync now". Every 410 path (open, list, sync) and "Forget this link" call `wipeVolunteerData` (link, list, the job's queue); sync uploads all queued batches before acting on a 410 from the list; 403 keeps them. Guest search (`/guest-search`, 3 letters, online only) shows a short name once and keeps nothing.
- **Hosting:** `out/` must contain no `404.html` (Pages would not serve
  `index.html` for `/organiser`). The CSP `connect-src` names `api.barrels.gd`
  only (the build rewrites it from an https `VITE_API_URL`); never upload a
  staging build to `printix-scanner`.
- **Rules:** everything stays in the browser, no server code. `src/env.ts` is the
  only reader of `import.meta.env`. The camera needs https or `localhost`. Dark
  only; controls at least 44 px; inputs 16 px or more. Errors go to the API intake
  (`src/lib/error-intake.ts`, #1703), not a third party.

Tests: `pnpm --filter @barrelsgd/pwa-printix test`. Dev: `pnpm dev:pwa:printix`
(host only). Shared phone-app parts come from `packages/pwa-kit` (read its
`AGENTS.md`).
