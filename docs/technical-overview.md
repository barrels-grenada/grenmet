# Technical Overview

**Status:** Active reference  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-11

This document explains how the Barrels Grenada codebase fits together: the
relationships among applications, shared packages, authentication, and data.
The repository hosts Barrels products and client delivery. GAA is the client
organisation and GMS is its meteorological department; neither is a Barrels
product. Barrels Grenada owns the software and licenses it to GAA; GAA owns its
data and client documents (see the [IP boundary](./strategy/barrels-ip-boundary.md)).

For ownership and planning, see the [Portfolio Planning System](./portfolio/).
For GMS service design, see [GMS Digital Service Architecture](./architecture.md).
For commands and setup, see the [root README](../README.md).

## Monorepo structure

Most web apps use Next.js 16 and React 19; the phone apps in `apps/pwa` are static builds on `@barrelsgd/pwa-kit`. Operational business logic lives in
one Python 3.14 FastAPI application, organised into domain modules: a modular
monolith. Web apps consume API contracts rather than accessing operational
databases themselves.

```mermaid
flowchart LR
    Web[Next.js web apps] --> Client[Generated TypeScript API client]
    Client --> API[FastAPI domain modules]
    API --> DB[(PostgreSQL databases)]
    API --> Jobs[Durable job state]
    Jobs --> Worker[ARQ worker with Redis]
    Worker --> Delivery[Notifications and publishing]
```

This is the operational request path. Public content sites also render local
MDX or checked data files. Payload CMS is the deliberate TypeScript-backend
exception: it owns editorial content and its own PostgreSQL database. The
Barrels company homepage is plain HTML/CSS.

**JavaScript workspace:** pnpm manages apps and shared packages; Turborepo
orders and caches package tasks such as `pnpm build` and `pnpm type-check`.
Shared dependency versions live in `pnpm-workspace.yaml` under `catalog:`;
consumers reference them with values such as `"react": "catalog:"`.

**Python workspace:** uv manages FastAPI, collectors, and research tools through
the root `pyproject.toml` and `uv.lock`. Select a member with
`uv run --frozen --package <name> ...`. Python tasks are not pnpm workspace packages.

