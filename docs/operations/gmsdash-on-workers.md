# GMS Pro on Cloudflare Workers: runbook

**Status:** Built. `deploy-gmsdash-workers.yml` deploys the staging Worker when `staging` moves (first successful run 10 Dec 2026); the production Worker and the custom domains are owner steps, so check Cloudflare for which origin serves gmspro.barrels.gd (the old gmsdash.barrels.gd redirects, #4264) (Docker `web-gmsdash` until the cutover)  
**Owner:** Barrels Grenada engineering (the owner runs the Cloudflare steps)  
**Last updated:** 2026-12-23  
**Issue:** #2653 (ADR-0073 phase 3, first app)

`apps/web/gmsdash` builds for Workers the same way Events does. Read
[events-on-workers.md](events-on-workers.md) for the full background (what runs
where, DNS cutover mechanics, Sentry on workerd, known risks); this page lists
only what differs for gmsdash.

## Differences from Events

- Workers `gmsdash-web` (production) and `gmsdash-web-staging`; R2 buckets `gmsdash-web-opennext-cache` and `gmsdash-web-staging-opennext-cache`.
- Two Worker secrets: `GMSDASH_SSO_CLIENT_SECRET` (same value as the API; unset keeps sign-in off) and `TRUSTED_WEB_SECRET` (same value as the API; lets the Worker send the visitor address on the sign-in hand-off).
- Vars in `wrangler.jsonc`: `AUTH_API_URL`, `AUTH_API_V1_STR`, `AUTH_APP_URL`, `NEXT_PUBLIC_SENTRY_ENVIRONMENT`. The deploy passes `NEXT_PUBLIC_RELEASE` and, when set, `NEXT_PUBLIC_SENTRY_DSN` (variable `SENTRY_DSN_GMSDASH`).
- Security headers: the Report-Only CSP is sent by the app (`next.config.ts` `headers()`), so it does not depend on Traefik. The four baseline headers Traefik adds on Docker (HSTS, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`) are now sent by the app on pages (`baselineSecurityHeaders()`) and by `public/_headers` on static files and `/_next/static/*`, which Workers Static Assets serve before the Worker runs. `src/static-headers.test.ts` pins both to the same list. Still check `curl -sI` on staging for a page and a static file before cutover.
- Staging access and noindex (#3638): gmsdash staging (now `gmspro.staging.barrels.gd`) sits behind the wildcard Cloudflare Access application over `*.staging.barrels.gd` like every other staging host (no per-host Access application is needed); the Worker checks no password and keeps sending noindex. A Worker has no Traefik to add `X-Robots-Tag`, so `wrangler.jsonc` `env.staging` uses the entry `staging-worker.mjs` (`src/lib/staging-headers.ts`) with `assets.run_worker_first`, which sends `X-Robots-Tag: noindex, nofollow` on every path including static files. Production uses `body-limit-worker.mjs` (request bodies capped at 2 MiB, 413 above it); staging applies the same cap inside `staging-worker.mjs`. There is no staging Worker secret for access: a `STAGING_BASIC_AUTH` secret left on `gmsdash-web-staging` is not read and can be deleted.
- Workflow: `.github/workflows/deploy-gmsdash-workers.yml` (staging when the `staging` branch moves, production as part of the `Production Pipeline` run of a published `v*` release, behind its one `production` approval; manual run from `staging` or a tag). The staging environment has its Cloudflare token (the staging deploy succeeded on 10 Dec 2026); without a token the deploy step fails and changes nothing.

## Owner steps

1. In the GitHub environments `staging` and `production`: secret `CLOUDFLARE_API_TOKEN` (Workers and R2 edit; the same token as Events is fine if it is an environment secret) and variable `CLOUDFLARE_ACCOUNT_ID`; variable `SENTRY_DSN_GMSDASH` (without it the Worker reports no errors).
2. Create the buckets:
   ```bash
   pnpm --dir apps/web/gmsdash exec wrangler r2 bucket create gmsdash-web-opennext-cache
   pnpm --dir apps/web/gmsdash exec wrangler r2 bucket create gmsdash-web-staging-opennext-cache
   ```
3. Set the secrets per Worker (paste when asked; `TRUSTED_WEB_SECRET` is the same value as the API's, and lets the Worker send the visitor's address on the sign-in hand-off so one visitor cannot use up the API's limit for everyone behind Cloudflare; set it before cutover):
   ```bash
   cd apps/web/gmsdash
   pnpm exec wrangler secret put GMSDASH_SSO_CLIENT_SECRET --env staging
   pnpm exec wrangler secret put TRUSTED_WEB_SECRET --env staging
   pnpm exec wrangler secret put GMSDASH_SSO_CLIENT_SECRET   # production
   pnpm exec wrangler secret put TRUSTED_WEB_SECRET          # production
   ```
4. Run the workflow for staging, make sure the host is covered by the staging Access gate, then add the Custom Domain `gmspro.staging.barrels.gd` to `gmsdash-web-staging` (a record for the exact host overrides the wildcard; Docker stops receiving traffic). Do not attach the old name `gmsdash.staging.barrels.gd`: it must stay on Docker, which redirects it. If it is attached, remove it, or the staging journeys keep testing Docker while the Worker answers only on the old name. Check `/api/health`, `/`, `/signin`, a meteogram as an entitled member, and `/runtime-env.js`.
4a. **Request body limit check, before the production domain is attached.** Do not attach the production domain until the released version answers 413 to an oversized request (#2351). Run the check on the staging Worker, after confirming the staging deploy run built the release commit (Actions, the `staging` run of `deploy-gmsdash-workers.yml`; its sha equals the tag's). Staging is behind Cloudflare Access: send the staging service token the same way the staging smoke does (`docs/env.md`, the staging Access service token row). POST a body of 2 MiB + 1 byte (`head -c 2097153 /dev/zero`) to `https://gmspro.staging.barrels.gd/csp-report`; expect 413. Any other answer means the release is not the expected one: stop, do not attach. A 403 or an Access login page means the service token was not sent.
5. Production: first get the production bundle onto `gmsdash-web`. `wrangler secret put` can create an empty placeholder Worker, and staging passing does not deploy production. Run the workflow for production (a published `v*` release from `main`, approved by the `production` reviewer, or a manual run from the tag) and wait for it to succeed. Only then attach the Custom Domain `gmspro.barrels.gd` to `gmsdash-web` (and keep the 301 from `gmsdash.barrels.gd`, #4264). Keep Docker `web-gmsdash` for one release.

## Rollback

Remove the Custom Domain from the Worker (Settings, Domains & Routes). The zone's wildcard record then answers for the host again and points at the droplet, so there is no record to create; if a record for the exact host is left under DNS, delete it. The Docker service still answers. Sessions are host-only cookies exchanged for API tokens, so visitors stay signed in. Older Worker build: `pnpm exec wrangler rollback --env staging` (no `--env` for production).

## Observability and sign-in URLs (#3638)

Workers observability stays **on** here (unlike account, whose `/signin?returnTo=` can carry a full return address). The URLs it logs are `/auth/callback?code=`, a one-use code that is only good with this app's client secret and expires within minutes, and `/signin?returnTo=`, which for gmsdash is an in-app path and query. Neither is personal data or a usable credential after the redirect. Revisit if `returnTo` ever carries more than an in-app path and query.

## Staging journeys and Access (#3638)

The Staging Smoke journeys reach `gmspro.staging.barrels.gd` like every other staging host: Playwright sends the Cloudflare Access service token (`CF_ACCESS_CLIENT_ID`, `CF_ACCESS_CLIENT_SECRET`). The separate `CF_ACCESS_GMSDASH_*` secrets are not used and can be deleted from the `staging-e2e` environment.

## Not verified

A production deploy, the staging Worker behind its domain, R2 cache population, signed-in meteogram rendering on workerd (needs a member session), and HSTS on the Worker host.

## Secret distinctness and the Worker flag (#3329)

- The deploy check that `TRUSTED_WEB_SECRET` differs from `SECRET_KEY` and every `*_SSO_CLIENT_SECRET` (`render-env.py`) never sees a Worker's own secrets: `wrangler secret put` values are write-only and are not in GitHub. So the check is done by hand when setting them: take `TRUSTED_WEB_SECRET` from the same rendered environment value the API uses (never from `SECRET_KEY` or an SSO secret), and give this app's `*_SSO_CLIENT_SECRET` its own value from that environment. A Worker secret must never be copied from another secret. A workflow step cannot compare them without moving the secrets into GitHub, so it is not added.
- `wrangler.jsonc` sets `BARRELS_RUNTIME=workers` (production and staging). `isCloudflareWorker()` is true when either that flag or workerd's `navigator.userAgent` says Worker, so a compatibility flag that removed `navigator` cannot make the Worker trust forwarded visitor headers. Keep the variable when editing `vars`; `packages/auth` has a test that every Worker sets it.
