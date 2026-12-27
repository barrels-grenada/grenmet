# Secret rotation runbook

**Status:** Written from the repository, not yet practised. No rotation has been run from this page. Do the drill in "Order to practise" first.  
**Owner:** Barrels Grenada engineering (the steps are the repository owner's)  
**Last updated:** 2026-12-22  
**Issues:** [#2484](https://github.com/barrels-grenada/grenmet/issues/2484) (yearly reminder), [#2919](https://github.com/barrels-grenada/grenmet/issues/2919) (retired keys are accepted by the API; the deployment does not pass them through yet)

This page tells the owner how to change a secret, alone, in order, and how to check it
worked. It lists names only. It never holds a value, and you must never paste one into
an issue, a pull request, a log or a chat. The rules and the yearly schedule are in
[Environment configuration, "Secret rotation schedule"](../env.md#secret-rotation-schedule)
and [ADR-0035](../adr/0035-secrets-management.md). This page is the how.

## Read this first

- **When:** every secret on a schedule (12 months for most), on a staff or contractor
  change, and at once on any suspected leak. For a leak, rotate in the provider first,
  then in the GitHub environment secret, then redeploy (the "First 15 minutes" table in
  the [incident runbook](incident-runbook.md)).
- **Staging first, always.** Staging and production hold separate values. Never copy a
  production value into staging, and never copy one secret into another setting:
  `scripts/production/render-env.py` refuses a reused value for the secrets it checks
  and names the setting at fault, never the value.
- **GitHub secrets are write-only.** You cannot read one back. Keep the old value in your
  password manager until the new one is verified, or you cannot go back.
- **Production needs the owner's go.** The `production` environment accepts only `v*`
  release tags and has a required reviewer ([environment protection](environment-protection-setup.md)).
- **Phone at night:** do the staging step from the GitHub app or `gh` in a terminal. Provider
  consoles (DigitalOcean, Cloudflare, Resend, Sentry) work in a phone browser. Anything
  that says "offline machine" (the backup key) cannot be done from a phone.

## What exists, and what changes for people

Where a secret lives, by place:

- **GitHub environment secret** (Settings, Environments, `staging` or `production`; some
  live in a smaller environment, named in the table). `deploy.yml` reads them and
  `scripts/production/render-env.py` writes them into `runtime/.env.local` on the
  self-hosted runner host (`scripts/production/core.sh`, the render step). That file is
  rebuilt on every deploy. Never edit it by hand: the next deploy overwrites it.
- **Cloudflare Worker secret**, for the apps that run on Workers (`wrangler secret put`,
  see each `docs/operations/<app>-on-workers.md`). These values are not in GitHub, so a
  GitHub change alone does not reach them.
- **Provider dashboard**: where the value is made (DigitalOcean, Cloudflare, Resend, Sentry,
  Stripe, Google).
- **Offline with the owner**: the backup private key only.

| Class | Names | Stored in | Read by | What users see when it changes |
| --- | --- | --- | --- | --- |
| API signing key | `SECRET_KEY` | GitHub environment secret | API, worker | Short-lived access tokens stop verifying. Subscription-confirm links, bookings manage links and pending booking email codes stop working. Events QR tickets stop scanning (typed codes still work). The browser CSRF token changes. Printed janitorial QR labels stop working. The neutral page addresses shown for some Events members change; their saved addresses still open. See section 1 |
| Database passwords | `POSTGRES_USER`, `POSTGRES_PASSWORD`, `FASTAPI_DB_PASSWORD`, `<DOMAIN>_DB_PASSWORD` (`CMS`, `EREGISTER`, `JANITORIAL`, `TRANSPORT`, `WXPRODUCTS`, `WXWATCH`) | GitHub environment secret; the role password inside PostgreSQL | API, worker, prestart, CMS, weather | Wrong pair: the service cannot log in to the database, readiness fails, the site errors |
| Object storage, application | `STORAGE_ACCESS_KEY_ID`, `STORAGE_SECRET_ACCESS_KEY` (with `STORAGE_BUCKET`, `STORAGE_ENDPOINT_URL`) | GitHub environment secret; DigitalOcean Spaces access key | API, worker | Uploads and downloads fail (HTTP 403 on the bucket) until the new key is deployed |
| Object storage, backup write | `DO_SPACES_ACCESS_KEY_ID`, `DO_SPACES_SECRET_ACCESS_KEY` | `production-backup` environment (and `staging`/`production` where the deploy reads them) | `backup-database.yml`, `backup-freshness.yml`, `deploy-weather.yml`, backup scripts | Nightly backup upload fails and the freshness alert fires |
| Object storage, read-only | `DO_SPACES_READ_ACCESS_KEY_ID`, `DO_SPACES_READ_SECRET_ACCESS_KEY` | `production-backup`, `production` and `staging` environments (`docs/env.md`, `DO_SPACES_READ_*` row) | `restore-drill.yml`, `backup-stale-alert.yml`, the deploy's backup gate (list only) | The backup gate or the drill cannot list the bucket; nothing user-facing |
| Object storage, other | `MONITORING_SPACES_KEY_ID`, `MONITORING_SPACES_*`, `WIS2BOX_S3_ACCESS_KEY_ID`, `WIS2BOX_S3_SECRET_ACCESS_KEY`, `MINIO_BACKUP_ACCESS_KEY_ID`, `MINIO_BACKUP_SECRET_ACCESS_KEY` | `*-monitoring` environments; `staging`/`production` | Monitoring collector; WIS2 publishing; weather backup | Monitoring panel or weather backup goes stale |
| Registry and deploy tokens | `GITHUB_TOKEN` (automatic), `DOCKERHUB_USERNAME`, `DOCKERHUB_TOKEN`, `GHCR_MIRROR_TOKEN`, `PROMOTE_STAGING_TOKEN` | Repository secret (Docker Hub); `base-mirror`, `staging-promotion` environments | `deploy.yml` (image pull), CI builds, `mirror-base-images.yml`, `promote-staging.yml` | Nothing for users. Builds, the mirror or the daily staging promotion fail |
| Cloudflare tokens | `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_DRIFT_TOKEN`, `CLOUDFLARE_DRIFT_ZONE_ID`, `CLOUDFLARE_ORIGIN_SECRET`, `CLOUDFLARE_ORIGIN_SECRET_PREVIOUS` | `staging`/`production` environments; `cloudflare-drift`, `cloudflare-preview` environments | Workers deploy workflows, the drift check, Pages preview, Traefik origin gate | API token: Worker deploys fail. Origin secret wrong: every site answers 403 |
| Trusted-web shared secret | `TRUSTED_WEB_SECRET` | GitHub environment secret and a Worker secret on each Workers app | API; the Docker web hosts that forward the visitor address (`web-gms`, `web-mbia`, `web-events`, `web-bookings`, `docker-compose.deploy.yml`) and the Workers apps | Rate limits key on the connecting address (shared Cloudflare addresses) until both sides match |
| Turnstile keys | `TURNSTILE_SECRET_KEY`, `AUTH_TURNSTILE_SECRET_KEY` (public site keys are variables, not secrets) | GitHub environment secret; Cloudflare Turnstile widget | API | Forms and the emailed sign-in code are refused (HTTP 400, or 503 on a fail-closed path) while the keys differ |
| Web-push keys | `WEBPUSH_VAPID_PUBLIC_KEY`, `WEBPUSH_VAPID_PRIVATE_KEY`, `WEBPUSH_CONTACT` | GitHub environment | API, worker | A new pair drops existing browser alert subscriptions |
| Email provider key | `RESEND_API_KEY` | GitHub environment secret; Resend dashboard; also a Worker secret on gaa-admin | API, worker, CMS, gaa-admin Worker | No sign-in codes or alert emails |
| Resend webhook secret | `RESEND_WEBHOOK_SECRET` | GitHub environment secret; Resend dashboard | API only (`docker-compose.deploy.yml`) | Bounce webhooks answer 401 |
| Email render secret | `EMAIL_RENDER_SECRET` | GitHub environment secret only | API, worker and `web-auth` only (`docker-compose.deploy.yml`) | Email templates fail to render until both sides match |
| CAP signing key | `CAP_SIGNING_KEY`, `CAP_SIGNING_CERT`, `CAP_SIGNING_KEY_REF` | GitHub environment secret | API, worker | Alerts publish unsigned (never blocked) until set; receivers who pinned the old certificate reject new signatures |
| Sentry tokens | `SENTRY_AUTH_TOKEN`, `MONITORING_SENTRY_TOKEN` (DSNs are not secrets to rotate) | GitHub environment secret; Sentry dashboard | Image builds and release marker; monitoring collector | Source maps and release markers missing; monitoring panel stale |
| Staging Access service token | `CF_ACCESS_CLIENT_ID`, `CF_ACCESS_CLIENT_SECRET`, `PROBE_ACCESS_CLIENT_ID`, `PROBE_ACCESS_CLIENT_SECRET` | `staging`, `staging-e2e` and probe environments; Cloudflare Zero Trust | Deploy smoke, `staging-smoke.yml`, the probe runner | Staging smoke and probes fail closed (blocked by Access). Visitors are not affected |
| Backup encryption key pair | public recipient in `infra/backups/age-recipients.txt`; private key offline | Repository (public half); owner (private half) | Backup jobs encrypt with the public half; only the owner can decrypt | Nothing for users. Old backups still need the old private key |
| Covered by their own runbook | `*_SSO_CLIENT_SECRET`, `AUTH_TOTP_ENCRYPTION_KEYS`, `ORG_SECRET_ENCRYPTION_KEYS`, `PAYSLIP_HMAC_KEYS`, `EMAIL_HASH_PEPPER`, `BILLING_STRIPE_*`, `PAYMENTS_STRIPE_*`, `PAYLOAD_SECRET`, and others | see the [schedule table](../env.md#secret-rotation-schedule) | | See "Other secrets" at the end |

## The common procedure

Most classes use these five steps. Each class below adds what is special about it.

1. **Make the new value** in the provider, or locally: `openssl rand -base64 32` for a
   random string (`docs/env.md`, `TRUSTED_WEB_SECRET` and `EMAIL_HASH_PEPPER` rows). The
   helper `apps/api/fastapi/scripts/generate-secrets.sh generate` is **not** recommended:
   see "Not verified". Never write the value to a file in the repository.
2. **Keep the old value** in the password manager, labelled with the date.
3. **Set the new value** as the environment secret, staging first:
   `gh secret set NAME --env staging` (it prompts for the value, so nothing enters shell
   history; same pattern as `secrets-to-environments.md`). For a value with a newline
   risk, use `gh secret set NAME --env <env> < file` as in the `EMAIL_HASH_PEPPER` row. A value
   file goes outside the repository, on an encrypted disk, never in a synced folder
   (OneDrive and similar), is made with `umask 077`, and is deleted when you finish.
4. **Redeploy** so the file is rendered again and containers are recreated: dispatch
   **Deploy** (`deploy.yml`) for the environment, with the `image_tag` and `image_digests`
   of the release it already runs, as in
   [release runbook, "Rollback / redeploy"](release-runbook.md#rollback--redeploy).
   Staging deploys run from the `staging` branch; production from the current `v*` tag,
   with the reviewer's approval. A secret change needs a recreate, not a rebuild
   (`docs/env.md`, "Public settings at run time"). Wait for the run to finish.
5. **Verify** (class by class below) in **every** environment that holds the value, then
   **revoke the old value** in the provider.
   Record the rotation in "Record".

The deploy checks `render-env.py` rules first (no reused values, minimum lengths), then
`core.sh` waits for each container to be healthy and runs `scripts/production/smoke.mjs`.
If a run fails, read its summary: `core.sh` waits for each container to be healthy before
it retires the old one for routed services, but it can stop part-way, so check readiness
before you assume the old release is still serving.

**Standard checks after any redeploy** (from [infrastructure, health table](../infrastructure.md)):

| Environment | Liveness | Readiness |
| --- | --- | --- |
| Staging | `https://api.staging.barrels.gd/api/v1/utils/health-check/` returns `true` | `https://api.staging.barrels.gd/api/v1/utils/ready/` returns `{"status":"ready"}` |
| Production | `https://api.barrels.gd/api/v1/utils/health-check/` | `https://api.barrels.gd/api/v1/utils/ready/` |

Staging is behind Cloudflare Access, so a bare request is blocked. Do not type the Access
values on a command line: they land in shell history and the process list. Rely on the
deploy run's smoke step and the **Staging Smoke** workflow, which already send the headers
(`docs/env.md`, `CF_ACCESS_CLIENT_*` row). If you must test by hand, read the values into
the shell without echo (`read -rs CF_ID; read -rs CF_SECRET`), pass them from a file made
with `umask 077` that you delete straight after, and never paste a value into a chat.

**Going back, for any secret in the common procedure:** set the old value again
(step 3) and redeploy (step 4). If the provider already revoked the old one, you need a
new one made, so revoke the old one only after verification.

## 1. API signing key (`SECRET_KEY`)

**What it signs.** The API signs access tokens (JSON Web Tokens, HS256) with it
(`apps/api/fastapi/src/auth/utils.py`). Browser sessions use an opaque cookie that is
looked up in the database and exchanged for a short-lived access token (15 minutes,
`SESSION_ACCESS_TOKEN_EXPIRE_MINUTES`; 60 minutes for other clients,
`ACCESS_TOKEN_EXPIRE_MINUTES`, `src/auth/config.py`). The same key also derives or signs:
subscription confirm tokens (`subscriptions/service.py`), the browser CSRF token
(`auth/browser.py`), bookings manage links and email codes (`bookings/manage_link.py`,
`bookings/email_code.py`), Events ticket QR tags (`events/tickets.py`), janitorial QR
labels and report address hashes (`janitorial/work/qr.py`, `janitorial/work/problems.py`).
It does **not** sign password-reset links: the only reset token signed with it
(`generate_password_reset_token` in `auth/utils.py`) is redeemed by nothing, and real
resets use a one-time challenge (`auth/modern.py` does not use `SECRET_KEY`).

**Key id, issuer and audience (#2919).** The API accepts JWTs (access tokens and
subscription links) in two forms: today's, and a new one carrying a key id (`kid`), an
issuer bound to the environment and an audience, each checked when present
(`src/auth/signed_jwt.py`). It still issues today's form; switching to the new form is a
later release. Only `SECRET_KEY` signs. Verification also accepts the retired values listed
in `AUTH_PREVIOUS_SECRET_KEYS` (a JSON array).

**Not wired into the deployment yet.** `render-env.py`, `deploy.yml` and the deploy compose
file do not pass `AUTH_PREVIOUS_SECRET_KEYS` to the API, so setting it has no effect on
staging or production, and a rotation there is still a hard cut. That wiring is the next
slice of #2919.

**What rotating it does.** With the old value listed, JWTs signed before the deploy keep
verifying. Without it (today's deployments), they all fail at once: browsers holding a valid
session cookie should get a new access token on the next request and stay signed in
(`docs/operations/account-on-workers.md` says sessions are host-only cookies exchanged for
API tokens), apps or scripts that hold a bearer token must sign in again, and subscription
links stop working. The list covers **only** those JWTs. Either way, bookings manage links
and booking email codes issued before the deploy stop working, and printed janitorial QR
labels must be reprinted (`docs/env.md` schedule row). Events QR tokens carry a tag under
`SECRET_KEY` and are refused after a rotation ("That QR code isn't a valid ticket"); a
typed ticket code still works (`events/tickets.py`, `code_from_scan`). The CSRF token is
derived from the key, so a page loaded before the deploy may need a reload before its next
change request (`auth/browser.py`; the reload need is from the code, not from a drill).
Rotate at a quiet hour and tell staff.

**Retiring a listed key.** A listed key verifies every token type, access tokens
included, so it must not stay listed. Remove it no later than one day after the longest
confirmation-link lifetime has passed since the rotation: `SUBSCRIPTIONS_CONFIRM_TTL_DAYS`
plus one, 8 days at the default of 7. It must not stay listed after that. Unsubscribe links
have no expiry, so those the old key signed stop working when it is removed. After a
suspected leak, do not list the leaked value at all.

1. Once the deployment passes it through, first set `AUTH_PREVIOUS_SECRET_KEYS` to a JSON
   array holding the current value. Then do the common procedure on staging (steps 1 to 4)
   for `SECRET_KEY`.
2. Check `ready/` (see above). Then, on staging: sign out and sign in again; open a
   subscription-confirm link made before the deploy (it should work only if the old value
   is listed) and one made after (it should work); open a bookings manage link made before
   the deploy (it should now fail); scan an Events QR ticket made before the deploy
   (refused) and type its code (accepted).
3. Repeat on production at a quiet hour. Reprint janitorial QR labels afterwards
   (the supervisor QR endpoint, `docs/env.md` schedule row).
4. Revoke nothing: there is no provider. Keep the old value until you are sure.

**Verify:** `ready/` is `ready`, the deploy smoke is green, and a fresh sign-in works.
**Go back:** the common "going back" steps. Tokens issued under the new key then fail
the other way, so expect one more forced re-sign-in.

The same cut applies to `TRUSTED_WEB_SECRET` and `EMAIL_HASH_PEPPER` in a different
form: see sections 6 and "Other secrets". `SECRET_KEY` must differ from both
(`apps/api/fastapi/src/auth/startup_secrets.py`).

## 2. Database passwords

**Important: the repository has no script that changes a database password.** The deploy
creates each role only when it is missing and "never rotates an existing password"
(`docs/operations/storage-delivery.md`; `infra/postgres/init-databases.sh`,
`grant-api-runtime.sh`, `init-cms.sh`). Changing a password is therefore a two-sided,
manual change: the role inside PostgreSQL and the GitHub secret must change together. The
storage-delivery page calls this "separate operator-reviewed work". That means a
password change is not a drill to try first, and the exact SQL step is not written here
(see "Not verified").

Order of risk: `<DOMAIN>_DB_PASSWORD` for a small domain database, then
`FASTAPI_DB_PASSWORD` (the runtime role, `app_runtime`), then `POSTGRES_PASSWORD` (the
administrator role, used by migrations, backups and the other roles' setup). Do the
administrator password last, and never on the same day as a release.

1. Take a fresh backup first and confirm it: run **Backup Database**
   (`backup-database.yml`) or check the newest object, per
   [restore drill](restore-drill.md). Passwords do not change data, but a mistake can
   lock you out of it.
2. Staging: change the role password inside PostgreSQL (an operator action on the host),
   then set the matching secret (common step 3) in the same window, then redeploy
   (common step 4). The window between the two is an outage for that service.
3. Verify `ready/` ("App can reach Postgres", `docs/infrastructure.md`), the smoke, and one
   page that reads each affected database.
4. Production: same, at a quiet hour, with the owner at the keyboard.

**Go back:** set the previous password in PostgreSQL and in the secret, redeploy. If the
two sides are out of step and nothing starts, change the role password in PostgreSQL to
match the secret that is deployed; that is faster than redeploying.

## 3. Object-storage keys (DigitalOcean Spaces)

Three roles of key exist; never reuse one for another role. The read-only backup key
must stay read-only and limited to the backup bucket
([launch monitoring inputs, step 3](launch-monitoring-inputs.md): Limited Access, one
bucket, Read).

| Key | Secret names | Used by |
| --- | --- | --- |
| Application | `STORAGE_ACCESS_KEY_ID`, `STORAGE_SECRET_ACCESS_KEY` | API, worker (uploads, downloads) |
| Backup write | `DO_SPACES_ACCESS_KEY_ID`, `DO_SPACES_SECRET_ACCESS_KEY` | `backup-database.yml`, `backup-freshness.yml`, weather backup |
| Backup read-only | `DO_SPACES_READ_ACCESS_KEY_ID`, `DO_SPACES_READ_SECRET_ACCESS_KEY` (set in `production-backup`, `production` and `staging`: update every copy) | deploy backup gate (`BACKUP_GATE_*` in `deploy.yml`), `restore-drill.yml`, `backup-stale-alert.yml` |

1. In the DigitalOcean control panel create a new Spaces access key with the same bucket
   access as the old one (the schedule row: "same bucket access"). Keep key ID and secret
   from the same key (`docs/env.md`, storage section).
2. Set **both halves together** as environment secrets (common step 3).
3. Redeploy for the application key (common step 4). For the backup keys, no redeploy is
   needed: the workflows read the secret on their next run.
4. Verify: application key, an upload and a download of a test object on staging, and the
   worker's bucket check must not report HTTP 403 (`docs/env.md`, storage section). Backup
   write key, run **Backup Database** by hand and check the new objects (the freshness
   alert goes quiet). Read-only key, run **Restore Drill** (`restore-drill.yml`) and check
   it lists the bucket. The deploy backup gate logs a list result in the run summary.
5. Revoke the old key in DigitalOcean only after **every** environment that holds the new
   key (see the table: the read-only key sits in three) has it and each has passed its check.

**Go back:** put the old key back in the secrets (it is still valid until you revoke it).
Do not rotate the backup write key on the same day as the read-only key; if both fail you
cannot tell which one broke.

## 4. Registry and deploy tokens

- **`GITHUB_TOKEN`** is made fresh for every workflow run. `deploy.yml` uses it for
  `docker login ghcr.io` (`core.sh`). There is nothing to rotate.
- **`DOCKERHUB_TOKEN`** (with `DOCKERHUB_USERNAME`, repository level): follow step 8 of
  [secrets to environments](secrets-to-environments.md): new Public Repo Read-only token in
  Docker Hub named `grenmet-ci-readonly`, `gh secret set DOCKERHUB_TOKEN`, check a pull
  request that touches `apps/api` (the Docker Build job) and a manual
  `gh workflow run mirror-base-images.yml --ref main`, then revoke the old token.
- **`GHCR_MIRROR_TOKEN`** (`base-mirror` environment): a classic personal access token with
  only `write:packages` and `read:packages` on the bot account, 90-day expiry at most
  (`secrets-to-environments.md`, step 2). Make a new one, `gh secret set GHCR_MIRROR_TOKEN
  --env base-mirror`, run `mirror-base-images.yml`, revoke the old. Calendar the expiry.
- **`PROMOTE_STAGING_TOKEN`** (`staging-promotion` environment): a fine-grained token with
  pull requests read and write, Actions read, Metadata read
  ([staging promotion automation](staging-promotion-automation.md), "Token expired or
  missing"). Make a new one, set it, and run the promotion workflow by hand
  (`promote-staging.yml`) or wait for the next daily run.
- **Runner registration:** each self-hosted runner has its own registration token, never
  reused across hosts ([host hardening](host-hardening.md), "One runner per host, one
  environment per runner"). Removing and re-adding a runner is in that page.

**Verify:** the named workflow run is green. **Go back:** set the old token again if it is
still valid; otherwise make another.

## 5. Cloudflare tokens and the origin secret

| Secret | Environment | Purpose |
| --- | --- | --- |
| `CLOUDFLARE_API_TOKEN` | `staging`, `production` (Workers deploys); `cloudflare-preview` (Pages preview) | `deploy-*-workers.yml`, `pages-preview-deploy.yml` |
| `CLOUDFLARE_DRIFT_TOKEN`, `CLOUDFLARE_DRIFT_ZONE_ID` | `cloudflare-drift` | Read-only drift check. Its rulesets include the origin secret, so keep the token read-only, one zone, only in that environment |
| `CLOUDFLARE_ORIGIN_SECRET`, `CLOUDFLARE_ORIGIN_SECRET_PREVIOUS` | `staging`, `production` | The header Cloudflare adds and Traefik requires |

**API tokens** (`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_DRIFT_TOKEN`): create the new token in
the Cloudflare dashboard with the same permissions as the old one (Workers and R2 edit
for deploys; Zone Rulesets read, one zone, for drift), set it (common step 3, no redeploy),
run one Workers deploy workflow for staging or `cloudflare-drift.yml`, then delete the old
token in Cloudflare only after every environment that holds it (staging, production,
`cloudflare-preview`) has the new one and has passed a run. The permission list for the deploy token is described only as
"Workers and R2 edit" in the repository (`docs/operations/gmsdash-on-workers.md`); see
"Not verified". The tokens for the origin-header and cache-rule scripts are made for one
run, exported in your shell and deleted afterwards
([Cloudflare proxy runbook](cloudflare-proxy.md), "Tokens and names you need").

**Origin secret**, the documented overlap procedure
([Cloudflare proxy runbook, "Known limits and follow-ups"](cloudflare-proxy.md)):

1. Generate a new value: `openssl rand -hex 32`. It must differ from every other
   deployment secret.
2. Set the new value as `CLOUDFLARE_ORIGIN_SECRET` and the old value as
   `CLOUDFLARE_ORIGIN_SECRET_PREVIOUS` in the environment (staging first).
3. Redeploy (common step 4). Traefik now accepts both.
4. Run `python3 scripts/production/cloudflare-origin-header.py --environment <env> --apply`
   (use `--print`, then the plan without `--apply`, first). It needs three variables in
   the shell: `CLOUDFLARE_API_TOKEN` (a short-lived token, Transform Rules edit, one zone),
   `CLOUDFLARE_ZONE_ID` and `CLOUDFLARE_ORIGIN_SECRET` (the new value). Do not write them as
   `export NAME=value` (that records the value in shell history): read each one with
   `read -rs NAME; export NAME`, then `unset` all three when done, and delete the API
   token in Cloudflare. Cloudflare now sends the new value.
5. Delete `CLOUDFLARE_ORIGIN_SECRET_PREVIOUS` and redeploy again.

**Verify:** after step 4 and **before step 5**, request a few site pages and the API
`ready/` URL through Cloudflare (a browser or `curl -sI https://<host>/`; staging also needs
the Access headers, see "Standard checks") and confirm none answers 403. The daily
`cloudflare-drift.yml` run does **not** prove the secret is right: it compares against a
masked value (`ORIGIN_MASK` in `scripts/production/cloudflare-drift-check.py`), so it only
shows that the rule exists. **Go back:** until step 5, put the old value back as
`CLOUDFLARE_ORIGIN_SECRET`, re-apply the header script with the old value and redeploy.
Skipping the overlap makes every site answer 403.

## 6. Trusted-web shared secret (`TRUSTED_WEB_SECRET`)

It is a shared header secret (at least 32 characters) that web hosts send with
`X-Visitor-IP` and `X-Visitor-Secret`, so rate limits count the real visitor and not a
shared Cloudflare address (`docs/env.md`). Wrong or missing, the API ignores the headers
and keys on the connecting address; nothing breaks, limits just get coarser and session
records of a Worker app name an address of Cloudflare. It must differ from `SECRET_KEY`
and every `*_SSO_CLIENT_SECRET`.

It lives in **two places**: the GitHub environment secret (the API and the Docker web
hosts, which a deploy updates together) and a **Worker secret on
each Workers app** (`gaa-admin`, `gms`, `gmsdash`, `account`, `bookings`, `events`, `hr`,
`ops`, `admin`; see each `docs/operations/<app>-on-workers.md`). `render-env.py` cannot see
Worker secrets, so you must check distinctness by hand
([account on Workers, "Secret distinctness"](account-on-workers.md)).

1. Generate a value: `openssl rand -base64 32`. Staging first.
2. Set the GitHub environment secret and redeploy (common steps 3 and 4).
3. For each Workers app, in its app directory, as in `account-on-workers.md` step 3:
   `pnpm exec wrangler secret put TRUSTED_WEB_SECRET --env staging` (no `--env` for
   production). Use the same value.
4. Verify by a sign-in hand-off on a Workers app; there is no direct check that both sides
   match (see "Not verified").

**Go back:** put the old value back on both sides. A window where the two sides differ
is safe: limits are coarser, and session records of a Worker app name an address of
Cloudflare until the next token exchange.

## 7. Turnstile keys

`TURNSTILE_SECRET_KEY` (forms, subscribe, the Events claim) and `AUTH_TURNSTILE_SECRET_KEY`
(the emailed sign-in code) are read by `apps/api/fastapi/src/turnstile.py`. Production must
have both set; the deploy refuses to render without them, checked twice
(`render-env.py` and API startup, `docs/env.md`, `TURNSTILE_EMERGENCY_OFF` row). A check
that cannot be completed fails closed.

1. In the Cloudflare Turnstile widget settings, rotate or create a new secret for the
   widget (`docs/env.md` schedule row: "Rotate in the Cloudflare Turnstile widget
   settings, update, redeploy"). The public site key does not change if you rotate the
   secret only, so no web rebuild is needed. If you replace the whole widget, the site keys
   (`NEXT_PUBLIC_TURNSTILE_SITE_KEY`, `NEXT_PUBLIC_AUTH_TURNSTILE_SITE_KEY`, variables)
   change too and the web hosts must be redeployed.
2. Set the secret and redeploy (common steps 3 and 4).
3. Verify: submit the contact form on staging and request a sign-in code. A refusal is
   "Verification failed" (HTTP 400). `ready/` must not show `"bot_check":"emergency_off"` (`docs/infrastructure.md`).

**Go back:** only if Cloudflare still honours the old secret; otherwise rotate again.
Emergency only: production has an emergency switch, `TURNSTILE_EMERGENCY_OFF`
(`docs/env.md`); it is a last resort and the readiness answer then says `emergency_off`.

## 8. Web-push keys (VAPID)

Browser alerts for published CAP warnings use a VAPID key pair
(`apps/api/fastapi/src/push/AGENTS.md`). The public key is given to browsers when they
subscribe, so **a new pair cannot decrypt for old subscriptions**: existing subscribers
stop receiving alerts until they subscribe again. Rotate only on exposure
(`docs/env.md` schedule: "Only on exposure"). A compromised private key lets someone send
push messages as GMS to subscribers.

1. Generate: `python -m src.push.cli generate-vapid` in `apps/api/fastapi` (prints only,
   never writes a file).
2. Set `WEBPUSH_VAPID_PUBLIC_KEY` and `WEBPUSH_VAPID_PRIVATE_KEY` **together**
   (`WEBPUSH_CONTACT` is unchanged), then redeploy (common steps 3 and 4).
3. Verify: `GET /api/v1/push/vapid-public-key` answers `enabled: true` with the new public
   key. Subscribe a browser to the staging Get alerts page and publish a test alert
   in an Exercise (staging).
4. Tell GMS that subscribers must subscribe again.

**Go back:** restore both old halves and redeploy; old subscriptions work again unless
they were dropped (a 404 or 410 answer deletes a subscription, `push/AGENTS.md`).

## 9. Email provider key (Resend)

`RESEND_API_KEY` (a provider key), `RESEND_WEBHOOK_SECRET` (the Svix signing secret for
the bounce webhook) and `EMAIL_RENDER_SECRET` (an internal shared secret, also the
first drill in "Order to practise"). `RESEND_WEBHOOK_SECRET` is read by the API only. The CMS and the gaa-admin Worker also use the Resend key
(`docs/env.md`, CMS email; `gaa-admin-on-workers.md`: `RESEND_API_KEY` is a Worker secret).

1. In Resend create a new API key (for the webhook, a new signing secret). Do not delete
   the old one yet (`docs/env.md` schedule: "New key or signing secret in Resend, then the
   environment secret, redeploy, then revoke the old one").
2. Set the secret and redeploy (common steps 3 and 4).
3. gaa-admin runs on a Worker: also run `pnpm exec wrangler secret put RESEND_API_KEY
   --env staging` (and production) from `apps/web/gaa-admin`
   (`gaa-admin-on-workers.md`).
4. Verify: request a sign-in code on staging and receive it; `ready/` is `ready`. For the
   webhook, a bad signature answers 401 and the webhook must not (`docs/security.md`,
   Webhooks row); the Resend dashboard shows delivery status of the webhook.
5. Revoke the old key in Resend only after the API, the CMS and the gaa-admin Worker all
   have the new one and each has passed step 4.

**Go back:** keep the old key valid until step 5. `EMAIL_RENDER_SECRET`: generate, set,
redeploy; the API and `web-auth` both read the same deploy value, so there is no
provider and no Worker side to change.

## 10. CAP signing key

Full detail: [CAP signing key](cap-signing-key.md) and
[ADR-0089](../adr/0089-cap-xml-signing.md). Signing is off until `CAP_SIGNING_KEY` and
`CAP_SIGNING_CERT` are both set; with either missing, alerts publish unsigned, never blocked.
Use a separate key and certificate for staging.

1. On a trusted machine, outside the repository, make a new pair with the `openssl req
   -x509 ...` command in `cap-signing-key.md`, "Generate the production key". For local
   throwaway use only: `apps/api/fastapi/scripts/generate_cap_signing_key.py --out <dir>`
   (it refuses to write inside the repository). Pick a new `CAP_SIGNING_KEY_REF` label.
2. Publish the **new certificate and its SHA-256 fingerprint** on the GMS page next to the
   old one, so receivers can pin both. Keep the old certificate published until the
   longest-lived alert signed with it has expired (ADR-0089, "Key custody and rotation").
   Old snapshots keep their old signature; they are never re-signed.
3. Set `CAP_SIGNING_KEY`, `CAP_SIGNING_CERT`, `CAP_SIGNING_KEY_REF` (PEM text), staging
   first, and redeploy. A changed PEM value needs the api and worker containers
   recreated, which a deploy does (`cap-signing-key.md`).
4. Keep the **old** key and certificate (PEM files on an encrypted disk, outside the
   repository, or the password manager) until a signed test alert is checked on production the same way as step 5 (step 5 is written for staging; no separate production check is documented, so use an Exercise alert there if the CAP desk allows it, and treat that as not verified), then delete
   them and the new local key file as well; the GitHub secret now holds the key.
5. Verify on staging: publish a test alert in an Exercise and check the feed is signed
   (no "publishing unsigned" warning in the API log). The signature is verified right
   after signing (`cap-signing-key.md`).

**Go back:** set the previous key and certificate (from where step 4 says you kept them)
and redeploy. Put a calendar entry 30 days before the certificate's end date.

**If the key leaked** (ADR-0089, "Compromise"; this is a security incident, `docs/security.md`):
switch the key at once (steps 1, 2 and 3: publish the new certificate and fingerprint at once, or receivers that pin certificates will reject genuine warnings; no waiting for the overlap), make sure the api and
worker are recreated so the new key is live, **record an audit entry**, and only then tell
every verifying party directly (partners, aggregators, the WMO register contact) that the
old certificate is revoked and from when. A leaked key can sign false warnings. Do not keep
the old certificate published as trusted.

## 11. Sentry tokens

Two different tokens; never reuse one for the other
([launch monitoring inputs, step 4](launch-monitoring-inputs.md)).

- **`SENTRY_AUTH_TOKEN`** (environment secret): can write releases and upload source maps.
  Read by the image build and the post-deploy release marker (`docs/env.md`).
- **`MONITORING_SENTRY_TOKEN`** (monitoring environments): read-only Internal Integration
  named `grenmet-monitoring-read` (Project, Issue and Event, and Organization read only).

1. Make the new token in Sentry (Settings, Developer Settings, Custom Integrations;
   permissions as above), set the secret, no redeploy for the monitoring token; a
   deploy for `SENTRY_AUTH_TOKEN`.
2. Verify: the next deploy shows the release marker in Sentry; the next monitoring run
   (`monitoring-daily.yml`) reads counts.
3. Revoke the old token in Sentry only after every environment that holds it has the new
   one and passed.

The Sentry DSNs (`SENTRY_DSN_STAGING`, `SENTRY_DSN_PRODUCTION`) are identifiers sent from
browsers and servers; rotating one means a new project key in Sentry and a redeploy. No
personal data goes in Sentry (ADR-0037).

**Go back:** set the old token if still valid.

## 12. Staging Access service token

The single staging gate is Cloudflare Access; CI gets through with a service token
(`docs/env.md`, `CF_ACCESS_CLIENT_*` row; `docs/deployment.md`). It is stored in the
`staging` environment (deploy smoke) and `staging-e2e` (the Staging Smoke workflow, which
fails closed without it). The probe runner uses a separate pair, `PROBE_ACCESS_CLIENT_ID`
and `PROBE_ACCESS_CLIENT_SECRET`. Strict service-token mode is permanent: Access gives a
service token no cookie, so every request must carry the headers.

1. In Zero Trust (Access controls, Service credentials), create the new service token and
   add it to the **Service Auth policy** on the staging application (the old token
   stays valid meanwhile). The exact clicks are not written in the repository.
2. Set `CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET` in **both** `staging` and
   `staging-e2e` (common step 3). The probe pair is rotated on its own the same way.
3. Verify: run **Staging Smoke** (`staging-smoke.yml`) and look at the staging deploy
   smoke step; both must pass. A request without the headers must still be blocked
   by Access.
4. Only after both environments (and the probe pair, if rotated) pass, remove the old
   token from the policy and delete it.

**Go back:** set the old pair again before step 4.

## 13. Backup encryption key pair (age)

Every off-site database dump is encrypted with age to the public recipient in
`infra/backups/age-recipients.txt` (`.github/workflows/backup-database.yml`,
`scripts/production/age_backup.py`, `backup-core.py`). The **private** key is held offline
by the owner, never in GitHub or on a runner, so no workflow and no restore drill can
decrypt (`restore-drill.md`, "Encrypted backups"). Losing the private key loses every
encrypted backup: keep two offline copies.

**What a rotation means.** The key is a pair; rotating means adding a new public recipient
so that *new* backups can be read by a new private key. It does **not** change old backups:
each old `.age` file stays readable only with the private key it was made for. So:

- Keep the old private key until the last backup made only for it has expired (30 days
  of retention, `restore-drill.md` "Rotating the key"). Anything you keep longer than
  30 days needs it too.
- If the **old private key leaked**, rotation does not protect old backups. An attacker
  holding it and a copy of an old object can read it. Rotation protects future backups only.

Steps (owner, on an offline machine for 1 and 5):

1. Make a new age key pair: `age-keygen -o <new key file on the offline medium>`. It prints
   only the public line (starts `age1`); without `-o` it prints the private key on the
   screen. Store the private key in two offline places; copy only the public line.
2. In a pull request, **add** the new public line to `infra/backups/age-recipients.txt`
   (age encrypts to every line, so new backups are readable by both keys); for a routine
   rotation keep the old line for now. **This file is owner-merge only**: the hook
   `.claude/hooks/block-dangerous-git.mjs` lists this file as owner-only, so an
   agent cannot merge the change; the owner does. The repository is public: only a public
   recipient goes in. The same pull request also changes the public line in
   `scripts/production/backup-encryption.test.mjs`, and its description needs the
   `Security review:` line. That test demands exactly the lines of the file: in this step it
   must hold both, in the same order (`[PUBLIC_RECIPIENT, "<new public line>"]`).
3. Once the line is on `main`, the next nightly backup (`backup-database.yml`, 02:00 UTC
   with a 14:00 fallback) uses both lines. Run it by hand if you do not want to wait. The
   other backups get the line later: see "When each backup gets the new line" below.
4. Verify with the **new** private key: do the
   [monthly manual decrypt test](restore-drill.md#encrypted-backups) on a backup made
   after step 3. The key file stays on its offline medium, and no file is written. The
   scheduled drill only checks the age header, not that a key opens it, so
   this manual step is the real proof.
5. **Routine rotation:** after 30 days, when no live backup is encrypted only to the old
   key, remove the old line in a second pull request (owner-merge; the test then holds only
   the new line, and the description needs the `Security review:` line again) and retire the
   old private key per your offline policy. After a leak, follow the list below instead.

**Go back:** remove the new line (backups then use the old key again), but never after a
leak: then correct the new line. Except after a leak, never remove the old line before
step 4 succeeds with the new key. Never delete the old private key until you have decided
the old backups can go.

### After a leak of the backup key

Also when the key was only shown or pasted by mistake. Do not wait, and do not keep both
lines:

1. Make the new pair as in step 1 above and try it on a word, with exactly the line that
   goes into the pull request:
   `echo test | age -r <new public line> | age -d -i <new key file>` prints `test`.
2. **Replace** the old line in a pull request into `dev`, which the owner merges at once.
   The same pull request also changes the public line in
   `scripts/production/backup-encryption.test.mjs` (`PUBLIC_RECIPIENT`), and its description
   needs the `Security review:` line. The repository is public: the branch, the commits and
   the pull request say only "rotate the backup key", never why.
3. **Get the new line on `main`.** The nightly backup runs from `main` and reads the file
   there, so until then every new backup is still made for the leaked key. `main` takes only
   what staging ran. The fast way is a hotfix: a release that the owner calls at any time,
   with the same checks
   ([release runbook](release-runbook.md#daily-release-approval-and-the-sunday-snapshot),
   point 4). The owner starts the cut to staging with
   `gh workflow run promote-staging.yml --ref main`, and merges `staging` into `main` when
   staging is green (section 3 there; somebody must open that pull request). That is enough
   for the nightly backup. The command does nothing when the automation is off, on hold or
   stopped by a red smoke: [staging promotion](staging-promotion-automation.md#operating-it).
   Publish the release as well: the other backups need it. Leave the nightly backup on
   meanwhile: a backup for the leaked key is better than none.
4. Look at
   [the file on `main`](https://github.com/barrels-grenada/grenmet/blob/main/infra/backups/age-recipients.txt):
   the new line must be the only one that starts with `age1`. Only then start a backup:
   `gh workflow run backup-database.yml --ref main`.
5. Test that new backup with the new key, as in step 4 above. An older one opens only with
   the old key, so `FAILED` with the new key does not mean that the older backups are lost.
   If the new key fails on the new backup, correct the new line in the same way and test
   again. Never bring the old line back.
6. Backups already made for the leaked key stay readable by whoever holds that key and a
   copy of the object; rotation cannot fix that. Limit who can reach them, or delete them
   sooner than after 30 days.

### When each backup gets the new line

Every backup reads the file in the checkout that it runs from:

| Backup | It uses the new line |
| --- | --- |
| Nightly database backup (`backup-database.yml`) | As soon as the line is on `main`; it needs no release |
| Weather archives before a weather deploy (`weather-backup.py`) | From the first weather deploy of a release that has the line |
| Timers on a machine: files, Sutron, CMS media and weather (`grenmet-files-backup@`, `grenmet-weather-backup`) | When the checkout `/opt/grenmet` on that machine is at such a release. No workflow updates the file there: the operator does it by hand |
| `monitoring-maintenance.yml`, and backups started by hand (`core.sh backup`) | When `MONITORING_REVISION`, or the checkout they are started from, has the line |

Check it on each machine that has such a timer:
`grep '^age1' /opt/grenmet/infra/backups/age-recipients.txt`. After a leak it prints only the
new line.

The separate point-in-time-recovery backup uses a different key type (`WALG_PGP_KEY`,
public half on the host, private half offline) and is not yet enabled for production
([point in time recovery](pitr.md)); rotate it by the same offline rule.

## Other secrets, pointers

These have their own steps; follow them, then use the common verification.

| Secret | Where the steps are |
| --- | --- |
| `*_SSO_CLIENT_SECRET` | New value per app; redeploy the matching web host **and** the API together; Workers apps also hold their copy (`wrangler secret put <APP>_SSO_CLIENT_SECRET`). `docs/env.md`, "Apps that sign in with a Barrels account" |
| `AUTH_TOTP_ENCRYPTION_KEYS` | [Encryption key rotation](privileged-mfa.md#encryption-key-rotation): new key first, dry run, reviewed `--apply` |
| `ORG_SECRET_ENCRYPTION_KEYS` | `docs/env.md`, "Organisation secrets (PF1)": new key first, old kept until re-saved. Losing the keys makes stored organisation secrets unreadable |
| `PAYSLIP_HMAC_KEYS` | `docs/env.md`, "Payslip signing keys": add the new key id first, keep old ones while their payslips are checked |
| `EMAIL_HASH_PEPPER` | Rotating or losing it makes every stored suppression and unsubscribe hash unmatchable. Rotate only on exposure; keep a copy |
| `BILLING_STRIPE_*`, `PAYMENTS_STRIPE_*` | Roll the key in Stripe (it allows an overlap), update, redeploy. Production key must be `sk_live_` |
| `PAYLOAD_SECRET`, `CMS_DISTRIBUTION_SECRET`, `WXWATCH_INGEST_TOKEN`, `MONITORING_PROBE_TOKEN` | `docs/env.md` schedule rows: generate, update, redeploy; for the last two, update the collector or probe in the same window |
| `FIRST_SUPERUSER_PASSWORD`, `HASHED_PASSWORD`, `ADMINER_BASIC_AUTH_USERS` | Change the account password; regenerate the Traefik line with the stdin form in `docs/deployment.md` ("Generating `HASHED_PASSWORD`") (`docs/env.md` schedule) |
| `META_PAGE_ACCESS_TOKEN`, `CDSAPI_KEY`, Copernicus Marine password, `GOOGLE_CLIENT_SECRET`, `OPENSKY_CLIENT_SECRET` | New token or secret in the provider, update, redeploy, delete the old |
| `EVENTS_SCAN_SIGNING_KEY` | Own key for Scan device verification (`docs/env.md`); the API only; 32+ characters. Each Scan job's device key is derived from it, so a rotation probably makes existing Scan devices stop verifying (derivation is from `docs/env.md`; the effect is not verified) |
| `WXWATCH_RECEIVER_TOKEN` | API and the GeoNetCast receiver PC (`docs/env.md`, "Integration inputs"); change both together |
| `BETTERSTACK_API_TOKEN`, `PROBE_HEARTBEAT_URL`, `WORKER_HEARTBEAT_URL`, `BACKUP_HEARTBEAT_URL`, `MAINTENANCE_HEARTBEAT_URL` | New token or heartbeat in Better Stack, then the secret, then redeploy for those the deploy reads (`docs/env.md`, "Integration inputs": `BACKUP_HEARTBEAT_URL` is read by the backup workflow, not by `deploy.yml`). A wrong URL shows as a missed-heartbeat alert |
| `STAGING_*` and `*_CONTRACT_*` test credentials (`STAGING_E2E_EMAIL`, `STAGING_E2E_PASSWORD`, `STAGING_E2E_TOTP_SECRET`, `STAGING_ADMIN_*`, `STAGING_CONTRACT_*`, `PRODUCTION_CONTRACT_MEMBER_*`, `CONTRACT_MEMBER_*`) | Test-account passwords and authenticator seeds (`*_TOTP_SECRET`). Change the account on the app first (re-enrol its authenticator for a seed), then the secret in its environment ([secrets to environments](secrets-to-environments.md) lists which). Use throwaway accounts only |
| `CF_ACCESS_GMSDASH_CLIENT_ID`, `CF_ACCESS_GMSDASH_CLIENT_SECRET` | A Cloudflare Access service token like section 12. Which workflow reads it was not checked (see "Not verified") |
| `MONITORING_SECRET_EXPIRY_DATES` | A variable, not a secret. After rotating any credential that expires, update this list of dates, dates only (`launch-monitoring-inputs.md`, step 5); a date within 21 days counts as a fault |
| `ENVIRONMENT_SETTINGS_TOKEN`, `IMAGE_FIX_APP_PRIVATE_KEY`, `TURBO_CACHE_WRITE_TOKEN`, `TURBO_REMOTE_CACHE_SIGNATURE_KEY`, `SMOKESHOW_AUTH_KEY` | CI secrets listed in [secrets to environments](secrets-to-environments.md); steps are not written there except `DOCKERHUB_TOKEN` and `GHCR_MIRROR_TOKEN` |

## Order to practise

Practise on **staging only**, one secret per sitting, with the owner awake and nothing
being released.

1. **First drill: `EMAIL_RENDER_SECRET` on staging.** It is an internal shared secret with
   no provider and no Worker copy: the API and `web-auth` read the same deploy value
   (`infra/docker/docker-compose.deploy.yml`), so one `gh secret set` and one redeploy covers
   it, and a wrong value only breaks the email render, not sign-in sessions or data.
   It exercises the whole common procedure: generate, keep the old, set, redeploy, check
   `ready/` and the smoke, go back.
2. Second: `SECRET_KEY` on staging, to see what a hard cut does and to time it.
3. Then a staging Spaces application key (section 3), then a Turnstile secret.
4. Then the backup key pair (section 13) with a decrypt of one backup.
5. Production, in the same order, only after the staging run was clean and recorded.
6. Last, and only with a plan: database passwords (section 2).

### Record

Copy a row here for each rotation. Dates only: never a value, never a provider account
identifier. The filled-in inventory with last-rotation dates stays out of this public
repository, in `/private/` ([ADR-0035](../adr/0035-secrets-management.md), item 6); keep
this table as the format and fill it in there. Record the date in "Last rotated" of the
schedule in `docs/env.md` only if you decide the date alone is fine to show publicly.

| Date | Secret class | Environment | Who | Result (worked, rolled back, follow-up issue) |
| --- | --- | --- | --- | --- |
| | | | | |
| | | | | |
| | | | | |

## Not verified

These could not be confirmed from the repository. Do not guess; check on staging.

- **Database password change.** No repository script or SQL step changes an existing role
  password; the deploy never does. The sequence in section 2 follows from that, but the
  exact PostgreSQL command and the host access used were not checked.
- **What web-app sessions do when `SECRET_KEY` changes.** The effects on subscription,
  bookings and Events tokens come from the code (section 1). "Browser sessions survive"
  follows from the opaque-cookie design (and `account-on-workers.md`), not from a drill.
- **Provider dashboard steps.** The exact clicks in DigitalOcean (Spaces keys), Cloudflare
  (API token permissions for Workers and R2, Turnstile secret rotation, Zero Trust service
  token refresh and its expiry), Resend, Sentry, Stripe and Docker Hub were not verified
  here. Where a page in the repository has the clicks, this page links to it; otherwise it
  says so.
- **Cloudflare deploy token permissions.** The repository says only "Workers and R2 edit".
- **`TRUSTED_WEB_SECRET` match.** There is no check that a Worker's copy equals the API's;
  the Worker value is write-only. Only behaviour (a sign-in hand-off limit on the visitor)
  shows it.
- **Staging Access token** lifetime and whether a new token can be added to the policy
  alongside the old one without a gap.
- **Whether `age-keygen` is installed** where the owner works. Only `age` on the production
  runner host is documented (`backup-database.yml`). Re-encrypting old backups to a new
  key is not documented and not recommended without an offline rehearsal.
- **Production point-in-time-recovery key pair** (`WALG_PGP_KEY`) is documented as a plan;
  production does not use it yet.
- **`CF_ACCESS_GMSDASH_CLIENT_*` readers and the Scan-device effect of rotating `EVENTS_SCAN_SIGNING_KEY`.** Named in workflows and `docs/env.md`, not traced further.
- **A production check for the CAP key rotation.** Section 10 step 5 is a staging check; no production signed-alert check is documented.
- **Which runner host, user and path** hold `runtime/.env.local`. The file is rebuilt on
  every deploy, so you never edit it; its location was not looked up.

### Places the repository disagrees with itself about secrets

Fix these in the pull request that next touches the document.

- `apps/api/fastapi/scripts/generate-secrets.sh` tells you to copy secrets into a
  production `.env` file and store it on a server, and prints `RESEND_API_KEY` as if it
  could be generated. Production secrets live in GitHub environments, rendered at deploy
  (`docs/security.md`). Do not use that script for production values.
- `docs/env.md` says `TRUSTED_WEB_SECRET` is "shared by the API and visitor-forwarding web
  hosts in one deploy", but Workers apps keep their own copy outside GitHub, set by hand.
- `docs/env.md` says `SECRET_KEY` rotation invalidates janitorial QR labels and bookings
  manage links; the code also uses it for access tokens, subscription tokens, bookings
  email codes, the CSRF token and Events ticket QR tags.
- [Staging promotion automation](staging-promotion-automation.md) says `ANTHROPIC_API_KEY`
  is still a repository secret; [secrets to environments](secrets-to-environments.md)
  says it was deleted as unused.
- `docs/env.md` has a "Last rotated" column in the public repository; ADR-0035 says the
  inventory with last-rotation dates stays in `/private/`.
- `docs/env.md` says the database passwords have "No runbook yet"; this page explains why
  there is no safe script, but it still has no tested procedure.
- The schedule says `SECRET_KEY` rotation is a one-line "update, redeploy"; section 1 lists
  what else it breaks.
