# Barrels HR on Cloudflare Workers: runbook

**Status:** Slice H1 (#4265). Config and build are in the repo and additive: nothing is deployed and no domain is attached. HR has no Docker service, so nothing else serves it either (`hr.barrels.gd` is still planned, not live).  
**Owner:** Barrels Grenada engineering (the owner runs the Cloudflare steps)  
**Last updated:** 2026-12-21  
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

- `.github/workflows/deploy-hr-workers.yml` (#2273): builds and deploys on a `staging` push and a published release, as `deploy-gmsdash-workers.yml` does. It needs `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` in each environment (optional variable `SENTRY_DSN_HR`) and never attaches a domain.
- Edge: `hr` is on the redirect rule's allowlist (`scripts/production/cloudflare-hosts.json`); the staging host has an Access application in `infra/cloudflare/tofu/staging`.

Not in this slice: the release-scope entry, a Compose service and a Traefik route (HR has no Docker service).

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
- Observability is off in both environments, as in ops (#4272). Workers logs record
  request URLs, and HR URLs and query strings carry the sign-in callback code, staff
  names in the training search, clock site tokens and staff IDs. Do not turn it on
  without a review of what the logs would hold.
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
3. Deploy staging with `deploy-hr-workers.yml` (run it from `staging`), or by hand from
   `apps/web/hr` with `pnpm run deploy:cf -- --env staging`. Careful: `deploy:cf` without `--env`
   deploys the production Worker `hr-web` (same default as the other Workers apps), so
   always pass `--env staging` unless you mean production. Then create a Cloudflare
   Access application for `hr.staging.barrels.gd` (Zero Trust:
   https://one.dash.cloudflare.com/) before attaching the domain.
4. Observability stays off (see Differences). Before attaching a domain, check on
   staging that the Worker's dashboard shows no request logs, so nothing personal is
   recorded. Confirm `wrangler.jsonc` has `"enabled": false` in both environments.
5. Attach the custom domain `hr.staging.barrels.gd` to `hr-web-staging` (Worker, Settings,
   Domains and Routes). Check `/api/health`, `/signin`, signing in, the organisation
   picker and one organisation's staff page.
6. Production: put the bundle on `hr-web` (`wrangler secret put` can create the
   Worker first), then attach `hr.barrels.gd`. HR has no Docker service yet, so there
   is nothing to keep running beside it.

## Production go-live (planned Wed 23 Dec 2026, #4265)

Why `hr.barrels.gd` redirects to the homepage today: the production Worker `hr-web` has
never been deployed (the workflow runs on a published release, and v1.28.0 predates it), and
the live "Unbuilt and unknown hosts" redirect rule (302 to `https://barrels.gd/`) has to be
re-applied from `scripts/production/cloudflare-hosts.json`, which already lists `hr`
for production. The repository needs no further change for the cutover; the steps are the
owner's, in this order:

1. Edge rule: run `python3 scripts/production/cloudflare-redirect-rules.py` (plan), then `--apply`.
   Check `python3 scripts/production/cloudflare-drift-check.py` exits 0.
2. Worker secrets on `hr-web`: `HR_SSO_CLIENT_SECRET` (the API's production value).
3. Publish the release (production environment approval). `deploy-hr-workers.yml` deploys `hr-web`.
4. Attach the custom domain `hr.barrels.gd` to `hr-web` (Workers, Settings, Domains and Routes).
5. Check `curl -s https://hr.barrels.gd/api/health` answers `{"service":"web-hr","status":"ok"}`, and
   `curl -sI https://hr.barrels.gd/` answers 307 to `/signin`.
Rollback: remove the custom domain, or `wrangler rollback` (no `--env`).

## Rollback

HR has no Docker service to fall back to. Roll back the Worker version:
`pnpm exec wrangler rollback --env staging` (no `--env` for production). While no
domain is attached there is no public traffic to move; once the owner attaches one,
removing the custom domain from the Worker takes HR offline again.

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
