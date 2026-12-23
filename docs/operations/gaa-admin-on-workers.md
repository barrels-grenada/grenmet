# GMS Admin on Cloudflare Workers: runbook

**Status:** Built, additive and off; `deploy-gaa-admin-workers.yml` deploys the staging Worker when the `staging` branch moves (first successful run 11 Dec 2026); Docker `web-gaa-admin` serves gms.barrels.gd until the owner cuts over  
**Owner:** Barrels Grenada engineering (the owner runs the Cloudflare steps)  
**Last updated:** 2026-12-23  
**Issue:** #2653 (ADR-0073 phase 3)

`apps/web/gaa-admin` (GMS Admin) builds for Workers the same way
gmsdash does. Read [gmsdash-on-workers.md](gmsdash-on-workers.md) and
[events-on-workers.md](events-on-workers.md) for the background (DNS cutover
mechanics, Sentry on workerd, known risks); this page lists what differs.

## Differences from gmsdash

- Workers `gaa-admin-web` (production) and `gaa-admin-web-staging`; R2 buckets `gaa-admin-web-opennext-cache` and `gaa-admin-web-staging-opennext-cache`.
- Three Worker secrets: `GAA_ADMIN_SSO_CLIENT_SECRET` (same value as the API; unset keeps sign-in off), `RESEND_API_KEY` (the typed env requires a non-empty value at build time and run time; the app does not send mail itself, so `build:cf` builds with the placeholder `build-only-placeholder`, as the Dockerfile does, and the Worker secret is set with `wrangler secret put` only; never export the real key in the shell) and `TRUSTED_WEB_SECRET` (same value as the API; lets the Worker send the visitor address on the sign-in hand-off).
- Vars in `wrangler.jsonc`: `AUTH_API_URL`, `AUTH_API_V1_STR`, `AUTH_APP_URL`, `CAP_DESK_URL` (the retired `/cap/*` pages redirect there; if it is unset or is the localhost default in production, `/cap/*` answers 404 instead of redirecting to localhost), `HR_APP_URL` (the HR page's link to the HR app; without it the link is not shown), `NEXT_PUBLIC_SENTRY_ENVIRONMENT`, `VISITOR_IP_PROXY_HOPS`. Not set, so the code defaults apply: no `JANITOR_APP_URL` (QR labels encode the bare area code). Set them in `wrangler.jsonc` before cutover if production uses them (`docs/env.md`, gaa-admin).
- Visitor address: on Workers `@barrelsgd/auth` takes `CF-Connecting-IP` (read on Workers only, never on Node.js) and sends it as `X-Visitor-IP` with `X-Visitor-Secret` (`TRUSTED_WEB_SECRET`), so one visitor cannot use up the API's sign-in hand-off limit for everyone behind Cloudflare. Set the secret before cutover. The `/api/*` proxy forwards no visitor address (as on Docker); staff calls are rate-limited by the API on the signed-in user.
- Observability: `wrangler.jsonc` has `observability` on, as gmsdash does. Account and bookings turn it off because tokens travel in their URLs and Workers observability logs request URLs. This app follows gmsdash (on) only if the pre-cutover check below finds no personal data in logs; otherwise set `"observability": { "enabled": false }` for both environments, as account does.
- Security headers: HSTS, nosniff, X-Frame-Options and Referrer-Policy come from `next.config.ts` (pages) and `public/_headers` (static files, which the platform serves before the Worker runs); a test keeps both equal to `baselineSecurityHeaders()`. The Report-Only CSP is sent by the app. Check with the commands in the Events runbook (item 2 and 3 of its cutover checklist) before cutover.
- The MapLibre worker (`public/maplibre-gl-worker.mjs`) is copied by `build-for-workers.mjs` before `next build`, as `pnpm build` does.
- Staging access is the Cloudflare Access gate over `*.staging.barrels.gd` (Tofu also manages an application for `gms.staging.barrels.gd`): check it covers the host before attaching the domain.
- Workflow: `.github/workflows/deploy-gaa-admin-workers.yml` (a copy of the gmsdash one: staging when the `staging` branch moves, production as part of the `Production Pipeline` run of a published `v*` release, behind its one `production` approval; manual run from `staging` or a tag). Without the Cloudflare token the deploy step fails and changes nothing. The Sentry DSN is the variable `SENTRY_DSN_GAA_ADMIN` in each GitHub environment.

## Owner steps

1. In the GitHub environments `staging` and `production`: secret `CLOUDFLARE_API_TOKEN` and variable `CLOUDFLARE_ACCOUNT_ID` (the Events ones are fine); variable `SENTRY_DSN_GAA_ADMIN` (without it the Worker reports no errors).
2. Create the buckets:
   ```bash
   pnpm --dir apps/web/gaa-admin exec wrangler r2 bucket create gaa-admin-web-opennext-cache
   pnpm --dir apps/web/gaa-admin exec wrangler r2 bucket create gaa-admin-web-staging-opennext-cache
   ```
3. Set the secrets per Worker (paste when asked; `TRUSTED_WEB_SECRET` and `GAA_ADMIN_SSO_CLIENT_SECRET` are the same values as the API's):
   ```bash
   cd apps/web/gaa-admin
   pnpm exec wrangler secret put GAA_ADMIN_SSO_CLIENT_SECRET --env staging
   pnpm exec wrangler secret put RESEND_API_KEY --env staging
   pnpm exec wrangler secret put TRUSTED_WEB_SECRET --env staging
   pnpm exec wrangler secret put GAA_ADMIN_SSO_CLIENT_SECRET   # production
   pnpm exec wrangler secret put RESEND_API_KEY                # production
   pnpm exec wrangler secret put TRUSTED_WEB_SECRET            # production
   ```
4. Pre-cutover check, on staging: open the Workers logs (dashboard, Worker, Logs) after visiting the roster, leave and HR pages, and confirm no personal data (names, staff or employee ids, HR or roster details) appears in request URLs, query strings or logged messages. If any does, turn observability off (see Differences) before attaching the production domain.
5. Deploy staging, create the Access application for `gms.staging.barrels.gd`, then add the Custom Domain to `gaa-admin-web-staging` (Cloudflare replaces the DNS record; Docker stops receiving traffic). Check `/api/health`, `/signin`, signing in, the dashboard, a CAP page, the roster, a map page (parishes drawn) and `/runtime-env.js`.
5a. **Request body limit check, before the production domain is attached.** Do not attach the production domain until the released version answers 413 to an oversized request (#2351). Run the check on the staging Worker, after confirming the staging deploy run built the release commit (Actions, the `staging` run of `deploy-gaa-admin-workers.yml`; its sha equals the tag's). Staging is behind Cloudflare Access: send the staging service token the same way the staging smoke does (`docs/env.md`, the staging Access service token row). POST a body of 26 MiB + 1 byte (`head -c 27262977 /dev/zero`) to `https://gms.staging.barrels.gd/api/v1/hr/documents`; expect 413. Any other answer means the release is not the expected one: stop, do not attach. A 403 or an Access login page means the service token was not sent.
5b. **Large request bodies, before the production domain is attached.** This Worker accepts request bodies up to 26 MiB, for HR documents. Step 5a proves the cap; it does not limit how often large bodies arrive. Before attaching `gms.barrels.gd`, add a Cloudflare WAF rule on that host that limits large requests (a rate limiting or custom rule that matches on request body size) and confirm the zone's plan offers that field and the rule shows in Security events; if the plan does not, keep the app on Docker (#2351). Checked 23 Dec 2026: Cloudflare's reference says the field `http.request.body.size` [requires an Enterprise plan](https://developers.cloudflare.com/ruleset-engine/rules-language/fields/reference/http.request.body.size/), so this step needs another control (for example uploads that go straight to object storage) or the owner's decision before the cutover.
6. Production: first get the production bundle onto `gaa-admin-web` (`wrangler secret put` can create an empty placeholder Worker), then attach the Custom Domain `gms.barrels.gd`. Keep Docker `web-gaa-admin` for one release.

## Rollback

Remove the Custom Domain from the Worker (Settings, Domains & Routes). The zone's wildcard record then answers for the host again and points at the droplet, so there is no record to create; if a record for the exact host is left under DNS, delete it. The Docker service still answers. Sessions are host-only cookies exchanged for API tokens, so staff stay signed in. Older Worker build: `pnpm exec wrangler rollback --env staging` (no `--env` for production).

## Not verified

**Checked 2026-12-11 (OpenNext 1.20.20, Next 16.5.0):** `pnpm run build:cf` succeeds and `opennextjs-cloudflare preview` with a placeholder `RESEND_API_KEY` answers `/api/health` 200, `/runtime-env.js` 200 and `/signin` and `/` 307 (sign-in redirect). The earlier `functions-config-manifest.json` 500 is gone. Without `RESEND_API_KEY` set at run time every page answers 500 ("Invalid environment variables"), which is why the secret in step 3 must be set before the first request.

Real deploy, R2 cache population, Worker bundle size against the plan limit (this is the largest app), the PDF and print routes, MapLibre and FullCalendar on workerd, signed-in pages (needs a staff session), and HSTS on the Worker host. The origin gate for Worker calls to the API passed on staging on 23 Dec 2026 with the Ops Worker (Events runbook). The address the API records for a Worker's own calls is Cloudflare's, not the visitor's (Events runbook, "Cookies, sign-in and the API").

## Secret distinctness and the Worker flag (#3329)

- The deploy check that `TRUSTED_WEB_SECRET` differs from `SECRET_KEY` and every `*_SSO_CLIENT_SECRET` (`render-env.py`) never sees a Worker's own secrets: `wrangler secret put` values are write-only and are not in GitHub. So the check is done by hand when setting them: take `TRUSTED_WEB_SECRET` from the same rendered environment value the API uses (never from `SECRET_KEY` or an SSO secret), and give this app's `*_SSO_CLIENT_SECRET` its own value from that environment. A Worker secret must never be copied from another secret. A workflow step cannot compare them without moving the secrets into GitHub, so it is not added.
- `wrangler.jsonc` sets `BARRELS_RUNTIME=workers` (production and staging). `isCloudflareWorker()` is true when either that flag or workerd's `navigator.userAgent` says Worker, so a compatibility flag that removed `navigator` cannot make the Worker trust forwarded visitor headers. Keep the variable when editing `vars`; `packages/auth` has a test that every Worker sets it.
