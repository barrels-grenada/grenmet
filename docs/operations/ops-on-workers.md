# Ops on Cloudflare Workers: runbook

**Status:** Built and checked in Workers preview; additive and off. No Worker is deployed and no domain is attached. No Docker service exists for ops yet.  
**Owner:** Barrels Grenada engineering (the owner runs the Cloudflare steps)  
**Last updated:** 2026-12-21  
**Issue:** #4265 slice O1 (ADR-0073 phase 3, #2653)

`apps/web/ops` (the operations picture desk, `ops.barrels.gd/<org>`) builds for
Workers the same way `apps/web/gaa-admin` does. Read
[gaa-admin-on-workers.md](gaa-admin-on-workers.md) for the background; this page
lists what differs.

## What is in the repository

- `apps/web/ops/wrangler.jsonc`: Workers `ops-web` (production) and
  `ops-web-staging`; R2 incremental-cache buckets; public vars
  (`AUTH_API_URL`, `AUTH_APP_URL`, `AUTH_API_V1_STR`, `BARRELS_RUNTIME=workers`,
  `VISITOR_IP_PROXY_HOPS=1`). Secrets are never in the file.
- `apps/web/ops/open-next.config.ts`: R2 cache, OpenNext's default build. Ops has
  no instrumentation chunks or MapLibre worker, so it needs no copy script.
- `package.json`: `build:cf` and `preview:cf` (port 3044). Both use the
  `@opennextjs/cloudflare` and `wrangler` catalog pins.
- `apps/web/ops/public/_headers`: the baseline security headers for static files,
  which the platform serves before the Worker runs. `src/static-headers.test.ts`
  keeps them equal to `baselineSecurityHeaders()`.

## Differences from gaa-admin

- **Observability is off** in both environments. The sign-in callback
  (`/auth/callback?code=...`) carries a one-use code in its URL, and Workers
  observability logs request URLs. Account and bookings do the same. Turn it on
  only after a check finds no codes in logged URLs.
- **No build script.** `build:cf` runs OpenNext's default `next build`.
- **No Sentry and no `RESEND_API_KEY`.** Ops does not send mail, so the build and
  the Worker need no placeholder key (gaa-admin needs one).
- **The nonce CSP runs on workerd as on Node.** `src/proxy.ts` sets a per-request
  nonce CSP (Report-Only, reports to `/csp-report`) and turns off Cloudflare's HTML
  rewrites with `Cache-Control: ... no-transform`, so the rewrites do not add
  scripts without the nonce. Nothing ops-specific is needed for workerd.

## Owner steps (one time)

Run these from the repository root. Paste secret values when wrangler asks; never
put them in a file, a chat or a shell history line.

