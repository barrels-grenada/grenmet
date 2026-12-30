# Barrels HR on Cloudflare Workers: runbook

**Status:** The 22 December record shows `hr.staging.barrels.gd` attached to `hr-web-staging` behind Cloudflare Access. The v1.29.0 production Worker deploy passed on 25 December UTC. Public go-live awaits the prerequisites below.

**Owner:** Barrels Grenada engineering (the owner runs the Cloudflare steps)

**Last updated:** 2026-12-26

**Issue:** #4265 (ADR-0073 phase 3)

`apps/web/hr` builds for Workers the same way `apps/web/gaa-admin` does. Read
[gaa-admin-on-workers.md](gaa-admin-on-workers.md) for the background (DNS cutover,
Sentry on workerd, known risks). This page lists what differs.

## What is in the repo

- `apps/web/hr/body-limit-worker.mjs` (#2351): the Worker entry (`main` in `wrangler.jsonc`). It bounds request bodies on HR at 2 MiB (9 MiB on the pages that upload a document: `UPLOAD_PAGES` in `src/lib/body-limit.ts`) and hands the rest to `.open-next/worker.js`. Roll back by pointing `main` at `.open-next/worker.js`.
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

- `.github/workflows/deploy-hr-workers.yml` (#2273): builds and deploys on a `staging` push and, called by the `Production Pipeline`, on a published release, as `deploy-gmsdash-workers.yml` does. It needs `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` in each environment (optional variable `SENTRY_DSN_HR`) and never attaches a domain.
- Edge: `hr` is on the redirect rule's allowlist (`scripts/production/cloudflare-hosts.json`); the staging host has an Access application in `infra/cloudflare/tofu/staging`.

Not in this slice: the release-scope entry, a Compose service and a Traefik route (HR has no Docker service).

## Differences from gaa-admin

- Vars: `AUTH_API_URL`, `AUTH_API_V1_STR`, `AUTH_APP_URL`, `GAA_ADMIN_APP_URL` (the
  Advanced page links there: `https://gms.barrels.gd`, staging
  `https://gms.staging.barrels.gd`, as `docker-compose.deploy.yml` sets them),
  `NEXT_PUBLIC_SENTRY_ENVIRONMENT`, `BARRELS_RUNTIME`.
- Two Worker secrets: `HR_SSO_CLIENT_SECRET` (the same value as the API's; unset keeps
  sign-in off, the callback answers 503) and `TRUSTED_WEB_SECRET` (the same value as the
  API's; HR forwards the visitor address with it since #4583, see the N1 note under
  Production go-live). HR sends no mail, so there is no `RESEND_API_KEY`.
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
2. Set both secrets per Worker, before attaching a domain (paste when asked; each value is
   the API's for that environment, `HR_SSO_CLIENT_SECRET` and `TRUSTED_WEB_SECRET`, never a
   copy of another secret):
   ```bash
   pnpm exec wrangler secret put HR_SSO_CLIENT_SECRET --env staging
   pnpm exec wrangler secret put HR_SSO_CLIENT_SECRET   # production
   pnpm exec wrangler secret put TRUSTED_WEB_SECRET --env staging
   pnpm exec wrangler secret put TRUSTED_WEB_SECRET     # production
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

## Production go-live (#4265)

The 23 December decision defers the public launch. Complete the #2653 API connection repair, verify signed-in access on staging and obtain the owner's approval of the exact release. [Go-live decision](https://github.com/barrels-grenada/grenmet/issues/4265#issuecomment-7986601215)

On 22 December, `hr.barrels.gd` redirected to the homepage under the zone's
"Unbuilt and unknown hosts to the Barrels homepage" rule. The production Worker
deploy for `v1.29.0` passed on 25 December UTC. Public hostname acceptance follows the
checklist below. For the redirect rule in step 6, use an approved release tag whose host list has every live host (see step 0).
[Production Worker deploy](https://github.com/barrels-grenada/grenmet/actions/runs/51705313365/job/159837444208)

This list is the source of truth for hr and ops (`hr-on-workers.md` and
`ops-on-workers.md` carry the same order). Nothing here is run by an agent.

0. **Pre-flight after the #2653 API connection repair.**
   - Signed-in pass on `hr.staging.barrels.gd` and `ops.staging.barrels.gd` while
     `pnpm exec wrangler tail --env staging` runs in both `apps/web/hr` and `apps/web/ops` (one terminal each). Purpose: prove the
     Worker-to-API origin gate (Traefik's `X-Barrels-Origin` check,
     `cloudflare-proxy.md` origin gate row). The API must not answer 403. If it does, the
     apps need the header sent from the Worker (a Worker secret and a header in
     `src/lib/api.ts`, as `events-on-workers.md` describes) before production; that is a code
     change and a new release, so it moves the date.
   - In the same pass, check which address the API records. Both staging Workers must be
     running a build that contains this change (`addressHeaders` in `packages/auth`, #4265),
     or the check proves nothing. They also need their SSO secret and `TRUSTED_WEB_SECRET` first (`pnpm exec wrangler secret list --env staging` prints names only).
     A phone is enough:
     1. Stay on one connection (do not move between Wi-Fi and mobile data). Open
        `https://barrels.gd/cdn-cgi/trace` and note the `ip=` line: that is your address.
     2. Open `https://hr.staging.barrels.gd` and sign in, then the same on
        `https://ops.staging.barrels.gd`.
     3. Open `https://account.staging.barrels.gd/security/sessions` ("Your devices"). The grey
        line under each device reads `app · address · last active`. Read the newest rows that
        start `hr ·` and `ops ·`. Do not read the `auth` or `account` rows: those are not
        made by these two Workers.
     4. Both must show your `ip=` address. **Any other address, or none, stops the go-live:**
        report it on #4265. The API records the visitor that the Worker names, and only when
        the Worker's `TRUSTED_WEB_SECRET` equals the API's. A Cloudflare address such as
        `2a06:98c0:3600::103` means that the secret is missing or different, or that the API is
        older than this rule (27 Dec 2026). Then reload a page of each app and read both rows
        again: every token exchange writes the address.
     5. Also, from a computer: sign in once more with a header-editing extension adding
        `X-Real-IP: 203.0.113.7` and `X-Forwarded-For: 203.0.113.7` (a documentation address).
        The new row must still show your own address.
   - Production API hand-off is not 503: with `HR_SSO_CLIENT_SECRET` and
     `OPS_SSO_CLIENT_SECRET` set in the API's production environment the hand-off works
     (empty means 503, `docs/api/contracts.md` "HR"). The GitHub secret names exist in
     `production`; confirm the API container has them (`render-env.py` writes them).
   - In the approved release, check for `hr` and `ops` in
     `scripts/production/cloudflare-hosts.json`, `deploy-hr-workers.yml`,
     `deploy-ops-workers.yml`, and `HR_APP_URL`, `OPS_APP_URL` and both hosts in
     `AUTH_ALLOWED_RETURN_HOSTS` in `infra/docker/docker-compose.deploy.yml`.
   - Permissions for the test users on production: `hr.staff.read` for HR; the `opspicture`
     entitlement plus `opspicture.read` for the GAA test accounts
     (`docs/operations/ops-runbook.md`).
   - Redirect-rule plan, from the release tag's checkout, with `CLOUDFLARE_API_TOKEN` and
     `CLOUDFLARE_ZONE_ID` set. Export only the redirect rules, to a
     temporary file outside the checkout. The script replaces the whole host list and its plan does
     not name the hosts, so compare the hosts of that one rule yourself:

     ```bash
     live="$(mktemp)"
     printf 'Authorization: Bearer %s\n' "$CLOUDFLARE_API_TOKEN" | curl -fsS -H @- -o "$live" \
       "https://api.cloudflare.com/client/v4/zones/$CLOUDFLARE_ZONE_ID/rulesets/phases/http_request_dynamic_redirect/entrypoint"
     python3 scripts/production/cloudflare-redirect-rules.py --live-file "$live"
     rule='select(.description == "Unbuilt and unknown hosts to the Barrels homepage") | .expression'
     hosts() { grep -oE '"([a-z0-9-]+\.)*barrels\.gd"' | tr -d '"' | sort -u; }
     jq -er ".result.rules[] | $rule" "$live" | hosts > "$live.now"
     python3 scripts/production/cloudflare-redirect-rules.py --print | jq -er ".[] | $rule" | hosts > "$live.next"
     wc -l "$live.now" "$live.next"
     diff "$live.now" "$live.next"
     rm -f "$live" "$live.now" "$live.next"
     ```

     Both counts must be above zero; a zero means the rule was not found, so stop.

     The diff must print `> hr.barrels.gd` and `> ops.barrels.gd`. Any other line that starts with `>`
     is a host that `--apply` would open too. Accept it only when that host is already set up: the
     Cloudflare project, Worker or droplet service behind it exists, its domain is attached and
     active, and for a staging host a Cloudflare Access application covers its name. Read this in the
     dashboard: until the rule lists the host, a browser only gets the redirect to the homepage. A
     production host also needs its own approved go-live. If one is not set up, stop. A line that
     starts with `<` is a live host that the tag does not have, and `--apply` would send its
     visitors to the homepage.
     `v1.29.0` and older tags do not have `games.barrels.gd` or `bishop.staging.barrels.gd`, which
     were added by hand on 27 Dec 2026; `v1.30.0` and older tags do not have
     `babydoll.staging.barrels.gd`, added by hand the same day. Use only a tag whose
     `cloudflare-hosts.json` has all three, and any other host added by hand since.
1. **R2 buckets, before the release.** `pnpm --dir apps/web/hr exec wrangler r2 bucket create hr-web-opennext-cache`
   and `pnpm --dir apps/web/ops exec wrangler r2 bucket create ops-web-opennext-cache`
   ([R2](https://dash.cloudflare.com/?to=/:account/r2/overview)). Confirm the production
   `CLOUDFLARE_API_TOKEN` has Workers and R2 edit scope. Check: `wrangler r2 bucket list`.
2. **Sentry.** Set `SENTRY_DSN_HR` in the `production` GitHub environment so HR reports
   errors. Ops has no Sentry (`apps/web/ops/AGENTS.md`): the owner decides whether to accept
   that for day one or defer ops by a day.
3. **Release.** Cut the first release after `v1.28.1`, or a later one (it must contain their
   production deploy jobs), approve
   `production` once on the `Production Pipeline` run (the Docker deploy and every Worker), and wait for
   all to finish ([Actions](https://github.com/barrels-grenada/grenmet/actions)). Check: the
   `Worker hr` and `Worker ops` jobs green; `hr-web` and `ops-web` appear in
   [Workers](https://dash.cloudflare.com/?to=/:account/workers-and-pages).
4. **Worker secrets** (production, no `--env`): `HR_SSO_CLIENT_SECRET` and `TRUSTED_WEB_SECRET` in `apps/web/hr`;
   `OPS_SSO_CLIENT_SECRET` and `TRUSTED_WEB_SECRET` in `apps/web/ops`. Each equals the API's
   value. The two SSO secrets are unique per app; `TRUSTED_WEB_SECRET` is one value shared by
   the API and the Docker web services (`infra/docker/docker-compose.deploy.yml`), so never
   give ops its own. If the owner does not hold a value, rotate it everywhere that uses it
   together: the GitHub `production` environment, an API and Docker redeploy, and every
   Worker that holds it (account, admin, bookings, events, gaa-admin, gms, gmsdash, hr, ops); a holder
   left on the old value stops forwarding visitor addresses and its sign-ins share one bucket. Observability stays off: `"enabled": false` in both `wrangler.jsonc`, and the
   dashboard shows no request logs.
4a. **Request body limit check, before attaching.** Do not attach a domain until the released
   version answers 413 to an oversized request (#2351). The production Workers have no
   address of their own (`workers_dev` is off), so run the check on the staging Workers
   after confirming the deploy run for staging built the release commit (Actions, the
   `staging` run of `deploy-hr-workers.yml` and `deploy-ops-workers.yml`; its sha equals
   the tag's). Staging is behind Cloudflare Access: send the staging service token the same
   way the staging smoke does (`docs/env.md`, the staging Access service token row). Then:
   - HR: POST a body of 2 MiB + 1 byte (`head -c 2097153 /dev/zero`) to
     `https://hr.staging.barrels.gd/signin`; expect 413.
   - Ops: POST a body of 65 KiB + 1 byte (`head -c 66561 /dev/zero`) to
     `https://ops.staging.barrels.gd/api/picture/gaa`; expect 413.

   Any other answer means the release is not the expected one: stop, do not attach. A 403
   or an Access login page means the service token was not sent.
5. **Attach the custom domains** `hr.barrels.gd` to `hr-web` and `ops.barrels.gd` to `ops-web`
   (Worker, Settings, Domains and Routes). Visitors see no change yet: the edge still 302s.
6. **Apply the redirect rule from the release tag** (the go-live moment): check out the tag,
   export the live rules again and repeat the host comparison of step 0. Only if it removes
   no host, and every host that it adds is set up as step 0 says:
   `python3 scripts/production/cloudflare-redirect-rules.py` (plan), then `--apply`; then
   `python3 scripts/production/cloudflare-drift-check.py` exits 0.
7. **Verify** (`wrangler tail` open on both Workers):
   - `curl -s https://hr.barrels.gd/api/health` gives `{"service":"web-hr","status":"ok"}`,
     `curl -s https://ops.barrels.gd/api/health` gives `{"service":"web-ops","status":"ok"}`;
     `curl -sI https://<host>/` answers 307 to `/signin`.
   - Full sign-in through `https://auth.barrels.gd`; an organisation page loads (HR staff page,
     ops Now view); an ops non-member gets 404.
   - Security headers and the enforcing `Content-Security-Policy` header are present
     (`curl -sI`), and the browser console shows no policy violation.
   - The body limit holds on the live hosts: the 4a checks against `https://hr.barrels.gd/signin` and `https://ops.barrels.gd/api/picture/gaa` (no Access token) answer 413.
   - `wrangler tail` shows no 403 from the API.
   - A Sentry test event from HR arrives (no personal data).
   - The GMS portal's HR link lands on `https://hr.barrels.gd`.
8. **After:** Better Stack monitors on both `/api/health` URLs (free-plan slots are an owner
   decision); update the stale docs; ADR-0073 progress note (hr and ops are the first
   production Workers, ahead of phases 2 to 4; the dashboard attach is interim until the
   ADR-0083 production tofu root exists).
9. **HR notification links, once step 7 passes.** HR notifications keep their portal links
   until the feature flag `hr-app-notification-links` is on for the organisation
   (`apps/api/fastapi/src/feature_flags/keys.py`, `docs/api/hr-reference.md`). No migration
   creates it: the owner adds the row on the admin console's Flags page (Enabled on, audience
   everyone, environments `production`, with a success metric; it is checked per organisation). Then trigger one HR notification and
   check its link opens the page on `https://hr.barrels.gd`. Do this before the first
   document goes out to read and sign (#1890): the portal has no page for it. Rollback: switch the flag off
   (links go back to the portal).

Rollback, per step: 1 to 2 leave no public effect. 3: `wrangler rollback` (no `--env`).
4: delete the secret (sign-in goes to 503). 5: remove the custom domain. 6 (edge): roll back
**both** the domain **and** the allowlist entries (remove only the two names in the live rule by
hand; do not re-run the script from an older tag, which can also drop hosts such as
`games.barrels.gd`; until the rule matches `main` again the daily drift
check on `main` stays red); removing only the domain leaves the host reaching
Traefik with a 403 or 404 instead of the homepage 302.

Go-live blocker (N1), fixed in code by #4583 (released in `v1.28.1`): without `TRUSTED_WEB_SECRET`,
every HR sign-in redeem on Workers (`/auth/apps/hr/handoff/redeem`, 60 a minute, keyed by
`handoff_redeem_address` in `rate_limit.py`, which honours `X-Visitor-IP` only from a secret
holder) shares Cloudflare's connecting address, so anyone spamming the callback could lock
every member of staff out of HR sign-in. HR now forwards the visitor address as ops does,
but only when the secret is set: `TRUSTED_WEB_SECRET` must be a production Worker secret on
`hr-web` in step 4, or the blocker stands.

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
