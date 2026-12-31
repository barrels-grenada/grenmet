# GMS weather site on Cloudflare Workers: runbook

**Status:** Built, **not for the weather cutover.** `deploy-gms-workers.yml` deploys the staging Worker when `staging` moves (first successful run 10 Dec 2026). The owner decided on 11 Dec 2026 that `weather.barrels.gd` and the other weather hosts stay on the droplets (Docker `web-gms`), as ADR-0073's 10 Dec 2026 amendment says ("Explicitly not moving: ... the weather hosts"; #3636). Only the staff pages of `gms` may move to Workers; the public weather host does not  
**Owner:** Barrels Grenada engineering (the owner runs the Cloudflare steps)  
**Last updated:** 2026-12-11  
**Issue:** #2653 (ADR-0073 phase 3)

> **Decision (11 Dec 2026): weather stays on Docker.** Do not attach a Custom Domain
> for `weather.barrels.gd` (or `weather.staging.barrels.gd` as a stand-in for a
> production move) to a Worker. Revisit only after Events and gmsdash have run on
> Workers for weeks with proven edge caching **and** a storm-day load test of the
> weather site has passed. Until then, the sections below describe what the Worker
> build needs and how to verify it on staging; they are not a plan to cut over.

`apps/web/gms` builds for Workers the same way Events and gmsdash do. Read
[events-on-workers.md](events-on-workers.md) for the background (DNS cutover
mechanics, Sentry on workerd, known risks) and
[gmsdash-on-workers.md](gmsdash-on-workers.md) for the shortest form of the
steps. This page lists what differs for the public weather site. It has no
sign-in, so there is no SSO secret.

## Differences

