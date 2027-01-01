# Web App Development

**Status:** Active reference  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-27

For infrastructure commands (Postgres, FastAPI, Docker): see the
[root README](../../README.md). This document covers the web apps only.

## Prerequisites

- Node.js 24+ (`engines` in `package.json`), pnpm 12.18.0 (`packageManager`)
- Docker on the **host** for `pnpm start` (Postgres, Redis, FastAPI, worker)
- A local env file in each app you run, copied from the app's
  `.env.local.example`. Agents must never write env files.

Run `pnpm start` and `pnpm dev:web:*` on the host, not in the devcontainer.

## Shared task cache

Turborepo results (type-check, lint, tests, builds) are shared between CI and local
runs through a signed remote cache on Cloudflare R2 (ADR-0053; setup and tokens:
[turbo remote cache](../operations/turbo-remote-cache.md)). CI writes it on trusted
branches only; pull requests read it. A check that already passed on `dev` is replayed
locally instead of rerun. To use it on a machine, once, export in your shell profile:

1. `TURBO_API=<the Worker URL>` and `TURBO_TEAM=<the team name>` (the values of the
   repository variables of the same names). No `turbo login` or `turbo link`.
2. `TURBO_TOKEN=$(cat ~/.config/grenmet/turbo-read-token)`: the **read** token from a
   private file outside the repository. It cannot write.
3. `TURBO_REMOTE_CACHE_SIGNATURE_KEY="$(cat ~/.config/grenmet/turbo-signature-key)"`.
   Without the key, runs still work; they just cannot trust remote results.
4. `TURBO_CACHE=local:rw,remote:r`. Only CI publishes to the remote cache, so a result
   from unreviewed local code is never replayed in CI.

The token and key are the owner's; never commit them or put them in an env file.

## Apps at a glance

| App | Command | Port | Needs FastAPI? | Notes |
| --- | --- | --- | --- | --- |
| auth | `pnpm dev:web:auth` | 3000 | Yes (`AUTH_API_URL`) | Shared sign-in; renders emails for FastAPI; Playwright e2e |
| gaa-admin | `pnpm dev:web:gaa-admin` | 3001 | Yes | Staff portal: CAP desk, HR, roster, WxWatch, WxProducts, Salesbus (Stores), Janitorial, Bus |
| docs | `pnpm dev:web:docs` | 3002 | No (static export, sign-in removed 30 Nov 2026; `pnpm build` then `pnpm start` serves `out/`) | MDX via content-collections |
| gms | `pnpm dev:web:gms` | 3003 | Yes (CAP, wxproducts, CMS feeds) | Public weather site |
| signal | `pnpm dev:web:signal` | 3004 | No | Static MDX |
| mbia | `pnpm dev:web:mbia` | 3005 | No | Airport public site |
| cms | `pnpm dev:web:cms` | 3006 | Yes (identity) | Payload; run `pnpm cms:setup-db` first (see its README) |
| elections | `pnpm dev:web:elections` | 3007 | No | Static export; checked data files |
| events | `pnpm dev:web:events` | 3009 | Yes | Listings, community, organiser console and ticketing on FastAPI |
| cap | `pnpm dev:web:cap` | 3010 | Yes | Public CAP alert hub and the warning desk; Playwright e2e |
| admin | `pnpm dev:web:admin` | 3012 | Yes | Barrels staff and superuser console |
| gmsdash | `pnpm dev:web:gmsdash` | 3013 | Yes | GMS Pro (point meteograms) |
| babydoll | `pnpm dev:web:babydoll` | 3014 | No | Static client site |
| bookings | `pnpm dev:web:bookings` | 3015 | Yes | Public booking pages and the `/studio` staff area; Playwright e2e |
| hr | `pnpm -C apps/web/hr dev` (no root script) | 3016 | Yes | Deployed on Cloudflare Workers, no public address yet |
| account | `pnpm dev:web:account` | 3018 | Yes (every page) | Profile and profile photo (ADR-0057) |
| commit | `pnpm dev:web:commit` | 3019 | No | Static engineering blog |
| ops | `pnpm --filter @barrelsgd/web-ops dev` (no root script) | 3044 | Yes | Operations Center; deployed on Cloudflare Workers, no public address yet |
| games | `pnpm --filter @barrelsgd/web-games dev` (no root script) | 3045 | No | Static export; Barrels Bingo |
| learn | `pnpm --filter @barrelsgd/web-learn dev` (no root script) | 3046 | No | Static export; free short courses |
| gaa | `pnpm dev:web:gaa` | 3060 | No | Static GAA corporate site |

