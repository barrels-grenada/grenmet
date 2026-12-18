# gaa-admin (`@barrelsgd/web-gaa-admin`) — agent context

Last verified against the code: 2026-12-09.

User-visible name: **GMS Admin** (owner, 16 Dec 2026). The directory, package, host, keys and `gaa-admin` app key keep their names until the single rename PR.

Port **3001** (`docs/ports.md`). The heaviest app in the monorepo: GMS Admin, served by the DigitalOcean stack at `gms.barrels.gd` (staging `gms.staging.barrels.gd`; the Barrels staff console is the separate `apps/web/admin` at `admin.barrels.gd`). Health: `/` redirects to sign-in; `/api/health` answers `{"status":"ok","service":"web-admin"}` (the service name is a leftover from the app's old name) and `/api/ready` checks the imagery and wxproducts reads and FastAPI readiness.

**Design-system role: internal dashboard lane.** Preserve operational density; map TailAdmin aliases back to GMS `--gm-*` tokens (highest migration debt). Charts use `var(--gm-*)` directly. See `docs/design-workflow.md`.

## Key dependencies

| Package                                                       | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@fullcalendar/react` (v7)                                    | Calendar views — v7 consolidated package; plugins via `@fullcalendar/react/{daygrid,timegrid,list,interaction,multimonth}` subpaths + `useCalendarController`. Shared component: `components/calendar/event-calendar.tsx` (used by `/calendar`). Its three data layers are mapped in `components/calendar/calendar-sources.ts` — department events, the duty roster, public holidays — kept pure and React-free so they are unit-testable |
| `recharts` (a dependency of `@barrelsgd/ui`, not of this app) | Charts (bar, area, statistics) — colors via `var(--gm-*)` tokens directly                                                                                                                                                                                                                                                                                                                                                                 |
| `@tanstack/react-form` + Zod standard schemas                 | Forms with Zod validation                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `@tanstack/react-query`                                       | Server state — via `QueryProvider` in `src/providers/`                                                                                                                                                                                                                                                                                                                                                                                    |
| `@tanstack/react-table`                                       | Data tables with `Pagination` component                                                                                                                                                                                                                                                                                                                                                                                                   |
| `react-error-boundary`                                        | Error boundaries around data-heavy sections                                                                                                                                                                                                                                                                                                                                                                                               |
| `sonner`                                                      | Toast notifications: call `toast()` from client code; the one `<Toaster />` is `AppToaster` in the root layout (never mount a second)                                                                                                                                                                                                                                                                                                     |
| `date-fns`                                                    | Date formatting                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `msw`                                                         | API mocking in tests                                                                                                                                                                                                                                                                                                                                                                                                                      |

`src/lib/zod-jitless.ts` (imported first by `instrumentation-client.ts`) stops Zod's eval probe under the CSP (#2163).

## Auth

Uses `@barrelsgd/auth/server` directly; sign-in goes through auth.barrels.gd.

- Session management: `src/lib/server-session.ts`
- Auth helpers: `src/lib/auth.ts`, `src/lib/auth-config.ts`, `src/lib/auth-redirect.ts`
- API proxy: `src/app/api/[...path]/route.ts` + `src/proxy.ts`
  - The proxy (`src/lib/api-proxy-target.ts`) accepts only plain path segments. The one exception is `:` in the baseline policy key segment of `/api/v1/hr/setup/policies/{key}` (keys like `hr:gms:LEAVE`); a colon anywhere else is refused.
  - The proxy forwards only an allow-list of request headers (accept, accept-language, content-type, conditional and range headers, x-request-id) plus the bearer token (`x-barrels-organisation` is forwarded only for `/api/v1/aviationmet/` paths, `ORGANISATION_HEADER_PATHS`; FastAPI re-checks membership on every call); add a header to `FORWARDED_REQUEST_HEADERS` if a module needs one. Writes (not GET, HEAD, OPTIONS) must carry an `Origin` equal to this host (`src/lib/request-guards.ts`), else 403.
- Logout routes: `src/app/auth/logout/route.ts`, `src/app/auth/logout-all/route.ts`
- Auth-related env vars: `AUTH_APP_URL`, `AUTH_API_URL`, `AUTH_API_V1_STR`, `ADMIN_SESSION_COOKIE_NAME`, `GAA_ADMIN_SSO_CLIENT_SECRET`, `NEXT_PUBLIC_API_URL`, `RESEND_API_KEY`. Sign-in is single sign-on through auth.barrels.gd (`/signin` → `/auth/start` → `/auth/callback`, ADR-0017)

## API consumption

Consumes FastAPI endpoints (HR, auth, CAP, wxproducts, wxwatch, stores, transport, janitorial) via `@barrelsgd/api-client`. Initialised in `src/components/providers/ApiProvider.tsx`. Configured via `src/lib/api.ts`.

## Route groups

```text
src/app/
  (admin)/           ← main authenticated layout (AppSidebar + AppHeader)
    page.tsx         ← GMS operations dashboard (live panels in `_components/`)
    quality-metrics/ ← QMS targets vs measured values (`eregister.qms.read`; GET form for the date range)
    quality-limits/  ← automatic value-check limits and flagged values (`eregister.qc_limits.read`; edit form needs `.set` and scripts)
    climate/ hr/ hr-setup/ it-tickets/ resources/ roles/ (notice plus organisation, workflow, permission-set panels; roles and access reviews moved to admin, #2274; nav entry "Organisation settings"; its writes, and the Staff manage dialog, show the step-up prompt `users/use-step-up-retry.tsx` on 403 `step_up_required`, #4203); the prompt's "Use your passkey" runs `app/passkey-step-up-actions.ts` (request cookie, redirect to the auth site) and `components/passkey-step-up-return.tsx` on `(admin)/page.tsx` redeems it and returns to the page, #4185 roster/ salesbus/ users/ wxwatch/ wxproducts/   ← GMS routes
    janitor/         ← janitorial admin portal: overview, areas (+[id], labels), shifts, staff, setup; `?site=GND|CRU`; field work is a separate PWA
    bus/             ← staff-bus admin portal (overview, timetable versions + draft editor, stops map); FastAPI `/api/v1/transport/*`; drivers and staff use separate apps
    (others-pages)/  ← calendar (department calendar: events + roster + holidays), profile
    coming-soon/     ← placeholder page for target-IA nav items with no page yet
  (full-width-pages)/
    (auth)/          ← signin (full-width, no sidebar)
```

The UI font is user-selectable via `@barrelsgd/theme`'s font switcher (registry in
`src/lib/fonts/registry.ts`, `data-font` CSS in `globals.css`); default Inter,
print documents always Noto Sans.

## Consolidated apps

The former `cap`, `hr`, `wxwatch`, `wxproducts`, and `salesbus` apps now live here as
path-prefixed, auth-gated routes under `(admin)/`. All are gated by
`(admin)/layout.tsx` — no per-page auth code.

| Prefix                  | Source app  | Data                                                                                                                                                                                | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ----------------------- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/hr`                   | hr          | FastAPI `/api/v1/hr/*` via `@barrelsgd/api-client`                                                                                                                                  | Editors, submissions tables, approvals inbox, duty roster and HR Setup are all wired. The `/hr` dashboard reads `/api/v1/hr/dashboard` on the server; figures come from the leave ledger, personal requests, published roster and scoped approvals. `*-document.tsx` print components stay pure presentation. Components in `components/hr/`                                                                                                                                                                                                                                                                                                                                                                                            |
| `/cap` (retired, #2277) | cap         | none: the pages are gone                                                                                                                                                            | Warnings are issued only in the CAP desk (`apps/web/cap`, `/desk`, ADR-0054). `src/proxy.ts` answers every `/cap/*` URL with a 307 to `CAP_DESK_URL` (mapping in `lib/cap-desk-paths.ts`, query kept), so old bookmarks work; the portal keeps no CAP nav entries, only links to the desk (status strip, alerts panel, resources, raise-to-warning). What stays: the public active-alert feed on the dashboard (`lib/cap-api.ts`) and the GMS catalogue and `CapMap` that wxproducts and bus use (`db/cap/queries.ts`, `components/cap/`)                                                                                                                                                                                               |
| `/salesbus`             | salesbus    | FastAPI `/api/v1/stores/*` — the Stores module (internal requisition, inventory, deliveries); server reads in `src/db/stores/queries.ts`, mutations in `components/salesbus/api.ts` | `CartProvider` scoped via `(admin)/salesbus/layout.tsx`; keeps own `AppShell`; the phone app is separate (`apps/pwa/salesbus`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `/wxproducts/warnings`  | aviationmet | FastAPI `/api/v1/aviationmet/org/warnings` via hooks, org from `/organisations/mine`                                                                                                | Aerodrome and wind-shear warnings: draft, second-person check, issue, cancel, transmission log. Components in `components/aviationmet/`, rules in `lib/aviationmet/warnings.ts` (mirror the API). Off in production until GMS names a safety approver (entitlement and keys not granted)                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `/wxproducts/taf`       | aviationmet | FastAPI `/api/v1/aviationmet/org/tafs` via hooks, org from `/organisations/mine`                                                                                                    | TAF desk (#4101): draft (structured base and change groups, no free text), second-person check, issue, AMD, CNL. Routine validity (24 h from 00/06/12/18Z, issued about 2 h before) is checked in `lib/aviationmet/taf.ts` and by the API; the next window comes from `/tafs/next-window`. One key per action (`aviationmet.tafs.*`). No IWXXM yet. Reachable only for an organisation with the `aviationmet` entitlement whose members hold the `aviationmet-forecaster` (write, issue, amend, cancel) or `aviationmet-checker` (check) bundle; like the warnings desk it is off in production until GMS names its approvers and those are granted (not verified against production). Components in `components/aviationmet/taf-*.tsx` |
| `/wxwatch`              | wxwatch     | FastAPI `/api/v1/wxwatch/*`                                                                                                                                                         | generated metadata contracts; authenticated image downloads through `/_backend/wxwatch/`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `/wxproducts`           | wxproducts  | FastAPI `/api/v1/wxproducts/*`, separate wxproducts Postgres                                                                                                                        | Kubb-generated contracts; saved-revision PDFs via FastAPI `/products/{id}/revisions/{revision}/pdf`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

- **Notifications + change history (shared across modules):** the header bell (`components/notifications/notification-bell.tsx`, polls unread count every 60s) lives in the shared `AppShell`; inbox at `/notifications`, email opt-outs under Profile → Notifications, organisation settings in HR Setup → Notifications. `components/audit/record-history.tsx` (`RecordHistory` / `RecordHistoryButton`) shows `/api/v1/audit/{entity_type}/{entity_id}`; the API applies record access and masks sensitive values — never re-derive either client-side.
- **wxRegister layout (`/wxproducts/hourly`):** the tables copy the top of the paper register, columns 1 to 65 (`eregister-layout.ts`: names, WMO codes, paper column numbers; Section 0, 1 and 3 as separate tables). Every column has two cells: the upper is a plain reading calculated from the code (`eregister-readings.ts`, display only, no units) or an entry (Gust above Wind Speed, Wet Bulb above Dew Point); the lower is the coded entry. Indicator digits are grey fixed cells in the lower layer; `1Sn`/`2Sn`/`5j1` are separate cells beside their values (`cellValue`/`cellUpdates`). Rules and decoding live in FastAPI (`src/eregister/rules.py`). Paper column 17 (barometer as read / total corrections) is not built.
- **Weather ownership:** authored products and wxproducts migrations belong to FastAPI; do not introduce weather Drizzle writers or migrations.
- **DB conventions:** keep separate domain databases (never merged). FastAPI owns every module's schema and migrations (e.g. `src/wxproducts/alembic.ini`, `src/wxwatch/alembic.ini`). gaa-admin has no ORM and no database access (no Drizzle). Types come from `@barrelsgd/api-client`.
- **Fonts:** `Noto_Sans` is loaded in the root layout to back the `--brand-font-document`
  token (`font-document` Tailwind alias) used by HR print documents. Forecast,
  bulletin and outlook PDFs are rendered by FastAPI; the editor previews them in an iframe.
- **TAF/METAR composer:** Use the wxRegister-style data-entry and review layout; do not add a PDF preview to this working composer.
- **Field widths match data:** size inputs to their data type (numbers/times narrow, selects to their longest option, only prose full width); never stretch every field to the column.
- **NHC and Alerts:** `/wxproducts/nhc` is for NHC product collection and viewing only; keep authoring links/actions out of it. `/wxproducts/alerts` hosts outlook and existing hazard bulletin editors, including reviewed source selection. Old Bulletin/editor routes redirect there.
- **Document desk (shared):** weather products and every HR form (leave, absentee, shift exchange, parking, daily status, timesheet) use `components/document/desk-layout.tsx` (editor | preview | archive) and `components/document/document-preview.tsx` (`DocumentPreview`: explicit Preview button, "Preview out of date" after edits, Expand, Download; no render while typing). HR wires it through `hr/hr-pdf-preview.tsx` (`HrPdfPreview`, `downloadHrPdf`) and `hr/hr-form-desk.tsx` (`HrFormDesk`, whose archive lists the user's signed copies with Expand/Download). In tests, never rely on an implicit preview request; click Preview and register a `preview-pdf` handler. `ProductPdfPreview`/`ForecastPdfFrame` keep their own server-action pipeline.
- **Prefill:** HR forms seed fields from existing endpoints only (`hr/use-editor-prefill.ts`, `hr/prefill-field.tsx`): fixed reference data (name, department) is read-only with a "From your staff profile" hint; user-owned fields stay editable. Values from provisional policy (holidays, carry-over) must say so in the UI. Suggestions from endpoints (`GET /hr/leave/working-days`, `GET /hr/timesheets/prefill`) only fill empty or previously suggested fields and stay editable. The CAP composer seeds sender name, contact and web from CAP settings, never hazard content; forecasts (not bulletins or outlooks) can start from the last published product, and the review step still gates publishing.
- **WMO deliveries (`/wxproducts/hourly/deliveries`, #1311):** daily SYNOP delivery figures for 78958 from `GET /eregister/wmo-deliveries` (session cookie, `lib/wxproducts/wmo-deliveries.ts`; any 403 throws the generic "cannot view" message, like the imported read); the link on the register page shows only with an `eregister.observe`, `.qc` or `.send` key. A "Sending off" column shows hours left unsent while the sending switch was off (#4288). The sending on/off card (`eregister-sending-switch.tsx`, key `eregister.stations.sending`, confirm dialog) sits on the register page.
- **Data export (#2906):** `components/wxproducts/data-export.tsx` (`DataExport`, on `/wxproducts` and `/wxproducts/hourly`) downloads CSV/JSON from `/api/v1/wxproducts/export` and `/api/v1/eregister/export` through the same-origin proxy; hidden without `wxproducts.products.export` / `eregister.observations.export` (the API still enforces); helpers in `lib/wxproducts/data-export.ts`.
- **Staff documentation (`/docs`, #2908):** the GAA/GMS hurricane plan and portal guides are MDX in `src/content/docs/`, compiled at build time by `content-collections.ts` (`@content-collections/*`, `mdx-annotations`, `remark-gfm`; generated `.content-collections/` is gitignored, `pnpm test` and `type-check` build it first). Routes: `(admin)/docs/[[...slug]]`, gated by `(admin)/layout.tsx`; helpers in `src/lib/docs/pages.ts` (internal content links move under `/docs`); components in `src/components/docs/`. Owner: GAA/GMS. `content-collections.ts` also writes one plain ES module per page to `.content-collections/docs-modules/` (static imports, no `new Function` or eval, so it runs on a Worker; a test checks this). The `apps/web/docs` copy is removed and `apps/web/docs/public/_redirects` forwards the old paths here. Every new portal docs page needs a matching redirect line there (`apps/web/docs/scripts/redirects.test.mjs` enforces it).
- **Product parity:** a wxproducts improvement to forecasts also applies to bulletins (and the outlook) unless the user excludes them; they share `ProductDesk`.

## Testing

This app has a focused test suite; other apps and shared packages have their own suites. Run from the app directory or via turbo filter.

```bash
# From repo root
turbo run test --filter=@barrelsgd/web-gaa-admin

# Unit tests only (from apps/web/gaa-admin)
pnpm vitest run
pnpm vitest run src/path/to/test.test.ts   # single file

# Coverage
pnpm test:coverage

# Logic-only (fast) or component tests
pnpm --filter @barrelsgd/web-gaa-admin exec vitest run --project node
pnpm --filter @barrelsgd/web-gaa-admin exec vitest run --project dom
```

Two Vitest projects: `node` runs `.test.ts`, `dom` runs `.test.tsx` (jsdom). A DOM-dependent `.test.ts` must be added to the `dom` include list and excluded from `node`. Setup: `src/test/setup.ts`; `@testing-library/react`; `msw` (`msw/node` `setupServer`) for API mocking. Async Server Component pages are tested by rendering `await Page()` with the server-only query module mocked (pattern: `src/app/(admin)/janitor/page.test.tsx`). Don't call `mockReset()` in `beforeEach` on those mocks: under Vitest 5 it makes a caught rejection surface as a test failure. Set each test's implementation instead. Playwright smoke tests live in `e2e/` (`auth-redirect.spec.ts`), and the signed-in journeys (eRegister to WIS2, `eregister-wis2.signed-in.spec.ts`; `--project=signed-in`; `docs/web/development.md`, Browser journeys); run them from the repo root with `pnpm e2e` while the dev server is up (it skips with a message when it is not). See `docs/web/testing.md`.

## Important conventions

- **No direct `process.env`** — use `src/env.ts` (typed via `@t3-oss/env-nextjs`)
- **`@barrelsgd/ui` for primitives** — import per-file as `@barrelsgd/ui/components/ui/<name>`; there is no app-local `src/components/ui/`
- **React Query for client-side server state** — initialised in `QueryProvider`, not for data that can be Server Component fetches
- **`src/lib/query-client.ts`** — shared query client config; do not create new instances
- **Type-check mirrors CI on purpose** — `type-check` deletes the gitignored,
  generated `next-env.d.ts` before `tsc` so local runs match CI's fresh checkout
  (CI does not `next build` first). Ambient decls tsc needs must be **committed**
  (e.g. `src/types/next-image.d.ts` for `*.png`), never relied on from `next-env.d.ts`.
  `next dev`/`next build` regenerates `next-env.d.ts` afterward.

## Cloudflare Workers (ADR-0073, #2653)

Additive and off: `wrangler.jsonc`, `open-next.config.ts` and `scripts/build-for-workers.mjs` build a Worker (`pnpm run build:cf`, `preview:cf`); `.github/workflows/deploy-gaa-admin-workers.yml` deploys the Worker (staging on the `staging` branch, production on a `v*` release) and Docker stays the live service. Runbook: `docs/operations/gaa-admin-on-workers.md`. Detect Workers with `isCloudflareWorker()` (`src/lib/runtime.ts`; true on workerd's user agent or `BARRELS_RUNTIME=workers`); server code must not use Node APIs workerd lacks. Baseline security headers come from `next.config.ts` and `public/_headers` (a test keeps them equal).

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