See [Workspace Layout](../README.md#workspace-layout) for directories and
[Development](./web/development.md) for the web workflow.

## The web apps at a glance

Ports below follow the canonical [port map](./ports.md). Package names for
Next.js apps follow `@barrelsgd/web-<app>`.

| App | Port | Audience and purpose | Current data and authentication |
| --- | --- | --- | --- |
| `auth` | 3000 | Shared staff sign-in and account interface | FastAPI identity and browser sessions |
| `gaa-admin` | 3001 | GMS Admin, piloted in GMS | Sign-in through the auth.barrels.gd handoff (ADR-0017); FastAPI contracts for operational modules, including Salesbus (the Stores module, `/api/v1/stores/*`) |
| `docs` | 3002 | Public Barrels documentation (GMS documents are in `gaa-admin` at `/docs`, behind sign-in) | Local MDX; public pages; `public/_redirects` forwards old GMS paths |
| `gms` | 3003 | Public GMS weather service | Public FastAPI weather products and CMS content |
| `signal` | 3004 | Barrels news and entertainment | Local editorial MDX; public reader |
| `mbia` | 3005 | Public airport information | Local content; public pages |
| `cms` | 3006 | GMS editorial content management | Payload CMS, dedicated database, shared FastAPI identity |
| `elections` | 3007 | Barrels election coverage and civic education | Checked source data, derived records, and local editorial content; public pages |
| `events` | 3009 | Barrels event discovery, community, and organiser console | FastAPI listings/community and sign-in through auth.barrels.gd (app-scoped session); ticketing, door admission, outlet cash, settlement and paid tiers (Stripe test mode) on FastAPI |
| `cap` | 3010 | GMS-branded public CAP alert hub | Public FastAPI CAP feeds and alerts |
| `admin` | 3012 | Barrels control plane for superusers | FastAPI platform APIs; staff sign-in through the auth.barrels.gd handoff |
| `gmsdash` | 3013 | GMS Pro: raw-model point meteograms for entitled organisations | FastAPI models-guidance API; app-scoped sign-in through the auth.barrels.gd handoff |
| `babydoll` | 3014 | Babydoll Beauty Bar client website (static, Cloudflare Pages, since 13 Nov 2026) | Local content; no API calls. Book buttons open `bookings.barrels.gd/babydoll-beauty-bar` |
| `bookings` | 3015 | Barrels Bookings on `bookings.barrels.gd`: public booking pages and the `/studio` staff area | Bookings API (public and org routes); app-scoped Barrels sign-in (registered in `src/auth/apps.py`) |
| `hr` | 3016 | Barrels HR, a multi-organisation app with the organisation in the path (deployed on Cloudflare Workers, no public address yet) | App-scoped sign-in through the auth.barrels.gd handoff; HR screens still live in `gaa-admin` |
| `account` | 3018 | Barrels account: a person's name, email and profile photo (ADR-0057) | Profile photo API through the same-origin proxy; app-scoped Barrels sign-in |
| `commit` | 3019 | Commit, the Barrels engineering blog: release notes every release, a post every week (Cloudflare Pages, static export) | Local MDX content; no API calls |
| `ops` | 3044 | Operations Center: the operations picture, ops log and incidents of one organisation (deployed on Cloudflare Workers, no public address yet) | FastAPI `opspicture`, `opslog` and `incidents` APIs; staff-scope sign-in through the auth.barrels.gd handoff |
| `gaa` | 3060 | GAA corporate website: the Authority, its airports and projects; careers, news and tenders behind settings (static, Cloudflare Pages; not deployed) | Local content; no API calls |
| `games` | 3045 | Barrels Games: small browser games, Barrels Bingo first (static, Cloudflare Pages) | Local content; no API calls |
| `learn` | 3046 | Barrels Learn: free short courses in maths, social studies, information technology and Grenadian Creole (static, Cloudflare Pages) | Local content; no API calls |
| `barrels` | — | Barrels Grenada company homepage | Static HTML/CSS; separate build, no Next.js dev port |

The phone apps in `apps/pwa` (Scanner 3064, Shop Keeper 3043, Salesbus 3030, Janitor 3061) are static, browser-only builds on Cloudflare Pages; [ports.md](./ports.md) has their hosts and status.

### Consolidated staff portal

The HR, WxWatch, WxProducts and Salesbus modules live inside
`gaa-admin` at `/hr`, `/wxwatch`, `/wxproducts`, and `/salesbus`, beside
others such as `/roster`, `/janitor`, `/bus` and `/climate`. The shared admin
layout authenticates these routes. The old `wxwatch`, `wxproducts` and `sales`
subdomains are retired. The CAP desk left `gaa-admin` (its old `/cap` URLs redirect to `apps/web/cap`, #2277); `apps/web/cap` is a different app, the public alert hub and the CAP desk,
and `apps/web/hr` is the scaffold the HR screens will move to.

Weather domains retain separate databases owned by FastAPI. HR and CAP use the
main application database. Salesbus is the Stores requisition module on the FastAPI
`stores` domain: a GAA internal module delivered by Barrels, not a Barrels product
(the Salesbus van-sales phone app in `apps/pwa/salesbus`, ADR-0063, is a separate Barrels product). See the
[portal reference](web/gaa-admin-reference.md) for module boundaries.

### Events implementation status

The public/community UI and `/dash/events` organiser editor read FastAPI through
[the web data layer](../apps/web/events/src/data/events-api.ts). Server actions
persist listings, RSVPs, saves, profiles, group membership, connections and messages.
Ticketing, door admission, outlet cash, settlement and paid tiers
(test-mode Stripe or the manual rail) also run on FastAPI; no page renders demo fixtures.

The [FastAPI Events domain](../apps/api/fastapi/src/events/AGENTS.md) already
contains listings, groups, connections, messaging, and access rules. Its data lives
in the `events` schema of the main database (ADR-0003), migrated by the main
Alembic chain. The web UI uses auth.barrels.gd sign-in (app-scoped session) and a host-only
session cookie. This inventory describes
source implementation, not deployment or operational acceptance.

## Auth architecture

FastAPI owns identity, sessions, and permission enforcement. A sign-in UI and a
backend identity service are different responsibilities: `web-auth` is one UI,
and the other signed-in apps, `gaa-admin` included, hand sign-in off to it
(ADR-0017). Public reading does not require a staff session.

### Staff sessions

`auth` and `gaa-admin` use `@barrelsgd/auth/server` to create and exchange
sessions. `gaa-admin` reads the cookie in its admin layout and redirects to
`/signin`, which starts the handoff to `web-auth`, when authentication is missing
or invalid. Payload CMS also
integrates with FastAPI identity; see the [CMS guide](../apps/web/cms/README.md).

The shared package exports `buildSharedSignInUrl()` for apps that delegate
sign-in to `web-auth`. Do not infer that a public page requires authentication
from an `AUTH_API_URL` setting: GMS also uses that API base URL to fetch public
weather products.

### The session cookie

Each app keeps its own **host-only, httpOnly, SameSite=Lax** session cookie
(for example `auth_session`, `admin_session` for gaa-admin, `barrels_admin_session`
for admin, `cms_session`, `events_session`; the full list is in [env.md](./env.md)) holding an
opaque session token; apps sign in through auth.barrels.gd by single sign-on
handoff (ADR-0017). Server code calls
`exchangeSessionForAccessToken()` to obtain a short-lived access token and the
user record, then sends the access token with authenticated FastAPI requests.

```text
Browser sends session cookie
  → Next.js reads it on the server
  → FastAPI exchanges the session for an access token and user
  → Next.js calls the operational API with that access token
  → FastAPI checks permissions and returns the allowed data
```

The sign-in app writes the cookie with `writeSessionCookie()`. GMS Admin's
server wrappers use React `cache()` to reuse cookie reads and session exchanges
within a render. UI gating complements, but never replaces, API permission
checks. See the [auth package reference](../packages/auth/README.md).

### App-scoped product sessions

Events uses the backend model introduced by
[ADR-0016](./adr/0016-app-scoped-accounts-and-sessions.md): accounts are shared,
but app sessions and permissions are separate. Authenticated Events requests
require Events access tokens; staff routes reject app-scoped tokens, and Events
routes reject supplied staff tokens. Public Events reads can be anonymous. The Events
browser cookie is host-only `events_session`; server-side session exchange keeps
access tokens out of browser code.

## Shared packages

| Package | Responsibility |
| --- | --- |
| `@barrelsgd/api-client` | Kubb-generated TypeScript types, fetch clients, React Query hooks, and Zod schemas from FastAPI OpenAPI |
| `@barrelsgd/auth` | Client user context and server-side session, cookie, API, and redirect helpers |
| `@barrelsgd/ui` | Brand-neutral primitives built on Base UI with shadcn-style patterns |
| `@barrelsgd/gms` | GMS logo, foundation styles, product metadata, and service-specific presentation |
| `@barrelsgd/theme` | Shared display preferences and theme utilities |
| `@barrelsgd/admin-kit` | The shell and page blocks every admin dashboard uses (ADR-0068, [admin kit](./web/admin-kit.md)) |
| `@barrelsgd/pwa-kit` | Shared base for the phone apps in `apps/pwa`: install guide, sounds and vibration, screen-awake, bottom sheet, barcode camera and reader; each app sets the `--color-pwa-*` colours or imports the shared Plain palette. `pnpm new:pwa` creates a new app on it |
| `@barrelsgd/bookings-web` | Public booking flow (slot picker, booking form, manage-booking, Turnstile); hosts pass server actions in as props |
| `@barrelsgd/email-templates` | Shared React Email templates |
| `@barrelsgd/cms-migrations` | Runtime dependencies for CMS migrations |
| `@barrelsgd/tsconfig` | Shared TypeScript and Next.js configuration presets |
| `@barrelsgd/mutation-testing` | StrykerJS tooling for the weekly mutation run |

Product and client presentation packages may depend on shared UI; shared UI
must not depend on a brand package. Use per-component imports such as
`@barrelsgd/ui/components/ui/button`, with `cn` from
`@barrelsgd/ui/lib/utils`.

**Never edit `packages/api-client/src/gen/` directly.** Change FastAPI, regenerate
`openapi.json`, then run `pnpm generate:api-client` and `pnpm check:drift`.
Commit the schema and generated client together. See
[Generated files](../CONTRIBUTING.md#generated-files) for the commands.

Server Components fetch initial server-renderable data. Generated React Query
hooks serve client mutations and polling where needed; their availability does
not require every page to fetch on the client.

## Database architecture

| Boundary | Owner and schema workflow |
| --- | --- |
| Main application database: identity, HR, CAP, and platform records | FastAPI SQLAlchemy models and main Alembic history |
| WxWatch, WxProducts, eRegister, Janitorial, and Transport databases (Events is the `events` schema of the main database) | FastAPI domain sessions and each domain's own Alembic history |
| Editorial CMS database | Payload collections and CMS migrations |

GMS Admin has no operational database access. FastAPI owns operational schema
changes, catalogue seeds, reads, and writes. Its domain modules generally split
responsibilities into `router.py` (HTTP), `service.py` (business rules),
`models.py` (SQLAlchemy tables), and `schemas.py` (Pydantic API shapes).

The API also hosts [audit and notifications](./api/contracts.md#change-history-and-notifications-platform-core).
The [ARQ worker](../apps/api/fastapi/src/worker/AGENTS.md) handles scheduled CAP
publishing, feed ingestion, and notification delivery using Redis. Durable job
state lives in the database so retries do not rely on Redis alone.

Collectors under `scripts/` and the independent SURFACE and wis2box stacks are
additional operational systems; they are not Next.js apps or FastAPI domain
databases. See [VENDORED.md](../VENDORED.md) and
[Data Architecture](./data-architecture.md) for those boundaries.

## React Compiler

React Compiler is enabled (`reactCompiler: true`) in the Next.js config of every
app in `apps/web`. Follow the Rules of Hooks and avoid adding
`useMemo`/`useCallback` solely for routine memoization.

## Request flow: the HR dashboard

Use this existing feature to trace one request across the repository:

1. **Page and auth boundary.** The browser requests `/hr` in GMS Admin. Its
   `src/app/(admin)/layout.tsx` runs the staff gate (`src/lib/admit-staff.tsx`:
   session cookie exchange, staff check, redirect to `/signin`) and renders the
   shared application shell.
2. **Server-side data loading.** `src/app/(admin)/hr/page.tsx` calls
   [`loadDashboard()`](../apps/web/gaa-admin/src/components/hr/dashboard/load-dashboard.ts).
   The loader gets the access token and calls generated `hrGetHrDashboard()`
   with an authenticated client, no-store caching, and a request timeout.
3. **HTTP boundary.** The [dashboard router](../apps/api/fastapi/src/hr/dashboard/router.py)
   handles `GET /api/v1/hr/dashboard`. `CurrentUser` and `SessionDep` supply the
   authenticated user and database session.
4. **Business rules and queries.** The [dashboard service](../apps/api/fastapi/src/hr/dashboard/service.py)
   reads requests, leave balance, roster, and approvals, applying user and
   department access rules. These rules live in Python, not in the page.
5. **Response and rendering.** `HrDashboardPublic` defines the response shape.
   Its generated TypeScript counterpart is consumed by the page, which renders
   `HrDashboard`. Unexpected loading errors reach the app error boundary and
   reporting path.

For a hands-on source search, run from the repository root:

```bash
rg -n 'loadDashboard|hrGetHrDashboard|def read_dashboard' apps/web/gaa-admin/src apps/api/fastapi/src/hr
```

When changing a similar feature, follow the
[full-stack playbook](./playbooks/full-stack-feature.md) and read each affected
directory's `AGENTS.md` before editing.

## Environment variables

Use the target app's environment example and [environment reference](./env.md)
for local setup; do not assume every static site needs an environment file.
Never commit local environment files or credentials.

Next.js application code reads validated environment modules (usually
`src/env.ts`; some public apps use `src/lib/env.ts`). Keep raw `process.env`
access at the configuration boundary. FastAPI uses its Python settings modules.
Run Docker services and web dev servers on the host; use the devcontainer for
agent editing, formatting, type-checking, and tests.

## Where to go next

| I want to… | Read… |
| --- | --- |
| Run or build the project | [root README — Scripts](../README.md#scripts) |
| Work on a specific app | That app's `AGENTS.md` in `apps/web/<app>/` |
| Change a feature across API and UI | [Full-stack feature playbook](./playbooks/full-stack-feature.md) |
| Use the shared auth package | [Auth reference](../packages/auth/README.md) |
| Use shared UI components | [UI reference](../packages/ui/README.md) |
| Understand app-scoped accounts | [ADR-0016](./adr/0016-app-scoped-accounts-and-sessions.md) |
| Set up environment variables | [Environment reference](./env.md) |
| Understand the design system | [Design system](./design-system.md) |
| Deploy to staging or production | [Deployment guide](./deployment.md) |
| Debug something broken | [Troubleshooting](./troubleshooting.md) |
| Understand GMS service design | [GMS architecture](./architecture.md) |