The phone apps in `apps/pwa` (printix, shopkeeper, salesbus, janitor) and the static
`apps/web/barrels` homepage have their own commands; see each folder's `AGENTS.md`.

Each app's rules are in `apps/web/<app>/AGENTS.md`. Port policy is in
[`docs/ports.md`](../ports.md).

## Environment variables

Copy `apps/web/<app>/.env.local.example` to the app's local env file. Read
variables only through the app's typed `src/env.ts`. The full reference is
[`docs/env.md`](../env.md). Never commit local env files.

## Conventions that apply to every app

- **Server Components by default.** Fetch server-side with the generated
  `@barrelsgd/api-client` functions and a request-scoped client (pattern:
  `apps/web/gaa-admin/src/components/hr/dashboard/load-dashboard.ts`). Use
  `"use client"` only for interaction or browser APIs.
- **Generated contracts only.** Never hand-write a FastAPI response type; use
  the generated types, fetch clients, hooks, and Zod schemas.
- **UI and styling:** primitives from `@barrelsgd/ui/components/ui/<name>`,
  `--gm-*` tokens and semantic classes only (see `docs/design-system.md`).
- **Lint and format:** Biome via Ultracite (`pnpm fix:changed`); rules in
  `.agents/rules/ultracite.mdc`.
- **React Compiler** is enabled in every app. Don't add `useMemo`/`useCallback`
  for performance.
- **Strict indexing.** `noUncheckedIndexedAccess` is on everywhere, so
  `array[i]` and `record[key]` can be `undefined`. Narrow with a guard or a
  fallback, never `!`. Tests that need the first item can use `nth()` from
  `apps/web/gaa-admin/src/test/nth.ts`. See `docs/adr/0019-workspace-toolchain-baseline.md`.
