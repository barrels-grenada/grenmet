# Barrels Admin on Cloudflare Workers: runbook

**Status:** Built, additive and off; `deploy-admin-workers.yml` deploys the staging Worker when `staging` moves; Docker `web-admin` serves admin.barrels.gd until the owner cuts over  
**Owner:** Barrels Grenada engineering (the owner runs the Cloudflare steps)  
**Last updated:** 2026-12-23  
**Issue:** #2654 (ADR-0073 phase 4)

`apps/web/admin` (the Barrels staff console) builds for Workers the same way
account does. Read [account-on-workers.md](account-on-workers.md) and
[events-on-workers.md](events-on-workers.md) for the background (DNS cutover
mechanics, Sentry on workerd, known risks); this page lists what differs. The
app is superuser-only and shows personal data.

## Differences

- Workers `admin-web` (production) and `admin-web-staging`; R2 buckets `admin-web-opennext-cache` and `admin-web-staging-opennext-cache`.
- Two Worker secrets: `BARRELS_ADMIN_SSO_CLIENT_SECRET` (same value as the API; unset keeps sign-in off, as on Docker) and `TRUSTED_WEB_SECRET` (same value as the API; lets the Worker send the visitor address on the sign-in hand-off).
- **Observability is off** for both Workers. Organisation, member and moderation pages and the `?notice=` redirects carry user ids, emails and organisation ids in paths and queries; Workers observability would log request URLs. Do not turn it on, add Logpush or run `wrangler tail` against production.
- Vars in `wrangler.jsonc`: `AUTH_API_URL`, `AUTH_API_V1_STR`, `AUTH_APP_URL`, `BOOKINGS_APP_URL`, `NEXT_PUBLIC_ENVIRONMENT`, `NEXT_PUBLIC_SENTRY_ENVIRONMENT`, `VISITOR_IP_PROXY_HOPS`. `NEXT_PUBLIC_RELEASE` and `NEXT_PUBLIC_SENTRY_DSN` are set per deploy with `--var`. `AUTH_API_URL` is the public API host here (Docker uses the internal `http://api:8000`).
- Headers: a Worker bypasses Traefik, so HSTS, nosniff, X-Frame-Options and Referrer-Policy come from `baselineSecurityHeaders()` in `next.config.ts` (pages) and `public/_headers` (static files, which the platform serves before the Worker runs); `src/static-headers.test.ts` keeps the file equal to the helper. The nonce CSP is set per request by `src/proxy.ts` (Node middleware; OpenNext marks this experimental), and `no-store` rules come from `next.config.ts`. Compare `curl -sI` with the Docker host on staging before cutover.
- Visitor address: `env.ts` and `auth-config.ts` pass `TRUSTED_WEB_SECRET` and `VISITOR_IP_PROXY_HOPS` to `@barrelsgd/auth`, which on Workers forwards `CF-Connecting-IP` as `X-Visitor-IP` with `X-Visitor-Secret`, so one visitor cannot use up the API's sign-in hand-off limit for everyone behind Cloudflare. Set the secret before cutover.
- Step-up and the sign-in hand-off are unchanged: they call the API through `AUTH_API_URL`.

## Owner steps

1. GitHub environments `staging` and `production` : secret `CLOUDFLARE_API_TOKEN`, variable `CLOUDFLARE_ACCOUNT_ID`, variable `SENTRY_DSN_ADMIN` (without it the Worker reports no errors).
2. Create the buckets:
   ```bash
   pnpm --dir apps/web/admin exec wrangler r2 bucket create admin-web-opennext-cache
   pnpm --dir apps/web/admin exec wrangler r2 bucket create admin-web-staging-opennext-cache
   ```
3. Secrets per Worker (paste when asked; both are the API's values):
   ```bash
   cd apps/web/admin
   pnpm exec wrangler secret put BARRELS_ADMIN_SSO_CLIENT_SECRET --env staging
   pnpm exec wrangler secret put TRUSTED_WEB_SECRET --env staging
   pnpm exec wrangler secret put BARRELS_ADMIN_SSO_CLIENT_SECRET   # production
   pnpm exec wrangler secret put TRUSTED_WEB_SECRET                # production
   ```
4. **Create the Cloudflare Access application first**, for `admin.staging.barrels.gd` and `admin.barrels.gd`, with the same policy the admin hosts have today. Only then attach any Custom Domain: a Worker domain without Access answers to everyone.
5. Staging: deploy, attach the Custom Domain to `admin-web-staging`. Check that an unauthenticated `curl -sI https://admin.staging.barrels.gd` gets the Access sign-in (302), never the app; then, signed in, `/api/health`, the organisations list, a detail page, a step-up and `/runtime-env.js`.
5a. **Request body limit check, before the production domain is attached.** Do not attach the production domain until the released version answers 413 to an oversized request (#2351). Run the check on the staging Worker, after confirming the staging deploy run built the release commit (Actions, the `staging` run of `deploy-admin-workers.yml`; its sha equals the tag's). Staging is behind Cloudflare Access: send the staging service token the same way the staging smoke does (`docs/env.md`, the staging Access service token row). POST a body of 2 MiB + 1 byte (`head -c 2097153 /dev/zero`) to `https://admin.staging.barrels.gd/csp-report`; expect 413. Any other answer means the release is not the expected one: stop, do not attach. A 403 or an Access login page means the service token was not sent.
6. Production: first get the production bundle onto `admin-web` (`wrangler secret put` can create an empty placeholder Worker, and staging passing does not deploy production), then attach the Custom Domain `admin.barrels.gd`. Keep Docker `web-admin` for one release.

## Rollback

Remove the Custom Domain from the Worker (Settings, Domains & Routes). The zone's wildcard record then answers for the host again and points at the droplet, so there is no record to create; if a record for the exact host is left under DNS, delete it. The Docker service still answers and Access stays in front. Sessions are host-only cookies exchanged for API tokens. Older Worker build: `pnpm exec wrangler rollback --env staging` (no `--env` for production).

## Not verified

Checked locally on 11 Dec 2026 (OpenNext 1.20.20, Next 16.5.0): `pnpm run build:cf` succeeds and `opennextjs-cloudflare preview` answers `/api/health` 200 and `/runtime-env.js` 200, sends the nonce CSP, and redirects `/` and `/organisations` to `/signin?returnTo=` (307).

Not verified: a real deploy, R2 cache population, signed-in pages, step-up and passkeys on workerd, and Access in front of the Worker. The origin gate for Worker calls to the API passed on staging on 23 Dec 2026 with the Ops Worker (Events runbook). The address the API records for a Worker's own calls is Cloudflare's, not the visitor's (Events runbook, "Cookies, sign-in and the API").
