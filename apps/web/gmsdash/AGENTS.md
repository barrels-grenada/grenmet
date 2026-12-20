# gmsdash (`@barrelsgd/web-gmsdash`) — agent context

User-visible name: **GMS Pro**, the detailed weather app for internal and external users (owner, 16 Dec 2026). The directory, package and keys keep `gmsdash`; the host is `gmspro` (#4264) until the single rename PR.

Last verified against the code: 2026-12-09.

Port **3013** (`docs/ports.md`), host `gmspro.${BASE_DOMAIN}` on the DigitalOcean stack (production `gmspro.barrels.gd`, staging `gmspro.staging.barrels.gd`; `gmsdash.${BASE_DOMAIN}` answers a permanent 301 to the same path on `gmspro`, kept at least 90 days, #4264); health `/api/health`. GMS Pro: a Grenada Meteorological Service client service, built and operated by Barrels, that gives entitled organisations point meteograms from raw ECMWF IFS, ECMWF AIFS and NOAA GFS runs. Plan: `docs/exec-plans/barrels-foundations-plan.md` (gmsdash). Backend: `apps/api/fastapi/src/models_guidance/AGENTS.md`.

## Boundary

- Every model-guidance page carries "raw model guidance, not an official GMS forecast". Never imply an official forecast or warning. ECMWF attribution (CC-BY-4.0) comes from the API and is shown under each meteogram.
- Signed-in pages sit in the shared admin shell (`AdminShell` from `@barrelsgd/admin-kit`, ADR-0068; `src/components/shell/app-shell.tsx`, navigation in `nav-items.tsx`); never fork it, the owner improves it in the kit. The kit has no footer slot, so the "not an official forecast" line closes the page content in `app-shell.tsx`. Signed-out visitors see only the public explainer at `/` with the plain header (own skip link). The root layout mounts `ThemeBootScript` and `PreferencesStoreProvider` from `@barrelsgd/theme`. There is no wall or kiosk route. Frame every product: `OfficialProduct` (issuer, issue/valid time; official GMS or another service's product, shown with its issuer) and `ModelGuidance` (fixed "Model guidance, not an official forecast" label; the meteogram uses it). Never put model output in `OfficialProduct`.
- Server Components except the admin-kit shell's own client parts. Charts are server-rendered SVG (`src/components/meteogram-chart.tsx`, geometry in `src/lib/chart.ts`); no chart library. Selectors are a plain GET form.
- Backend logic stays in FastAPI. This app validates, proxies and renders. `src/lib/api.ts` calls `/models/*`, `/aviationmet/gmspro/*`, `/eregister/gmspro/*` and `/cap/gmspro/*` itself (not `authApiFetch`) because those routes need the `X-Barrels-Organisation` header; responses are parsed with Zod schemas from `@barrelsgd/api-client`.
- Pages: `/` (signed out: what it is and how access works; signed in to an entitled organisation: the overview, `src/components/overview.tsx` with `src/lib/load-overview.ts` and `src/lib/overview.ts`: first the live TGPY conditions, the latest accepted METAR (flight category, wind, visibility, ceiling, raw text; `/eregister/gmspro/metar/latest`; flagged when over 90 minutes old) in `OfficialProduct` beside the warnings in effect (`/cap/gmspro/warnings`); then model wind, strongest gust, rain and temperature at TGPY from the stored model run, a wind meteogram in `ModelGuidance`, and the raw issued TAF in `OfficialProduct`; each section fails on its own. Then your organisations), `/meteogram?org=&point=&model=`, `/aviation?org=` (latest issued TAF per aerodrome, each in `OfficialProduct` issued by Grenada Meteorological Service; the API returns issued TAFs only, never drafts), `/access?org=` (entitlement status, request form for organisation owners/admins). `/signin`, `/auth/*`, `/runtime-env.js` (public settings read per request, so one image serves every environment) and `/api/health` are plumbing.

## Auth (ADR-0016/0017)

- Registry key `gmsdash` in `apps/api/fastapi/src/auth/apps.py`: a self-service `app`-scope app (token carries an `app` claim, role `gmsdash-member`, permission `app.gmsdash.access`, joined on first sign-in). Joining the app is not the gate: **access to data is the organisation's `gmsdash` entitlement**, requested by an organisation owner/admin and approved by GMS staff (`gmsdash.access.review`).
- Flow: `/signin` -> `/auth/start` -> auth.barrels.gd -> `/auth/callback` (redeems the code with `GMSDASH_SSO_CLIENT_SECRET`; without it the callback returns 503). Session cookie `gmsdash_session`, host-only. `src/proxy.ts` only checks the cookie exists (a signed-out `/signin` visit goes to auth in one hop; a failed hand-off, `?sign_in=expired`, stays on the page to avoid a redirect loop); `src/lib/session.ts` exchanges it for the app token on every request.
- The organisation is chosen with `?org=` among the person's memberships (`src/lib/organisations.ts`); FastAPI re-checks membership and entitlement on every call.

## Env and tests

Typed env in `src/lib/env.ts` (`docs/env.md` -> gmsdash). Sentry is wired (`instrumentation*.ts`, `src/lib/report-error.ts`); `src/proxy.ts` sets a per-request nonce CSP in production (Report-Only; `NONCE_APPS` in `@barrelsgd/ui`, #2348 slice 5; `next.config.ts` sends only `Reporting-Endpoints`), and the root layout awaits `connection()` so pages render per request; never add `'unsafe-inline'` to `script-src`. Enforcing waits for a clean Sentry window. `src/lib/zod-jitless.ts` stops Zod's eval probe under it (#2163). Tests run in jsdom with fixed values from `vitest.config.ts`. `pnpm --filter @barrelsgd/web-gmsdash test | type-check | build`.

## Deployment

Compose service `web-gmsdash` with its own Traefik router and certificate (`gmspro.${BASE_DOMAIN}`), release scope entry in `scripts/ci/release-scope.mjs`, API env `GMSDASH_APP_URL` / `GMSDASH_SSO_CLIENT_SECRET`. Needs a DNS record for `gmsdash.*` and the GitHub environment secret `GMSDASH_SSO_CLIENT_SECRET` (optional: empty keeps sign-in off). The worker fetch is off until `MODELS_GUIDANCE_ENABLED=true` on the worker.

## Cloudflare Workers (ADR-0073, #2653)

Additive and off: `wrangler.jsonc`, `open-next.config.ts` and `scripts/build-for-workers.mjs` build a Worker (`pnpm run build:cf`, `preview:cf`) deployed by `.github/workflows/deploy-gmsdash-workers.yml`; Docker stays the live service until the owner cuts the domain over. Runbook: `docs/operations/gmsdash-on-workers.md`. Detect Workers with `isCloudflareWorker()` (`src/lib/runtime.ts`; true on workerd's user agent or `BARRELS_RUNTIME=workers`); server code must not use Node APIs workerd lacks.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