1. Create the R2 buckets:
   ```bash
   pnpm --dir apps/web/ops exec wrangler r2 bucket create ops-web-opennext-cache
   pnpm --dir apps/web/ops exec wrangler r2 bucket create ops-web-staging-opennext-cache
   ```
   Dashboard: [R2 overview](https://dash.cloudflare.com/?to=/:account/r2/overview).
2. Set the two Worker secrets for each environment. Each value is the same as the
   API's, for the same environment:
   - `OPS_SSO_CLIENT_SECRET`: the API's `OPS_SSO_CLIENT_SECRET`. It must be its own
     value, different from every other app's SSO secret. Unset, sign-in stays off
     and `/auth/callback` answers 503.
   - `TRUSTED_WEB_SECRET`: the API's `TRUSTED_WEB_SECRET`. It lets the Worker pass
     the visitor address on the sign-in hand-off.
   ```bash
   cd apps/web/ops
   pnpm exec wrangler secret put OPS_SSO_CLIENT_SECRET --env staging
   pnpm exec wrangler secret put TRUSTED_WEB_SECRET --env staging
   pnpm exec wrangler secret put OPS_SSO_CLIENT_SECRET   # production
   pnpm exec wrangler secret put TRUSTED_WEB_SECRET      # production
   ```
   If wrangler says the Worker does not exist yet, do step 4 first, then repeat.
3. Before attaching the staging domain, create a Cloudflare Access application
   for `ops.staging.barrels.gd` (staging is not public):
   [Zero Trust applications](https://one.dash.cloudflare.com/).
4. Deploy staging, then attach its domain:
   ```bash
   pnpm --dir apps/web/ops build:cf
   pnpm --dir apps/web/ops exec wrangler deploy --env staging
   ```
   In the dashboard, open Workers and Pages, `ops-web-staging`, Settings, Domains
   and Routes, and add `ops.staging.barrels.gd`:
   [Workers and Pages](https://dash.cloudflare.com/?to=/:account/workers-and-pages).
5. Check staging: `/api/health` answers 200 with `{"service":"web-ops","status":"ok"}`;
   `/` goes to `/signin`; signing in returns to the organisation's Now view; the
   picture loads for an organisation you belong to; a non-member sees "not found".
6. Production: `pnpm --dir apps/web/ops exec wrangler deploy` (no `--env`), then
   attach `ops.barrels.gd` to `ops-web` the same way. Keep the Docker service
   (none yet) out of this until a later slice decides.

## Production go-live (planned Wed 23 Dec 2026, #4265)

Why `ops.barrels.gd` redirects to the homepage today: the production Worker `ops-web` has
never been deployed (the workflow runs on a published release, and v1.28.0 predates it), and
the live "Unbuilt and unknown hosts" redirect rule (302 to `https://barrels.gd/`) has to be
re-applied from `scripts/production/cloudflare-hosts.json`, which already lists `ops`
for production. The repository needs no further change for the cutover; the steps are the
owner's, in this order:

1. Edge rule: run `python3 scripts/production/cloudflare-redirect-rules.py` (plan), then `--apply`.
   Check `python3 scripts/production/cloudflare-drift-check.py` exits 0.
2. Worker secrets on `ops-web`: `OPS_SSO_CLIENT_SECRET` and `TRUSTED_WEB_SECRET` (the API's production values).
3. Publish the release (production environment approval). `deploy-ops-workers.yml` deploys `ops-web`.
4. Attach the custom domain `ops.barrels.gd` to `ops-web` (Workers, Settings, Domains and Routes).
5. Check `curl -s https://ops.barrels.gd/api/health` answers `{"service":"web-ops","status":"ok"}`, and
   `curl -sI https://ops.barrels.gd/` answers 307 to `/signin`.
Rollback: remove the custom domain, or `wrangler rollback` (no `--env`).

## Rollback

Remove the custom domain from the Worker in the dashboard. Older build:
`pnpm --dir apps/web/ops exec wrangler rollback --env staging` (no `--env` for
production). Sessions are host-only cookies exchanged for API tokens, so staff
stay signed in after a rollback.

## Checked

**2026-12-17 (Next 16.5.1, OpenNext 1.20.20), `pnpm --filter @barrelsgd/web-ops run build:cf` and `opennextjs-cloudflare preview --port 3044`:**

- The build passes. OpenNext warns that Node.js middleware support is experimental
  on Cloudflare; `proxy.ts` is the one middleware.
- `/api/health` answers 200 with the JSON body.
- `/` answers 307 to `/signin?returnTo=%2F` with the nonce CSP header.
- `/signin?sign_in=expired` answers 200. In that one response, the nonce in the
  `content-security-policy-report-only` header matches every script and preload tag
  (18 of 18), and none lacks it.
- A `/_next/static` chunk carries the baseline headers (HSTS, nosniff, frame and
  referrer) from `public/_headers`.

**Not verified:** a real deploy, custom domains, the R2 cache under load, sign-in
through auth.barrels.gd on workerd, a signed-in picture (needs a staff session),
`/csp-report` reached on the Worker, and the Worker bundle size against the plan
limit. Enforcing CSP is not on; it waits for a clean Report-Only window.

## Deploy workflow and edge (#1887)

`.github/workflows/deploy-ops-workers.yml` builds and deploys on a `staging` push and a published release (needs `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` in each environment; no Sentry). `ops` is on the redirect rule's allowlist (`scripts/production/cloudflare-hosts.json`) and the staging host has an Access application in `infra/cloudflare/tofu/staging`.

## Later slices (not in O1)

The Docker service and its release scope, and e2e journeys for the Now view and the two
forms.
