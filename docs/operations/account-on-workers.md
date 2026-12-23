# Barrels Account on Cloudflare Workers: runbook

**Status:** Built. `deploy-account-workers.yml` deploys the staging Worker when `staging` moves (first successful run 10 Dec 2026); the production Worker and the custom domains are owner steps, so check Cloudflare for which origin serves account.barrels.gd (Docker `web-account` until the cutover)  
**Owner:** Barrels Grenada engineering (the owner runs the Cloudflare steps)  
**Last updated:** 2026-12-23  
**Issue:** #2654 (ADR-0073 phase 4), tracked with #2653

`apps/web/account` builds for Workers the same way Events, gmsdash, gms and bookings do. Read
[events-on-workers.md](events-on-workers.md) for the background (DNS cutover
mechanics, Sentry on workerd, known risks). This page lists what differs. The
app is signed-in only and holds personal data (profile, security, deletion).

## Differences

- Workers `account-web` (production) and `account-web-staging`; R2 buckets `account-web-opennext-cache` and `account-web-staging-opennext-cache`.
- Two Worker secrets: `ACCOUNT_SSO_CLIENT_SECRET` (same value as the API; unset keeps sign-in off, as on Docker) and `TRUSTED_WEB_SECRET` (same value as the API; see the visitor address below).
- **Observability is off** for both Workers (`"observability": { "enabled": false }`). An invitation token travels in `/signin?returnTo=`, and account paths and queries can carry emails and tokens. Do not turn it on, do not add Logpush, and do not run `wrangler tail` against production.
- Session cookie `account_session` is host-only and set by the server exactly as on Docker; the sign-in hand-off (`/auth/start`, `/auth/callback`) and the "Confirm it's you" step-up call the API through `AUTH_API_URL`, now the public API host. The `/api/*` browser proxy (`src/app/api/[...path]`) swaps the session for a bearer token as before.
- API calls go to the public hosts (`api`, `auth`, `bookings`, `events`, `gms` in each environment).
- **Origin:** on Workers `getRequestOrigin` (`packages/auth`) ignores `x-forwarded-host` and `x-forwarded-proto`, which the visitor controls, and uses the Host Cloudflare routed with https. `ownOrigin` (`src/lib/passkeys.ts`, the passkey `returnTo`) never reads request headers: it comes from `ACCOUNT_APP_URL`, set in the `vars` blocks of `wrangler.jsonc` (`https://account.barrels.gd`, and `https://account.staging.barrels.gd` for staging). Without it the Worker would use the localhost default and fail its production check at startup; `src/lib/wrangler-vars.test.ts` guards both values.
- Headers: a Worker bypasses Traefik, so HSTS, nosniff, X-Frame-Options and Referrer-Policy come from `baselineSecurityHeaders()` in `next.config.ts` and `public/_headers` (`src/static-headers.test.ts` keeps the file equal to the helper; `/signin` keeps its `no-referrer` rule, placed after the baseline). The CSP is set per request with a nonce by `src/proxy.ts` (Node middleware; OpenNext marks this experimental, as for Events), and the no-referrer rule for sign-in comes from `next.config.ts`. Compare `curl -sI` with the Docker host on staging before cutover.
- **Visitor address and the sign-in hand-off.** A Worker reaches the API from Cloudflare addresses shared with other sites. Without the visitor's address, one person spamming `/auth/callback` would use up the API's limit on redeeming a sign-in code (60 a minute per address, `/auth/apps/account/handoff/redeem`) for everyone and lock account sign-in out. So on Workers `@barrelsgd/auth` sends `X-Visitor-IP` (from `CF-Connecting-IP`, read on Workers only) with `X-Visitor-Secret` (`TRUSTED_WEB_SECRET`, a Worker secret, the same value as the API), and the API keys that one route's limit on the visitor when the secret matches (`handoff_redeem_address`). Other `/auth` routes keep ignoring the header, and the limit itself (60 a minute) is unchanged. Without the secret the Worker sends neither header, so set it before cutover. With or without it, a Worker never passes on the visitor's `X-Forwarded-For` or `X-Real-IP`: it sets `X-Real-IP` from `CF-Connecting-IP` (`addressHeaders`, `packages/auth`). On Docker the secret is not passed, so nothing changes there.
- Workflow: `.github/workflows/deploy-account-workers.yml` (staging when the `staging` branch moves, production as part of the `Production Pipeline` run of a published `v*` release, behind its one `production` approval; manual run from `staging` or a tag).

## Owner steps

