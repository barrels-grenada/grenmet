# Barrels Events on Cloudflare Workers: runbook

**Status:** Built. `deploy-events-workers.yml` deploys the staging Worker when `staging` moves (first successful run 10 Dec 2026); the production Worker and the custom domains are owner steps, so check Cloudflare for which origin serves events.barrels.gd (Docker `web-events` until the cutover)  
**Owner:** Barrels Grenada engineering (the owner runs the Cloudflare steps)  
**Last updated:** 2026-12-23  
**Issue:** #2652 (ADR-0073 phase 2)

The Events web app (`apps/web/events`) builds for Cloudflare Workers through
`@opennextjs/cloudflare` on Next.js 16. The Docker service `web-events` stays
as the rollback for one release. This runbook covers the secrets and
variables, deploying, the DNS cutover for staging and then production, and the
rollback. Background: [ADR-0073](../adr/0073-web-front-ends-on-cloudflare.md).

## What runs where

| Piece | Docker today | On the Worker |
| --- | --- | --- |
| Server | Node 24 container, `output: "standalone"` | Worker `events-web` (production) and `events-web-staging`, built by `opennextjs-cloudflare build` |
| Public settings (`/runtime-env.js`) | Container environment | Worker `vars` in `apps/web/events/wrangler.jsonc`; `nodejs_compat` fills `process.env`, so `env.ts` and `readPublicEnv()` are unchanged |
| API calls | `http://api:8000` on the Docker network | `https://api.barrels.gd` and `https://api.staging.barrels.gd` (`AUTH_API_URL`) |
| Secrets | Compose environment | Worker secrets (below) |
| CSP and headers | `next.config.ts` `headers()`; HSTS, nosniff, X-Frame-Options and Referrer-Policy come from Traefik | Same file also sends those four (`baselineSecurityHeaders()` in `packages/ui/src/lib/security-headers.ts`, Traefik's exact values), because a Worker has no Traefik (#3366) |
| Not-found status for a missing event | `src/proxy.ts` (Node middleware) | Same file; OpenNext bundles Node middleware, which it marks experimental (see risks) |
| Sentry | `@sentry/nextjs` | Same SDK, see "Sentry" |
| Images | `next/image` with `unoptimized` | Same; no Cloudflare Images binding, so no transformation cost |
| Incremental cache | none | R2 bucket per Worker (`NEXT_INC_CACHE_R2_BUCKET`) |
| Size | n/a | about 5.0 MB gzipped (limit 10 MB on Workers Paid) |

## Files

- `apps/web/events/wrangler.jsonc`: Worker names, vars, R2 and self-reference bindings. Top level is production; `env.staging` is staging. No routes and no custom domains: the owner adds them.
- `apps/web/events/open-next.config.ts`: R2 incremental cache and the build command.
- `apps/web/events/scripts/build-for-workers.mjs`: runs `next build`, then copies the chunks that only `instrumentation.js` uses into the standalone output. Without it the Worker answers every request with `ChunkLoadError ... server/instrumentation.js`, because OpenNext 1.20.x copies files from the standalone folder only and Next 16.4 leaves those chunks out. Remove the script when OpenNext reads them from `.next`.
- `.github/workflows/deploy-events-workers.yml`: builds and deploys (owner-merge, under `.github`).
- Scripts in `apps/web/events/package.json`: `build:cf`, `preview:cf`, `deploy:cf`.

## Owner steps before the first deploy

1. Store a Workers-deploy token as `CLOUDFLARE_API_TOKEN` in the GitHub environments `staging` and `production` (separate environment secrets), with the variable `CLOUDFLARE_ACCOUNT_ID` in each. Never a repository secret, and never widen the Pages-preview token (it lives in the `cloudflare-preview` environment). The token needs Workers and R2 edit on the account. The workflow gives it to the deploy step only, after `scripts/production/validate-ref.sh` (the same gate as `deploy.yml`) has passed.
2. Create the cache buckets once (the token has R2 edit):
   ```bash
   pnpm --dir apps/web/events exec wrangler r2 bucket create events-web-opennext-cache
   pnpm --dir apps/web/events exec wrangler r2 bucket create events-web-staging-opennext-cache
   ```
3. Set the Worker secrets, once per Worker (paste the value when asked; never put it on the command line). Use the same values as the Docker service for that environment:
   ```bash
   cd apps/web/events
   pnpm exec wrangler secret put TRUSTED_WEB_SECRET --env staging
   pnpm exec wrangler secret put EVENTS_SSO_CLIENT_SECRET --env staging
   pnpm exec wrangler secret put TRUSTED_WEB_SECRET            # production
   pnpm exec wrangler secret put EVENTS_SSO_CLIENT_SECRET      # production
   ```
   `wrangler secret put` before the first deploy offers to create the Worker; answer yes. Do the staging pair first.
4. Set the public values the deploy passes as `--var` (GitHub environment `staging` and `production`): variable `SENTRY_DSN_EVENTS` (the same DSN the Docker service uses; public by design), variable `NEXT_PUBLIC_TURNSTILE_SITE_KEY`, secret `NEXT_PUBLIC_POSTHOG_KEY` (already used by `deploy.yml`). Empty values are skipped.
5. The workflow, catalog entries and lockfile are on `dev` (owner-merged).

Secrets and variables the Worker reads (names match `docs/env.md`):

| Name | Kind | Where it comes from |
| --- | --- | --- |
| `TRUSTED_WEB_SECRET` | secret | `wrangler secret put` (same value as the API) |
| `EVENTS_SSO_CLIENT_SECRET` | secret | `wrangler secret put` (same value as the API) |
| `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_ENVIRONMENT`, `NEXT_PUBLIC_SENTRY_ENVIRONMENT`, `NEXT_PUBLIC_POSTHOG_HOST`, `AUTH_API_URL`, `AUTH_API_V1_STR`, `AUTH_APP_URL`, `VISITOR_IP_PROXY_HOPS` | var | `wrangler.jsonc` |
| `NEXT_PUBLIC_RELEASE`, `NEXT_PUBLIC_SENTRY_DSN`, `NEXT_PUBLIC_POSTHOG_KEY`, `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | var | the deploy job, `--var` |

## Deploy

Staging deploys when the `staging` branch moves. Production deploys only from a `v*` tag, behind the `production` environment's reviewer: a published release deploys it from the `Production Pipeline` run, under that run's one approval, and a manual run asks for its own. Manual run: Actions, "Deploy Events to Cloudflare Workers", from `staging` or a `v*` tag.

From a laptop (no custom domain is touched):

```bash
cd apps/web/events
pnpm run build:cf
pnpm exec opennextjs-cloudflare deploy --env staging   # Worker events-web-staging
```

Preview locally on workerd, with the staging settings:

```bash
pnpm run build:cf
pnpm exec opennextjs-cloudflare preview --env staging -- --port 3109
```

Workers have no `workers.dev` address here (`workers_dev` is off), so a deployed Worker answers only on a custom domain or route. For the first look use `wrangler dev --remote` or add the staging custom domain first (next section).

## DNS cutover

Do staging first, production only after staging passes the acceptance runbook ([events-staging-acceptance.md](events-staging-acceptance.md)).

1. Before any DNS moves, check the security headers locally (the Worker has no address of its own, `workers_dev` and `preview_urls` are off): `pnpm --filter @barrelsgd/web-events preview:cf`, then `curl -sI http://localhost:3009/` and `curl -sI http://localhost:3009/favicon.ico` (and a `/_next/static/...` file from the page source). All must show `strict-transport-security`, `x-content-type-options`, `x-frame-options` and `referrer-policy`. Pages get them from `next.config.ts`; static assets are served before the Worker runs, so they get them from `apps/web/events/public/_headers`. GMS does the same (helper plus `_headers`, #3370); its own check is in [gms-on-workers.md](gms-on-workers.md).
2. Staging: first check `events.staging.barrels.gd` is covered by the staging Cloudflare Access gate (the Worker has no password gate, so without Access staging would be open the moment the domain is attached). Then Workers & Pages, `events-web-staging`, Settings, Domains & Routes, add Custom Domain `events.staging.barrels.gd`. Cloudflare replaces the existing DNS record for that name; the Docker service stops receiving traffic at that moment.
3. Staging headers check: `curl -sI -H "CF-Access-Client-Id: $CF_ACCESS_CLIENT_ID" -H "CF-Access-Client-Secret: $CF_ACCESS_CLIENT_SECRET" https://events.staging.barrels.gd/`, and the same for `/favicon.ico` and a `/_next/static/...` file (the static file is the one that proves `_headers` works). Use the Cloudflare Access service token for this application (create one in Zero Trust, Access, Service Auth, and add a Service Auth policy to the application; keep the values in your shell, never in the repo). Without the token Access answers first and shows no app headers. All four headers must be on every response; if static paths miss them, stop before production.
4. Check: `curl -sI https://events.staging.barrels.gd/api/health`, the home page, an event page, `/dash` (redirects to sign-in), sign-in with an email code, claim a free ticket, the ICS download, `/runtime-env.js` shows the staging values.
4a. **Request body limit check, before the production domain is attached.** Do not attach the production domain until the released version answers 413 to an oversized request (#2351). Run the check on the staging Worker, after confirming the staging deploy run built the release commit (Actions, the `staging` run of `deploy-events-workers.yml`; its sha equals the tag's). Staging is behind Cloudflare Access: send the staging service token the same way the staging smoke does (`docs/env.md`, the staging Access service token row). POST a body of 2 MiB + 1 byte (`head -c 2097153 /dev/zero`) to `https://events.staging.barrels.gd/auth/logout`; expect 413. Any other answer means the release is not the expected one: stop, do not attach. A 403 or an Access login page means the service token was not sent.
5. Production (only after step 3 passes; check the headers again with `curl -sI https://events.barrels.gd/` and a `/_next/static/...` file right after the domain is attached): the same on `events-web`, Custom Domain `events.barrels.gd`. Do it at a quiet hour; the change is instant.
6. Keep the Docker `web-events` service running (and its image deployed) for one release. After a clean release a follow-up PR removes it (ADR-0073, Rollback).

## Rollback

1. Remove the Custom Domain from the Worker (Domains & Routes, delete `events.barrels.gd`).
2. The zone's wildcard record then answers for `events.barrels.gd` again and points at the droplet, so there is no record to create; if a record for the exact host is left under DNS, delete it. The Docker `web-events` service is still running and answers.
3. Sessions are host-only cookies exchanged for API tokens, so visitors stay signed in across the switch in both directions.
4. To go back to an older Worker build instead: `pnpm exec wrangler rollback --env staging` (or no `--env` for production).

## Sentry (ADR-0037)

`@sentry/nextjs` loads and initialises inside workerd, so Events keeps one SDK. Checked locally: a server error and a swallowed error (`reportError`) both reached a local listener with the same scrubbing (`[redacted]` messages, no personal data). Two differences from Docker:

- Without Node's diagnostics channel the SDK logs one warning at start ("Failed to register diagnostics-channel injection hooks") and records no automatic spans. Tracing is off for Events (`tracesSampleRate: 0`), so nothing is lost today.
- The isolate can stop once the response is sent, so `src/lib/flush-sentry.ts` asks the platform (`waitUntil`) to keep it alive until queued events are sent. It does nothing on Node.js.
- Stack frames come from the minified Worker bundle. `deploy-events-workers.yml` passes `SENTRY_AUTH_TOKEN` and `SENTRY_PROJECT` to the build, so the Sentry build plugin uploads source maps under the `sha-<commit>` release; without the token it skips the upload with a warning (#3398).

`@sentry/cloudflare` was not needed. If the Next.js SDK ever stops loading on Workers, switch to it with a custom worker entry (OpenNext "custom worker").

## Cookies, sign-in and the API

- `events_session` and the other Events cookies are host-only and set by the server with `Secure`, `HttpOnly`, `SameSite=Lax`; nothing changes on the Worker. `/auth/start` was checked locally: it redirects to the account host and sets the one-time `events_session_sso` cookie.
- The SSO callback (`/auth/callback`) redeems the code with `EVENTS_SSO_CLIENT_SECRET` through `AUTH_API_URL`, now the public API host. Not exercised end to end locally (needs a real code from the account host).
- Visitor address: on Workers `visitorAddress` (`src/lib/visitor-headers.ts`) takes `CF-Connecting-IP`, which Cloudflare sets and overwrites; it is never read on Node.js, where a visitor could forge it. Without one valid value there, no visitor address is sent. The Worker sends the address to the API as `X-Visitor-IP` with `X-Visitor-Secret` (`TRUSTED_WEB_SECRET`), so the API keys its rate limit on the visitor, not on the Worker's Cloudflare address; without the secret every visitor would share one bucket. Seen on staging on 23 Dec 2026: the connecting address the API gets for any Worker call is Cloudflare's shared Worker address (`2a06:98c0:3600::103`), also when the Worker sends `x-real-ip`; Cloudflare [documents that address](https://developers.cloudflare.com/fundamentals/reference/http-headers/) for calls that do not count as same-zone, and `global_fetch_strictly_public` routes the calls through the public front door. So only code that reads the trusted `X-Visitor-IP` pair sees the visitor. Events depends on that pair alone for its rate limits; account sessions do not read it yet (#4265). Not verified: that two networks get separate rate-limit buckets; check it before cutover.
- The origin gate ([cloudflare-proxy.md](cloudflare-proxy.md), step 5): Traefik answers 403 to a Cloudflare-address connection without `X-Barrels-Origin`. A Worker's calls to `api.barrels.gd` reach the droplet from Cloudflare addresses. Checked on staging on 23 Dec 2026 in the proxy's log: the Ops Worker's calls, sign-in hand-off included, are answered by the API and none is refused by the gate, so the Transform Rule does apply to Worker calls. If staging ever shows 403 from the API in Worker logs, the zone's Transform Rule is not applied to Worker subrequests; send the header from the Worker (a Worker secret and a header in `src/lib/api.ts`) before production.

## Caching

Pages that read the member's session (every Events page, through `getViewer`) are dynamic and answer `Cache-Control: private, no-store`, as on Docker. The R2 incremental cache is wired, but no public page is cached at the edge yet: serving signed-out pages from the cache (`cf-cache-status: HIT`, #2652 exit check) needs the public render path split from the viewer, a separate change.

## Known risks and what was not verified

- OpenNext marks Node.js middleware (`src/proxy.ts`) as experimental on Cloudflare. It works locally (a missing event answers 404 with the not-found page, an event answers 200).
- Not verified locally: signed-in pages and server actions (need a member session), the SSO callback, ticket claims, image upload, `X-Forwarded-For` behaviour behind Cloudflare, cache population to R2, `cf-cache-status`, time to first byte from Grenada before and after.
- Every Docker image build now also installs `wrangler` and `workerd` (builder stage only; nothing reaches the runtime image).

## Secret distinctness and the Worker flag (#3329)

- The deploy check that `TRUSTED_WEB_SECRET` differs from `SECRET_KEY` and every `*_SSO_CLIENT_SECRET` (`render-env.py`) never sees a Worker's own secrets: `wrangler secret put` values are write-only and are not in GitHub. So the check is done by hand when setting them: take `TRUSTED_WEB_SECRET` from the same rendered environment value the API uses (never from `SECRET_KEY` or an SSO secret), and give this app's `*_SSO_CLIENT_SECRET` its own value from that environment. A Worker secret must never be copied from another secret. A workflow step cannot compare them without moving the secrets into GitHub, so it is not added.
- `wrangler.jsonc` sets `BARRELS_RUNTIME=workers` (production and staging). `isCloudflareWorker()` is true when either that flag or workerd's `navigator.userAgent` says Worker, so a compatibility flag that removed `navigator` cannot make the Worker trust forwarded visitor headers. Keep the variable when editing `vars`; `packages/auth` has a test that every Worker sets it.