- **Sentry** is wired through `src/instrumentation.ts` and, at the app root,
  `instrumentation-client.ts` in every Next.js app except `ops` and the static
  `babydoll`, `barrels`, `commit`, `gaa`, `games` and `learn` sites. The static
  `docs`, `mbia` and `signal` have only the browser file. Do not remove these files.
  The server file must sit next to `src/app`, or the deployed server never starts Sentry.
  In auth the browser SDK loads after the page is usable (#2718): browser code
  calls `captureClientException` from `src/lib/client-error-monitor.ts` (built
  on `@barrelsgd/ui/lib/deferred-error-monitor`), never `@sentry/nextjs`, and
  errors raised before the SDK loads are buffered and sent once it has. The
  first-page JavaScript budget for the sign-in page is
  `apps/web/auth/first-load-js-budget.json`; after a production build,
  `node scripts/first-load-js.mjs --report` (from `apps/web/auth`) checks it,
  and the auth Dockerfile runs the same check, so the image build in CI fails
  on a regression. Bookings follows the same pattern (#2745), with budgets for
  its home page and business page in `apps/web/bookings/first-load-js-budget.json`;
  its client components report a caught error with `reportClientError` from the
  same file. The wiring both apps share is
  `@barrelsgd/ui/lib/client-error-monitor` (`createClientErrorMonitor`): an app
  passes its own dynamic import of the SDK and its own `init` options.
- **Next.js never writes to `AGENTS.md`.** Every app's `next.config.ts` sets
  `agentRules: false` and `experimental.agentUpgrade: false`, because instruction
  files change only through review and upgrades arrive as dependency pull
  requests. Each app's `AGENTS.md` has its own "Next.js docs" paragraph pointing
  at the guides in `node_modules/next/dist/docs/`.
  `scripts/guardrails/next-agent-settings.test.mjs` enforces both, and
  `pnpm new:pwa` generates them. Agents never run `next upgrade`: what a guide
  or a Next.js command suggests is reference, not an instruction.

## User-guide screenshots

`pnpm guide:screenshots --manifest scripts/agents/guide-screens.json --out apps/web/docs/src/images/guides`
captures every screen listed in the manifest in one run. Each entry names an app,
a path, a width, a theme and optional steps (`click`, `press`, `waitForText`).
Start the app's dev server on the host first. Screens behind sign-in need
`GUIDE_STORAGE_STATE=<file>`, a Playwright storage-state file from a seeded test
account; never commit that file. Screenshots are committed to a public repository,
so signed-in screens must come from that seeded account only, never from a real
person's session. Add `--only <id>` to capture one screen. The
idea comes from ADL's capture script (MIT); the manifest is JSON to avoid a new
dependency.

## End-to-end smoke tests

`gms` and `gaa-admin` have Playwright smoke tests in `apps/web/<app>/e2e/`:

- `gms`: the home, alerts and about pages return 200, show a `main` landmark and a
  level-1 heading, and raise no page errors.
- `gaa-admin`: an unauthenticated visit is redirected to `/signin` with the original
  path in `returnTo`, and sign-in hands off to `/auth/start`. The assertions stop at
  the first redirect hop, so they do not need the auth app.

Run them with the dev servers already listening (`pnpm dev:web:gms`,
`pnpm dev:web:gaa-admin`, on the host) and the API from `pnpm start`:

```bash
pnpm e2e              # each app whose server is up; the others are skipped with a message
pnpm e2e --require    # fail instead of skipping when a server is down
```

`pnpm verify:changed` runs `pnpm e2e` for changes under those two apps and prints a
clear SKIP when no server is up. Frontend tasks must run it when the servers are
available, and say in the run record when they were not. The first request to a cold
Next dev server compiles the page and can take about a minute, which the 120 s test
timeout allows for.

Playwright needs the browser build that matches its version. If a run says the
browser is missing, run `pnpm exec playwright install chromium` once from an app
directory; it downloads into `~/.cache/ms-playwright`, outside the repository. The `auth`, `cap` and
`bookings` suites are not part of `pnpm e2e`; they run in the browser journeys
below.

## Browser journeys (CI)

The `Browser journeys` workflow (`.github/workflows/e2e.yml`) runs on every pull
request into `dev`, where it runs only the `@smoke` journeys. Every journey it has
a step for runs when started by hand. `.github/workflows/nightly-journeys.yml`
also starts that on `dev` each night, once the file is on `main`, and opens an
issue if it does not pass. Neither runs the `tests/journeys` sets `admin`, `bus`,
`gmsdash`, `janitor-day`, `ops` or `phone-back`. It starts the API from source against a Postgres service and
a local Redis, runs the migrations and seeds, builds six apps once (the account app runs beside auth for the two-step journey), serves each
in production mode (`next start`) and runs its Playwright suite:

| App | Spec | What it proves |
| --- | --- | --- |
| auth | `e2e/error-monitoring.spec.ts` | Error monitoring loads after the page is usable, as for bookings. |
| auth | `e2e/sign-in.spec.ts` | The emailed code is offered first; the seeded first superuser signs in with a password and sees their profile; a wrong password is refused; `returnTo` is followed. |
| auth | `e2e/mail-catcher.spec.ts` | A sign-in code requested through the page arrives at the mail catcher (#3066). |
| auth | `e2e/sign-up-two-step.spec.ts` | A new person signs up with the emailed code, turns on two-step verification in the account app (real authenticator code from the kit), then signs in with an emailed code and an authenticator code. Not `@smoke`: the 60-second emailed-code cooldown makes it about 90 seconds (#3068). |
| bookings | `e2e/booking.spec.ts` | A guest opens the seeded Babydoll page, picks a service and the first open time, enters details, requests the booking, and the manage link shows it. |
| bookings | `e2e/book-manage-cancel.spec.ts` | A guest books on a phone (three steps) and on a laptop (one page), opens the manage link and cancels. |
| bookings | `e2e/accessibility.spec.ts`, `e2e/phone-a11y.spec.ts` | The storefront and manage page at 375 px: no sideways scroll, 44 px controls, no axe violations, focus moves with each step. |
| bookings | `e2e/error-monitoring.spec.ts`, `e2e/service-choice.ts` | Error monitoring loads after the page is interactive; `service-choice.ts` and `phone-checks.ts` are shared helpers, not specs. |
| salesbus | `apps/pwa/salesbus/e2e/driver-day.spec.ts` | Written but not run by any workflow yet (ADR-0081, step 5). |
| events scanner | `apps/pwa/printix/e2e/scan-twice.spec.ts` | Built with the API address and served by `vite preview` on :3064 (the API allows that origin through `BACKEND_CORS_ORIGINS`). Pairs with the seeded gate (`src/ticketing/e2e_seed.py`), types the printed number of the seeded ticket: admitted, then refused as already admitted. No camera. Run: `pnpm --filter @barrelsgd/pwa-printix run test:e2e`. |
| cap | `e2e/desk-cache.spec.ts` | Desk and sign-in responses are never cached; the desk proxy refuses what is outside its allow-list. |
| gaa-admin | `e2e/auth-redirect.spec.ts` | A signed-out visit goes to sign-in and keeps its path. |
| gaa-admin | `e2e/eregister-wis2.signed-in.spec.ts` | An observer keys and approves a SYNOP in the eRegister; the file that reaches the stand-in wis2box drop has the dataset topic, station 78958, the observation hour and the keyed values; the register's send is `sent`. |
| gaa-admin | `e2e/eregister-shared-computer.signed-in.spec.ts` | `@smoke`. Two people on one computer, sending off: the page an observer left open saves nothing while the next person is signed in and says who that is; the next person gets an empty form and saves under their own name; back again, the observer is asked before the hour of the other is replaced. The session cookie is exchanged, the sign-in page is not walked. |
| gaa-admin | `e2e/eregister-phone.signed-in.spec.ts` | `@smoke`. An observer keys, saves and approves an hour by touch on a screen of 375 by 667, sending off: each box takes its own value, the page never scrolls sideways, and the register holds what was keyed. An emulated phone in Chromium, not a real one. |
| gaa-admin | `e2e/eregister-old-hours.signed-in.spec.ts` | An observer uploads a sheet of old hours and types one; a second person approves both. They become archive records without a send, and no waiting hour is in the register. |
| cap | `e2e/desk-a11y.spec.ts` | `@smoke`. Checks 12 signed-in desk pages for serious or critical axe violations (WCAG 2.1 A/AA) on pull requests that affect CAP (#3190, #4750). The read-only checks sign in once per worker. |
| cap | `e2e/cap-forecaster-cycle.signed-in.spec.ts` | `@smoke`. A forecaster who is not a superuser and holds only `cap-author`, `cap-approver` and `cap-publisher` (seeded by `scripts/seed_e2e_cap.py`) drafts, requests review, approves, publishes and cancels an Exercise warning on the desk (#4566). The superuser journey (`cap-publish`) cannot catch a missing role key. Local privileged two-step checks are off, so staging covers that. |
| gaa-admin | `e2e/a11y.signed-in.spec.ts` | The same axe check on signed-in GMS portal pages (dashboard, users, roles, weather products, quality limits, HR) in light and dark (#3190). Shared helper: `tests/kit/axe.ts`. |
| gaa-admin | `e2e/page-walk.signed-in.spec.ts` | `@smoke`. Opens every signed-in staff page with a fixed address and fails on an uncaught page error, a file that does not arrive or that the content security policy refuses, and the portal's own failure screens. A new page must be added to its list: a test compares the list with the page files. |
| gaa-admin | `e2e/offline-press.signed-in.spec.ts` | A clock-in pressed without signal says at once that it was not sent, keeps the code, and is not sent when the network returns; a new press is. |
| gms | `e2e/smoke.spec.ts` | The public pages render; missing pages answer 404 from the server. |

Not covered: a booking that takes a deposit. The emailed booking code exists only
when a deposit is due, and a deposit needs the payments entitlement and Stripe, so
that path (code, checkout, payment) has no browser test. The seeded Babydoll
services take no deposit. Turnstile is off (no site key).

The seed is the repository's own: the API prestart script (first superuser
`admin@example.com`, placeholder password `changethis`) and
`python -m src.bookings.seed`. Reports and traces of a failed run are kept as the
`browser-journeys-report` artifact for seven days. The check is not required.

**Mail catcher (#3066).** The job also runs Mailpit (the image pinned in
`infra/docker/docker-compose.yml`, from the GHCR mirror, SMTP on 1025, API and web page on
8025) as a service container. `scripts/verification/e2e-api.sh` points the API's SMTP
fallback at it (`SMTP_HOST=127.0.0.1`, `SMTP_PORT=1025`, no TLS), refuses any other SMTP
host, unsets `RESEND_API_KEY` for the API and refuses to start when `apps/api/fastapi/.env.local` sets it (an empty value there is ignored, so a real key would win over SMTP), so every email the journeys cause lands in
the catcher and none leaves the runner. Staging and production compose files have no
catcher. Locally: `docker compose -f infra/docker/docker-compose.yml --profile tools up -d mailcatcher`
(ports 1025 and 1080 there; set `MAILPIT_URL=http://127.0.0.1:1080` for the kit, or run
`docker run -p 1025:1025 -p 8025:8025 axllent/mailpit` for the defaults).
`e2e-api.sh serve` also starts the API's worker (`E2E_WORKER=0` leaves it out): booking emails go
through the outbox, which only the worker drains (every 30 seconds), so a journey that reads one
from the catcher waits up to that long (`apps/web/bookings/e2e/booking-confirmation-email.spec.ts`).

To run one journey locally, give the API its own database so the seed does not
touch the one you develop against, then let Playwright start the app:

```bash
# once: create an empty database named grenmet_e2e on your local Postgres
export POSTGRES_PORT=5433 POSTGRES_DB=grenmet_e2e   # where that database is
scripts/verification/e2e-api.sh prepare             # migrate and seed
scripts/verification/e2e-api.sh serve               # API on :8000, leave running

# in another terminal
pnpm --filter @barrelsgd/web-bookings run test:e2e  # starts `pnpm dev` itself
```

The HR request journey (`apps/web/gaa-admin/e2e/hr-request.signed-in.spec.ts`)
runs in the gaa-admin suite, because the leave form and approvals inbox are
gaa-admin screens. `prepare` seeds its two accounts (`scripts/seed_e2e_hr.py`); the
suite's setup project signs them in through the API. It needs a placeholder
`RESEND_API_KEY` for the app's env module, as CI sets.

The eRegister journey needs two more things from the stack, both set up by
`e2e-api.sh` itself: the separate register database (`barrels_e2e_eregister` on the same
local server, created and migrated by `prepare`) and `WIS2BOX_INCOMING_DIR`, a
drop directory that stands in for wis2box. There is no broker in the stack, and its
worker leaves out the WIS2 transfer job (`apps/api/fastapi/scripts/e2e_worker.py`), so
the journey runs that transfer once itself (`e2e-api.sh drain-wis2`,
`apps/api/fastapi/scripts/e2e_wis2.py`) and reads the file from the drop; nothing
is published to a real wis2box or MQTT broker. `reset-wis2` empties the register
and the send log so a retry starts clean. These commands refuse any database that
is not the journeys' own: the application database must be named `grenmet_e2e`
(`app` only in CI), never the `app` and `eregister` that `pnpm start` creates, and
the drop must be a real directory you own. Export the same `POSTGRES_*` values in
the terminal that runs Playwright as in the one that runs the API. Run it with `--project=signed-in`, and
set `E2E_API_URL` (and `AUTH_API_URL`) when the API is not on :8000.

The gaa-admin CAP publish journey is retired with the portal's `/cap` pages
(#2277). The CAP desk journeys are in `apps/web/cap/e2e/`. `prepare` still seeds
the `cap` approval policy (`scripts/seed_e2e_cap.py`) for them.

The passkey journey (`apps/web/auth/e2e/passkey.spec.ts`) uses Chromium's virtual
authenticator (`tests/kit/virtual-authenticator.ts`), so it needs no real device and
runs in the `chromium` project. `prepare` seeds the `passkeys` and `passkeys-pilot`
flags, on for the `local` environment only (`scripts/seed_e2e_passkeys.py`); the API
caches flags for 30 seconds, so seed before `serve`.

`E2E_WEB_SERVER=start` makes Playwright serve the production build instead, as CI
does; run `pnpm exec turbo run build --filter=@barrelsgd/web-bookings` first. On a
machine with little memory, build and run one app at a time.

### The shared Playwright kit

`tests/kit` (no package of its own; apps import it by relative path, as
`tests/staging` does) is how every journey signs in, gets data and reads
authenticator codes (the end-to-end testing strategy (#1259)). Its pieces:

- **API sign-in, once.** A `setup` Playwright project calls `defineSignInSetup`
  (see `apps/web/auth/e2e/auth.setup.ts`): it signs in through
  `POST /auth/sessions` and saves the session cookie as storage state in
  `playwright/.auth/` (gitignored). A project that needs a session lists
  `dependencies: ["setup"]` and its specs import `test` from the kit, which opens
  the page already signed in. No journey signs in through the page except the
  dedicated sign-in and two-step specs. The API takes ten sign-ins a minute from
  one address and CI runs the suites one after another, so a sign-in that gets
  429 waits for the next minute (`wait-out-limit.ts`); do not raise the limit.
- **One account per worker.** `accountPool(env)` reads `E2E_ACCOUNTS` (a JSON array
  of `{ email, password, totpSecret? }`), else the `STAGING_E2E_*` variables, else
  the seeded first superuser (only while `E2E_API_URL` is loopback; otherwise it throws). Worker `parallelIndex` gets entry `parallelIndex`; a
  config sets `workers: accountPool(process.env).length`, and a worker without an
  account fails with a clear message instead of sharing one.
- **Authenticator codes.** `claimTotp` (moved from `tests/staging/staging.ts`)
  claims a 30-second step with a lock file, so no code is presented twice across
  workers. `two-step.spec.ts` is the one real two-step sign-in; it skips until an
  account in the pool has a `totpSecret`.
- **Unique data.** The `data` fixture (`createDataFactory`) makes names, emails and
  slugs that carry a run id, so reruns never collide.
- **Passkeys.** `addVirtualAuthenticator` stands in for Face ID. It answers every
  request at once, also the autofill offer a sign-in page makes as it loads: call
  `answers(false)` first to test the passkey button on its own.

The kit's pure helpers are unit-tested by `scripts/guardrails/e2e-kit.test.mjs`
(`pnpm test:guardrails`). - **Emailed codes.** The `mailbox` fixture (`createMailbox`) reads the mail catcher's
  HTTP API (`MAILPIT_URL`, default `http://127.0.0.1:8025`): `waitForCode({ to })`
  waits for a message to that address and returns its 6-digit code (subject first,
  then body). Use a `data.email()` address and pass `since` when an address gets a
  second code. It refuses a non-local address: staging and production send through
  Resend and have no catcher.

## Pinned lint and client-generator versions

The versions live in the `catalog:` block of `pnpm-workspace.yaml`; read them there
rather than from this page. At the time of writing:

| Tool | Catalog entry | Why it is pinned this way |
| --- | --- | --- |
| Biome | `"@biomejs/biome": "2.6.10"` | Exact; a new release can add or change rules. |
| Ultracite | `ultracite: "8.2.1"` | Exact. `biome.jsonc` extends `ultracite/biome/core`, `/react` and `/next`, so a new Ultracite version changes the rule set. Ultracite 8.1 needs Biome 2.6.2 or newer. |
| Kubb (API client generator) | `kubb`, `@kubb/adapter-oas` and `@kubb/parser-ts` at 5.41.5; `@kubb/plugin-fetch` 6.8.4, `@kubb/plugin-react-query` 5.14.12, `@kubb/plugin-ts` 6.0.14, `@kubb/plugin-zod` 5.14.2 | Exact, so `packages/api-client/src/gen/` only changes when a version is bumped on purpose. The plugins version independently of Kubb core, so each keeps its own number. |

Biome must stay at 2.6 or newer: `biome.jsonc` has a top-level `yaml` key (YAML
formatting is switched off), which older Biome versions reject.

To upgrade Biome or Ultracite:

1. Change the catalog entry (catalog mode is strict, so no version goes in a package's
   own `package.json`) and run `pnpm install`. If the new version is younger than the
   release-age policy, `minimumReleaseAgeExclude` in `pnpm-workspace.yaml` needs an
   entry for that exact version.
2. Run `pnpm exec ultracite fix` and read the diff. Apply only the safe fixes it
   makes; turn a new rule off in `biome.jsonc` (with a note) only when it needs a
   per-site judgement that does not belong in the upgrade commit.
3. Run `pnpm check:ci` and `pnpm type-check`.
4. Commit the lockfile, the catalog change and the fixes together, as `chore(lint): ...`.

To upgrade Kubb or one of its plugins:

1. Change the catalog entries together in `pnpm-workspace.yaml` and run `pnpm install`.
2. Run `pnpm generate:api-client`, then `pnpm check:drift`. A pure pin with no
   output change should leave `packages/api-client/src/gen/` unchanged; if the output
   does change, review the diff as a contract change (`pnpm check:api-breaking`).
3. Never hand-edit `packages/api-client/src/gen/`.

`@barrelsgd/api-client` is the one workspace package that apps import as built files (`dist/`). Its `prepare` script runs `tsc` during `pnpm install` when the package's `tsconfig.json` is present, so a fresh worktree has `dist/` with no extra step (#2070). The web Dockerfiles install before copying the client's sources, so there the step skips itself and the image's own build step compiles it. After changing the client or regenerating it, `pnpm turbo run build --filter=@barrelsgd/api-client` rebuilds it.

## Special app notes

- **docs**: content in `src/content/` via `@content-collections/next`; MDX
  plugins (`mdx-annotations`) run in a separate Node.js process.
- **gaa-admin**: five formerly separate apps folded in 2026-06. Run the
  `gaa-admin-change` skill before editing. FastAPI owns every module's database,
  Alembic history, and catalogue seeding; run `pnpm start` before first use.
- **cms**: identity comes from FastAPI; access rules use FastAPI permission keys.

End-to-end feature recipe:
[`docs/playbooks/full-stack-feature.md`](../playbooks/full-stack-feature.md).