1. GitHub environments `staging` and `production`: secret `CLOUDFLARE_API_TOKEN`, variable `CLOUDFLARE_ACCOUNT_ID` (the Events ones if already set), variable `SENTRY_DSN_ACCOUNT` (without it the Worker reports no errors), existing `NEXT_PUBLIC_POSTHOG_KEY`.
2. Create the buckets:
   ```bash
   pnpm --dir apps/web/account exec wrangler r2 bucket create account-web-opennext-cache
   pnpm --dir apps/web/account exec wrangler r2 bucket create account-web-staging-opennext-cache
   ```
3. Secrets per Worker (paste when asked). `ACCOUNT_APP_URL` is not a secret and needs no step: it is already in `wrangler.jsonc` for each Worker; change it there if the account host ever changes.
   ```bash
   cd apps/web/account
   pnpm exec wrangler secret put ACCOUNT_SSO_CLIENT_SECRET --env staging
   pnpm exec wrangler secret put TRUSTED_WEB_SECRET --env staging
   pnpm exec wrangler secret put ACCOUNT_SSO_CLIENT_SECRET   # production
   pnpm exec wrangler secret put TRUSTED_WEB_SECRET          # production
   ```
4. Run the workflow for staging, check `account.staging.barrels.gd` is covered by the staging Cloudflare Access gate, then attach the Custom Domain to `account-web-staging`. Check `/api/health`, sign-in through auth and back, the profile, security page with "Confirm it's you", a passkey add (the origin comes from `ACCOUNT_APP_URL`), a profile photo upload (6 MB limit in the proxy), and the deletion flow on a throwaway account.
4a. **Request body limit check, before the production domain is attached.** Do not attach the production domain until the released version answers 413 to an oversized request (#2351). Run the check on the staging Worker, after confirming the staging deploy run built the release commit (Actions, the `staging` run of `deploy-account-workers.yml`; its sha equals the tag's). Staging is behind Cloudflare Access: send the staging service token the same way the staging smoke does (`docs/env.md`, the staging Access service token row). POST a body of 6 MiB + 1 byte (`head -c 6291457 /dev/zero`) to `https://account.staging.barrels.gd/api/v1/profile-images/me`; expect 413. Any other answer means the release is not the expected one: stop, do not attach. A 403 or an Access login page means the service token was not sent.
5. Production: first get the production bundle onto `account-web`. `wrangler secret put` in step 3 can create an empty placeholder Worker, and staging passing does not deploy production. Run the workflow for production (a published `v*` release from `main`, approved by the `production` reviewer, or a manual run from the tag) and wait for it to succeed. Only then attach the Custom Domain `account.barrels.gd` to `account-web`, at a quiet hour. Attaching it earlier would replace the working Docker app with the placeholder. Keep Docker `web-account` for one release.

## Rollback

Remove the Custom Domain from the Worker (Settings, Domains & Routes). The zone's wildcard record then answers for `account.barrels.gd` again and points at the droplet, so there is no record to create; if a record for the exact host is left under DNS, delete it. Docker `web-account` still answers. Sessions are host-only cookies exchanged for API tokens, so people stay signed in. Older Worker build: `pnpm exec wrangler rollback --env staging` (no `--env` for production).

## Not verified

A production deploy, the staging Worker behind its domain, R2 cache population, sign-in, step-up, passkeys, photo upload and deletion on workerd (all need a member session and the API), the nonce CSP through OpenNext middleware on a signed-in page, and that two networks get separate sign-in hand-off buckets at the API with the secret set.

## Secret distinctness and the Worker flag (#3329)

- The deploy check that `TRUSTED_WEB_SECRET` differs from `SECRET_KEY` and every `*_SSO_CLIENT_SECRET` (`render-env.py`) never sees a Worker's own secrets: `wrangler secret put` values are write-only and are not in GitHub. So the check is done by hand when setting them: take `TRUSTED_WEB_SECRET` from the same rendered environment value the API uses (never from `SECRET_KEY` or an SSO secret), and give this app's `*_SSO_CLIENT_SECRET` its own value from that environment. A Worker secret must never be copied from another secret. A workflow step cannot compare them without moving the secrets into GitHub, so it is not added.
- `wrangler.jsonc` sets `BARRELS_RUNTIME=workers` (production and staging). `isCloudflareWorker()` is true when either that flag or workerd's `navigator.userAgent` says Worker, so a compatibility flag that removed `navigator` cannot make the Worker trust forwarded visitor headers. Keep the variable when editing `vars`; `packages/auth` has a test that every Worker sets it.
