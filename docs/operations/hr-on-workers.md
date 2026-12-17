# Barrels HR on Cloudflare Workers: runbook

**Status:** Slice H1 (#4265). Config and build are in the repo and additive: nothing is deployed, no domain is attached, and Docker keeps serving HR (`hr.barrels.gd` is still planned, not live).  
**Owner:** Barrels Grenada engineering (the owner runs the Cloudflare steps)  
**Last updated:** 2026-12-17  
**Issue:** #4265 (ADR-0073 phase 3)

`apps/web/hr` builds for Workers the same way `apps/web/gaa-admin` does. Read
[gaa-admin-on-workers.md](gaa-admin-on-workers.md) for the background (DNS cutover,
Sentry on workerd, known risks). This page lists what differs.

## What is in the repo

- `apps/web/hr/wrangler.jsonc`: Workers `hr-web` (production) and `hr-web-staging`
  (`env.staging`); R2 cache buckets `hr-web-opennext-cache` and
  `hr-web-staging-opennext-cache`; `BARRELS_RUNTIME=workers` in both
  environments (`packages/auth` reads it and its guard test checks it).
- `apps/web/hr/open-next.config.ts`: R2 incremental cache; build command
  `scripts/build-for-workers.mjs` (`next build`, then copies the instrumentation chunks
  OpenNext misses, as gaa-admin does).
- `apps/web/hr/package.json`: `build:cf`, `preview:cf` (port 3016), `deploy:cf`; the
  `@opennextjs/cloudflare` and `wrangler` versions come from the pnpm catalog.
- `apps/web/hr/public/_headers`: the baseline security headers on `/*` for static
  files, which Workers Static Assets serve before the Worker runs.
  `src/static-headers.test.ts` keeps them equal to `baselineSecurityHeaders()`.

Not in this slice (owner-merge deploy changes): the deploy workflow, the release-scope
entry, the Compose service, the Traefik route and the Cloudflare origin rule.

## Differences from gaa-admin

- Vars: `AUTH_API_URL`, `AUTH_API_V1_STR`, `AUTH_APP_URL`, `GAA_ADMIN_APP_URL` (the
  Advanced page links there: `https://gms.barrels.gd`, staging
  `https://gms.staging.barrels.gd`, as `docker-compose.deploy.yml` sets them),
  `NEXT_PUBLIC_SENTRY_ENVIRONMENT`, `BARRELS_RUNTIME`.
- One Worker secret: `HR_SSO_CLIENT_SECRET` (the same value as the API's). Unset keeps
  sign-in off (the callback answers 503). HR sends no mail, so there is no
  `RESEND_API_KEY`, and `TRUSTED_WEB_SECRET` is not needed: HR does not pass a visitor
  address to `@barrelsgd/auth`.
- Build: `pnpm --filter @barrelsgd/web-hr build:cf` needs no placeholder secret, unlike
  gaa-admin (`RESEND_API_KEY`); every server variable in `src/env.ts` has a default.
- Observability is on, as gaa-admin. HR URLs carry organisation slugs and
  `returnTo` paths, not names or emails. Check the Workers logs on staging before
  attaching a production domain (step 4 below).
- The `/api/health` route answers `{"service":"web-hr","status":"ok"}`, and every other
  route without a session redirects to `/signin` (307).

## Owner steps

1. Create the buckets (the Cloudflare R2 page: https://dash.cloudflare.com/?to=/:account/r2/overview):
   ```bash
   cd apps/web/hr
   pnpm exec wrangler r2 bucket create hr-web-opennext-cache
   pnpm exec wrangler r2 bucket create hr-web-staging-opennext-cache
   ```
2. Set the secret per Worker (paste when asked; the value is the API's
   `HR_SSO_CLIENT_SECRET`, never a copy of another secret):
   ```bash
   pnpm exec wrangler secret put HR_SSO_CLIENT_SECRET --env staging
   pnpm exec wrangler secret put HR_SSO_CLIENT_SECRET   # production
   ```
   Workers dashboard: https://dash.cloudflare.com/?to=/:account/workers/services/view/hr-web
3. Deploy staging once the deploy workflow exists (owner-merge), or by hand from
   `apps/web/hr` with `pnpm run deploy:cf -- --env staging`. Then create a Cloudflare
   Access application for `hr.staging.barrels.gd` (Zero Trust:
   https://one.dash.cloudflare.com/) before attaching the domain.
4. Pre-cutover check on staging: open the Workers logs (Worker `hr-web-staging`,
   Logs) after visiting the organisation pages, staff and roster, and confirm no
   personal data (names, employee ids, HR details) appears in request URLs, query
   strings or logged messages. If it does, set `"observability": { "enabled": false }`
   for both environments in `wrangler.jsonc` before attaching a domain.
5. Attach the custom domain `hr.staging.barrels.gd` to `hr-web-staging` (Worker, Settings,
   Domains and Routes). Check `/api/health`, `/signin`, signing in, the organisation
   picker and one organisation's staff page.
6. Production: put the bundle on `hr-web` (`wrangler secret put` can create the
   Worker first), then attach `hr.barrels.gd`. HR has no Docker service yet, so there
   is nothing to keep running beside it.

## Rollback

Remove the custom domain from the Worker and point the host back at the droplet
(proxied). Older Worker build: `pnpm exec wrangler rollback --env staging` (no `--env`
for production).

## Checked and not verified

**Checked 2026-12-17 (this PR):** `pnpm --filter @barrelsgd/web-hr build:cf` passes.
`opennextjs-cloudflare preview --port 3016` answers `/api/health` 200 with
`{"service":"web-hr","status":"ok"}` and `/` 307 to `/signin?returnTo=%2F`, with no
`HR_SSO_CLIENT_SECRET` set.

Not verified: a real deploy, R2 cache population, the Worker bundle size against the
plan limit, signed-in pages (need a staff session), the sign-in hand-off on workerd,
and HSTS on the Worker host. The build also warns that the Sentry instrumentation file
is not next to `src/app` (it sits at the app root, as in gaa-admin); the server SDK may
not start on Workers until that is moved (follow-up).
