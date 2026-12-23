# Barrels Bookings on Cloudflare Workers: runbook

**Status:** Built. `deploy-bookings-workers.yml` deploys the staging Worker when `staging` moves (first successful run 10 Dec 2026); the production Worker and the custom domains are owner steps, so check Cloudflare for which origin serves bookings.barrels.gd (Docker `web-bookings` until the cutover)  
**Owner:** Barrels Grenada engineering (the owner runs the Cloudflare steps)  
**Last updated:** 2026-12-23  
**Issue:** #2654 (ADR-0073 phase 4), tracked with #2653

`apps/web/bookings` builds for Workers the same way Events, gmsdash and gms do. Read
[events-on-workers.md](events-on-workers.md) for the background (DNS cutover
mechanics, Sentry on workerd, known risks). This page lists what differs.

## Differences

- Workers `bookings-web` (production) and `bookings-web-staging`; R2 buckets `bookings-web-opennext-cache` and `bookings-web-staging-opennext-cache`.
- Two Worker secrets: `TRUSTED_WEB_SECRET` and `BOOKINGS_SSO_CLIENT_SECRET`, both the same values as the API (without the SSO secret sign-in answers 503, as on Docker). `TRUSTED_WEB_SECRET` also lets `@barrelsgd/auth` send the visitor's address on the sign-in hand-off redeem, so one visitor cannot use up the API's limit of 60 a minute for everyone behind Cloudflare's shared addresses; set it before cutover.
- Visitor address: `CF-Connecting-IP` on Workers only (`src/lib/visitor-headers.ts`); the Worker still sends `X-Visitor-IP` and `X-Visitor-Secret` to the API, so booking and sign-up rate limits and Turnstile checks keyed on the visitor behave as on Docker. Turnstile itself is a browser widget verified by the API; the site key is passed as a deploy variable.
- API calls go to the public hosts (`api.barrels.gd`, `auth.barrels.gd`, `account.barrels.gd`), not the Docker network.
- **Private booking links:** `/<slug>/booking/<token>`, `/reminders/stop/<token>` and `/waitlist/leave/<token>` carry a secret in the path, and Traefik turns access logs off for them. So Workers observability is off for both Workers (`"observability": { "enabled": false }`); do not turn it on, and do not add Logpush for these Workers. Cloudflare's own zone analytics still count requests by path. Realtime `wrangler tail` shows URLs while it runs: do not run it against production.
- Images: every `<Image>` is `unoptimized`, so no Images binding and no cost.
- Headers: the Report-Only CSP comes from `next.config.ts`, not Traefik. Compare `curl -sI` with the Docker host on staging before cutover.
- Not found handling for missing storefronts and booking links is done in `src/proxy.ts` (Node middleware; OpenNext marks this experimental, as for Events). Check a missing storefront answers 404.
- Workflow: `.github/workflows/deploy-bookings-workers.yml` (staging when the `staging` branch moves, production as part of the `Production Pipeline` run of a published `v*` release, behind its one `production` approval; manual run from `staging` or a tag).

## Owner steps

1. GitHub environments `staging` and `production`: secret `CLOUDFLARE_API_TOKEN`, variable `CLOUDFLARE_ACCOUNT_ID` (the Events ones if already set), variable `SENTRY_DSN_BOOKINGS` (without it the Worker reports no errors), existing `NEXT_PUBLIC_TURNSTILE_SITE_KEY` and `NEXT_PUBLIC_POSTHOG_KEY`.
2. Create the buckets:
   ```bash
   pnpm --dir apps/web/bookings exec wrangler r2 bucket create bookings-web-opennext-cache
   pnpm --dir apps/web/bookings exec wrangler r2 bucket create bookings-web-staging-opennext-cache
   ```
3. Secrets per Worker (paste when asked):
   ```bash
   cd apps/web/bookings
   pnpm exec wrangler secret put TRUSTED_WEB_SECRET --env staging
   pnpm exec wrangler secret put BOOKINGS_SSO_CLIENT_SECRET --env staging
   pnpm exec wrangler secret put TRUSTED_WEB_SECRET            # production
   pnpm exec wrangler secret put BOOKINGS_SSO_CLIENT_SECRET    # production
   ```
4. Run the workflow for staging, check `bookings.staging.barrels.gd` is covered by the staging Cloudflare Access gate, then attach the Custom Domain to `bookings-web-staging`. Check `/api/health`, the home page, a storefront, the booking form with Turnstile, a manage link, `/studio` (redirects to sign-in), sign-in, and a missing storefront (404). Check that two networks get separate rate-limit buckets at the API (same open item as Events).
4a. **Request body limit check, before the production domain is attached.** Do not attach the production domain until the released version answers 413 to an oversized request (#2351). Run the check on the staging Worker, after confirming the staging deploy run built the release commit (Actions, the `staging` run of `deploy-bookings-workers.yml`; its sha equals the tag's). Staging is behind Cloudflare Access: send the staging service token the same way the staging smoke does (`docs/env.md`, the staging Access service token row). POST a body of 2 MiB + 1 byte (`head -c 2097153 /dev/zero`) to `https://bookings.staging.barrels.gd/csp-report`; expect 413. Any other answer means the release is not the expected one: stop, do not attach. A 403 or an Access login page means the service token was not sent.
5. Production: first get the production bundle onto `bookings-web`. Setting secrets can create an empty placeholder Worker, and staging passing does not deploy production. Run the workflow for production (a published `v*` release from `main`, approved by the `production` reviewer, or a manual run from the tag) and wait for it to succeed. Only then attach the Custom Domain `bookings.barrels.gd` to `bookings-web`, at a quiet hour. Keep Docker `web-bookings` for one release.

## Rollback

Remove the Custom Domain from the Worker (Settings, Domains & Routes). The zone's wildcard record then answers for `bookings.barrels.gd` again and points at the droplet, so there is no record to create; if a record for the exact host is left under DNS, delete it. Docker `web-bookings` still answers. Sessions are host-only cookies exchanged for API tokens. Older Worker build: `pnpm exec wrangler rollback --env staging` (no `--env` for production).

## Not verified

A production deploy, the staging Worker behind its domain, R2 cache population, a real booking end to end (needs the API and a Turnstile key), sign-in and the studio on workerd, and that the staging Access gate and any narrower Access application treat the private-link paths the same.

## Secret distinctness and the Worker flag (#3329)

- The deploy check that `TRUSTED_WEB_SECRET` differs from `SECRET_KEY` and every `*_SSO_CLIENT_SECRET` (`render-env.py`) never sees a Worker's own secrets: `wrangler secret put` values are write-only and are not in GitHub. So the check is done by hand when setting them: take `TRUSTED_WEB_SECRET` from the same rendered environment value the API uses (never from `SECRET_KEY` or an SSO secret), and give this app's `*_SSO_CLIENT_SECRET` its own value from that environment. A Worker secret must never be copied from another secret. A workflow step cannot compare them without moving the secrets into GitHub, so it is not added.
- `wrangler.jsonc` sets `BARRELS_RUNTIME=workers` (production and staging). `isCloudflareWorker()` is true when either that flag or workerd's `navigator.userAgent` says Worker, so a compatibility flag that removed `navigator` cannot make the Worker trust forwarded visitor headers. Keep the variable when editing `vars`; `packages/auth` has a test that every Worker sets it.