- Workers `gms-web` (production) and `gms-web-staging`; R2 buckets `gms-web-opennext-cache` and `gms-web-staging-opennext-cache`.
- One Worker secret: `TRUSTED_WEB_SECRET` (same value as the API) so rate limits key on the visitor. On Workers the visitor address is `CF-Connecting-IP` (`src/lib/visitor-headers.ts`, Workers only, as in Events).
- Server addresses are public hosts, not the Docker network: `AUTH_API_URL` and `CAP_API_URL` are `https://api.barrels.gd` (or staging); `CMS_API_URL` is `https://cms.barrels.gd` in production (Payload CMS stays on Docker, ADR-0073).
- **Staging CMS:** `cms.staging.barrels.gd` is behind the staging Cloudflare Access gate, which a Worker cannot pass, so the staging Worker sets no `CMS_API_URL` and CMS content shows its "unavailable" state. Owner decision before staging checks of CMS pages: allow the Worker through (a Cloudflare Access service token or a path exception for `/api/public/*`) or accept it.
- **Images:** the Workers build sets `images.unoptimized` (`BARRELS_WORKERS_BUILD=1`, set by `scripts/build-for-workers.mjs`), so no Images binding and no cost; CMS thumbnails load at their stored size. The browser then loads pictures straight from their own hosts, so the gms `img-src` lists both CMS hosts and `images.unsplash.com` (the stock picture for posts without one). Docker keeps the optimiser. If page weight matters, add an Images binding later (billed per transformation).
- **Headers:** the enforced CSP (with its Report-Only copy; #2348), the `Cache-Control: private, no-store` of `/alerts/*` and the preview `no-store` come from `next.config.ts`, so they do not depend on Traefik (checked locally). Like Events and gaa-admin, `apps/web/gms` sends `baselineSecurityHeaders()` (HSTS, nosniff, X-Frame-Options, Referrer-Policy) and has `public/_headers` for static files (#3370); verify them as in the Events runbook, DNS cutover item 1. Compare `curl -sI` with the Docker host on staging before cutover.
- **Storm mode:** no page is cached by the CDN, only the feeds and satellite pictures ([storm cache runbook](cloudflare-storm-cache.md)). Confirm on staging that `/alerts/*` answers `Cache-Control: private, no-store` and never shows `cf-cache-status: HIT` before the production cutover.
- Workflow: `.github/workflows/deploy-gms-workers.yml` (staging when the `staging` branch moves, production as part of the `Production Pipeline` run of a published `v*` release, behind its one `production` approval; manual run from `staging` or a tag). The staging environment has its Cloudflare token (the staging deploy succeeded on 10 Dec 2026); production needs its own.

## Owner steps (staging verification only; production cutover is on hold)

1. GitHub environments `staging` and `production`: secret `CLOUDFLARE_API_TOKEN`, variable `CLOUDFLARE_ACCOUNT_ID` (the Events ones if already set), optional variable `SENTRY_DSN_GMS`, existing `NEXT_PUBLIC_TURNSTILE_SITE_KEY` and `NEXT_PUBLIC_POSTHOG_KEY`.
2. Create the buckets:
   ```bash
   pnpm --dir apps/web/gms exec wrangler r2 bucket create gms-web-opennext-cache
   pnpm --dir apps/web/gms exec wrangler r2 bucket create gms-web-staging-opennext-cache
   ```
3. Secret per Worker (paste when asked):
   ```bash
   cd apps/web/gms
   pnpm exec wrangler secret put TRUSTED_WEB_SECRET --env staging
   pnpm exec wrangler secret put TRUSTED_WEB_SECRET   # production
   ```
4. Before any DNS moves, check the security headers locally, as in the Events runbook ([events-on-workers.md](events-on-workers.md), cutover step 1): `pnpm --filter @barrelsgd/web-gms preview:cf`, then `curl -sI` the home page, `/favicon-32x32.png` and a `/_next/static/...` file from the page source. Each must show `strict-transport-security`, `x-content-type-options`, `x-frame-options` and `referrer-policy`. Pages get them from `next.config.ts` (`baselineSecurityHeaders()`); static assets are served before the Worker runs, so they get them from `apps/web/gms/public/_headers` (#3370). On the staging domain use the Cloudflare Access service token, as the Events runbook describes.
5. Run the workflow for staging, then check `weather.staging.barrels.gd` is covered by the staging Cloudflare Access gate, then the Custom Domain on `gms-web-staging`. Check `/api/health`, home, an alert page, a forecast page, search, the data-request form (Turnstile) and `/runtime-env.js`.
5a. **Request body limit check, before the production domain is attached.** Do not attach the production domain until the released version answers 413 to an oversized request (#2351). Run the check on the staging Worker, after confirming the staging deploy run built the release commit (Actions, the `staging` run of `deploy-gms-workers.yml`; its sha equals the tag's). Staging is behind Cloudflare Access: send the staging service token the same way the staging smoke does (`docs/env.md`, the staging Access service token row). POST a body of 2 MiB + 1 byte (`head -c 2097153 /dev/zero`) to `https://weather.staging.barrels.gd/api/data-request`; expect 413. Any other answer means the release is not the expected one: stop, do not attach. A 403 or an Access login page means the service token was not sent. Production stays on hold for this app, so this is the staging check.
6. Production: **on hold.** `weather.barrels.gd` stays on Docker `web-gms`. When the revisit condition above is met, the cutover is an infrastructure-as-code PR (ADR-0073 amendment, ADR-0083): run the production workflow from an eligible `v*` tag first so `gms-web` has an application deployment, then change the host's target at a quiet hour, keeping Docker `web-gms` for one release.

## Rollback

Only relevant once the weather host has been moved (it has not). Remove the Custom Domain from the Worker and re-create the DNS record for `weather.barrels.gd` pointing at the droplet (proxied, as the other web hosts); Docker `web-gms` still answers. Older Worker build: `pnpm exec wrangler rollback --env staging` (no `--env` for production).

## Not verified

A production deploy, the staging Worker behind its domain, R2 cache population, the origin gate for Worker calls to the API (see the Events runbook), live CMS and API data on workerd (the local run had no CMS or API), storm-mode caching at the edge, Turnstile and data-request submission.

## Secret distinctness and the Worker flag (#3329)

- The deploy check that `TRUSTED_WEB_SECRET` differs from `SECRET_KEY` and every `*_SSO_CLIENT_SECRET` (`render-env.py`) never sees a Worker's own secrets: `wrangler secret put` values are write-only and are not in GitHub. So the check is done by hand when setting them: take `TRUSTED_WEB_SECRET` from the same rendered environment value the API uses (never from `SECRET_KEY` or an SSO secret), and give this app's `*_SSO_CLIENT_SECRET` its own value from that environment. A Worker secret must never be copied from another secret. A workflow step cannot compare them without moving the secrets into GitHub, so it is not added.
- `wrangler.jsonc` sets `BARRELS_RUNTIME=workers` (production and staging). `isCloudflareWorker()` is true when either that flag or workerd's `navigator.userAgent` says Worker, so a compatibility flag that removed `navigator` cannot make the Worker trust forwarded visitor headers. Keep the variable when editing `vars`; `packages/auth` has a test that every Worker sets it.
