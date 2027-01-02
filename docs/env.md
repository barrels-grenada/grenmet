# Environment Configuration

**Status:** Active reference  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-11

This document is the human-readable reference for supported environment variables
in the Grenmet monorepo: what each variable does, where it is supplied, and which
service reads it. Typed settings modules, Compose files, and deployment workflows
remain the executable source of truth and must be updated together with this guide.

For one generated table of every variable the code reads (who reads it, whether it is a
secret, where it is required and its default), see [env-reference.md](env-reference.md).
It is built from the settings classes and `env.ts` modules by
`node scripts/docs/env-reference.mjs`, and CI fails when it is out of date.

For the current staging/production integration inventory, repeatable metadata audit
and provider setup steps, see [Integration readiness](operations/integration-readiness.md).

---

## Public settings at run time

The web images are the same for staging and production (build once, promote by
digest; see [release runbook](operations/release-runbook.md#build-once-promote-by-digest)),
and thirteen public settings are read when the app runs, not when the image is built (the two PostHog names are under Exceptions below): `NEXT_PUBLIC_SITE_URL`,
`NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_ENVIRONMENT`, `NEXT_PUBLIC_SENTRY_DSN`,
`NEXT_PUBLIC_SENTRY_ENVIRONMENT`, `NEXT_PUBLIC_RELEASE`,
`NEXT_PUBLIC_TURNSTILE_SITE_KEY`, `NEXT_PUBLIC_AUTH_TURNSTILE_SITE_KEY` (auth app only) and the three cookieless funnel settings
`NEXT_PUBLIC_FUNNEL_ANALYTICS_KEY`, `NEXT_PUBLIC_FUNNEL_ANALYTICS_HOST` and `NEXT_PUBLIC_FUNNEL_ANALYTICS_ENABLED` (see [Funnel analytics](#funnel-analytics-bookings-events-account)).

- **Server code** reads them with `readPublicEnv(key)` from
  `@barrelsgd/ui/lib/public-env` (each app's `env.ts`, `instrumentation*.ts` and
  `sentry.*.config.ts` do). It looks the key up dynamically in the process
  environment, so Next.js cannot inline it. Never write
  `process.env.NEXT_PUBLIC_<name>` for these keys in app code.
- **The browser** gets them from `/runtime-env.js`, served by each app's
  `src/app/runtime-env.js/route.ts` (dynamic, allow-listed keys only, escaped) and
  loaded before hydration by `<PublicEnvScript />` in the root layout. In the
  browser `readPublicEnv` reads that file's values; `onPublicEnv(callback)` waits
  for them (browser Sentry initialisation does).
- **Where the values come from.** `infra/docker/docker-compose.deploy.yml` passes
  them to every web container; `deploy.yml` and `render-env.py` supply the
  Turnstile key from the GitHub environment variable
  `NEXT_PUBLIC_TURNSTILE_SITE_KEY`. Changing a setting needs a redeploy, not a rebuild.
- **Caching.** `/runtime-env.js` may be cached for up to 60 seconds (browser and
  Cloudflare; the CAP app excludes it from the public-page edge cache rule), so a
  change reaches browsers within a minute of the redeploy.
- **Proxies.** An app whose proxy guards every path (admin, bookings, gmsdash,
  gaa-admin) must let `/runtime-env.js` through.
- **Exceptions.** Elections (Cloudflare Pages) is not part of the shared images and keeps
  build-time settings. `NEXT_PUBLIC_POSTHOG_KEY` and `NEXT_PUBLIC_POSTHOG_HOST` are
  run-time for bookings, events, account and Signal (#2637), served through
  `/runtime-env.js`.
  `scripts/guardrails/runtime-env.test.mjs` lists the apps that must serve the
  script and the one exception.
- **Still build-time.** Pages prerendered at build keep the build's site address in
  their `metadataBase` links; the report-only CSP policy in `next.config.ts`
  and source-map upload also use build arguments in `build-web-images.yml`.
- **Check after a deploy.** `/runtime-env.js` on each app shows that environment's
  site, API, environment, Sentry and Turnstile values.

## Funnel analytics (bookings, events, account)

Cookieless PostHog events for the signed-in funnels (`@barrelsgd/ui/lib/funnel-analytics`).
They are sent with `fetch` to `<host>/capture/`, with no cookie, no web storage
and no SDK. Only ids and enums are sent (ADR-0037): organisation slug, service
id, listing id, page name and the step. Names, emails, phone numbers and free
text are never sent.

- `NEXT_PUBLIC_FUNNEL_ANALYTICS_KEY`: the PostHog project key (public, not a
  secret). **Unset means off.** The value must look like a project key.
- `NEXT_PUBLIC_FUNNEL_ANALYTICS_HOST`: `https://us.i.posthog.com` (default) or
  `https://eu.i.posthog.com`. Any other host switches collection off.
- `NEXT_PUBLIC_POSTHOG_KEY` / `NEXT_PUBLIC_POSTHOG_HOST`: the production names
  (#2637). The funnel module reads them when the `FUNNEL_ANALYTICS` names are
  unset; the `FUNNEL_ANALYTICS` names win when both are set.
  `docker-compose.deploy.yml` passes both to web-bookings, web-events and web-account
  at run time, so no image rebuild is needed. Signal reads them from its Pages build variables.
- `NEXT_PUBLIC_FUNNEL_ANALYTICS_ENABLED`: the kill switch. `false`, `0`, `off`
  or `no` (any case) turn collection off even when a key is set. Any other value
  leaves it on.
- **Production only, enforced in code.** Collection runs only when
  `NEXT_PUBLIC_ENVIRONMENT=production` and the page is on `barrels.gd` or a
  subdomain of it without a `staging` label. Staging, localhost and preview hosts
  send nothing even with a key set.
- Browsers with Do Not Track (`1` or `yes`) or Global Privacy Control send nothing.
- The three settings are read at run time through `/runtime-env.js` like the
  other public settings. `infra/docker/docker-compose.deploy.yml` does not pass
  the `FUNNEL_ANALYTICS` names; deployed apps get the key and host through the
  `NEXT_PUBLIC_POSTHOG_*` names above (`deploy.yml` reads the secret
  `NEXT_PUBLIC_POSTHOG_KEY` and the variable `NEXT_PUBLIC_POSTHOG_HOST`).
- GA4 and the consent-gated PostHog provider on public sites are separate. The
  provider reads `NEXT_PUBLIC_POSTHOG_KEY` and `NEXT_PUBLIC_POSTHOG_HOST` at run
  time and starts only after a visitor accepts, on production hosts (#2637). Set the key only in production. Staging and previews must stay
  without it, as the production-only browser analytics policy requires (see
  `docs/operations/analytics-monitoring.md`).

## Local dev setup (one-time)

Two env files are required by `pnpm start`: one for shared infrastructure
(Postgres, Adminer) and one for FastAPI. App-specific files are needed only when
running those apps locally.

```bash
# 1. Shared infrastructure
cp infra/docker/.env.local.example   infra/docker/.env.local

# 2. FastAPI backend
cp apps/api/fastapi/.env.local.example  apps/api/fastapi/.env.local

# 3. Next.js apps with committed examples (copy only the apps you run)
cp apps/web/auth/.env.local.example         apps/web/auth/.env.local
cp apps/web/gaa-admin/.env.local.example    apps/web/gaa-admin/.env.local
cp apps/web/cms/.env.local.example          apps/web/cms/.env.local
cp apps/web/docs/.env.local.example         apps/web/docs/.env.local
cp apps/web/gms/.env.local.example          apps/web/gms/.env.local
cp apps/web/signal/.env.local.example       apps/web/signal/.env.local
cp apps/web/account/.env.local.example      apps/web/account/.env.local
cp apps/web/admin/.env.local.example        apps/web/admin/.env.local
cp apps/web/gmsdash/.env.local.example      apps/web/gmsdash/.env.local
cp apps/web/bookings/.env.local.example     apps/web/bookings/.env.local
cp apps/web/cap/.env.local.example          apps/web/cap/.env.local
cp apps/web/commit/.env.local.example       apps/web/commit/.env.local
cp apps/web/events/.env.local.example       apps/web/events/.env.local
cp apps/web/gaa/.env.local.example          apps/web/gaa/.env.local
cp apps/web/hr/.env.local.example           apps/web/hr/.env.local
cp apps/web/mbia/.env.local.example         apps/web/mbia/.env.local

# 4. Scanner PWA (Vite; the API address is baked in at build time)
cp apps/pwa/printix/.env.local.example      apps/pwa/printix/.env.local

# 5. Scrapy collector (optional — only if using the Scrapy pipeline)
cp scripts/scrapy-wxwatch/.env.local.example  scripts/scrapy-wxwatch/.env.local
```

Then fill in real secret values where the examples say `changethis` or leave a
value empty. Values in the examples are placeholders; never commit a populated
copy (every real `.env.local` is git-ignored).

The other web apps (elections, babydoll, barrels) have no committed example
because every setting has a working local default; each app's section below lists the optional overrides, for example the
`*_SSO_CLIENT_SECRET` that turns its sign-in on. Empty values in a FastAPI
`.env.local` count as unset (`env_ignore_empty`), so a blank placeholder is safe.

The examples are checked by hand against the code, not by a script: when you add
a setting to a typed env module or a FastAPI `Settings` class, add it to the
matching example and to this guide in the same change.

---

## Env file → service mapping

| Env file | Read by | Docker flag |
|---|---|---|
| `infra/docker/.env.local` | `infra/docker/docker-compose.yml` (Postgres, Adminer, tools) | `--env-file infra/docker/.env.local` |
| `apps/api/fastapi/.env.local` | `apps/api/fastapi/docker-compose.yml` (FastAPI container) | `--env-file apps/api/fastapi/.env.local` |
| `apps/web/<app>/.env.local` | Next.js development server (`pnpm dev`) | N/A |
| `scripts/scrapy-wxwatch/.env.local` | wxwatch crawler and database pipeline | N/A |
| `infra/docker/staging.env` | Staging non-secret deploy configuration | First `--env-file` in deploy workflow |
| `infra/docker/production.env` | Production non-secret deploy configuration | First `--env-file` in deploy workflow |
| Runtime `infra/docker/runtime/.env.local` | Deploy-only secrets and derived database URLs | Second `--env-file`; generated and deleted by CI |

> **Why two Docker files?** The infra compose needs database provisioning variables (`WXWATCH_DB_NAME`, `APP_DB_USER`, `ADMINER_DESIGN`) that don't belong in the FastAPI env. Sharing one file caused infra variables to be sourced from the wrong place.

---

## Variable reference

### Shared infrastructure (`infra/docker/.env.local`)

Read by `infra/docker/docker-compose.yml` only. FastAPI variables do **not** belong here.

Every variable has a default in the Compose file (`changethis` for passwords), so
the file is only needed to change a name or password. The `*_DB_*` triples must
match the database URLs in `apps/api/fastapi/.env.local` (and `DATABASE_URL` in
`apps/web/cms/.env.local` for the CMS).

| Variable | Purpose |
|---|---|
| `POSTGRES_USER` | Root Postgres superuser (the example sets `postgres`; compose default `app`) |
| `POSTGRES_PASSWORD` | Root Postgres password |
| `POSTGRES_DB` | Bootstrap database Postgres creates first; keep `postgres` (the compose default). Never an application database: `init-databases.sh` refuses one the entrypoint created (#2969) |
| `APP_DB_NAME` | Database name for FastAPI app (must match `POSTGRES_DB` in `apps/api/fastapi/.env.local`) |
| `APP_DB_USER` | Database user for FastAPI app (must match `POSTGRES_USER` in FastAPI file) |
| `APP_DB_PASSWORD` | Password for the FastAPI app DB user |
| `WXWATCH_DB_NAME` | Database name for wxwatch app |
| `WXWATCH_DB_USER` | Database user for wxwatch |
| `WXWATCH_DB_PASSWORD` | Password for the wxwatch DB user |
| `WXPRODUCTS_DB_NAME` | Database name for wxproducts app |
| `WXPRODUCTS_DB_USER` | Database user for wxproducts |
| `WXPRODUCTS_DB_PASSWORD` | Password for the wxproducts DB user |
| `JANITORIAL_DB_NAME` | Database name for the janitorial cleaning-spec catalogue |
| `JANITORIAL_DB_USER` | Database user for janitorial |
| `JANITORIAL_DB_PASSWORD` | Password for the janitorial DB user |
| `TRANSPORT_DB_NAME` | Database name for the staff transportation timetable |
| `TRANSPORT_DB_USER` | Database user for transport |
| `TRANSPORT_DB_PASSWORD` | Password for the transport DB user |
| `TRANSPORT_OFFICE_PHONE` | The number the Bus phone app offers to call; unset shows no call button. Set by whoever runs the environment |
| `TRANSPORT_LATE_START_MINUTES` | Minutes after its departure when a bus run that has not started counts as late (default 10) |
| `TRANSPORT_UNDO_MINUTES` | Minutes in which a stop mark, a check-in or the end of a bus run can be taken back (default 5) |
| `TRANSPORT_PEOPLE_REMOVAL_ENABLED` | Switches on the nightly removal of riders and drivers from old bus runs; the runs stay (default off). The worker reads it; to switch it on, add the line to `infra/docker/<environment>.env` |
| `TRANSPORT_PEOPLE_RETENTION_DAYS` | Days after the service date that a bus run names its riders and driver once that removal is on (default 90, at least 30) |
| `EREGISTER_DB_NAME` / `EREGISTER_DB_USER` / `EREGISTER_DB_PASSWORD` | Database, user and password for the eRegister manual observation register |
| `AWC_CROSSCHECK_ENABLED` | Advisory METAR cross-check against the Aviation Weather Center (#2424). Default `true`; `false` stops the worker job and every request. Results never change an official product |
| `AWC_BASE_URL`, `AWC_TIMEOUT_SECONDS`, `AWC_CACHE_SECONDS`, `AWC_HOURS` | Free keyless AWC data API base (default `https://aviationweather.gov/api/data`), request timeout (default 10 s), Redis cache of the payload (default 600 s) and hours requested per run (default 3) |
| `CMS_DB_NAME` / `CMS_DB_USER` / `CMS_DB_PASSWORD` | Database, user and password for the Payload CMS (defaults `gms_cms` / `gms_cms` / `changethis`; created by `infra/postgres/init-cms.sh`) |
| `ADMINER_DESIGN` | Adminer UI theme (e.g. `pepa-linha-dark`) |

### FastAPI backend (`apps/api/fastapi/.env.local`)

Weather database migrations run with
`uv run --frozen --package fast-back alembic -c src/wxproducts/alembic.ini upgrade head`
from `apps/api/fastapi`. Set `WXPRODUCTS_DB_NAME` when the database name differs
from `wxproducts` (local/production) or `wxproducts_staging` (staging). The runner
rejects the main application database and mismatched target names. Local prestart
migrates weather when its URL is configured; staging/production require it.
The separate migration configuration is packaged under `src/wxproducts`, so both
the API image and the local source mount contain the same migration assets.


| Variable | Purpose |
|---|---|
| `ENVIRONMENT` | One of `local`, `staging`, `production` |
| `PROJECT_NAME` | Human-readable title shown in API docs |
| `FRONTEND_HOST` | Client origin used in CORS and emails |
| `API_V1_STR` | API version prefix (default: `/api/v1`) |
| `BACKEND_CORS_ORIGINS` | Comma-separated or JSON array of allowed origins. The static Barrels site calls the API from the browser (contact and newsletter forms), so production lists `https://barrels.gd` and `https://www.barrels.gd`, and the Scanner (`https://scan.barrels.gd`) is listed too. The browser-only apps (Scanner, Shop Keeper, Salesbus, Janitor) are listed per environment in `infra/docker/production.env` and `infra/docker/staging.env`: each file names its own hosts and never the other environment's (`tests/test_browser_app_cors.py`). Origins are exact; a `*.pages.dev` preview address is never listed. Staging has no Barrels site origin yet; add one when it exists |
| `SECRET_KEY` | JWT signing secret — generate with `openssl rand -base64 32` |
| `AUTH_PREVIOUS_SECRET_KEYS` | Secret, API. JSON array of retired `SECRET_KEY` values that still verify the JWTs they signed (access tokens, subscription links); only `SECRET_KEY` signs (#2919). Default empty: only `SECRET_KEY` verifies. Each value needs 32 or more characters outside local. Not yet passed through by the deploy; see [secret rotation, section 1](operations/secret-rotation.md) |
| `ACCESS_TOKEN_EXPIRE_MINUTES` | Legacy bearer-token lifetime in minutes (default: `60`) |
| `SESSION_ACCESS_TOKEN_EXPIRE_MINUTES` | Cookie-session access-token lifetime (default: `15`) |
| `SESSION_EXPIRE_DAYS` | Absolute lifetime of an ordinary session, from original sign-in; refresh never extends it (default: `30`) |
| `SESSION_IDLE_DAYS` | Idle timeout of an ordinary session (default: `14`) |
| `SESSION_PRIVILEGED_ABSOLUTE_HOURS` | Absolute lifetime of a staff, admin or CMS session (default: `12`) |
| `SESSION_PRIVILEGED_IDLE_MINUTES` | Idle timeout of a staff, admin or CMS session; a staff app is then locked until a quick unlock (default: `60`, ADR-0086) |
| `SESSION_REUSE_GRACE_SECONDS` | A rotated session secret replayed within this many seconds is treated as a retry (two tabs, a lost response) and gets a plain 401; a later replay ends the whole session chain (default: `30`, #2193) |
| `PASSKEY_RP_ID` | Passkey relying party ID: the registrable domain the auth site runs on (`barrels.gd`; `localhost` locally). Empty (default) turns passkeys off. A passkey only works for this domain (#3092) |
| `PASSKEY_ORIGIN` | The one origin allowed to register and use passkeys: the auth site, such as `https://auth.barrels.gd`. Matched exactly, never widened. Empty (default) turns passkeys off |
| `PASSKEY_RP_NAME` | Relying party name shown by the browser or device when it asks for a passkey (default `Barrels`) |
| `BROWSER_SESSION_COOKIE_NAME` | GMS Admin's session cookie, read by the cookie-authenticated routes (default `admin_session`); must match gaa-admin's `ADMIN_SESSION_COOKIE_NAME` |
| `GAA_ADMIN_APP_URL` / `CMS_APP_URL` | Public URLs of the staff apps for single sign-on callbacks (ADR-0017). Defaults `http://localhost:3001` / `http://localhost:3006`. The HR web app (`apps/web/hr`) also reads `GAA_ADMIN_APP_URL` for its Advanced page links: set it to the portal origin on the deployed HR service, never the localhost default |
| `GMS_SITE_URL` (`apps/web/ops`) | The weather site, for the public page of each public weather warning on the Now view (default `https://weather.barrels.gd`). Set in `apps/web/ops/wrangler.jsonc` |
| `OPS_APP_URL` / `OPS_SSO_CLIENT_SECRET` | Operations picture desk (`apps/web/ops`, registry key `ops`, staff scope: it reads organisation routes, which refuse app-scoped tokens). Default URL `http://localhost:3044`. Empty secret (the default) keeps the desk's sign-in off. Deployed (#4265): `docker-compose.deploy.yml` sets `OPS_APP_URL=https://ops.${BASE_DOMAIN}` on the API and on the `worker` (notices about an operations log keep their link only when the worker knows that origin) and passes the optional GitHub environment secret `OPS_SSO_CLIENT_SECRET` through `deploy.yml` and `render-env.py`; set a distinct value per environment |
| `CAP_APP_URL` / `CAP_SSO_CLIENT_SECRET` | CAP warning desk (`apps/web/cap`, pages under `/desk`, registry key `cap`, staff scope: ordinary staff tokens, so `/api/v1/cap/*` permissions apply). Default URL `http://localhost:3010`. Empty secret (the default) keeps the desk's sign-in off; the public alert pages are unaffected. Deployment sets the URL to `https://cap.${BASE_DOMAIN}` and passes the GitHub environment secret `CAP_SSO_CLIENT_SECRET` |
| `HR_APP_URL` / `HR_SSO_CLIENT_SECRET` | Barrels HR (registry key `hr`, staff scope). Default URL `http://localhost:3016`. Set the deployed origin to `https://hr.${BASE_DOMAIN}` and configure the matching secret on the API and HR web server. An empty secret disables handoff and redeem with HTTP 503. Deployed (#4265): the API compose service sets `HR_APP_URL=https://hr.${BASE_DOMAIN}`, passes the optional GitHub environment secret `HR_SSO_CLIENT_SECRET` through `deploy.yml` and `render-env.py`, and gives the same URL to `web-gmsadmin` and the `worker` (notification emails keep an HR app link only when the worker knows that origin) |
| `TRUSTED_WEB_SECRET` / `VISITOR_IP_PROXY_HOPS` (`apps/web/hr`) | Worker only (not passed to the Docker service): the visitor-address pair, so the API keys the sign-in hand-off limit (`/auth/apps/hr/handoff/redeem`) on the visitor (`CF-Connecting-IP`, read on Workers only) and not on shared Cloudflare addresses. `TRUSTED_WEB_SECRET` is a Worker secret, the same value as the API's (32+ characters); the hops value is set in `wrangler.jsonc` (1). Without the secret every HR sign-in shares one 60-a-minute bucket |
| `BARRELS_ADMIN_APP_URL` / `BARRELS_ADMIN_SSO_CLIENT_SECRET` | Barrels control plane (`apps/web/admin`, registry key `barrels-admin`, superusers only). Default URL `http://localhost:3012`. Empty secret (the default) leaves the app out of single sign-on; deployment sets the URL to `https://admin.${BASE_DOMAIN}` and passes the GitHub environment secret `BARRELS_ADMIN_SSO_CLIENT_SECRET` (docs/deployment.md, "Admin host move") |
| `GAA_ADMIN_SSO_CLIENT_SECRET` / `CMS_SSO_CLIENT_SECRET` | Secrets the staff apps present to redeem single sign-on codes; at least 32 characters (`openssl rand -base64 32`). Required GitHub environment secrets in staging and production, set to the same value in the matching web app. Empty locally switches single sign-on off for that app |
| `LOGIN_MAX_FAILED_ATTEMPTS` | Failed password sign-ins to one account from one client address before that address is locked out of it; also the limit for password proofs inside a signed-in session (default: `5`) |
| `LOGIN_MAX_FAILED_ATTEMPTS_PER_ACCOUNT` | Failed sign-ins to one account from any address before the account is locked everywhere; must be at least `LOGIN_MAX_FAILED_ATTEMPTS` (default: `10`, the old account-wide value) |
| `LOGIN_LOCKOUT_SECONDS` | Lockout duration; the lock expires on its own (default: `900`) |
| `LOGIN_FAILURE_WINDOW_SECONDS` | Window used to count failed logins (default: `900`) |
| `FIRST_SUPERUSER` | Bootstrap admin email |
| `FIRST_SUPERUSER_PASSWORD` | Bootstrap admin password |
| `POSTGRES_SERVER` | DB host: `grenmet-postgres` in local Compose, `db` in deploy Compose, or `host.docker.internal` from the agent devcontainer |
| `POSTGRES_PORT` | DB port (default: `5432`) |
| `POSTGRES_DB` | FastAPI database name (matches `APP_DB_NAME` in infra file) |
| `POSTGRES_USER` | FastAPI DB user (matches `APP_DB_USER` in infra file) |
| `POSTGRES_PASSWORD` | FastAPI DB password (matches `APP_DB_PASSWORD` in infra file) |
| `DB_POOL_SIZE` / `DB_MAX_OVERFLOW` | Main async pool only, per API or worker process (defaults `5` / `10`). eRegister, janitorial and transport each keep SQLAlchemy’s defaults of 5 pooled and 10 overflow connections; wxproducts and wxwatch have their own settings below, with the same defaults. Count all pools across processes against Postgres `max_connections`. |
| `DB_POOL_TIMEOUT` | Seconds any of the six async pools waits for a free connection before failing (default `10`). wxproducts and wxwatch keep separate 3-second driver limits for connecting and running commands. |
| `DB_POOL_RECYCLE` | All six async pools replace connections older than this many seconds at the next checkout (default `1800`). Pre-ping stays on outside tests. |
| `MIGRATION_LOCK_TIMEOUT` | Postgres interval a migration waits for a lock before it fails (default `10s`; `500ms`, `1min` also valid, `0` disables). Set on the migration connection of every Alembic history (main, weather, eRegister, janitorial and transport) as a session setting, so it survives `autocommit_block` commits. Forwarded to `prestart`, `api` and `worker`. An invalid value fails at startup. Does not cover the Payload CMS migration (release runbook, "Migration lock timeouts"). |
| `DB_IDLE_IN_TRANSACTION_TIMEOUT` | Seconds a connection in any of the six async pools may stay idle inside an open transaction before Postgres ends the session (default `300`). Set `0` to leave the Postgres default in place. Changes apply only to new connections. Forwarded to `prestart`, `api` and `worker`. |
| `DB_STATEMENT_TIMEOUT_SECONDS` / `DB_WORKER_STATEMENT_TIMEOUT_SECONDS` | Seconds one query may run before Postgres cancels it (defaults `30` for the API, `300` for the ARQ worker; `0` disables). Set on every API engine: main, weather, eRegister, janitorial, transport and wxproducts. A cancelled request answers `503` with a log line. Migrations and one-off scripts have no limit. A transaction may raise it with `SET LOCAL statement_timeout` (the Scanner scan export sets 60 s). Every connection also reports `application_name` as `<ENVIRONMENT>.<api, worker, migrations or script>` in `pg_stat_activity`. The payroll CSV exports, the payments reconciliation export, the Events settlement export and the CAP warning statistics raise it to 120 s for their own transaction (`SET LOCAL`, `db_timeouts.extend_statement_timeout`). **Quick rollback:** set both variables to `0` and restart the API and worker. Not yet forwarded by the deploy Compose file, so production uses the defaults. |
| `DB_RLS_TENANT_CONTEXT_ENABLED` | Row-level security pilot (ADR-0071, #2194): `true` sets the tenant (`app.organisation_id`) or the logged bypass on each Bookings transaction (`src/rls.py`). Default `false` (the listener stays registered but is a no-op that issues no query). Not forwarded by the deploy Compose file yet: the policies on `bookings.customer` and `bookings.customer_note_version` are not switched on in any environment, and enabling them is an owner step. Once a table has row-level security on, turning this off hides every row of it; roll back with `ALTER TABLE ... DISABLE ROW LEVEL SECURITY` instead. |
| `MIGRATION_LOCK_RETRY_ATTEMPTS` / `MIGRATION_LOCK_RETRY_PAUSE_SECONDS` | Read by `scripts/production/core.sh` on the deploy runner, not by containers. A migration service that fails only with a lock timeout is run again, up to this many attempts (default `3`), pausing this many seconds between attempts (default `30`). The window is about 90 seconds, shorter than the 300-second idle limit, so a leaked idle session may need the manual steps in the release runbook. |
| `WEB_CONCURRENCY` | Uvicorn worker processes for the API container (read by uvicorn; default `1`). Rate limits and request metrics live in Redis, so more workers are safe; each worker opens its own pools. |
| `WXPRODUCTS_DATABASE_URL` | PostgreSQL URL for the separate existing weather-products database; required to serve the public product feed. Use a hostname reachable from FastAPI (`grenmet-postgres` in local Compose, `host.docker.internal` from the devcontainer). The API role needs read/write access to authored products, revisions and their identity sequence; the migration runner needs schema ownership. The API and main worker receive `WXPRODUCTS_RUNTIME_DB_URL` (the non-owner `FASTAPI_DB_USER` login). The worker checks overdue forecasts, scores forecasts and clears legacy draft names. Prestart keeps the owner `WXPRODUCTS_DB_URL` ([runbook](operations/wxproducts-runtime-role-runbook.md)). Weather migrations are owned by FastAPI. Missing configuration returns 503, not an empty feed. |
| `WXPRODUCTS_DATABASE_POOL_SIZE` / `WXPRODUCTS_DATABASE_MAX_OVERFLOW`, `WXWATCH_DATABASE_POOL_SIZE` / `WXWATCH_DATABASE_MAX_OVERFLOW` | Pool of each weather database per process (defaults `5` / `10`). The deployed main worker sets `2` / `2`. Ceilings with these defaults: one API process 90 (six pools of 15); the main worker 38 (main 15, eRegister 15, the two weather pools 4 each); the NHC worker opens its own main and archive pools. Together they exceed the PostgreSQL default of 100, so they are upper limits and not a reservation: watch the connection count before adding processes or pools. |
| `EVENTS_ORDER_HOLD_MINUTES` | How long an unpaid paid-tier order holds its tickets before the `expire_unpaid_event_orders` job cancels it and releases the stock (default `30`). The Stripe rail is test mode only (`PAYMENTS_STRIPE_*`). |
| `EVENTS_REFUND_CUTOFF_HOURS` | Refund policy for an organiser cancelling one paid order with `refund: follow_policy`: refunded when the event starts at least this many hours away, kept inside the window (default `48`). An event the organiser cancels is refunded in full. |
| `EVENTS_SCAN_APP_URL` | Where a Scan grant link opens Scan (default `https://scan.barrels.gd`). |
| `EVENTS_SCAN_GRANT_MINUTES` | How long a single-use Scan grant link works (default `15`). |
| `EVENTS_SCAN_SIGNING_KEY` | Secret. Dedicated key from which each Scan job's device verification key is derived (HKDF with the job id), so the application `SECRET_KEY` never reaches a device. Unset: creating a Scan job answers 503. Set in production and staging by the owner; `deploy.yml` passes the GitHub environment secret, `render-env.py` requires 32 or more characters when set and refuses a value shared with another secret, and `docker-compose.deploy.yml` hands it to the API service only. |
| `EVENTS_APP_URL` | Public URL of the Barrels Events web app (app-scoped sign-in, ADR-0016; also where Stripe Checkout returns an Events buyer, `/me/orders/<order id>`). Default `http://localhost:3009`. |
| `EVENTS_SSO_CLIENT_SECRET` | Secret the Events web server presents to redeem single sign-on codes (ADR-0017); at least 32 characters (`openssl rand -base64 32`). Set the same value for the API and the Events web app (which also needs `AUTH_APP_URL`); deployment reads the GitHub environment secret of this name. Empty disables single sign-on into Events and hides "Continue with your Barrels account". |
| `GMSDASH_APP_URL` | Public URL of GMS Pro web app (app-scoped sign-in). Default `http://localhost:3013`. |
| `GMSDASH_SSO_CLIENT_SECRET` | Secret GMS Pro web server presents to redeem single sign-on codes (ADR-0017); at least 32 characters. Set the same value for the API and `apps/web/gmsdash`. |
| `NEXT_PUBLIC_SITE_URL` (bookings) | `apps/web/bookings` only: its own public address (`docker-compose.deploy.yml` sets `https://bookings.${BASE_DOMAIN}`; read at run time). The booking page's sign-up link tells auth to return a new account to `<this address>/signin?returnTo=/<slug>`; auth accepts it only if that origin is in `AUTH_ALLOWED_RETURN_HOSTS`. Unset (local default): the link is the plain sign-up page with no return target. |
| `NEXT_PHASE` | Set by Next.js itself, never by hand. `apps/web/account` reads it to skip the `ACCOUNT_APP_URL` production check while `phase-production-build` is running (no runtime env exists yet at build). |
| `BOOKINGS_APP_URL` | Public URL of the Barrels Bookings web app (app-scoped sign-in). Also read by the account app (`web-account`) to link each business on the My bookings page, by the admin console (`web-admin`) to link each business on the listing review page, and by the Babydoll seed for the manage link. Default `http://localhost:3015`. |
| `BOOKINGS_SSO_CLIENT_SECRET` | Secret the Bookings web server presents to redeem single sign-on codes (ADR-0017); at least 32 characters. Empty (the default) keeps sign-in off. Set the same value for the API and `apps/web/bookings`. |
| `ACCOUNT_APP_URL` | Public URL of the Barrels account web app (`account.barrels.gd`, ADR-0057; app-scoped sign-in). Default `http://localhost:3018`. `apps/web/bookings` (server env only) also reads it: the account menu's "Manage your Barrels account" link. `apps/web/account` reads it too: its own origin for the "Add a passkey" `returnTo`, never taken from request headers (#3312). In production (`NODE_ENV=production`) it must be a non-local https URL or the app refuses to start; the build step is exempt. CI container smoke and the browser journeys pass a stand-in https URL for this reason. |
| `TICKETING_APP_URL` | Public URL of the Scanner (formerly Printix; `scan.barrels.gd`, ADR-0061, ADR-0076; browser-only app with no client secret, sign-in by emailed code). Read first. Default `https://scan.barrels.gd`, or the value of `PRINTIX_APP_URL` when this is blank (#2851). |
| `PRINTIX_APP_URL` | Retired name, read only while `TICKETING_APP_URL` is blank: public URL of the Scanner and organiser app (#2851) (`scan.barrels.gd`, ADR-0061; browser-only app with no client secret, sign-in by emailed code). Default `https://scan.barrels.gd`; `docker-compose.deploy.yml` sets `https://scan.${BASE_DOMAIN}` (so `https://scan.staging.barrels.gd` on staging). Its origin must also be on `BACKEND_CORS_ORIGINS`. |
| `SHOPKEEPER_APP_URL` | Public URL of the Shop Keeper till app (`shopkeeper.barrels.gd`, ADR-0063; browser-only, signs in at auth.barrels.gd as a public client with PKCE (ADR-0086, #3750), 12-hour session cap kept for now, no client secret). Default `https://shopkeeper.barrels.gd`; `docker-compose.deploy.yml` sets `https://shopkeeper.${BASE_DOMAIN}` (so `https://shopkeeper.staging.barrels.gd` on staging). Its origin must also be on `BACKEND_CORS_ORIGINS` and in `AUTH_ALLOWED_RETURN_HOSTS`. |
| `SALESBUS_APP_URL` | Public URL of the Salesbus van-sales app (`salesbus.barrels.gd`, ADR-0063, #2670; browser-only, signs in at auth.barrels.gd as a public PKCE client, 30-day session, no client secret, ADR-0086; its return address is this URL plus `/`, so on staging set it to the staging Salesbus address). Default `https://salesbus.barrels.gd`; `docker-compose.deploy.yml` sets `https://salesbus.${BASE_DOMAIN}`. Its origin must also be on `BACKEND_CORS_ORIGINS` and in `AUTH_ALLOWED_RETURN_HOSTS`. |
| `NEXT_PUBLIC_AUTH_URL` | Salesbus and Shop Keeper build setting (`apps/pwa/salesbus`, `apps/pwa/shopkeeper`, ADR-0086): the sign-in site the app sends people to. `https://auth.barrels.gd` when unset; set `https://auth.staging.barrels.gd` on the staging Pages project. Only https, or http on localhost. |
| `JANITOR_APP_URL` | Public URL of the Janitor cleaners' app (`janitor.barrels.gd`, ADR-0079, #2891; browser-only, sign-in by emailed code, 12-hour session cap, no client secret, role `janitor-member`). Default `https://janitor.barrels.gd`; `docker-compose.deploy.yml` sets `https://janitor.${BASE_DOMAIN}`. Its origin must also be on `BACKEND_CORS_ORIGINS` and in `AUTH_ALLOWED_RETURN_HOSTS`. The gaa-admin variable of the same name (area QR labels, below) is the same origin. |
| `CARPARK_APP_URL` | Public URL of Barrels Parking (`park.barrels.gd`; phone app, no client secret, role `carpark-member`). Default `https://park.barrels.gd`. `docker-compose.deploy.yml` sets `https://park.${BASE_DOMAIN}` and lists it in `AUTH_ALLOWED_RETURN_HOSTS`. Before the app is deployed, its origin must also be on `BACKEND_CORS_ORIGINS`. |
| `BUS_APP_URL` | Public URL of the staff Bus app (`bus.barrels.gd`, ADR-0079, #2894; browser-only, sign-in by emailed code, no client secret, role `bus-member`). Default `https://bus.barrels.gd`; `docker-compose.deploy.yml` sets `https://bus.${BASE_DOMAIN}` and lists it in `AUTH_ALLOWED_RETURN_HOSTS`. Before the app is deployed, its origin must also be on `BACKEND_CORS_ORIGINS`. |
| `ACCOUNT_SSO_CLIENT_SECRET` | Secret the account web server presents to redeem single sign-on codes (ADR-0017); at least 32 characters. Empty (the default) keeps sign-in off. Set the same value for the API and `apps/web/account`. |
| `MODELS_GUIDANCE_ENABLED` | Worker fetch of ECMWF IFS/AIFS and NOAA GFS point guidance (`src/models_guidance`). Default `false`; a run downloads hundreds of MB, so enable deliberately. |
| `MODELS_GUIDANCE_MODELS` / `MODELS_GUIDANCE_POINTS` / `MODELS_GUIDANCE_POLL_MINUTE` / `MODELS_GUIDANCE_HORIZON_HOURS` / `MODELS_GUIDANCE_RETENTION_DAYS` / `MODELS_GUIDANCE_CACHE_DIR` | Optional. Models (`ifs,aifs,gfs`), JSON list of points (key, name, latitude, longitude; default MBIA, Lauriston, Petite Martinique), the minute of each hourly check (default 20), forecast length (default 240 h), stored-run retention (default 7 days) and the parent directory for temporary GRIB files. |
| `EVENTS_GOOGLE_REDIRECT_URI` | Google OAuth redirect for Events sign-in (e.g. `https://events.barrels.gd/auth/google/callback`); Google sign-in for Events is offered only when this and `GOOGLE_CLIENT_ID` are set. |
| `PHONE_OTP_PROVIDER` | `disabled` (default) or `console` (local only, logs codes). Phone/WhatsApp codes stay off until a paid provider is approved. |
| `META_PAGE_ID` | Facebook Page that receives social posts (numbers only, read by the worker). Empty (the default) keeps Facebook posts as dry runs. Live posting also needs the `social-live-posting` feature flag and `META_PAGE_ACCESS_TOKEN`. Owner checklist: `docs/operations/social-live-posting.md`. |
| `META_INSTAGRAM_ACCOUNT_ID` | Instagram business account linked to that Page (numbers only). Empty keeps Instagram posts as dry runs. |
| `META_PAGE_ACCESS_TOKEN` | Long-lived Page access token with the publishing permissions (secret; never logged, never put in a URL). Empty (the default) keeps every social post a dry run. |
| `META_GRAPH_API_VERSION` | Meta Graph API version used for every call. Not set by deployment; the code default is `v24.0` (`src/content_distribution/config.py`). Check it against Meta's version list before live posting. |
| `SOCIAL_LINK_HOSTS` | Comma-separated hostnames a social post's link may point to (for example `gms.example.org`; lower case, no scheme or port). Read by the API at intake. **Empty (the default) refuses every social post**, with a 422 that names the host. Set it before the CMS sends posts for social. |
| `SOCIAL_IMAGE_HOSTS` | Comma-separated hostnames a social post's image may come from (the CMS media host). Read by the API at intake. Empty refuses every image, so every post with an image is refused. |
| `RESEND_API_KEY` | Email provider key — takes priority over SMTP when set |
| `RESEND_SENDS_PER_SECOND` | Most sends one API or worker process starts each second (default 5, at least 1). The provider's documented limit is per team, so the processes share it. Not set by deployment |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_TLS`, `SMTP_SSL` | Fallback email via SMTP (MailCatcher in local dev) |
| `EMAILS_FROM_EMAIL` | Sender address for outgoing emails |
| `EMAILS_FROM_NAME` | Optional display name for outgoing emails |
| `EMAIL_RENDER_URL` | Optional web-auth render endpoint for React Email templates |
| `EMAIL_RENDER_SECRET` | Optional shared secret sent to the email render endpoint |
| `EMAIL_RESET_TOKEN_EXPIRE_HOURS` | Password reset link lifetime in hours (default and most: `1`) |
| `EMAIL_TEST_USER` | Recipient used by email tests and diagnostics |
| `RESEND_WEBHOOK_SECRET` | Optional Svix signing secret for Resend webhook verification |
| `NON_PRODUCTION_RECIPIENTS` | Outside production, list whole email addresses separated by commas. Matching ignores case and surrounding spaces. A domain or a wildcard lets nobody in. Empty holds all broadcast mail, including warning, newsletter, staff and reminder emails. On staging it is a GitHub secret that `deploy.yml` passes to the API and the workers. Production ignores it. |
| `NOTIFICATIONS_EMAIL_ALLOWED_DOMAINS` | Comma-separated domains for production notification email and event reminders. Empty permits all domains. This setting cannot grant access to test broadcasts. |
| `NOTIFICATIONS_WEB_BASE_URL` | Staff portal base URL used for links in notification emails (local default `http://localhost:3001`). Deployment sets `https://gms.${BASE_DOMAIN}` for both API and worker. They also share `BOOKINGS_APP_URL`, `AUTH_FRONTEND_URL` and `EVENTS_APP_URL` for booking, sign-up and ticket links in emails. |
| `NOTIFICATIONS_GMS_ORGANISATION_ID` | Organisation whose notification settings and role grants choose who hears GMS staff events (`src/notifications/gms.py`; default `gaa`). It also names the only organisation whose shift staff see where the Met Service's records stand (`src/aviationmet/service_shift_records.py`). Separate from `WXWATCH_ALERT_ORGANISATION_ID`, which only chooses who hears WxWatch collector and NHC failures. |
| `AVIATIONMET_ISSUER_ORGANISATION_ID` | Organisation whose issued TAFs GMS Pro readers see, shown as issued by Grenada Meteorological Service (`src/aviationmet/service_taf.py`; default `gaa`). Empty returns no TAFs. Other organisations' TAFs are never shown. |
| `AVIATIONMET_REPORT_LOOKUP_ENABLED` | Whether the worker asks aviationweather.gov every ten minutes which METARs, SPECIs and TAFs of our aerodrome it holds (`src/aviationmet/report_lookup.py`; default `true`). No key, public data, nothing about people is sent. Off: the shift page says that it could not check. |
| `AVIATIONMET_ANTHROPIC_API_KEY` | Secret. Anthropic API key for the plain-language TAF/METAR summary (`src/aviationmet/summary_client.py`). Unset (default): no summary and no call, even with the flag on. Both this and the flag `aviationmet-plain-summary` must be set. Not yet passed through `render-env.py` and `deploy.yml` (owner-merge files); set it in the environment secret store, never in a committed file. Runbook and cost: `docs/operations/aviation-plain-summary.md` |
| `AVIATIONMET_SUMMARY_DAILY_CALL_CAP` | Hard daily ceiling on billed summary calls (UTC day; default `200`, `0` stops all calls). Past it the summary is null and the reports still show |
| `NOTIFICATIONS_BATCH_SIZE`, `NOTIFICATIONS_MAX_ATTEMPTS` | Batch size (50) and ordinary email attempt limit (11, also used by legacy outbound mail and eRegister). Urgent notifications use 52 attempts. Both notification schedules last about 12 hours and stop before 24 hours. |
| `MBIA_CONTACT_RECIPIENT` | Inbox that receives MBIA website contact messages (`site: "mbia"`). Unset: messages are stored and logged only, nothing is emailed. Sent through the worker outbox as transactional mail |
| `BARRELS_CONTACT_RECIPIENT` | Inbox that receives Barrels Grenada website contact messages (`site: "barrels"`). Same behaviour as `MBIA_CONTACT_RECIPIENT`; each site has its own inbox and a message is never sent to another site's inbox |
| `GMS_DATA_REQUEST_RECIPIENT` | Inbox that receives GMS climate data requests (`POST /api/v1/contact/data-requests`). Unset: requests are stored and logged only; the requester's confirmation email is still queued. Transactional mail through the worker outbox |
| `TURNSTILE_ENABLED` | Default `false`. When `true`, contact messages, data requests, subscribe and page feedback require a valid Cloudflare Turnstile token (`turnstile_token`), verified server-side by `src/turnstile.py`: a missing or rejected token is 400 "Verification failed". A Cloudflare outage or timeout (5 s) also fails closed with 400, because every protected form sends email or stores visitor data. Enabled without `TURNSTILE_SECRET_KEY` is 503 and an error log |. Public booking creation and its emailed code always check Turnstile, whatever a site's `turnstile_mode` says, so this switch is also the emergency off for bookings; a Cloudflare outage there is accepted only with a verified emailed-code proof, else 503 "try again"
| `TURNSTILE_SECRET_KEY` | Turnstile widget secret (free Cloudflare account). Secret: environment secret store only, never a committed file |
| `AUTH_TURNSTILE_SECRET_KEY` | Turnstile secret for the emailed sign-in code start (`POST /api/v1/auth/email-code/start`, issue #959). Separate from `TURNSTILE_ENABLED`, which never turns it on. Unset (default): no check. Set: the check runs only on a risk signal the server decides (#3086, `src/auth/code_risk.py`): more than 2 code requests for one mailbox or more than 5 from one client address in an hour, a client address inside `AUTH_TURNSTILE_FLAGGED_NETWORKS`, or no usable Redis (no `REDIS_URL`, or Redis down: always on, fail closed). Then a missing or rejected `turnstile_token` is 400 "Verification failed" before any account lookup, the same for every address, and the auth app shows the widget and asks again; the rate limits and resend cooldown still apply, and the retired `POST /api/v1/auth/users/signup` (which cannot carry a token) answers the same 400. Per-app sign-in (`/auth/apps/{app}/email-code/start`, Events) is not checked. Pairs with the auth app's `NEXT_PUBLIC_AUTH_TURNSTILE_SITE_KEY`: set the site key first, then this secret, or every code request is refused |
| `AUTH_TURNSTILE_FLAGGED_NETWORKS` | Optional, API. Comma-separated CIDR ranges (for example `203.0.113.0/24`) whose emailed sign-in code requests always need the Turnstile check (#3086). Empty (default): none flagged; entries that are not a range are ignored. Only matters while `AUTH_TURNSTILE_SECRET_KEY` is set |
| `EMAIL_HASH_PEPPER` | Secret key for the HMAC-SHA256 hash of suppressed and unsubscribed email addresses (`src/utils/email_hash.py`). Generate with `openssl rand -base64 32 \| tr -d '\n'` and store it without a trailing newline (`gh secret set EMAIL_HASH_PEPPER --env <env> < pepper-file`); the deploy's render-config step rejects a multi-line value. Never reuse `SECRET_KEY`. Unset is allowed only when `ENVIRONMENT=local` (a fixed dev key is used); outside local the API refuses to start without it (see "Startup secret checks" below), and a worker that hashes without it raises `EmailHashPepperMissingError`. Rotating or losing it makes every stored hash unmatchable, so keep a copy with the other backed-up secrets. |
| `CAP_DELIVERY_FAILURE_RECIPIENTS` | Worker. Comma-separated GMS addresses emailed (through the notifications outbox) when a warning delivery job (email, push, webhooks, PDF and so on) has failed on every attempt. One email per failed job and address, deduplicated by job id; it names the warning headline, channel, attempts and error class only. Every recipient must hold an active Barrels account to receive the alert: an address with no account (a shared mailbox, for example) is skipped, and when every recipient is skipped the worker logs an error that Sentry captures (with the count and job id, no address). Empty (default): no email; the worker still logs an error that Sentry captures. |
| `TRUSTED_WEB_SECRET` | Shared secret (at least 32 characters, `openssl rand -base64 32`) that Next.js web hosts send with `X-Visitor-IP` and `X-Visitor-Secret` so rate limits (`src/rate_limit.py`) key on the real visitor, not the web server. Empty, or locally a value shorter than 32 characters (a startup warning is logged, never the value), ignores both headers and keys on the connecting address, as does a wrong or missing secret, a non-ASCII value, and the limits of every `/auth` route, so a spoofed header changes nothing (two exceptions honour a valid pair: the limits on requests that send mail and on Google sign-up, and the app sign-in code redeem, `/auth/apps/<app>/handoff/redeem`, so a Cloudflare Worker host does not share one bucket across all visitors). The address on a session record also comes from a valid pair (`request_ip`). IPv6 visitors key on their /64; IPv4-mapped IPv6 maps to IPv4. Set the same value for the API, `apps/web/bookings`, `apps/web/events` and `apps/web/gms` (gms: the weather site's email and browser alert sign-ups; without it every visitor shares one bucket of 5 email and 10 push sign-ups a minute); a web-side value under 32 characters fails the bookings, Events and gms env validation (the auth app also reads it, but runs behind our own proxy, which names the visitor, so deployment does not pass it to `web-auth`). The owner sets it on web-gms. Deploys (`render-env.py`, `deploy.yml`, `docker-compose.deploy.yml`) require it for staging and production, at least 32 characters, different from `SECRET_KEY` and every `*_SSO_CLIENT_SECRET`, and pass it to `api`, `web-events`, `web-gms` and `web-bookings` only. Outside local the API refuses to start with a set value shorter than 32 characters (see "Startup secret checks" below); empty stays allowed. Events forwards the pair on its server-side API calls (`apps/web/events/src/lib/api.ts`) but not on `/auth/email-code/*`. There the API would honour a valid pair for the limit on sent codes (`mail_limit_address`); without it that limit keys on the connecting address. |
| `VISITOR_IP_PROXY_HOPS` | The API, `apps/web/bookings`, `apps/web/events`, `apps/web/gms` (whole number 1 to 5, anything else fails startup; default 1). Number of reverse proxies in front of the server that append to `x-forwarded-for` (1: the right-most entry, as written by a Traefik that does not trust its peer). Behind Cloudflare and a Traefik that trusts it (`trustedIPs`), 2. The visitor is counted from the right; leading entries are visitor-controlled and ignored, and `x-real-ip` is not used. On the API it sets the address that rate limits fall back to (`src/rate_limit.py` `connecting_address`; at 1 that is uvicorn's address, unchanged). Deploys set it from `CLOUDFLARE_PROXY_ENABLED` (`render-env.py`) for `api`, `web-events`, `web-gms`, `web-mbia` and `web-bookings`. Babydoll is a static site with no server and does not read it. The auth app has its own, `AUTH_VISITOR_PROXY_HOPS`. |
| `DEFAULT_RATE_LIMIT_PER_MINUTE` | The API (whole number, default 1000; 0 turns it off). Requests a minute per client address, shared across every route that has no `@limiter.limit` of its own (`src/rate_limit.py` `DefaultRateLimitMiddleware`); 1000 leaves room for a venue where many people share one Wi-Fi address. Never counted: the health and readiness probes, the Stripe, Resend and payment-provider webhooks and the CMS hook (matched by route template), a direct call from our own containers on the compose network (no forwarding header), and a trusted web host's call that names no visitor. Unmatched paths and 405s are counted. Redis down: per-process counting, then allowed (fail open). |
| `DEFAULT_RATE_LIMIT_MODE` | The API (`log`, `enforce` or `off`; default `log`). `log` counts and logs `default rate limit would apply bucket_kind=... route=... suppressed=N` (at most once a minute per route and bucket kind; `N` counts the lines skipped) but never answers 429; `enforce` answers 429; `off` disables it. Read the logs, then switch to `enforce`. Public warning and forecast reads are never counted (`DEFAULT_LIMIT_EXEMPT_TEMPLATES` in `src/rate_limit.py`). |
| `INTERNAL_CALLER_NETWORK` | The API (CIDR, default `172.31.250.0/24`). The compose `grenmet` network; keep it equal to the subnet in `infra/docker/docker-compose.deploy.yml` and uvicorn's `--forwarded-allow-ips`. |
| `FLIGHTS_OPENSKY_ENABLED` | Feature flag, default `false`. When `true` the worker polls OpenSky every 30 minutes and `GET /api/v1/flights/board` serves the Redis-cached rows. Research use only: commercial use needs a written OpenSky licence (owner decision pending). Needs `REDIS_URL` |
| `OPENSKY_CLIENT_ID`, `OPENSKY_CLIENT_SECRET` | Optional OpenSky OAuth2 client credentials (free account). Unset: anonymous access with a very small daily quota. Set in the environment secret store, never in a committed file |
| `COPERNICUSMARINE_SERVICE_USERNAME`, `COPERNICUSMARINE_SERVICE_PASSWORD` | Copernicus Marine free account (secrets). Both set enables the worker fetch (every 6 h) and `GET /api/v1/environment/marine`; unset: `available: false`, never sample data |
| `CDSAPI_URL`, `CDSAPI_KEY` | Copernicus Atmosphere Data Store (ADS) personal access token (`CDSAPI_KEY`, secret) and URL (default `https://ads.atmosphere.copernicus.eu/api`). Key set enables the CAMS UV and dust fetch (twice daily) and `GET /api/v1/environment/air`; unset: `available: false`. Accept the CAMS dataset licence on the ADS once |
| `COPERNICUS_WAVE_DATASET_ID`, `COPERNICUS_SST_DATASET_ID`, `CAMS_DATASET_ID`, `ENVIRONMENT_FORECAST_HOURS`, `ENVIRONMENT_STALE_AFTER_HOURS`, `ENVIRONMENT_REQUEST_TIMEOUT_SECONDS` | Optional overrides of the product ids (defaults in `src/environmental/AGENTS.md`), forecast horizon (120 h), stale limit (12 h) and ADS request timeout (600 s) |
| `NASA_POWER_ENABLED`, `NASA_POWER_BASE_URL`, `NASA_POWER_LOOKBACK_DAYS`, `NASA_POWER_CONNECT_TIMEOUT_SECONDS`, `NASA_POWER_READ_TIMEOUT_SECONDS`, `NASA_POWER_STALE_AFTER_HOURS` | NASA POWER daily rainfall and solar (#2425, no key). `NASA_POWER_ENABLED` default `false`: when `true` the worker fetches the four points daily (06:15 UTC, `NASA_POWER_LOOKBACK_DAYS` days back, default 45) and `GET /api/v1/environment/public/climate-daily` serves them. Defaults: public `power.larc.nasa.gov` URL, 10 s connect, 45 s read timeout, stale after 48 h |
| `OPEN_METEO_ENABLED`, `OPEN_METEO_BASE_URL`, `OPEN_METEO_CONNECT_TIMEOUT_SECONDS`, `OPEN_METEO_READ_TIMEOUT_SECONDS`, `OPEN_METEO_STALE_AFTER_HOURS` | Open-Meteo reference forecast for MBIA beside the published forecast in forecast verification (#2426, no key). `OPEN_METEO_ENABLED` default `false`: when `true` the worker fetches once a day (22:00 UTC) and `GET /forecast-verification/org/mbia` shows it next to ours. The free tier is non-commercial: keep it off until the licence or plan is decided. Worker only |
| `ECMWF_ENABLED`, `ECMWF_STALE_AFTER_HOURS` | ECMWF IFS reference forecast for MBIA (#2426), fetched as JSON from the same Open-Meteo endpoint (`models=ecmwf_ifs025`, no GRIB, no key) and shown as `ecmwf_reference` beside ours. `ECMWF_ENABLED` default `false`; it also needs `OPEN_METEO_ENABLED` (same host, same licence question). Worker fetches daily at 22:05 UTC. Worker only |
| `USGS_QUAKES_ENABLED`, `USGS_QUAKES_BASE_URL`, `USGS_QUAKES_RADIUS_KM`, `USGS_QUAKES_MIN_MAGNITUDE`, `USGS_QUAKES_LOOKBACK_DAYS`, `USGS_QUAKES_CONNECT_TIMEOUT_SECONDS`, `USGS_QUAKES_READ_TIMEOUT_SECONDS`, `USGS_QUAKES_STALE_AFTER_HOURS` | USGS earthquakes near Grenada (#2430, no key). `USGS_QUAKES_ENABLED` default `false`: when `true` the worker fetches hourly (at :10, `USGS_QUAKES_LOOKBACK_DAYS` days back, default 30) and `GET /api/v1/environment/public/earthquakes` serves them. Defaults: public `earthquake.usgs.gov` FDSN URL, 500 km radius, magnitude 4.0, 10 s connect, 30 s read timeout, stale after 3 h |
| `EONET_ENABLED`, `EONET_BASE_URL`, `EONET_RADIUS_KM`, `EONET_LOOKBACK_DAYS`, `EONET_CONNECT_TIMEOUT_SECONDS`, `EONET_READ_TIMEOUT_SECONDS`, `EONET_STALE_AFTER_HOURS` | NASA EONET natural events near Grenada (#2430, no key). `EONET_ENABLED` default `false`: when `true` the worker fetches every 3 hours (at :40, `EONET_LOOKBACK_DAYS` days back, default 30) and `GET /api/v1/environment/public/natural-events` serves them. Defaults: public `eonet.gsfc.nasa.gov` v3 URL, 1000 km radius, 10 s connect, 30 s read timeout, stale after 8 h |
| `SWPC_ENABLED`, `SWPC_BASE_URL`, `SWPC_CONNECT_TIMEOUT_SECONDS`, `SWPC_READ_TIMEOUT_SECONDS`, `SWPC_STALE_AFTER_HOURS` | NOAA SWPC space weather: the G, S and R scales and alerts (#2430, no key). `SWPC_ENABLED` default `false`: when `true` the worker fetches every 15 minutes (at :05, :20, :35, :50) and `GET /api/v1/environment/public/space-weather` serves them. Defaults: public `services.swpc.noaa.gov/products/` URL (must stay on a SWPC host), 10 s connect, 20 s read timeout, stale after 1 h |
| `OPENSKY_API_URL`, `OPENSKY_TOKEN_URL`, `OPENSKY_TIMEOUT_SECONDS` | Override OpenSky endpoints and the request timeout (defaults: public API, public token URL, 20 s) |
| `FLIGHTS_WINDOW_HOURS`, `FLIGHTS_CACHE_TTL_SECONDS` | History window requested from OpenSky (48, its maximum) and Redis cache lifetime (21600) |
| `SUBSCRIPTIONS_SITE_URLS` | JSON object of mailing-list key to public site origin, e.g. `{"signal":"https://signal.barrels.gd","barrels":"https://barrels.gd","gms-alerts":"https://weather.barrels.gd"}` (local default `{"signal":"http://localhost:3004","barrels":"http://localhost:4173","gms-alerts":"http://localhost:3003"}`; the Barrels entry is the static site's local preview origin). Confirm and unsubscribe links redirect only to these origins. Deployed: committed in `infra/docker/staging.env` and `production.env` (`gms-newsletter` also points at the weather site) |
| `WEBPUSH_VAPID_PUBLIC_KEY`, `WEBPUSH_VAPID_PRIVATE_KEY`, `WEBPUSH_CONTACT` | Browser push for published CAP alerts (GMS Get alerts page). Generate the pair with `python -m src.push.cli generate-vapid` (prints only; never writes a file). `WEBPUSH_CONTACT` is a `mailto:` or `https:` URL sent to push services. Push is off, and `GET /api/v1/push/vapid-public-key` answers `enabled: false`, until all three are set. Also `WEBPUSH_MAX_FAILURES` (default 10): failures before a subscription is dropped |
| `SUBSCRIPTIONS_API_BASE_URL` | Public API origin used in confirmation-email links (falls back to `API_BASE_URL`, then `http://localhost:8000`) |
| `SUBSCRIPTIONS_CONFIRM_TTL_DAYS`, `SUBSCRIPTIONS_RESEND_MINUTES` | Confirmation link lifetime (7) and the window in which a pending address is not mailed again (10) |
| `NEWSLETTER_DIGEST_ENABLED` | Worker: the daily climate newsletter at 07:30 Grenada (ADR-0052, `src/worker/newsletter_digest.py`; default `false`, the job then queues nothing). Deployed: set the GitHub environment **variable** of the same name to `true` (empty or unset is `false`; anything else fails the deploy preflight); the deploy passes it to the `worker` service only. Switch off by setting it to `false` (or deleting it) and redeploying. Product switch moved to a feature flag (#2374): once the flag `newsletter-digest` has a row, the flag decides and this variable is only the fallback while there is none |
| `BOOKINGS_SELF_SIGNUP_ENABLED` | API: businesses sign themselves up on Bookings (`/studio/signup`, ADR-0066, `src/bookings/signup.py`; default `false`, sign-up then answers 404 and the Studio shows the set-up offer). Deployed: set the GitHub environment **variable** of the same name to `true` (empty or unset is `false`; anything else fails the deploy preflight); the deploy passes it to the `api` service only. Switch on in staging first. Product switch moved to a feature flag (#2374): once the flag `bookings-self-signup` has a row, the flag decides and this variable is only the fallback while there is none. |
| `TURNSTILE_EMERGENCY_OFF` | API and deploy, production emergency switch (#2665). Production (`ENVIRONMENT=production`) must run with `TURNSTILE_ENABLED` `true` (render-env.py accepts `true` or `false` in any case and with stray spaces and writes it back in lowercase; `1`, `yes` or a typo is refused) and both `TURNSTILE_SECRET_KEY` and `AUTH_TURNSTILE_SECRET_KEY` set, checked twice: `scripts/production/render-env.py` refuses the deploy before any container is replaced (the message names the setting, never a value), and `GET /api/v1/utils/ready/` answers 503 `{"detail":"Not ready"}` (no setting named). The deploy-time requirement applies to every production render: a deploy, a rollback deploy and the database upgrade workflow (`postgres-major-upgrade.yml`); `TURNSTILE_EMERGENCY_OFF=true` is the way past it. Default `false` (unset or empty is `false`). `true` does one thing only: it lets production deploy and report ready without that requirement, for an emergency such as a Cloudflare widget fault. It does not switch any check off: forms stay checked while `TURNSTILE_ENABLED` is `true`, the sign-in code check stays on while `AUTH_TURNSTILE_SECRET_KEY` is set, and an enabled switch without its secret still fails readiness. To stop checking forms in an emergency, set `TURNSTILE_ENABLED=false` as well (and remove `AUTH_TURNSTILE_SECRET_KEY` for the sign-in code). While it is `true`: the deploy prints a warning, the API in production logs an error and sends a Sentry event on every start, and readiness adds `"bot_check": "emergency_off"` to its 200 answer. It never waives the test-key refusal: a Cloudflare Turnstile test key (`1x`, `2x` or `3x`, zeros, two capital letters) in any of the four production Turnstile keys is always refused, by render-env.py at deploy time (which names the setting) and, for the two secrets, by readiness ("Not ready") (#2635). Only the exact word `true` counts: render-env.py refuses any other value, and the API reads any other value as `false`. Staging and local have no requirement and ignore the switch. Remove the variable as soon as the emergency is over |
| `EVENTS_TURNSTILE_ENABLED` | API: Cloudflare Turnstile on the Events ticket claim (`POST /api/v1/events/listings/{slug}/orders`, issue #2349, `src/turnstile.py`). Default `false`: no check. Separate from `TURNSTILE_ENABLED`, which never turns it on. `true`: a missing or rejected `turnstile_token` is 400 "Verification failed" before any stock is held, verified with `TURNSTILE_SECRET_KEY` (503 while that is unset); a replay of an order already started with the same `Idempotency-Key` is not checked again. Pairs with the events app's `NEXT_PUBLIC_TURNSTILE_SITE_KEY`. Deployed: GitHub environment **variable** of the same name (empty or unset is `false`; anything else fails the deploy preflight), passed to the `api` service only. The owner turns it on only after confirming the Cloudflare site key's widget lists the events hostname (`events.barrels.gd` and the staging events host), or every claim is refused |
| `EVENTS_TURNSTILE_HOSTNAMES` | API, optional: comma-separated hostnames an Events claim token may have been solved on. Default `events.barrels.gd,events.staging.barrels.gd`. While `EVENTS_TURNSTILE_ENABLED` is on, Cloudflare's answer must name one of them (`hostname`, compared without case); another host (a token solved on a different site that shares the platform key) or no hostname is 400 "Verification failed". Outside production, while `TURNSTILE_SECRET_KEY` is one of Cloudflare's published test secrets, this rule is not applied, because Cloudflare answers a test secret with `hostname: example.com` whatever site showed the widget (#2721); production always applies it, and no setting switches it off. Deployed: optional; empty keeps the default, and the deploy preflight refuses anything but lower-case hostnames. `deploy.yml` does not pass a GitHub variable for it yet, so the default applies |
| `NEWSLETTER_POSTS_FEED_URL` | JSON feed of CMS posts ticked "Include in newsletter" (unset: the digest has no posts). Deployed: fixed to the CMS's internal `http://web-cms:3006/api/public/newsletter` for the API (test send) and the worker |
| `NEWSLETTER_BATCH_SIZE`, `NEWSLETTER_BATCH_INTERVAL_SECONDS` | Digest pacing: at most this many mails due per interval (50 per 60 seconds); defaults are used in deployment |
| `APP_OPEN_BATCH_SIZE`, `APP_OPEN_SEND_SPACING_SECONDS` | "Now open" mail (#2495): rows claimed per worker step (25) and the gap between mails (0.5 seconds, about two a second) |
| `BILLING_STRIPE_SECRET_KEY` | Stripe secret API key; use an `sk_test_...` key locally; the api and the worker (which runs the seat sync) both get it |
| `BILLING_STRIPE_WEBHOOK_SECRET` | Stripe endpoint signing secret; locally use the `whsec_...` value printed by `stripe listen` |
| `BILLING_STRIPE_PRICE_ID` | Recurring Stripe Price used by subscription Checkout Sessions |
| `BILLING_STRIPE_PRICES` | JSON object of app subscription prices (ADR-0065): `{"bookings-monthly:XCD": "price_..."}`. A plan with no entry answers 503 at checkout. Production holds the live price ids (ADR-0065, 11 Dec 2026 amendment); staging and local use test-mode ids |
| `BILLING_SEAT_SYNC_ENABLED` | Owner switch for the Bookings seat sync worker job (#2898). Default `false`: the job does nothing and logs that it is switched off. Set `true` only after every Bookings subscription has been moved to the new pricing (runbook step 4, after the 14-day notice); the job still never writes to a subscription that lacks the new base price item. The worker (the only service besides the api that gets the Stripe key, prices and live switch, because the seat sync job calls Stripe; `render-env.test.mjs` pins exactly these variables) reads it from the compose environment (`docker-compose.deploy.yml`); `render-env.py` and `deploy.yml` do not render it yet, so it stays `false` until the owner wires it |
| `BILLING_STRIPE_LIVE_ENABLED` | Owner switch for live money (ADR-0065, "Going live"). Default `false`: test keys only, live-mode webhook events refused. `true`: live keys only (`sk_live_`), live-mode events only; a test key or test event is refused with 503. Set it only after the live steps in ADR-0065 are done. Deployed: set the production GitHub environment **variable** of the same name; `deploy.yml` and `docker-compose.deploy.yml` pass it to the `api` and `worker` services (unset is `false`). `render-env.py` accepts only `true` or `false`, refuses `true` on staging or without an `sk_live_` key. A production live key with the switch `false` deploys with a warning ("live key present but live switch off"): billing refuses the key and checkout answers 503. To roll back, set the variable to `false` **and redeploy**; changing the variable alone never changes the running API |
| `BILLING_CHECKOUT_SUCCESS_URL` | Stripe-hosted Checkout success redirect; may contain the literal `{CHECKOUT_SESSION_ID}` placeholder |
| `BILLING_CHECKOUT_CANCEL_URL` | Stripe-hosted Checkout cancellation redirect |
| `BILLING_INVOICE_LEGAL_ENTITY_NAME` | **Provisional.** Name printed on invoices and snapshotted onto each invoice when it is issued (default `Barrels Grenada`) |
| `BILLING_INVOICE_DEFAULT_TAX_RATE` | **Provisional.** VAT percent applied to lines that do not set their own rate (default `15`) |
| `BILLING_INVOICE_NUMBER_PREFIX`, `BILLING_INVOICE_NUMBER_PADDING` | **Provisional.** Invoice number is `<prefix>-YYYY-NNNN` (defaults `BG`, 4); the sequence is gapless and restarts each calendar year |
| `BILLING_INVOICE_CURRENCY`, `BILLING_INVOICE_PAYMENT_TERMS_DAYS` | Invoice currency (`XCD`, minor units) and net terms in days (30); owner decision 2026-10-18 |
| `BILLING_INVOICE_REMINDER_GRACE_DAYS` | Days after a reminder's trigger date (7 before due, due date, 7 after) in which a missed worker run may still send it (default 2). Reminders are sent by the 07:00 Grenada worker job, once per invoice and stage |
| `STORAGE_ENDPOINT_URL` | Optional S3-compatible endpoint; storage is disabled when required storage values are absent |
| `STORAGE_REGION` | S3 region label (default: `us-east-1`) |
| `STORAGE_BUCKET` | S3 bucket or DigitalOcean Space name |
| `STORAGE_ACCESS_KEY_ID` | S3 access key |
| `STORAGE_SECRET_ACCESS_KEY` | S3 secret key |
| `STORAGE_PUBLIC_BASE_URL` | Optional public or CDN base URL for stored objects |
| `STORAGE_PRESIGN_EXPIRY_SECONDS` | Presigned URL lifetime (default: `3600`) |
| `STORAGE_UPLOAD_DAILY_BYTES_PER_ACCOUNT` | Bytes one account may reserve through `POST /storage/uploads` per UTC day; `0` turns it off; fails open without Redis (default: `1073741824`, 1 GiB) |
| `REDIS_URL` | Shared Redis URL for login lockout, rate limiting, and background work; optional locally |
| `CAP_JOB_BATCH_SIZE` | CAP worker batch size (default: `20`) |
| `CAP_JOB_MAX_ATTEMPTS` | Maximum CAP job attempts (default: `5`) |
| `CAP_JOB_POLL_SECONDS` | CAP worker polling cadence; must divide 60 (default: `10`) |
| `OUTBOX_STALE_MINUTES` | Worker `check_outbox_backlog`: pending outbox rows overdue this long count as stale (default: `30`) |
| `OUTBOX_DEAD_WINDOW_HOURS` | Worker `check_outbox_backlog`: dead rows counted from this window (default: `24`) |
| `OUTBOX_ALERT_THRESHOLD` | Worker logs `Outbox backlog above threshold` when dead or stale rows exceed this (default: `0`) |
| `SENTRY_CRONS_ENABLED` | Worker: send Sentry Cron check-ins for key jobs (default: `false`; each monitor may be billable). Deployed: set the GitHub environment variable of the same name to `true`; the deploy passes it to the `worker` service only. Check-ins are sent only when the worker's Sentry DSN is also set |
| `CAP_SIGNING_CERT` | Optional CAP XML signing certificate, as PEM content or a path |
| `CAP_SIGNING_KEY` | Optional CAP XML signing key, as PEM content or a path |
| `CAP_SIGNING_KEY_REF` | Human-readable key reference stored with signed snapshots |
| `SENTRY_DSN` | Sentry error tracking DSN (leave empty to disable) |

`DOMAIN` and the Traefik trio `EMAIL`, `USERNAME`, `HASHED_PASSWORD` are not in the
FastAPI example and nothing in `apps/api/fastapi` reads them; they are deployment inputs:
see "Deploy and GitHub settings" below.

### Test recipients

Use `NON_PRODUCTION_RECIPIENTS` for warning and newsletter subscribers, other
product lists, staff mail and event reminders. List whole addresses. A domain is not
accepted, because it would stand for everybody on it. Keep the list out of source control.
The bell in the portal is not limited: it reaches nobody outside, and staff who
rehearse on staging need it.

Set the list before the first deploy that reads it. Without a list the deploy goes
on and says so in one line, and staging holds everything that nobody asked for.

Sign-in, confirmation, password, email change and two-step messages requested
by the recipient bypass this list, as do invitations, order confirmations and mail
about a booking whose address is proven ([what counts](api/bookings-reference.md)).
The list decides about other mail for a booking and about the answer to a data request
without an account. It also decides about what an administrator does for somebody else:
a new account, a password they set, a verification link sent again, a deletion. The same
goes for the copy of a ticket confirmation for staff roles that an organisation added.
`tests/test_mail_kind_guard.py` names every place that bypasses the list. Mail without
a declared kind is held even for
a listed address, and the same test fails when a sending place names none. The
`transactional` flag governs suppression separately.
Local SMTP capture on port 1025 still shows broadcast copies. A real mail
provider uses the list even during local development.

Web Push, live social posts and outgoing webhooks have no recipient mailbox.
Outside production they are held even with a populated list, and nothing is written to
a wis2box bucket (`WIS2BOX_S3_*`); the directory stays. The list is asked when a mail is
queued and again when it leaves. A hold is final
and carries the reason “Held: test environment”. Organisation webhooks use
their terminal `dead` state without counting a delivery failure.

### Startup secret checks

Outside `ENVIRONMENT=local` the API process refuses to start (`src/auth/startup_secrets.py`,
called from `src/main.py`; issue #2369) and names every setting at fault, never a value, when:

- `EMAIL_HASH_PEPPER` is empty;
- `TRUSTED_WEB_SECRET` is set but shorter than 32 characters, or equals `SECRET_KEY` or a
  `*_SSO_CLIENT_SECRET`. Empty stays allowed on purpose: rate limits then key on the
  connecting address, and the deploy does not give the secret to every host that reads it
  (not to `web-auth`: it runs behind our own proxy, which names the visitor);
- a single sign-on secret breaks the deploy's own rule (`scripts/production/render-env.py`):
  `GAA_ADMIN_SSO_CLIENT_SECRET` and `CMS_SSO_CLIENT_SECRET` are required (their staff apps
  cannot sign in without them), any other `*_SSO_CLIENT_SECRET` may stay empty (that app's
  single sign-on is off, `src/auth/apps.py`) but, when set, has at least 32 characters, and
  no two apps share one. `tests/test_startup_secrets.py` fails if the required list here and
  `REQUIRED_SECRETS` in render-env.py drift apart.

Only the API runs this check. The worker, the NHC worker and prestart build the same settings
but `docker-compose.deploy.yml` gives them no single sign-on secrets (and the NHC worker no
pepper), so they start as before. `scripts/agents/api-env.sh` runs in local mode, where the
check does nothing.

Secret settings are `SecretStr` (`SECRET_KEY`, `GOOGLE_CLIENT_SECRET`, every
`*_SSO_CLIENT_SECRET`, the `BILLING_STRIPE_*` and `PAYMENTS_STRIPE_*` secret and webhook keys,
`PAYMENTS_STRIPE_CONNECT_WEBHOOK_SECRET`, `WEBPUSH_VAPID_PRIVATE_KEY`), so a printed settings
object shows `**********`; code reads them with `.get_secret_value()` where it uses them.

### Further FastAPI settings

Read by the typed settings classes in `apps/api/fastapi/src` and not described in
the table above. All are optional unless stated; empty counts as unset.

| Variable | Purpose |
|---|---|
| `API_BASE_URL` | Public API origin (full URL). Sets the OpenAPI server address (default by `ENVIRONMENT`: `http://localhost:8000`, `https://api.staging.barrels.gd` or `https://api.barrels.gd`), CAP attachment links, and the subscription confirm-link fallback after `SUBSCRIPTIONS_API_BASE_URL` |
| `AUTH_FRONTEND_URL` | Auth app origin used in the email-verification and account-activation links the API sends (`/verify-email`, `/activate`; default `http://localhost:3000`). Deployment sets `https://auth.<base domain>` |
| `ALLOW_PUBLIC_SIGNUP` | Default `true`. Feeds the `self_signup` flag of the self-service app registrations (Events); `false` stops those apps offering sign-up |
| `PUBLIC_CLIENT_EMAIL_CODE_ENABLED` | Default `true`. The phone apps' own sign-in routes `/auth/apps/{app}/email-code/*` (Salesbus, Shop Keeper, Janitor, Scanner). Set `false` to answer 410 "This sign-in has moved" on them once no installed copy of a phone app calls them (ADR-0086 step 5, #3777). Web apps with a server (Events included) are never affected. Turning it off needs the owner's go; back to `true` restores the routes at once. `deploy.yml` passes the GitHub environment variable (`vars.`), `render-env.py` accepts only `true` or `false` (unset renders `true`) and the deploy compose gives it to the API only |
| `BREACH_CHECK_ENABLED` | API, optional (`true` or `false`). Refuses a new password that appears in a breach on: admin-created accounts, admin password changes (`PATCH /auth/users/{user_id}`), self password change, password reset, the set-password sign-in and activation links, and the email-verification link that sets a password (not sign-in, not public sign-up, not seeding), using the Have I Been Pwned Pwned Passwords range API (`src/auth/breached_passwords.py`, #2422). Only the first five hex characters of the password's SHA-1 are sent, with `Add-Padding: true`; the match is made locally. Unset (default): on in `production`, off in `local` and `staging`. Fails open: a timeout of 2 s, a transport error or a non-200 answer is logged (no password, hash or prefix) and the password is accepted. Needs outbound HTTPS to `api.pwnedpasswords.com` from the API container |
| `BCRYPT_ROUNDS` | Password hash cost (default 12). Below 12 is refused outside `ENVIRONMENT=local`; tests lower it to 4 |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` | Google OAuth web client. All three must be set for Google sign-in; deployment supplies the redirect (`https://auth.<domain>/google/callback`) and the two credentials come from GitHub environment secrets |
| `GOOGLE_SIGNUP_REQUIRE_HD` | Optional, default `false` (set by the platform owner in the API environment). Off: a verified Google email on any domain may create a new Barrels account. On: a new account on a non-gmail address also needs Google's `hd` claim to equal its domain. Existing accounts always keep the `hd` rule for unlinked matches. |
| `WEATHER_APP_URL`, `WEATHER_SSO_CLIENT_SECRET` | The GMS site signs people in only for the climate data request form (#4067, registry key `weather`). Defaults `http://localhost:3003` and empty; empty secret: the site's sign-in step answers 503. The web app reads the secret and `WEATHER_SESSION_COOKIE_NAME` (default `weather_session`, host-only cookie) too |
| `MBIA_APP_URL`, `SIGNAL_APP_URL`, `DOCS_APP_URL` | Public URLs of those apps for single sign-on callbacks. Defaults `http://localhost:3005`, `3004` and `3002` |
| `ACCOUNT_RESTORE_DAYS` | Days in which a deleted account can be restored before its details are wiped (default 30, from 7 to 90; #5140). Counts while the release switch `account-restore` is on. A change applies to accounts deleted after it |
| `AUTH_PRIVILEGED_MFA_MODE`, `AUTH_TOTP_ENCRYPTION_KEYS` | Privileged two-step verification; see "Privileged MFA rollout" |
| `AUTH_STEP_UP_MAX_AGE_MINUTES` | Default `10` (1 to 120). How long after `POST /auth/sessions/me/step-up` (an authenticator code on a `barrels-admin` session) a high-impact superuser action stays allowed; after that the route answers 403 `step_up_required` (ADR-0070 section 3). Not secret |
| `ORG_SECRET_ENCRYPTION_KEYS`, `PAYSLIP_HMAC_KEYS` | Dedicated key sets; see "Organisation secrets" and "Payslip signing keys" |
| `ORG_PUSH_AGENTS_ENABLED` | On-site push agents (#1314; default `false`, set by the platform owner in the API environment). Off: making a pairing code, pairing and heartbeats answer 404; listing and revoking devices always work. Not secret |
| `SOCIAL_TOKEN_ENCRYPTION_KEYS` | JSON array of Fernet keys (newest first) for sealing platform tokens at rest (`src/utils/secret_box.py`). Secret. Stays empty until a token is stored that way; malformed keys fail at startup |
| `BOOKINGS_DEPOSIT_HOLD_MINUTES` | How long an unpaid deposit booking holds its slot before the sweeper releases it (default 30) |
| `BOOKINGS_ACCESS_FOLLOWS_SUBSCRIPTION` | Bookings access follows the subscription (ADR-0066 item 6; default `false`). While on, a business whose grant is `trial` or `subscription` and has no trial, no active or past-due subscription and no grace left (7 days) is paused: public booking is refused, nothing is deleted. Off clears every pause. Turn on only when live billing is ready |
| `WXWATCH_DATABASE_URL`, `EREGISTER_DATABASE_URL`, `JANITORIAL_DATABASE_URL`, `TRANSPORT_DATABASE_URL` | PostgreSQL URLs of the other FastAPI-owned databases (with `WXPRODUCTS_DATABASE_URL` above). The main worker gets `WXWATCH_DB_URL` for NHC and image-feed alerts, `EREGISTER_DATABASE_URL` for register jobs and scoring. It is deliberately not given the janitorial URL ([deployment](deployment.md)). The separate NHC worker gets `WXWATCH_DB_URL`. Transport uses `TRANSPORT_DB_URL` on the API and prestart only. See [deployment](deployment.md) for the mappings. Missing configuration returns 503 for that domain on the API. |
| `EREGISTER_DB_NAME` | Expected eRegister database name for its Alembic guard and the import scripts (default `eregister`) |
| `WXWATCH_INGEST_TOKEN`, `WXWATCH_RECEIVER_TOKEN`, `WXWATCH_LOCAL_IMAGES_DIR`, `WXWATCH_LOCAL_ASSET_ROOTS`, `WXWATCH_NHC_ROOT` | Shared ingest secret (32+ characters; also set for every collector in the environment), the separate receiver-check secret (32+ characters, `POST /wxwatch/receiver-alerts` only; while unset that route accepts the ingest secret), local image directory, JSON map of local asset roots, and the NHC archive root (set by the local `nhc-worker` compose service) |
| `WXWATCH_ALERT_ORGANISATION_ID` | Organisation whose notification settings choose who is told about NHC job failures and quiet image collectors (default `gaa`) |
| `WXWATCH_FEED_STALE_MINUTES` | A weather image collector source is reported stale when its last finished run is older than this (default `180`; a value under `30` is treated as `30`). Raise it, or list the source below, for a collector scheduled less often |
| `WXWATCH_FEED_IGNORED_SOURCES` | Comma-separated collector sources never reported as stale (default empty) |
| `MODELS_GUIDANCE_TIMEOUT_SECONDS`, `MODELS_GUIDANCE_GFS_FILTER_URL`, `MODELS_GUIDANCE_GFS_DATA_URL`, `MODELS_GUIDANCE_GFS_REQUEST_PAUSE_SECONDS` | Model-guidance download tuning (defaults 60 s, the NOMADS 0.25-degree filter and data URLs, 0.5 s pause between GFS requests) |
| `REWARDS_GIFTING_ENABLED` | Stamp gifting hard switch (ADR-0030). Gifting already runs on the flag `rewards-gifting`; this stays an environment gate because it is the legal guard. Default `false`; refused in `ENVIRONMENT=production` whatever the feature flag says, until an accountant and legal sign off |
| `REWARDS_GIFT_DAILY_CAP_PER_SENDER`, `REWARDS_GIFT_LIFETIME_CAP_PER_RECIPIENT`, `REWARDS_GIFT_REVERSAL_HOURS` | Gifting limits (defaults 3 a day per sender, 10 lifetime per recipient, 24 hours to reverse) |
| `REWARDS_VELOCITY_MAX_EARNS`, `REWARDS_VELOCITY_WINDOW_MINUTES` | Earn-velocity rule: more entries than this (default 10) inside the window (default 60 minutes) flags the account for review; the entries are still recorded |
| `REWARDS_LEADERBOARD_MIN_COHORT`, `REWARDS_LEADERBOARD_MAX_ROWS` | Leaderboard privacy floor (default 10 people) and row cap (default 50) |
| `TELEMETRY_ENABLED` | Default `false`. `true` turns on bounded request and job counters in Redis (no visitor or employee identifiers). Deployed: GitHub environment variable of the same name, passed to the API, worker and nhc-worker |
| `TELEMETRY_WORKER_HEARTBEAT_URL`, `TELEMETRY_ENVIRONMENT`, `TELEMETRY_REDIS_URL` | The worker's Better Stack heartbeat URL (deployment fills it from the `WORKER_HEARTBEAT_URL` secret), the environment label (deployment sets `ENVIRONMENT`) and the counters' Redis (deployment sets `REDIS_URL`; default `redis://localhost:6379/0`) |
| `LOG_FORMAT`, `LOG_LEVEL` | Read from the process environment: `LOG_FORMAT=text` for readable local logs (default `json`); `LOG_LEVEL` (default `INFO`) |
| `SENTRY_RELEASE`, `SENTRY_LOGS_ENABLED` | Release label sent to Sentry (deployment sets the commit SHA) and the switch for forwarding logs (default `true`) |
| `PRESTART_SYNC` | Local compose only: `1` runs `uv sync` at prestart because the source and lockfile are bind-mounted. Never set in staging or production |

### Auth app (`apps/web/auth/.env.local`)

| Variable | Purpose |
|---|---|
| `AUTH_APP_URL` | Public URL of the auth app (e.g. `http://localhost:3000`); used for OAuth callback redirects |
| `AUTH_API_URL` | FastAPI base URL (e.g. `http://localhost:8000`). Server-side only; deployment sets the internal `http://api:8000` for every web service (see below) |
| `AUTH_API_V1_STR` | API version prefix (e.g. `/api/v1`) |
| `AUTH_SESSION_COOKIE_NAME` | Host-only account session cookie (default `auth_session`). Every app keeps its own cookie (ADR-0017); none sets a `Domain` |
| `AUTH_ALLOWED_RETURN_HOSTS` | See section below |
| `TRUSTED_WEB_SECRET` | Optional, 32+ characters, same value as the API's. Sent as `X-Visitor-Secret` so the API can key rate limits on the visitor; this app runs behind our own proxy, which names the visitor, so deployment does not pass it to `web-auth` |
| `AUTH_VISITOR_PROXY_HOPS` | Whole number 1 to 5 (default 1): reverse proxies in front of this server that append to `x-forwarded-for`. Read only by the auth app; not passed by deployment |
| `EMAIL_RENDER_SECRET` | Optional shared secret required on FastAPI email-render requests |
| `NEXT_PUBLIC_SENTRY_DSN` | Optional browser Sentry DSN |
| `NEXT_PUBLIC_SENTRY_ENVIRONMENT` | Sentry environment label (default: `development`) |
| `NEXT_PUBLIC_POSTHOG_KEY` | Optional PostHog project key |
| `NEXT_PUBLIC_POSTHOG_HOST` | PostHog ingest host |
| `NEXT_PUBLIC_AUTH_TURNSTILE_SITE_KEY` | Optional Cloudflare Turnstile site key for the emailed-code start step (sign-in and sign-up). Empty: no widget and no token (fine while the API has no `AUTH_TURNSTILE_SECRET_KEY`). Set: the widget appears only after the API asks for the check (a risk signal, #3086); "Continue" and "Send a new code" then wait for it and send a fresh token each time. The password sign-in is unchanged. The auth app sends a Report-Only Content-Security-Policy that allows Turnstile, so no CSP change is needed |
| `ACCOUNT_APP_URL` | Optional account app URL (`account.barrels.gd`, ADR-0057) read by the auth app. The old auth paths for the security, password, sessions, access, apps, rewards and tickets pages answer 308 to it, and the signed-in auth home sends the visitor here. The account app itself reads `EVENTS_APP_URL` (the Tickets empty-state link); unset, that link is not shown. Unset outside development, those paths fall back to the auth home rather than a guessed host |
| `ACCOUNT_SSO_ENABLED` | Optional switch (auth app, not a secret): whether account sign-in is configured (#2307). The old auth account paths and the signed-in auth home send the visitor to `ACCOUNT_APP_URL` only when it is `true` (or `1`); otherwise the paths answer 503 and the visitor stays on auth. Unset or empty: on in development, off elsewhere; `false`/`0` forces it off. `docker-compose.deploy.yml` sets it to `true` only when `ACCOUNT_SSO_CLIENT_SECRET` is set (`${ACCOUNT_SSO_CLIENT_SECRET:+true}`), so no new deploy secret or `render-env.py` key is needed and auth never reads the secret |
| `BARRELS_ADMIN_APP_URL` | Optional Barrels staff console URL for the account-page app links and the signed-out "sign in again" link |
| `ADMIN_APP_URL` | Optional GMS Admin (GMS/GAA portal, `gms.*`) URL for the account-page app links |
| `MBIA_APP_URL` | Optional airport website URL for the account-page app links |
| `GMS_APP_URL` | Optional GMS weather site URL for the account-page app links |
| `DOCS_APP_URL` | Optional docs site URL for the account-page app links |
| `SIGNAL_APP_URL` | Optional Signal URL for the account-page app links |
| `EVENTS_APP_URL` | Optional Events URL for the account-page app links |

The `*_APP_URL` links fall back to the local ports in `docs/ports.md` in development. In staging and production an unset URL leaves that app listed but not clickable.

### `AUTH_ALLOWED_RETURN_HOSTS` — how it works

After a successful sign-in, the auth app reads a `return_to` query parameter and redirects the user back to the originating app. `getSafeReturnTo()` in `apps/web/auth/src/lib/return-to.ts` validates that the redirect target's origin is in this allowlist. Matching is exact (ADR-0043): the origins of `AUTH_APP_URL` and the `*_APP_URL` settings are always accepted, plus each entry listed here; a leading-dot or wildcard entry such as `.barrels.gd` is ignored. Bare hosts mean `https`; `localhost` entries and the local ports in `ports.md` work outside production only.

**If a host is missing from the allowlist, the redirect silently falls back to `/` with no error.** The user signs in successfully but lands on the auth app home page instead of where they came from.

Local dev value (all apps):

```text
AUTH_ALLOWED_RETURN_HOSTS=localhost:3001,localhost:3002,localhost:3003,localhost:3004
```

Port map: 3001=gaa-admin, 3002=docs, 3003=gms, 3004=signal. See [`ports.md`](./ports.md) for the canonical allocation.

For staging/production, replace with the actual subdomain hosts (no port needed).

**Production** (exact hosts; list every app that sends users back to auth):

```text
AUTH_ALLOWED_RETURN_HOSTS=https://account.barrels.gd,https://admin.barrels.gd,https://bookings.barrels.gd,https://cap.barrels.gd,https://cms.barrels.gd,https://gmspro.barrels.gd,https://scan.barrels.gd,https://shopkeeper.barrels.gd,https://salesbus.barrels.gd,https://janitor.barrels.gd
```

Staging uses the same labels under `staging.barrels.gd`. The shared Compose file
gives the `web-auth` service the app-URL variables the code honours as they are
(auth, gms portal, admin, docs, weather, signal, mbia, events, account) and one exact
`https://` entry in `AUTH_ALLOWED_RETURN_HOSTS` for each other app that signs in
through it (account, admin, bookings, cap, cms, gmsdash, and the phone apps scan,
shopkeeper, salesbus and janitor), all built from `${BASE_DOMAIN}`. A leading-dot
entry such as `.${BASE_DOMAIN}` is ignored by the code and reaches no app.
`EXTRA_RETURN_HOSTS`, if set, is appended as it is and must start with a comma.
`scripts/production/auth-return-origins.test.mjs` fails when an app in the API
registry is neither honoured nor named. `learn` is named as well: it is a static site
with a sign-in link and no API registry entry, so that test lists it as its one
exception. In development `return-to.ts` also accepts Learn's port, 3046. Babydoll does not sign in through the auth
app, so it is not listed. Current production configuration does not add `.weather.gd`. Production CORS origins are the
frontend hosts listed in `infra/docker/production.env` (`BACKEND_CORS_ORIGINS`);
staging lists the staging equivalents of the apps it serves.

The superseded
weather.gd go-live plan is historical context, not an active allowlist recipe.

### Apps that sign in with a Barrels account

Each app signs in with the Barrels account through auth.barrels.gd (ADR-0017)
and keeps its own host-only session cookie. "Sign in" appears only when the
app's secret is set; the same value must be set for the API. Elections
(Cloudflare Pages) and the weather site (gms) have no sign-in and are not
listed here.

| Site | Registry key | Secret | Cookie (default) |
|---|---|---|---|
| docs | `docs` | `DOCS_SSO_CLIENT_SECRET` | `docs_session` (unused: docs has no sign-in since 30 Nov 2026; a static site on Cloudflare Pages (docs/deployment.md); the registration stays until the owner removes it) |
| signal | `signal` | `SIGNAL_SSO_CLIENT_SECRET` | `signal_session` (unused: signal has no sign-in since 30 Nov 2026; a static site on Cloudflare Pages (docs/deployment.md)) |
| mbia | `mbia` | `MBIA_SSO_CLIENT_SECRET` | `mbia_session` (unused: mbia has no sign-in since 30 Nov 2026; a static site on Cloudflare Pages (docs/deployment.md)) |
| gmsdash | `gmsdash` | `GMSDASH_SSO_CLIENT_SECRET` | `gmsdash_session` |
| bookings | `bookings` | `BOOKINGS_SSO_CLIENT_SECRET` | `bookings_session` |
| account | `account` | `ACCOUNT_SSO_CLIENT_SECRET` | `account_session` |
| events | `events` | `EVENTS_SSO_CLIENT_SECRET` | `events_session` |
| cap (desk) | `cap` | `CAP_SSO_CLIENT_SECRET` | `cap_desk_session` |
| ops | `ops` | `OPS_SSO_CLIENT_SECRET` | `ops_session` |
| admin | `barrels-admin` | `BARRELS_ADMIN_SSO_CLIENT_SECRET` | `barrels_admin_session` |
| gaa-admin | `gaa-admin` | `GAA_ADMIN_SSO_CLIENT_SECRET` | `admin_session` |
| cms | `cms` | `CMS_SSO_CLIENT_SECRET` | `cms_session` |
| hr | `hr` | `HR_SSO_CLIENT_SECRET` | `hr_session` |

Each app names its cookie with its own `<APP>_SESSION_COOKIE_NAME` (for example
`HR_SESSION_COOKIE_NAME` in `apps/web/hr`), defaulting to the value above. Docs no longer
reads `DOCS_SESSION_COOKIE_NAME`; only its example file still lists it.

The weather site (gms) has no account button and no general sign-in (owner,
1 Nov 2026). Its only sign-in is the climate data request form (#4067), which
uses the `weather` registry key: `src/auth/config.py` reads `WEATHER_APP_URL`
and `WEATHER_SSO_CLIENT_SECRET`, `docker-compose.deploy.yml` passes both (to the
API, and the secret also to `web-gms`), and `deploy.yml` and `render-env.py`
carry the secret. `web-gms` also reads `WEATHER_SESSION_COOKIE_NAME` and
`AUTH_APP_URL`. Empty secret: that sign-in answers 503.

The units switch is on the home page only (it lives in the home hero card, not
the header), so other pages show the saved choice without a control.

In `infra/docker/docker-compose.deploy.yml` every web service (and the CMS) sets
`AUTH_API_URL: http://api:8000`, never the public `https://api.<domain>`.
Calling the public hostname hairpins through Traefik, which replaces the
forwarded browser address with the web container's, so FastAPI rate limits and
audit logs would key every user on one address.
`scripts/production/internal-api-url.test.mjs` enforces this.

Each also needs `AUTH_API_URL`, `AUTH_API_V1_STR` and `AUTH_APP_URL`. The API
needs `<SITE>_APP_URL` (defaults to the local port) and the matching secret.
Secrets are optional GitHub environment secrets (32+ characters).

| Variable | Purpose |
|---|---|
| `AUTH_API_URL` | FastAPI base URL |
| `AUTH_API_V1_STR` | API version prefix |
| `AUTH_ALLOWED_RETURN_HOSTS` | Safe redirect hosts used by shared auth helpers |
| `CAP_API_URL` | **gms only.** FastAPI base URL for the unauthenticated public CAP endpoints (`/api/cap/*`) that render the current-warnings panel. Separate from `AUTH_API_URL` because these endpoints need no session |
| `TRUSTED_WEB_SECRET` / `VISITOR_IP_PROXY_HOPS` | Worker only (not passed to the Docker service): the visitor-address pair, so the API keys the sign-in hand-off limit (`/auth/apps/gaa-admin/handoff/redeem`) on the visitor (`CF-Connecting-IP`, read on Workers only) and not on shared Cloudflare addresses. `TRUSTED_WEB_SECRET` is a Worker secret, the same value as the API's (32+ characters); the hops value is set in `wrangler.jsonc` (1) |
| `NEXT_PUBLIC_SENTRY_DSN` / `NEXT_PUBLIC_SENTRY_ENVIRONMENT` | Optional browser error reporting |
| `NEXT_PUBLIC_POSTHOG_KEY` / `NEXT_PUBLIC_POSTHOG_HOST` | Optional browser analytics |
| `NEXT_PUBLIC_SITE_URL` | Canonical public address, used as `metadataBase` so share previews get absolute links. Read at run time from the container (`docker-compose.deploy.yml` sets `https://<host>.${BASE_DOMAIN}`); the image build passes an address only for pages prerendered at build. Elections (Cloudflare Pages) sets it in its build. Defaults to the local port. gms, docs, events, elections, signal and mbia read it. |

### gaa-admin (`apps/web/gaa-admin/.env.local`)

gaa-admin hosts the consolidated CAP/HR/wxwatch/wxproducts/eRegister/janitorial/transport/salesbus modules (2026-06), but FastAPI owns their database connections. The web app only needs API and auth settings.

| Variable | Purpose |
|---|---|
| `AUTH_APP_URL` | URL of the auth app (e.g. `http://localhost:3000`) |
| `AUTH_API_URL` | FastAPI base URL |
| `AUTH_API_V1_STR` | API version prefix |
| `ADMIN_SESSION_COOKIE_NAME` | Host-only session cookie (default `admin_session`); must match the API's `BROWSER_SESSION_COOKIE_NAME` |
| `GAA_ADMIN_SSO_CLIENT_SECRET` | Same value as the API's; without it `/auth/callback` returns 503 and nobody can sign in |
| `NEXT_PUBLIC_API_URL` | FastAPI public URL for client-side requests |
| `RESEND_API_KEY` | Email sending (server-side only) |
| `CAP_API_URL` | FastAPI base URL for the consolidated CAP module |
| `CAP_DESK_URL` | CAP warning desk URL: the destination of the retired `/cap/*` pages (HTTP 307) and of every CAP link in the portal (default `http://localhost:3010/desk`; `https://cap.${BASE_DOMAIN}/desk` in deployment) |
| `HR_APP_URL` | Optional, gaa-admin. Origin of Barrels HR (`https://hr.barrels.gd`; staging `https://hr.staging.barrels.gd`). When set, the portal's HR dashboard shows an "Open the new HR site" link; unset hides it. Passed through Compose to gaa-admin and the API (`infra/docker/docker-compose.deploy.yml`). The admin console (`web-admin`) links to it from the First HR administrator page (default `http://localhost:3016`; `apps/web/admin/wrangler.jsonc`) |
| `OPS_APP_URL` | Optional, gaa-admin. Origin of Operations (`https://ops.barrels.gd`; staging `https://ops.staging.barrels.gd`), where `/bus`, `/janitor` and `/salesbus` are sent while the release switch `ops-airport-services` is on. Unset, they stay in GMS Admin |
| `JANITOR_APP_URL` | Janitor app origin, for gaa-admin and ops (set in `apps/web/ops/wrangler.jsonc`). Area QR labels encode `<origin>` and the signed path from the API (`/a/v1.<area code>.<signature>`; the API refuses the bare code). Unset, a label has the path only: the scanner in the app reads it, a phone's camera does not, and the labels page says so |
| `NEXT_PUBLIC_WXWATCH_OBJECT_STORAGE` | `true` or `false` (code default `false`): whether weather images come from object storage. The Docker image build sets it to `true` (`ARG` in `apps/web/gaa-admin/Dockerfile`), so it is build-time |
| `WXPRODUCTS_ACCESS_TOKEN` | Only `scripts/publish-local-forecasts.mjs`: personal access token of an authorised local author. Not read by the app |
| `NEXT_PUBLIC_SENTRY_DSN` / `NEXT_PUBLIC_SENTRY_ENVIRONMENT` | Optional browser error reporting |
| `NEXT_PUBLIC_POSTHOG_KEY` / `NEXT_PUBLIC_POSTHOG_HOST` | Optional browser analytics |

**Local production builds.** `next build` validates this env schema, so without `RESEND_API_KEY` a local `turbo run build --filter=@barrelsgd/web-gaa-admin` fails with `Invalid environment variables`. Export a placeholder in the shell for that one build (for example `RESEND_API_KEY=re_placeholder pnpm turbo run build --filter=@barrelsgd/web-gaa-admin`). Do not write it to any `.env*` file. The example file already carries `RESEND_API_KEY=dev-placeholder`.

### admin (`apps/web/admin/.env.local`)

The Barrels control plane. It holds no database credentials and calls FastAPI only.

| Variable | Purpose |
|---|---|
| `AUTH_APP_URL` | URL of the auth app (default `http://localhost:3000`) |
| `AUTH_API_URL` | FastAPI base URL (default `http://localhost:8000`); also the target of the status probes |
| `AUTH_API_V1_STR` | API version prefix (default `/api/v1`) |
| `BARRELS_ADMIN_SESSION_COOKIE_NAME` | Host-only session cookie (default `barrels_admin_session`) |
| `BARRELS_ADMIN_SSO_CLIENT_SECRET` | Same value as the API's; without it `/auth/callback` returns 503 and nobody can sign in |
| `NEXT_PUBLIC_SENTRY_DSN` / `NEXT_PUBLIC_SENTRY_ENVIRONMENT` / `NEXT_PUBLIC_RELEASE` | Optional error reporting; the release label shows on the Overview. No analytics |

### cap (`apps/web/cap`, optional)

The public CAP alert hub plus the staff warning desk under `/desk`. No database. Public pages read the unauthenticated `/api/cap/*` feeds on the server and never read cookies. The desk signs in through auth.barrels.gd (ADR-0017, ADR-0054) and its browser calls go through the allow-listed proxy `/desk/api/...`.

| Variable | Purpose |
|---|---|
| `CAP_API_URL` | FastAPI base URL for the public CAP feeds (default `http://localhost:8000`; `http://api:8000` in deployment) |
| `GMS_SITE_URL` | GMS website, for "official source" and "how to get alerts" links (default `https://weather.barrels.gd`) |
| `AUTH_APP_URL` / `AUTH_API_URL` / `AUTH_API_V1_STR` | Desk only: the auth app (default `http://localhost:3000`), FastAPI (default `http://localhost:8000`) and its prefix (default `/api/v1`) |
| `CAP_SESSION_COOKIE_NAME` | Desk only: host-only session cookie (default `cap_desk_session`) |
| `CAP_SSO_CLIENT_SECRET` | Desk only: same value as the API's; without it desk sign-in says it is switched off and `/auth/callback` returns 503 |
| `NEXT_PUBLIC_SITE_URL` | Canonical address for absolute links (run time; default `http://localhost:3010`) |
| `NEXT_PUBLIC_SENTRY_DSN` / `NEXT_PUBLIC_SENTRY_ENVIRONMENT` / `NEXT_PUBLIC_RELEASE` | Optional server-side error reporting. No client SDK and no analytics, to keep pages light |

### ops (`apps/web/ops/.env.local`)

Operations picture desk (staff scope; sign-in through the Barrels auth app). No database; it calls the `/org/*` routes with the person's token. Not yet in the Docker release set.

| Variable | Purpose |
|---|---|
| `AUTH_API_URL` / `AUTH_API_V1_STR` / `AUTH_APP_URL` | FastAPI base URL, API prefix and the Barrels sign-in app |
| `OPS_SESSION_COOKIE_NAME` | Host-only session cookie (default `ops_session`) |
| `OPS_SSO_CLIENT_SECRET` | Same value as the API's (32+ characters, different from every other app's); without it `/auth/callback` returns 503 and nobody can sign in |
| `TRUSTED_WEB_SECRET` / `VISITOR_IP_PROXY_HOPS` | Worker only: the visitor-address pair, so the API keys the sign-in hand-off limit on the visitor and not on shared proxy addresses |

### gmsdash (`apps/web/gmsdash/.env.local`)

GMS Pro (model meteograms for entitled organisations). No database; it calls the `/models/*` routes with the person's app-scoped token.

| Variable | Purpose |
|---|---|
| `AUTH_API_URL` / `AUTH_API_V1_STR` / `AUTH_APP_URL` | FastAPI base URL (`http://api:8000` in deployment), API prefix and the Barrels sign-in app |
| `GMSDASH_SESSION_COOKIE_NAME` | Host-only session cookie (default `gmsdash_session`) |
| `NEXT_PUBLIC_GMS_APP_URL` | The weather site that the warnings and forecast links open. Unset: the public site from the app catalogue |
| `TRUSTED_WEB_SECRET` / `VISITOR_IP_PROXY_HOPS` | Worker only (not passed to the Docker service): the visitor-address pair, so the API keys the sign-in hand-off limit (`/auth/apps/gmsdash/handoff/redeem`) on the visitor and not on shared Cloudflare addresses. `TRUSTED_WEB_SECRET` is a Worker secret, the same value as the API's (32+ characters); the hops value is set in `wrangler.jsonc` (1) |
| `GMSDASH_SSO_CLIENT_SECRET` | Same value as the API's; without it `/auth/callback` returns 503 and nobody can sign in |
| `NEXT_PUBLIC_SENTRY_DSN` / `NEXT_PUBLIC_SENTRY_ENVIRONMENT` / `NEXT_PUBLIC_RELEASE` | Optional error reporting |

### account (`apps/web/account/.env.local`)

Barrels account (ADR-0057): a person's profile and profile photo. Every page needs a Barrels sign-in; the photo is uploaded and read through the same-origin `/api/v1/*` proxy, which exchanges the session cookie for a bearer token. No database; the API is called from the server at `AUTH_API_URL`.

| Variable | Purpose |
|---|---|
| `AUTH_API_URL` / `AUTH_API_V1_STR` / `AUTH_APP_URL` | FastAPI base URL (`http://api:8000` in deployment), API prefix and the Barrels sign-in app |
| `ACCOUNT_SESSION_COOKIE_NAME` | Host-only session cookie (default `account_session`) |
| `ACCOUNT_SSO_CLIENT_SECRET` | Same value as the API's registration for `account`; without it `/auth/callback` returns 503. Optional in deployment (empty keeps sign-in off). A GitHub environment secret passed by `deploy.yml` and rendered by `render-env.py` |
| `TRUSTED_WEB_SECRET` / `VISITOR_IP_PROXY_HOPS` | Worker only (not passed to the Docker service): the visitor-address pair, so the API keys the sign-in hand-off limit (`/auth/apps/account/handoff/redeem`) on the visitor and not on shared Cloudflare addresses. Same value as the API's, 32+ characters; hops default 1. See `docs/operations/account-on-workers.md` |
| `NEXT_PUBLIC_SENTRY_DSN` / `NEXT_PUBLIC_SENTRY_ENVIRONMENT` / `NEXT_PUBLIC_RELEASE` | Optional error reporting |
| `NEXT_PUBLIC_FUNNEL_ANALYTICS_KEY` / `_HOST` / `_ENABLED` | Optional cookieless funnel events, off unless the key is set (see [Funnel analytics](#funnel-analytics-bookings-events-account)) |

### bookings (`apps/web/bookings`, optional)

Barrels Bookings. Only `/studio` needs sign-in; the public booking pages (`/[slug]`) need no sign-in. No database; the Bookings API is called from the server only, at `AUTH_API_URL`.

| Variable | Purpose |
|---|---|
| `AUTH_API_URL` / `AUTH_API_V1_STR` / `AUTH_APP_URL` | FastAPI base URL (`http://api:8000` in deployment), API prefix and the Barrels sign-in app |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | Optional public Turnstile key for the booking form. Unset: no widget and no token. Read at run time by the web container |
| `BOOKINGS_SESSION_COOKIE_NAME` | Host-only session cookie (default `bookings_session`) |
| `TRUSTED_WEB_SECRET` / `VISITOR_IP_PROXY_HOPS` | The visitor-address pair for the public booking form and the sign-in hand-off (`/auth/apps/bookings/handoff/redeem`), so the API keys those limits on the visitor and not on shared Cloudflare addresses on Workers (see the FastAPI table) |
| `BOOKINGS_SSO_CLIENT_SECRET` | Same value as the API's registration for `bookings`; without it `/auth/callback` returns 503 and nobody can sign in. Optional in deployment (empty keeps sign-in off) |
| `NEXT_PUBLIC_SENTRY_DSN` / `NEXT_PUBLIC_SENTRY_ENVIRONMENT` / `NEXT_PUBLIC_RELEASE` | Optional error reporting |
| `NEXT_PUBLIC_FUNNEL_ANALYTICS_KEY` / `_HOST` / `_ENABLED` | Optional cookieless funnel events, off unless the key is set (see [Funnel analytics](#funnel-analytics-bookings-events-account)) |

### signal (`apps/web/signal/.env.local`)

Signal has no database; newsletter sign-up is proxied to FastAPI (`/api/v1/subscriptions`). All variables are optional with sensible defaults.

| Variable | Purpose |
|---|---|
| `AUTH_API_URL` | FastAPI origin the subscribe route proxies to (default `http://localhost:8000`) |
| `NEXT_PUBLIC_SITE_URL` | Public site URL (default `http://localhost:3004`) |
| `NEXT_PUBLIC_SENTRY_DSN` | Sentry DSN (optional) |
| `NEXT_PUBLIC_SENTRY_ENVIRONMENT` | Sentry environment label (default: `development`) |
| `SIGNAL_SESSION_COOKIE_NAME` / `SIGNAL_SSO_CLIENT_SECRET` | Host-only session cookie (default `signal_session`) and the single sign-on secret (same value as the API's; empty keeps "Sign in" off) |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | Optional public Turnstile site key for the subscribe form; unset: no widget |

### events (`apps/web/events`, optional)

Barrels Events. No database; the Events API is called from the server at `AUTH_API_URL`. No committed example: every setting has a default.

| Variable | Purpose |
|---|---|
| `AUTH_API_URL` / `AUTH_API_V1_STR` / `AUTH_APP_URL` | FastAPI base URL (`http://api:8000` in deployment), API prefix and the Barrels sign-in app |
| `EVENTS_SESSION_COOKIE_NAME` | Host-only session cookie (default `events_session`) |
| `EVENTS_SSO_CLIENT_SECRET` | Same value as the API's; 32+ characters; empty keeps sign-in off |
| `TRUSTED_WEB_SECRET` / `VISITOR_IP_PROXY_HOPS` | The visitor-address pair (see the FastAPI table) |
| `NEXT_PUBLIC_SITE_URL` | Canonical address for absolute links (run time; default `http://localhost:3009`) |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | Optional Cloudflare Turnstile site key for the ticket claim (run time). Empty: no widget and the claim is sent without a token (fine while the API has `EVENTS_TURNSTILE_ENABLED` off). Set: the widget's token goes with each claim and the widget resets after every submit |
| `NEXT_PUBLIC_FUNNEL_ANALYTICS_KEY` / `_HOST` / `_ENABLED` | Optional cookieless funnel events, off unless the key is set (see [Funnel analytics](#funnel-analytics-bookings-events-account)) |

### MBIA (`apps/web/mbia/.env.local`, optional)

MBIA is a static export for Cloudflare Pages (ADR-0073): every variable is public and read
when the site is built (or from `/runtime-env.js` in the container). It has no server
secrets. Its typed defaults allow it to run without an env file.

| Variable | Purpose |
|---|---|
| `NEXT_PUBLIC_API_URL` | FastAPI origin the browser calls for the flight board and the contact form (default `http://localhost:8000`; the Pages build picks production or staging from the branch, `scripts/static-export.mjs`). The recipient inbox is set in the organisation admin |
| `NEXT_PUBLIC_SITE_URL` | Public site URL (default: `http://localhost:3005`) |
| `NEXT_PUBLIC_SENTRY_DSN` | Optional browser Sentry DSN |
| `NEXT_PUBLIC_SENTRY_ENVIRONMENT` | Sentry environment label (default: `development`) |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | Optional public Turnstile site key for the contact form. Unset: no widget and no token (fine while FastAPI has `TURNSTILE_ENABLED` off) |

### Commit web (`apps/web/commit`, Cloudflare Pages)

Read through `src/env.ts` (hand-written, no schema library). The site is static and needs no variables in production.

| Variable | Purpose |
|---|---|
| `COMMIT_SITE_URL` | Public origin for metadata, the sitemap and RSS links (default `https://commit.barrels.gd`; only the origin of the value is kept) |

### GAA corporate web (`apps/web/gaa`, Cloudflare Pages)

Read through `src/env.ts` (hand-written, no schema library) when the site is built. Without any of them the site builds safe: not listed by search engines, no careers, news or tenders page. A switch is on only for the exact word `true`. Both build steps read the settings files with the loader of Next.js, so a value in `.env.local` or `.env.production` counts for the pages and for the headers.

| Variable | Purpose |
|---|---|
| `GAA_LAUNCHED` | Lets search engines list the site. Off: noindex in the pages and the response headers, no sitemap. Belongs to the production build only: staging and preview builds never set it, and a Pages build of another branch than `main` ignores it |
| `GAA_SHOW_CAREERS` | Publishes the careers page and every link to it. Turn on when GAA confirms which positions are open |
| `GAA_SHOW_NEWS` | Publishes the news pages and every link to them. Needs at least one article in `content/news/`; without one the section stays hidden |
| `GAA_SHOW_TENDERS` | Publishes the tenders and notices page, its files in `public/documents/` and every link to them. Turn on when GAA names who posts them |
| `GAA_SITE_URL` | Public origin for metadata, canonical links and the sitemap (default `https://gaa.barrels.gd`; only the origin of an http or https address is kept) |

### Games web (`apps/web/games`, Cloudflare Pages)

Read through `src/env.ts` (hand-written, no schema library). The site is static and needs no variables in production; each value falls back to its default when unset or invalid.

| Variable | Purpose |
|---|---|
| `GAMES_SITE_URL` | Public origin for metadata, the sitemap and the sign-in return address (default `https://games.barrels.gd`; only the origin of the value is kept) |
| `NEXT_PUBLIC_AUTH_APP_URL` | Shared sign-in origin the header's Sign in link goes to (default `https://auth.barrels.gd`; build time) |

### Learn web (`apps/web/learn`, Cloudflare Pages)

Read through `src/env.ts` (hand-written, no schema library). The site is static and needs no variables in production; each value falls back to its default when unset or invalid. The staging Pages project must set both, or its pages point at production.

| Variable | Purpose |
|---|---|
| `LEARN_SITE_URL` | Public origin for metadata, the sitemap, `llms.txt` and the sign-in return address (default `https://learn.barrels.gd`; only the origin of the value is kept) |
| `NEXT_PUBLIC_AUTH_APP_URL` | Shared sign-in origin the header's Sign in link goes to (default `https://auth.barrels.gd`; build time) |
| `LEARN_SHOW_ISLAND` | `true` puts the Digital Grenada game (`/it-lab/island`) on a build that would leave it out, such as live (default off; build time). `next dev` and Pages builds of any branch but `main` always have it |

### Elections web (`apps/web/elections`, Cloudflare Pages)

Static, no sign-in, not part of the shared images. `NEXT_PUBLIC_SITE_URL` is its public address (build time; default `http://localhost:3007`); `NEXT_PUBLIC_SENTRY_DSN`, `NEXT_PUBLIC_SENTRY_ENVIRONMENT` and `NEXT_PUBLIC_RELEASE` are optional build-time reporting settings. No committed example.

### Barrels company site (`apps/web/barrels`, Cloudflare Pages, static)

No runtime variables. The Pages build passes the Turnstile site key to `build.mjs` as an argument (`NEXT_PUBLIC_TURNSTILE_SITE_KEY`, a Cloudflare Pages build variable), which writes `dist/turnstile-config.mjs`.

### Scanner (`apps/pwa/printix`, Vite, Cloudflare Pages)

| Variable | Purpose |
|---|---|
| `VITE_API_URL` | Origin of the FastAPI service the scanner calls with its pairing secret. Build time: Vite writes `VITE_*` values into the browser bundle, so it is never a secret. `https` only, or `http` on `localhost`/`127.0.0.1` (`apps/pwa/printix/src/env.ts`); anything else, or unset, becomes empty and the scanner shows "not connected". Production build: `VITE_API_URL=https://api.barrels.gd pnpm --filter @barrelsgd/pwa-printix build`. The example file sets the local API |
| `VITE_AUTH_URL` | Origin of auth.barrels.gd, where scanner organisers sign in (ADR-0086). Build time, never a secret. `https` only, or `http` on `localhost`/`127.0.0.1` (`apps/pwa/printix/src/env.ts`); a bad or unset value falls back to `https://auth.barrels.gd`. Staging build: `VITE_AUTH_URL=https://auth.staging.barrels.gd`. The example file leaves it unset |

### Shop Keeper, Salesbus, Janitor and Bus (`apps/pwa/shopkeeper`, `apps/pwa/salesbus`, `apps/pwa/janitor`, `apps/pwa/bus`, Cloudflare Pages)

Static exports with no server and no secret. Each Pages project sets its values as build variables ([deployment guide](deployment.md#shop-keeper-and-salesbus-cloudflare-pages)); there is no committed example file.

| Variable | Purpose |
|---|---|
| `NEXT_PUBLIC_API_URL` | Origin of the FastAPI service the app calls. Build time: Next.js writes it into the browser bundle, so it is never a secret. `https` only, or `http` on `localhost`/`127.0.0.1` (`src/env.ts`); anything else, or unset, means "not connected" and the app calls nothing. Production projects: `https://api.barrels.gd`; staging projects: `https://api.staging.barrels.gd`. The last build step (`pwa-kit-pages-headers`) writes the same origin into `connect-src` of `out/_headers` |
| `NODE_VERSION` | `24` in every Pages project (the build step needs Node 24.2 or later and fails loudly on older Node) |
| `CF_PAGES`, `CF_PAGES_BRANCH` | Set by Cloudflare Pages, never by hand. With `CF_PAGES=1` the build step passes only branch `main` with exactly `https://api.barrels.gd` and branch `staging` with exactly `https://api.staging.barrels.gd`; a missing value, any other value (compared as text) and any other branch fail the build |

### Babydoll web (`apps/web/babydoll`, static)

No environment variables. The site is a static export with no server code
(owner, 13 Nov 2026); the booking address is `ONLINE_BOOKING_URL` in
`src/data/site.ts`.

FastAPI: `BOOKINGS_BABYDOLL_SITE_URL` (default `https://babydollbeautybar.com`) is read only by the on-demand Babydoll seed (`src/bookings/seed.py`) for the public site row. The seed builds the booking manage link from `BOOKINGS_APP_URL` (`<app>/<public slug>/booking/{token}`), because the manage page lives in the bookings app.

### Staging demo seed (`apps/api/fastapi/scripts/seed_staging_demo.py`)

An operator opt-in for the staging API container only; it is not in the deploy workflow, `render-env.py` or any compose file, and nothing is stored as a secret.

| Variable | Description |
| --- | --- |
| `DEMO_SEED_ENABLED` | Set to `true` on the command line (`docker compose -p grenmet-staging exec -e DEMO_SEED_ENABLED=true api python scripts/seed_staging_demo.py --apply`) to allow the synthetic Bookings and Events demo data. Anything else, or unset, refuses. The script also refuses unless the API's own `ENVIRONMENT` is `staging`, and the configured database name must end with `_staging`, so production and local runs exit with status 2 before touching the database. Demo bookings are found by their `[demo] <key>` notes; editing those in the studio makes a re-run recreate them (possibly failing on a slot conflict). Never set it in a GitHub environment or a `.env*` file. |

### Sample data (`apps/api/fastapi/scripts/seed_sample.py`)

| Variable | Description |
| --- | --- |
| `SAMPLE_SEED_ENABLED` | Set to `true` on the command line to allow the made-up sample data on staging (`docker compose -p grenmet-staging exec -e SAMPLE_SEED_ENABLED=true api python scripts/seed_sample.py --apply`). Anything else, or unset, refuses. On staging the name of every database it writes to must end with `_staging`. Locally the variable is not needed, but every database must be on one server and port of the same machine. Any other `ENVIRONMENT` is refused. Never set it in a GitHub environment or a `.env*` file. |

### Scrapy script (`scripts/scrapy-wxwatch/.env.local`)

| Variable | Purpose |
|---|---|
| `WXWATCH_API_URL` | Archive endpoint base; default `http://127.0.0.1:8000/api/v1/wxwatch`; use HTTPS off localhost |
| `WXWATCH_INGEST_TOKEN` | Use the environment's existing ingest secret (at least 32 characters), shared by FastAPI and every collector. See [Wind and wave maps](operations/weather-pictures.md#1-the-key) for initial setup |
| `IMAGES_STORE` | Local image directory (default `data/images` under the collector). Ignored when the four object-storage values below are set |
| `STORAGE_ENDPOINT_URL`, `STORAGE_BUCKET`, `STORAGE_ACCESS_KEY_ID`, `STORAGE_SECRET_ACCESS_KEY` | Set all four together to store images in an S3-compatible bucket; a partial set is refused. Optional `STORAGE_REGION` (default `us-east-1`), `STORAGE_PREFIX` (default `wxwatch`) and `STORAGE_OBJECT_ACL` (`private` or `public-read`, default `private`) |

Collector `DB_*` variables are retired and no longer in the example. Only FastAPI
uses `WXWATCH_DATABASE_URL`. The stale-feed and alert settings
(`WXWATCH_ALERT_ORGANISATION_ID`, `WXWATCH_FEED_STALE_MINUTES`,
`WXWATCH_FEED_IGNORED_SOURCES`) are FastAPI settings, see the table below.

---

## Staging and production

The active deployment uses three layers:

1. `infra/docker/staging.env` or `infra/docker/production.env` supplies committed,
   non-secret topology such as domains, database names, image coordinates,
   volume names, and router suffixes.
2. `scripts/production/render-env.py` (run by `scripts/production/core.sh` during
   the deploy) writes `runtime/.env.local` on the host from the GitHub
   environment secrets and variables, and derives database URLs and image tags.
3. `infra/docker/docker-compose.deploy.yml` consumes both files; the later
   `runtime/.env.local` wins.

| Layer | Representative variables |
|---|---|
| Committed non-secret configuration | `ENVIRONMENT`, `BASE_DOMAIN`, `DOMAIN`, `ROUTER_SUFFIX`, `EXTRA_RETURN_HOSTS`, database names/users, `REGISTRY`, `IMAGE_NAME`, `GHCR_OWNER`, `PROJECT_NAME`, CORS origins, volume names |
| Required runtime inputs from GitHub environments | `SECRET_KEY`, Postgres and module database passwords, `FIRST_SUPERUSER`, `FIRST_SUPERUSER_PASSWORD`, `RESEND_API_KEY`, `GAA_ADMIN_SSO_CLIENT_SECRET`, `CMS_SSO_CLIENT_SECRET` |
| Proxy and TLS inputs | `CLOUDFLARE_PROXY_ENABLED` (GitHub environment variable; `true` or `false`, unset is off; `render-env.py` refuses to render staging unless it is `true`, because Cloudflare Access is staging's only gate; [Cloudflare proxy runbook](operations/cloudflare-proxy.md)), `CLOUDFLARE_ORIGIN_SECRET` (GitHub environment secret, required when the switch is on: 32 to 128 letters, digits, `-` or `_`, different from every other deployment secret; the header Cloudflare adds and Traefik's origin gate requires) and the optional `CLOUDFLARE_ORIGIN_SECRET_PREVIOUS` (also accepted during a rotation), `EMAIL`, `USERNAME`, `HASHED_PASSWORD` (Traefik dashboard, SSH tunnel only); staging only: `ADMINER_BASIC_AUTH_USERS` (htpasswd bcrypt lines, validated by `render-env.py`; staging web hosts have no password, access is Cloudflare Access) |
| Optional deployment integrations | `SENTRY_DSN` and `STORAGE_*` |
| Derived at deployment time | `TAG`, `WEB_TAG`, `WXWATCH_DB_URL`, `WXPRODUCTS_DB_URL`, `WXPRODUCTS_RUNTIME_DB_URL`, `JANITORIAL_DB_URL`, `TRANSPORT_DB_URL`; from `CLOUDFLARE_PROXY_ENABLED`: `VISITOR_IP_PROXY_HOPS` (1 or 2), `TRAEFIK_FORWARDED_HEADERS` (`insecure=false` or `trustedIPs=` the ranges in `infra/cloudflare/ip-ranges.txt`), `TRAEFIK_CLIENT_IP_DEPTH` (0 or 1), `TRAEFIK_ACME_CHALLENGE` (TLS or HTTP challenge), `TRAEFIK_ORIGIN_GATE_RULE` (off: matches nothing; on: Cloudflare ranges without the origin secret header get 403) |

`infra/docker/.env.staging.example` and `.env.prod.example` are retired: they
feed only the retired prototype compose files (`docker-compose.staging.yml` and
`docker-compose.prod.yml`), are not inputs to the active deployment workflow, and
carry a banner saying so. Do not use them as the deployment source of truth.

---

## Build, test and platform switches

These are read by tooling or by the platform, not set per environment in the
example files.

| Variable | Read by | Purpose |
|---|---|---|
| `NODE_ENV` | Next.js, Vitest | `development`, `test` or `production`; set by the toolchain, never by hand. Declared in turbo's `globalEnv` |
| `NEXT_RUNTIME` | Next.js | `nodejs` or `edge`; set by Next.js, read by `instrumentation.ts` and the Sentry configs |
| `CI` | Playwright configs, `next.config.*` | Set by GitHub Actions; turns on CI behaviour (retries, quieter output) |
| `E2E_WEB_SERVER` | `apps/web/{auth,bookings,cap,gaa-admin,gms}/playwright.config.ts` | `start` serves the production build for the "Browser journeys" workflow; the default is `pnpm dev` |
| `SKIP_ENV_VALIDATION` | account, admin, bookings, cap, elections, events, gmsdash and others' `env.ts` | `true` skips the typed env check (Docker builds and unit tests). Never set at run time |
| `SENTRY_PROJECT` | web `next.config.*`, Dockerfile `ARG` | Sentry project name(s) for source-map upload at image build; empty disables the upload |
| `SENTRY_AUTH_TOKEN` | web image build (`secrets:` in `build-web-images.yml`), deploy marker | Environment-scoped token for source-map upload and the post-deploy release marker; build secret, never an `ARG` |
| `NEXT_PUBLIC_RELEASE` | web apps | Release label (commit SHA); the image build and compose set it |
| `NEXT_PUBLIC_ENVIRONMENT` | `readPublicEnv` | Environment label for the browser; one of the thirteen run-time public settings (see "Public settings at run time") |
| `PORT` | Next.js, Dockerfiles | Listen port in containers; local `next dev` ports come from each app's `dev` script (docs/ports.md) |
| `CMS_TEST_DATABASE_URL` | `apps/web/cms` tests | Isolated database for the CMS test suite; unset skips those tests |
| `COMMIT_SITE_URL` | `apps/web/commit` | See the Commit section |
| `GAA_LAUNCHED`, `GAA_SHOW_CAREERS`, `GAA_SHOW_NEWS`, `GAA_SHOW_TENDERS`, `GAA_SITE_URL` | `apps/web/gaa` | See the GAA corporate section |
| `GAMES_SITE_URL` | `apps/web/games` | See the Games section |
| `LEARN_SITE_URL` | `apps/web/learn` | See the Learn section |

## Turbo cache and env vars

Turbo hashes env var **values** (not just names) when deciding whether to use a cached build. Only variables declared in `turbo.json` participate in this hash.

The root `turbo.json` declares global env values and one pass-through for `build`:

```json
"globalEnv": ["NODE_ENV", "NEXT_PUBLIC_*", "SENTRY_PROJECT"],
"build": { "passThroughEnv": ["SENTRY_AUTH_TOKEN"] }
```

Seven apps add their own build inputs in a package `turbo.json` (`extends: ["//"]`):
`auth`, `cms`, `gaa-admin` and `gms` list server variables such as `AUTH_API_URL`,
`AUTH_API_V1_STR`, the session cookie names and (auth, gms)
`AUTH_ALLOWED_RETURN_HOSTS`; `docs`, `mbia` and `signal` list `CF_PAGES_BRANCH`,
`SKIP_ENV_VALIDATION` and `SENTRY_PROJECT`. Other apps rely on `globalEnv` only.
If a build-time server variable starts affecting a Next.js build artifact, add it
to that app's `turbo.json` `build.env` before relying on cached builds across
environments.

---

## CI/CD (GitHub Actions)

In the CI deploy, GitHub environment secrets are written only to the host's `runtime/.env.local`
described above (the manual fallback in `docs/deployment.md` uses a temporary, mode-600 `.env.secrets` instead). Never commit populated `.env`, `.env.local`, `.env.secrets`, or
`.env.*.local` files.

Committed examples are safe templates. The active `staging.env` and
`production.env` files are also intentionally committed because they contain
reviewable non-secret deployment topology. Secrets belong in GitHub environment
secrets, not in either file.

`.gitignore` entries that must be present in every app:

```text
.env
.env.local
.env.*.local
```

## Storage alignment and CMS

Local migration commands explicitly load `.env.local` and use the same migration runners as deployment. Generic `DB_URL` fallbacks are unsupported. `python3 scripts/production/check-local-env.py` reports missing variable names and ignore coverage without displaying values.

CMS needs `DATABASE_URL` pointing only to its dedicated database and a stable `PAYLOAD_SECRET` of at least 32 characters in `apps/web/cms/.env.local`. `CMS_DB_NAME` defaults to `gms_cms`; deployment passes the environment-specific name. Optional shared-auth settings are `AUTH_API_URL`, `AUTH_APP_URL`, `CMS_URL`, `CMS_DEPARTMENT_ID`, `CMS_SESSION_COOKIE_NAME` (default `cms_session`) and `CMS_SSO_CLIENT_SECRET` (same value as the API's; required to sign in). `CMS_BASELINE_REFERENCE_URL` is only for explicit adoption of a matching existing schema, never routine startup. `GMS_PREVIEW_URL` (optional) is the weather site's preview page (`<weather site>/preview`); setting it turns on the Preview button for drafts. `GMS_SITE_URL` is the weather site's public origin, used for post addresses in the public newsletter route and the social send; without it the newsletter route answers 503 and no social post is sent. The deployment sets it for the CMS to `https://weather.${BASE_DOMAIN}` (the same value the CAP app uses). Setting it turns on that route, which then serves posts ticked "Include in newsletter"; the deployment points the API's and worker's `NEWSLETTER_POSTS_FEED_URL` at it inside the network, and the daily digest goes out only once the GitHub environment variable `NEWSLETTER_DIGEST_ENABLED` is `true`. `CMS_DISTRIBUTION_SECRET` (optional, at least 32 characters) is shared with FastAPI's content-distribution endpoint as `X-CMS-Secret`; without it nothing is sent to social platforms. The deployment passes the same GitHub environment secret to the API and to the CMS, and `render-env.py` refuses a value under 32 characters. Live posting also needs the feature flag `social-live-posting` and the `META_*` settings in the FastAPI table; without them every post stays a dry run.

The online environment additionally supplies `CMS_DB_PASSWORD`, `PAYLOAD_SECRET` and environment-scoped `DO_SPACES_*` backup secrets. Its temporary runtime `.env.local` is owner-readable and excluded from both Git and image build contexts. See [storage and delivery acceptance](operations/storage-delivery.md) for inventory, initialization, Traefik routing and restore requirements.

### CMS uploaded media

`CMS_MEDIA_DIR` selects the server-side upload directory (default `media` locally).
Deployment uses `/app/media` backed by the project-specific `cms-media` Docker
volume. The image creates that directory with the non-root runtime user's
ownership. Local uploads are excluded from the Docker build context.
Include this volume with the CMS database in backup and restore procedures;
a persistent volume alone is not an off-host backup. Existing container-local
uploads need explicit copying into the volume before replacing that container.

### CMS email

CMS uses Payload's official Resend adapter. In `apps/web/cms/.env.local`, configure `RESEND_API_KEY` and `EMAILS_FROM_EMAIL` (an address on your verified Resend domain). `EMAILS_FROM_NAME` defaults to `GMS Content`. Keep the API key private and restart the local CMS after configuring it. With no key, local development and migrations remain usable and Payload reports email as unconfigured. A key without a sender fails configuration validation.

Deployment supplies the existing environment-scoped `RESEND_API_KEY` secret and `EMAILS_FROM_EMAIL` setting to CMS. The adapter sends only when CMS calls its email API; startup and migration do not send test messages. Shared FastAPI sign-in remains responsible for account emails. Mailchimp campaigns are separate and have not been configured by this change.

## Integration separation for local, staging and production

Use app-specific local configuration for host-run development. Inside deployment
containers, localhost refers to that container: CAP uses `http://api:8000`,
GMS authored products use `http://web-gmsadmin:3001`, and email rendering uses
`http://web-auth:3000`. Browser API requests and redirects use public HTTPS
origins under `staging.barrels.gd` or `barrels.gd`. Local host processes use
localhost ports from [the port map](ports.md); agent-container processes use
`host.docker.internal` for host-published database and Redis ports.

| Integration | Local | Staging | Production |
|---|---|---|---|
| CAP / authored products | API :8000 / admin :3001 | Private service origins above | Same private service origins, separate databases |
| Google OAuth | Local callback registered separately | `https://auth.staging.barrels.gd/google/callback` | `https://auth.barrels.gd/google/callback` |
| Sentry | Empty disables reporting; use a development project if enabled | `SENTRY_DSN_STAGING`; project `grenmet-staging` | `SENTRY_DSN_PRODUCTION`; project `grenmet-production` |
| PostHog | Empty project key disables analytics | Separate staging project key and ingest host | Production project key and ingest host |
| Stripe | Test key and local webhook forwarding | Test key, matching test price and endpoint signing secret | Live key, matching live price and endpoint signing secret |
| Resend | Development sender or local SMTP | Environment-scoped key, verified sender, matching webhook secret | Production key, verified sender, matching webhook secret |
| Object storage | Optional local/test configuration | Staging bucket and scoped credentials | Production bucket and scoped credentials |

The renderer rejects partial Google, CAP-signing, Stripe, and storage credential
bundles. Stripe redirects must be HTTPS outside local; its secret key must match
the deployment mode. Provider endpoints must use HTTPS. CAP signing is optional;
configure both certificate and key to enable it. These checks establish valid
configuration, not provider-side connectivity or successful delivery.

`NEXT_PUBLIC_*` variables are public: Next.js compiles most of them into browser
bundles, so configure them in the build's GitHub environment and rebuild the image
after changes. The exception is the settings listed in "Public settings at
run time": the container supplies those, and a redeploy is
enough. The PostHog key and host are among them (#2637). Never put Stripe secret keys, webhook secrets,
Sentry upload tokens, or storage credentials in public variables.

Which secrets and variables are set in each GitHub environment is not visible
in the repository; check the environment settings (the daily
`environment-settings-drift.yml` compares names) before claiming an integration
is connected. There is no APM agent: ddtrace was removed on 2026-10-20.

GMS reads forecasts, observations and published products from FastAPI via
`AUTH_API_URL`; it never calls gaa-admin. Publication authorization is configured through the
superuser-only grade policy API, not environment user-ID allowlists. Defaults
permit active staff in ingested GMS senior technician, assistant manager and
manager grades; each product can override its permitted grade IDs.

GMS's news pages read published editorial content from the CMS via
`CMS_API_URL` (optional; pointed at the `apps/web/cms` deployment's base URL).
With it unset, the editorial homepage sections say their content cannot be
retrieved. The CMS exposes anonymous, published-only feeds at
`/api/public/home`, `/api/public/articles`, `/api/public/questions`,
`/api/public/quizzes` and, for Grenada Signal, `/api/public/signal` (see
`docs/web/cms-reference.md`). The deploy smoke check
reads `/api/public/home`.

### GitHub environment secret names

Add credentials independently to **Settings → Environments → staging / production
→ Secrets**. Missing optional integrations stay disabled; do not copy production
credentials into staging.

- PostHog (signed-in funnels on bookings, events and account, #2637):
  `NEXT_PUBLIC_POSTHOG_KEY` is a **secret** of the `production` environment (the
  `phc_` project key; public by design, but it is already stored as a secret in
  both environments, as `scripts/ci/environment-settings.json` records).
  `NEXT_PUBLIC_POSTHOG_HOST` is an optional **variable** of `production`
  (`https://us.i.posthog.com`, also the default). `render-env.py` already copies
  both names into the deploy env file and rejects a non-HTTPS host, and
  `docker-compose.deploy.yml` passes them to the four apps (bookings, events, account and Signal) at run time; staging
  hosts never send. `deploy.yml` passes both names to the render step (#2637), so a
  stored value takes effect on the next deploy; no build argument is needed. The public sites'
  consent-gated PostHog reads the same two run-time values on Events and Signal only
  (their services receive both names; weather and MBIA wait for the owner's decision on a
  separate project per client); an unset host means the US cloud. See
  `docs/operations/analytics-monitoring.md`, "Consent-gated PostHog".
- PostHog erasure on account deletion (ADR-0075, worker only): `POSTHOG_PERSONAL_API_KEY`
  (secret; a PostHog personal API key with only the `person:write` scope) and
  `POSTHOG_PROJECT_ID` (the project's numeric id) in `production`. `POSTHOG_API_HOST` is the
  app's default, `https://us.posthog.com`, and is not deployed. `render-env.py` and the compose
  file pass both names through; `deploy.yml` does not yet pass them to the render step, so the
  job stays off until the owner adds them there. Until then deleted accounts wait in
  `analytics.account_erasure` and are sent on the first run after both are set. Leave both unset
  on staging.
- Stripe app subscriptions (ADR-0065): `BILLING_STRIPE_SECRET_KEY`,
  `BILLING_STRIPE_WEBHOOK_SECRET` and `BILLING_STRIPE_PRICES` together (the deploy
  refuses a partial set or a malformed price map). `BILLING_STRIPE_PRICE_ID` and
  the fallback `BILLING_CHECKOUT_SUCCESS_URL` / `_CANCEL_URL` are optional; set
  URLs must be HTTPS. In production the key must be `sk_live_`; set the variable
  `BILLING_STRIPE_LIVE_ENABLED` to `true` to take payments. With it `false` the
  deploy warns and billing refuses the key (the rollback state).
- Google: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`.
- Single sign-on (ADR-0017): `GAA_ADMIN_SSO_CLIENT_SECRET`, `CMS_SSO_CLIENT_SECRET`,
  `BARRELS_ADMIN_SSO_CLIENT_SECRET` (required); `EVENTS_SSO_CLIENT_SECRET`,
  `CAP_SSO_CLIENT_SECRET`, `DOCS_SSO_CLIENT_SECRET` (unused by docs since 30 Nov 2026), `SIGNAL_SSO_CLIENT_SECRET`,
  `MBIA_SSO_CLIENT_SECRET`, `GMSDASH_SSO_CLIENT_SECRET`, `BOOKINGS_SSO_CLIENT_SECRET`,
  `ACCOUNT_SSO_CLIENT_SECRET` (optional; each switches on "Sign in" there).
  Elections and the weather site have no sign-in.
- CAP signing: `CAP_SIGNING_CERT`, `CAP_SIGNING_KEY` (PEM contents).
- Email: `RESEND_API_KEY`, `RESEND_WEBHOOK_SECRET`, `EMAIL_RENDER_SECRET`.
- Sentry: `SENTRY_DSN_STAGING` in staging, `SENTRY_DSN_PRODUCTION` in production,
  and environment-scoped `SENTRY_AUTH_TOKEN` for source-map upload.
- Storage: `STORAGE_ACCESS_KEY_ID`, `STORAGE_SECRET_ACCESS_KEY`,
  `STORAGE_BUCKET`, `STORAGE_ENDPOINT_URL`, optionally `STORAGE_REGION`
  and `STORAGE_PUBLIC_BASE_URL`.

Every environment reads application storage from `STORAGE_*`. On staging only,
and only until the owner adds the five `STORAGE_*` secrets there, the deploy falls
back to the matching `DO_SPACES_*` secret for each unset name and writes a
deprecation notice (names only) to the deploy summary. Production never falls
back: its `DO_SPACES_*` secrets name the backup store.
Keep the key ID and secret from the same Spaces key, and grant that key access
to the configured bucket. A configured value only proves presence: a worker
`head_bucket` response of HTTP 403 means storage access still needs correction.
After changing staging secrets, deploy again so the API and worker receive the
new values, then verify bucket access and a test object upload/download.
The optional staging weather deploy also reads `DO_SPACES_*` for its off-host
backup. Give that workflow separate backup credentials before enabling it;
the assets-only key cannot satisfy its retention check.

The Stripe price and checkout return URLs (`BILLING_STRIPE_PRICE_ID`,
`BILLING_CHECKOUT_SUCCESS_URL`, `BILLING_CHECKOUT_CANCEL_URL`) accept an
environment secret first, with an environment variable as a compatibility
fallback.

### Secret rotation schedule

Step-by-step rotation for each class of secret, with checks and the way back: [Secret rotation runbook](operations/secret-rotation.md).

Rotation is an **owner** step: only the owner holds the provider consoles and the
GitHub environment secrets. Every row also rotates **at once** on a staff or
contractor change with access to it, or on any suspected exposure (incident
runbook, "First 15 minutes": rotate in the provider first, then the GitHub
environment secret, then redeploy). Staging and production hold separate values
and rotate separately. `render-env.py` refuses reuse of `CLOUDFLARE_ORIGIN_SECRET`
and `TRUSTED_WEB_SECRET` today; #2483 widens this to every independent secret.
Generate every value fresh, never copied from another setting. Record the date in "Last rotated" when you rotate (date only,
never a value).

| Secret | Interval | Last rotated | Owner of the step | How to rotate |
|---|---|---|---|---|
| `SECRET_KEY` | 12 months | not recorded | Owner | Generate a new value, update the environment secret, redeploy; this invalidates every printed janitorial area QR label (and bookings manage links), so reprint the labels from the supervisor QR endpoint straight after. `AUTH_PREVIOUS_SECRET_KEYS` keeps JWTs working only, once the deploy passes it through ([runbook](operations/secret-rotation.md), section 1) |
| `PAYLOAD_SECRET` | 12 months | not recorded | Owner | Same; 32+ characters |
| `TRUSTED_WEB_SECRET` | 12 months | not recorded | Owner | Same; 32+ characters, shared by the API and visitor-forwarding web hosts in one deploy |
| `EMAIL_HASH_PEPPER` | Only on exposure | not recorded | Owner | Rotating makes every stored suppression and unsubscribe hash unmatchable (FastAPI table above); keep a backed-up copy |
| `*_SSO_CLIENT_SECRET` (one per app) | 12 months | not recorded | Owner | New value per app; redeploy the matching web host and the API together ([single sign-on](#apps-that-sign-in-with-a-barrels-account)) |
| `AUTH_TOTP_ENCRYPTION_KEYS` | 12 months | not recorded | Owner | [Encryption key rotation](operations/privileged-mfa.md#encryption-key-rotation) |
| `ORG_SECRET_ENCRYPTION_KEYS` | 12 months | not recorded | Owner | [Organisation secrets](#organisation-secrets-pf1): new key first, old key kept until re-saved |
| `PAYSLIP_HMAC_KEYS` | 12 months | not recorded | Owner | [Payslip signing keys](#payslip-signing-keys-payroll-slice-4): add the new key id first, keep old ones while their payslips are checked |
| `CLOUDFLARE_ORIGIN_SECRET` | 12 months | not recorded | Owner | [Cloudflare proxy, known limits](operations/cloudflare-proxy.md#known-limits-and-follow-ups): `_PREVIOUS` overlap |
| `CMS_DISTRIBUTION_SECRET`, `EMAIL_RENDER_SECRET` | 12 months | not recorded | Owner | Generate, update the environment secret, redeploy (both sides read the same value) |
| `WXWATCH_INGEST_TOKEN` | 12 months | not recorded | Owner | Pause collectors and let active runs finish. Update the API and every collector, then resume. Include the receiver check if it uses the ingest key. Follow the [weather picture runbook](operations/weather-pictures.md#rotate-the-shared-key). |
| `MONITORING_PROBE_TOKEN` | 12 months | not recorded | Owner | Update the environment secret and the probe that sends it in the same window |
| `POSTGRES_PASSWORD`, `FASTAPI_DB_PASSWORD`, `<DOMAIN>_DB_PASSWORD` | 12 months | not recorded | Owner | No runbook yet: the deploy never rotates an existing role password ([storage delivery](operations/storage-delivery.md)); change the role password in the database and the secret together |
| `FIRST_SUPERUSER_PASSWORD`, `HASHED_PASSWORD` | 12 months | not recorded | Owner | Change the account password; regenerate the Traefik line with the stdin form in `docs/deployment.md` ("Generating `HASHED_PASSWORD`") |
| `RESEND_API_KEY`, `RESEND_WEBHOOK_SECRET` | 12 months | not recorded | Owner | New key or signing secret in Resend, then the environment secret, redeploy, then revoke the old one |
| `BILLING_STRIPE_*` / `PAYMENTS_STRIPE_*` secret and webhook keys | 12 months | not recorded | Owner | Roll the key in the Stripe dashboard (it allows an overlap), update the secret, redeploy |
| `GOOGLE_CLIENT_SECRET`, `OPENSKY_CLIENT_SECRET` | 12 months | not recorded | Owner | New client secret in the provider console, update, redeploy, delete the old one |
| `STORAGE_*`, `WIS2BOX_S3_*`, `DO_SPACES_*` access keys | 12 months | not recorded | Owner | New Spaces key with the same bucket access, update both halves together, redeploy, verify upload, revoke the old key |
| `TURNSTILE_SECRET_KEY`, `AUTH_TURNSTILE_SECRET_KEY` | 12 months | not recorded | Owner | Rotate in the Cloudflare Turnstile widget settings, update, redeploy |
| `CAP_SIGNING_KEY`, `CAP_SIGNING_CERT` | At certificate expiry, at most 12 months | not recorded | Owner | Issue a new key and certificate, store both, redeploy |
| `WEBPUSH_VAPID_PRIVATE_KEY` | Only on exposure | not recorded | Owner | A new key pair drops existing push subscriptions; replace both halves together |
| `META_PAGE_ACCESS_TOKEN`, `SENTRY_AUTH_TOKEN`, `CDSAPI_KEY`, Copernicus Marine password | At the provider expiry, at most 12 months | not recorded | Owner | Issue a new token in the provider, update, redeploy |


### Observability activation

Use separate staging and production projects for PostHog and Sentry. The browser
Sentry DSN and the PostHog key are read at run time (see Public settings at run
time): a stored value takes effect on the next deploy, without rebuilding images.
PostHog remains disabled without its project key. Its shared provider disables
session recording, autocapture and person profiles and sends only allowlisted
page-section counts; preserve these controls when activating it.

The API image runs plain `uvicorn`; ddtrace and its `DD_*` defaults were removed
on 2026-10-20 because no Datadog Agent was ever provisioned. Adding APM later is a
new dependency and deployment decision.

Sentry preserves exception types and stack locations while redacting payloads,
local variables and log contents. Log-only events retain a generic safe title.
Readiness failures remain reported; do not suppress database or Redis outages to
make the issue feed look healthy. After deploying, verify a controlled test
error arrives in the correct environment and that no traces target localhost.

Google OAuth uses separate web clients (or separately approved callbacks) for
`https://auth.staging.barrels.gd/google/callback` and
`https://auth.barrels.gd/google/callback`. Configure the environment's
`GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` together; the deployment supplies
the callback URL. Client creation, consent-screen/test-user setup, and a real
browser callback/MFA test remain required before declaring Google enabled.

## Complete environment and integration inventory

This document is the canonical inventory of variables currently referenced by
the repository. The same variable can be consumed by more than one service;
configure it once per environment and pass it only to the services that need
it. The names below are grouped by responsibility rather than repeated for
every application.

### Environment-specific responsibilities

| Environment | Required baseline | Optional integrations | Isolation requirements |
|---|---|---|---|
| Local development | Compose database users/passwords, FastAPI settings, shared session settings, local origins, Redis | Local Sentry, PostHog, Google OAuth, Stripe test mode, SMTP/Resend, test storage | Use `.env.local` files only; use test credentials and localhost callbacks |
| Staging | Deployment topology, all database passwords, bootstrap credentials, session settings, Resend, CMS database password, Payload secret | Sentry, PostHog, Google OAuth, Stripe test mode, storage, email rendering, CAP signing | Separate domains, databases, buckets, OAuth callbacks, analytics projects, webhooks, and provider keys |
| Production | Deployment topology, all database passwords, bootstrap credentials, session settings, Resend, CMS database password, Payload secret | Sentry, PostHog, Google OAuth, Stripe live mode, storage, email rendering, CAP signing | Never reuse staging credentials, callback URLs, buckets, analytics projects, or webhook secrets |

The deployment workflow derives `DATABASE_URL`, the module-specific `*_DB_URL`
values, image tags, and container service URLs. They are runtime inputs, but
they should not be manually maintained as independent GitHub secrets.

### Optional and future integrations

The following are potential integrations represented by the code or roadmap,
but they are not all deployment prerequisites:

- Google OAuth: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`.
- PostHog: `NEXT_PUBLIC_POSTHOG_KEY`, `NEXT_PUBLIC_POSTHOG_HOST`.
- Google Analytics: `NEXT_PUBLIC_GA_MEASUREMENT_ID` (read by the gms app, which has a build argument for it, but no workflow passes a value, so it is not wired).
- Stripe billing: `BILLING_STRIPE_SECRET_KEY`, `BILLING_STRIPE_WEBHOOK_SECRET` and `BILLING_STRIPE_PRICES` together; the price id and checkout URLs are optional.
- Resend webhooks and email rendering: `RESEND_WEBHOOK_SECRET`,
  `EMAIL_RENDER_SECRET`, `EMAIL_RENDER_URL`.
- CAP XML signing: `CAP_SIGNING_CERT`, `CAP_SIGNING_KEY`,
  `CAP_SIGNING_KEY_REF`.
- CAP MQTT publishing: not queued (`NOT_CONFIGURED_CHANNELS` in `src/cap`); MQTT
  is not planned. CAP WIS2 publishing is queued only when `WIS2BOX_CAP_TOPIC_HIERARCHY`
  and a wis2box storage target are both set, and is off by default. The CAP
  PDF, static map, social image and webhook publishers run in the worker and need
  no extra credentials beyond storage. Organisation webhooks (`src/webhooks_out`)
  use `ORG_SECRET_ENCRYPTION_KEYS`.
- Card payments use the Stripe and WiPay providers (`src/payments/providers`);
  Republic ePay has no provider in the code.
- External uptime uses Better Stack (ADR-0037, `scripts/monitoring/betterstack.json`). Alerts go by email and the Better Stack phone app (`docs/operations/analytics-monitoring.md`); no on-call paging service is set up.

Do not invent credentials for dormant or unselected integrations. Add their
variables only when the provider contract, callback/webhook endpoints, staging
test path, and production ownership have been documented.

### Operator-only provider audit credentials

These credentials support the read-only integration checker and are separate
from application runtime configuration:

```text
SENTRY_READ_TOKEN
SENTRY_ORG
SENTRY_PROJECT
POSTHOG_PERSONAL_API_KEY
POSTHOG_PROJECT_ID
GOOGLE_ANALYTICS_ACCESS_TOKEN
GOOGLE_ANALYTICS_PROPERTY_ID
CLOUDFLARE_API_TOKEN
CLOUDFLARE_ZONE_ID
DIGITALOCEAN_ACCESS_TOKEN
RESEND_READ_TOKEN
```

Keep them in the operator's secure environment or secret manager. They are not
required for normal application startup or deployment unless a live provider
audit is explicitly requested.

For read-only Sentry investigation in the agent devcontainer, use the `sentry`
CLI. The container installs it in the persisted `/home/node/.config/sentry`
volume and links it into `PATH` on startup. Run `sentry auth login` once; its
OAuth session persists across devcontainer rebuilds. Check access with
`sentry auth status`, then list staging issues with
`sentry issue list grenmet/grenmet-staging --period 14d --fresh`. This operator
login is separate from the environment-scoped `SENTRY_AUTH_TOKEN` used by web
image builds to upload source maps. Inspect the Sentry upload messages in the
web image build logs and confirm artifact bundles appear in the staging project
after the next build.

### Completeness and verification checklist

For each staging and production variable, record whether it is required or
optional, secret or public, configured, and verified. A configured value is not
proof of connectivity: verify OAuth callbacks, email delivery, storage upload
and download, Stripe webhook signatures, analytics events, and Sentry events
separately. Browser `NEXT_PUBLIC_*` values require a new web image build after
they change, except the run-time settings above.


### WxWatch read migration

Configure `WXWATCH_DATABASE_URL` in the FastAPI environment with access to the separate wxwatch database. In local Docker use the database hostname reachable by the API (`grenmet-postgres`); the devcontainer uses `host.docker.internal`. FastAPI owns migrations and writes as well as reads, so its database role needs schema ownership. Missing configuration returns 503. Neither gaa-admin nor Scrapy needs database credentials for WxWatch. Set the same `WXWATCH_INGEST_TOKEN` in the API and every collector for the environment. Give the GeoNetCast receiver check its own `WXWATCH_RECEIVER_TOKEN` (API and receiver PC only, `openssl rand -hex 32`). Set `WXWATCH_LOCAL_IMAGES_DIR` only for local/shared filesystem storage. Local Compose mounts the collector images read-only automatically. No env files are changed automatically.

### eRegister database

`EREGISTER_DATABASE_URL` is the PostgreSQL URL for the dedicated manual observation register. `EREGISTER_DB_NAME` is the expected database name used by its Alembic guard (default `eregister`). Provision `EREGISTER_DB_USER`, `EREGISTER_DB_PASSWORD` and `EREGISTER_DB_NAME` alongside the other domain databases. The register stores manual SYNOP, METAR and SPECI entries, revisions, QC decisions and WIS2box publication state; it does not replace SURFACE's automated observation store.

### eRegister send actions

`EREGISTER_OBS_RECIPIENTS` is a comma-separated list of addresses that receive "Email observation" (one outbox email each, sent by the worker). Unset: the action answers 409 "No recipients configured". `EREGISTER_SEND_REQUIRE_ACCEPTED` (default `true`) requires QC state `accepted` for email too; set `false` to let email go out for any validated, non-rejected observation (internal use, marked provisional). WIS2 publication always requires `accepted`, whatever this says. `EREGISTER_OBS_EMAIL_USEFUL_MINUTES` (default `60`, 15 to 1440) is how long an observation email is tried, counted from the moment it is queued; the API reads it when it queues the email.

`AWC_CROSSCHECK_ENABLED` (default `true`) turns on the advisory METAR cross-check of the observer's METAR against the Aviation Weather Center data API (`AWC_BASE_URL`, default `https://aviationweather.gov/api/data`, free and keyless; `AWC_TIMEOUT_SECONDS`, `AWC_CACHE_SECONDS`, `AWC_HOURS` tune it). The worker asks once every 30 minutes at :07 and :37 and never retries within a run. A failed fetch is recorded, not alerted. Results are shown only to register staff and never change an observation.

**Deployment note (#2424).** Production and staging must allow outbound HTTPS (443) to `aviationweather.gov`. Without it the job still runs, but every fetch is recorded quietly in `awc_fetch_failure` as `http_error` or `timeout` and no comparison is stored; nothing alerts. The kill switch is `AWC_CROSSCHECK_ENABLED=false`, which stops the job and every request. Failure rows older than 30 days are pruned by the same job.

"Send last obs" writes a csv2bufr CSV for wis2box and needs one drop target, read by the API (to validate) and the worker (to transfer):

| Variable | Meaning |
| --- | --- |
| `WIS2BOX_INCOMING_DIR` | Local directory that is (or mounts) the wis2box incoming data; takes precedence over S3 |
| `WIS2BOX_S3_ENDPOINT_URL`, `WIS2BOX_S3_ACCESS_KEY_ID`, `WIS2BOX_S3_SECRET_ACCESS_KEY` | wis2box MinIO endpoint and credentials; the bucket defaults to `WIS2BOX_S3_BUCKET=wis2box-incoming` |
| `WIS2BOX_TOPIC_HIERARCHY` | Object key prefix; must equal the wis2box dataset topic (default `origin/a/wis2/gd-metservice/data/core/weather/surface-based-observations/synop`) |
| `WIS2BOX_CAP_TOPIC_HIERARCHY` | Object key prefix for published CAP warnings; must equal the wis2box CAP dataset topic exactly. Each `/`-separated segment may hold only letters, digits and `_ . : -` (it starts with a letter or digit); anything else, and an empty, `.` or `..` segment, stops the hand-off. Unset by default: the CAP hand-off stays off until this and the wis2box storage settings above (`WIS2BOX_INCOMING_DIR` or the `WIS2BOX_S3_*` set) are set. Each message is written as `<prefix>/<msgtype>_<sent>_<slug>.xml`. The deploy compose file (`infra/docker/docker-compose.deploy.yml`) does not pass this setting yet; the slice that switches the hand-off on adds it. This prefix may be the only switch left: station observations use the same wis2box storage settings (`WIS2BOX_INCOMING_DIR` or the `WIS2BOX_S3_*` set), so where those are already set for observations, setting this prefix alone turns the CAP hand-off on. Set it only once the local wis2box is live (owner's decision of 30 Oct 2026) and the gap in the order of hand-off that ADR-0056 names is closed. MQTT is always reported as not configured |
| `WIS2BOX_WIGOS_ID` | Station WIGOS identifier (default `0-20000-0-78958`); only this station can be published |
| `WIS2BOX_STATION_LATITUDE`, `WIS2BOX_STATION_LONGITUDE`, `WIS2BOX_STATION_HEIGHT_M`, `WIS2BOX_BAROMETER_HEIGHT_M`, `WIS2BOX_THERMOMETER_HEIGHT_M`, `WIS2BOX_ANEMOMETER_HEIGHT_M` | Station metadata for the CSV (MBIA defaults: 12.0042, -61.7862, 12.0 m, 12.2 m, 1.7 m, 10.0 m) |
| `WIS2BOX_MAX_ATTEMPTS` | Transfer attempts before the send is marked failed (default 5, backoff 1 min doubling to 1 h) |

With none of the drop variables set, publish answers 409 "WIS2 publication is not configured". Grant the `eregister.send` permission (role `eregister-sender`) to people allowed to send, and `eregister.qc` (role `eregister-qc`, which also carries `eregister.send`) to the duty or senior forecasters who accept observations.

### Privileged MFA rollout

`AUTH_PRIVILEGED_MFA_MODE` (`disabled` or `enforce`) is unset by default, which
means `enforce` in `staging` and `production` and `disabled` when
`ENVIRONMENT=local` (issue #501, owner decision 2026-10-25). Under `enforce` a
superuser, or holder of a privileged permission, who has not enrolled an
authenticator gets 403 with `Set up two-step verification ... (mfa_enrolment_required)`
on every privileged route; account security and sign-in stay reachable so they can
enrol. Set `disabled` explicitly to opt out (local development, tests, or an
approved emergency rollback). Enforce refuses to start without
`AUTH_TOTP_ENCRYPTION_KEYS`. Complete the
[readiness and recovery gates](operations/privileged-mfa.md) before deploying.

The deployment renderer accepts `AUTH_PRIVILEGED_MFA_MODE` from the selected
GitHub environment's variable (the renderer still writes `disabled` when it is
unset, so set it to `enforce` to switch a deployment on; the API's own default
applies only when the variable is not passed at all) and
`AUTH_TOTP_ENCRYPTION_KEYS` from its secret. Keys are a JSON array of dedicated
Fernet keys, current encryption key first and retained decryption keys after it.
Do not reuse `SECRET_KEY` or share keys across environments. These values reach
API, worker and migration/prestart services, not web applications.

While enforcement is disabled, missing keys leave enrolment unavailable. Enforcement
with missing or malformed keys is rejected before deployment. Provision keys,
convert existing secrets and verify privileged enrolment/recovery readiness while
still disabled before enabling the gate; follow the MFA operator guide. This code
change does not provision secrets or enable enforcement in production.

### Organisation secrets (PF1)

`ORG_SECRET_ENCRYPTION_KEYS` is a JSON array of dedicated Fernet keys: the current key first, then retained decryption keys. Never reuse `AUTH_TOTP_ENCRYPTION_KEYS` or `SECRET_KEY`. It encrypts secrets that organisations store on the platform, starting with a public site's Turnstile secret (`org.public_site`, `src/utils/secret_box.py`).

- **Unset (the default):** saving such a secret returns 503. Sites keep the `inherit` Turnstile mode, which uses the global `TURNSTILE_*` settings.
- **Malformed keys:** the API refuses to start.
- **Deployment:** a GitHub environment **secret** named `ORG_SECRET_ENCRYPTION_KEYS` (`.github/workflows/deploy.yml`), validated by `scripts/production/render-env.py` (a JSON array of 32-byte Fernet keys; empty is allowed; the error never echoes values) and passed to the API, prestart, worker and nhc-worker (never the web apps). Generate a key with `python3 -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"` and store `["<key>"]`; to rotate, put the new key first and keep the old one after it until every stored secret has been re-saved. **Losing the keys makes stored organisation secrets unreadable** (Turnstile then falls back to the global setting), so keep a copy in the password manager.

`MBIA_CONTACT_RECIPIENT`, `BARRELS_CONTACT_RECIPIENT` and `SUBSCRIPTIONS_SITE_URLS` are now fallbacks for the same values on the public site rows. Remove them once every environment sets `contact_recipient` and `site_url` through `PATCH /api/v1/organisations/admin/sites/{site_id}`.

### Payslip signing keys (payroll slice 4)

`PAYSLIP_HMAC_KEYS` is a comma-separated list of `keyid:secret` pairs, the current key first (for example `k2:<secret>,k1:<secret>`). A key id is letters, digits, `_` or `-` (up to 32); a secret is at least 32 characters with no spaces. It signs each payslip's snapshot (HMAC-SHA256) and the key id is stored on the payslip row, never the secret. It is a dedicated setting: never derive it from, or reuse, `SECRET_KEY`, `AUTH_TOTP_ENCRYPTION_KEYS` or `ORG_SECRET_ENCRYPTION_KEYS`.

- **Unset (the default):** issuing payslips (approving a pay period for issue) is refused with a 409 that names the setting. Nothing is written.
- **Malformed:** the API refuses to start (a short secret, a repeated key id, a missing `:`); the error never contains a secret.
- **Generate a secret:** `openssl rand -hex 32` (64 characters, no spaces). Keep it in the deployment's secret store, never in a file in the repository, a log or a ticket.
- **Rotation:** (1) add the new key at the front (`k2:...,k1:...`) and deploy; new payslips are signed with `k2`, and payslips already issued still verify with `k1`. (2) Keep `k1` for as long as its payslips may be opened, exported or audited. (3) Remove a key only when nothing signed with it needs checking: a payslip whose key id is not configured returns a 409 that names the missing key id (not its secret) on its PDF and on the bank and GL files.
- **Deployment wiring:** `deploy.yml` passes the GitHub environment secret `PAYSLIP_HMAC_KEYS`, `render-env.py` validates it (see the deploy table below) and `docker-compose.deploy.yml` hands it to the API service. Unset renders empty, so payslip issue stays refused.

### Payments (PF4, test mode only)

The payments core (`src/payments`, ADR-0027) is built. Its Stripe adapter runs in **test mode only**; its WiPay adapter (Grenada) takes real customers only in a business's live account after the owner approves it, and the sandbox is never used for a customer in production. The Stripe variables are wired into the deployment. The WiPay settings are wired for the API service only (never the worker): `docker-compose.deploy.yml` sets `PAYMENTS_WIPAY_RESPONSE_URL` from `BASE_DOMAIN` (`https://api.${BASE_DOMAIN}/api/v1/payments/public/returns/wipay`), so a checkout never answers 503 for want of it, and defaults the fee structure, method, country and origin to the app's own defaults. The owner-merge deploy wiring (#2284) passes the four plain settings from GitHub variables through `render-env.py`, which checks each value. `PAYMENTS_GRENADA_PLATFORM_FEE_ENABLED` is not wired. A WiPay checkout still needs a business's own account, sandbox proof and the owner's live approval, so the variables do not open a live rail by themselves. `render-env.py` refuses a `PAYMENTS_STRIPE_SECRET_KEY` that does not start with `sk_test_`, so a live key cannot be deployed by accident. It also refuses a half-set Stripe configuration: `PAYMENTS_STRIPE_SECRET_KEY`, `_WEBHOOK_SECRET`, `_SUCCESS_URL` and `_CANCEL_URL` are set together or not at all, and both URLs must be `https://`.

| Variable | Purpose |
| --- | --- |
| `PAYMENTS_STRIPE_SECRET_KEY` | Stripe test secret. A key that does not start with `sk_test_` is refused at use, so a live key cannot enable a live rail. Unset: the Stripe adapter is disabled (the `manual` provider still works). |
| `PAYMENTS_STRIPE_WEBHOOK_SECRET` | Signing secret for `POST /api/v1/payments/public/webhooks/stripe` (503 when unset). |
| `PAYMENTS_STRIPE_SUCCESS_URL`, `PAYMENTS_STRIPE_CANCEL_URL` | Fallback return pages (HTTPS) for a purchase type with no registered address; Checkout answers 503 until both are set. A purchase type can register its own address (`src/payments/return_urls.py`): Events returns the buyer to `{EVENTS_APP_URL}/me/orders/<order id>?payment=success\|cancelled`. Bookings returns the customer to `{BOOKINGS_APP_URL}/checkout/return?booking=<id>&result=paid\|cancelled`, which forwards to the manage page. Return addresses come from settings, never from a request. Outside `ENVIRONMENT=local`, an `http` or localhost address (registered or global) is refused. |
| `PAYMENTS_STRIPE_API_BASE` | Defaults to `https://api.stripe.com`; override only in tests. |
| `PAYMENTS_WEBHOOK_TOLERANCE_SECONDS` | How old a signed webhook may be (default 300). |
| `PAYMENTS_REQUEST_TIMEOUT_SECONDS` | Provider request timeout (default 10). |
| `PAYMENTS_REFUND_RECONCILE_WINDOW_DAYS`, `PAYMENTS_REFUND_RECONCILE_BATCH` | The daily refund reconciliation job checks captured provider payments created in the last this-many days (default 180), at most this many per run (default 200). |
| `PAYMENTS_REFUND_RECONCILE_BUDGET_SECONDS`, `PAYMENTS_REFUND_RECONCILE_PAGE_MARGIN_SECONDS` | The run stops cleanly after this long (default 240, under the worker's 300-second job limit); a payment's listing stops paging once less than the margin (default 20) of the budget is left. |
| `PAYMENTS_STRIPE_CONNECT_WEBHOOK_SECRET` | Signing secret of the Stripe Connect webhook endpoint (`POST /api/v1/payments/public/webhooks/stripe-connect`, events from connected accounts). Separate from `PAYMENTS_STRIPE_WEBHOOK_SECRET`; 503 when unset. Test mode only (`whsec_`). |
| `PAYMENTS_WIPAY_RESPONSE_URL` | HTTPS address WiPay sends the customer back to: `https://<api host>/api/v1/payments/public/returns/wipay`. The deploy compose file sets it on the API to `https://api.${BASE_DOMAIN}/api/v1/payments/public/returns/wipay`, so staging and production never leave it unset and a checkout cannot answer 503 for want of it. Elsewhere, unset: WiPay checkouts answer 503 and the rail is not ready. Any other scheme or a host-less value stops the app at start. Go-live (#2124): a payment made under an older merchant configuration (the environment or a credential changed since) answers 409 and is never checked with the new secrets; reconcile it by hand. |
| `PAYMENTS_WIPAY_FEE_STRUCTURE` | Who pays WiPay's fee: `merchant_absorb` (default), `customer_pay` or `split`. Deployed: API only; `deploy.yml` passes the GitHub variable of the same name and an unset one takes the compose default. |
| `PAYMENTS_WIPAY_METHOD` | WiPay checkout page: `credit_card_co` (default, full page) or `3co_simple`. Deployed: as `PAYMENTS_WIPAY_FEE_STRUCTURE`. |
| `PAYMENTS_WIPAY_COUNTRY_CODE`, `PAYMENTS_WIPAY_ORIGIN` | WiPay platform country (`GD`) and the `origin` label sent (`BarrelsBookings`). Deployed: as `PAYMENTS_WIPAY_FEE_STRUCTURE`. |
| `PAYMENTS_GRENADA_PLATFORM_FEE_ENABLED` | Barrels' platform fee on Grenada payments. Must stay `false` (default): the app refuses to start when it is true, until the legal reading of the Payment System and Services Act 2025 is done. |
| `PAYMENTS_PAYMENT_LINK_HOSTS` | Comma-separated hosts a business's own deposit payment link may use (#1671): each host exactly, or any subdomain of it. Default `wipayfinancial.com,paypal.com,paypal.me,buy.stripe.com,square.link,checkout.square.site`. A bare hostname only (no scheme, path or port); the app refuses to start otherwise. The last label must contain a letter, so an IP address or an all-digit name is refused. To add a provider, append its hostname to this variable and redeploy: there is no wildcard form. A new or changed link on any other host is refused with 422. A link must be https with no login and on the default port (443). A stored link that fails the check (no longer listed, a port other than 443, an IP address, http, or a login) is never offered to a customer: the deposit takes no online route and nothing is shown or mailed with the link. Studio keeps the stored link and shows it is flagged (`payment_link_host_allowed`) so the business replaces it. |
| `PAYMENTS_CONNECT_RETURN_URL` | HTTPS page a business returns to after Stripe onboarding, and where Stripe sends it when a link has expired. Onboarding answers 503 until it is set. |
| `PAYMENTS_CONNECT_PLATFORM_FEE_CAP_BPS` | The most Barrels may take on a New Zealand business's card payments, in basis points (default `0`: no fee can be set until the owner sets a cap). |
| `PAYMENTS_CONNECT_REFUND_APPLICATION_FEE` | Whether a refund on a connected charge also refunds Barrels' platform fee (default `false`: the fee is kept). |

## Deploy and GitHub settings

Every name that `deploy.yml`, `render-env.py`, `docker-compose.deploy.yml`, the
delivery scripts (`scripts/production`, `scripts/monitoring`) or the backup
workflows read. `deploy.yml` hands the GitHub values to `core.sh`, which runs
`render-env.py` to validate them and write the temporary runtime file; unset
optional values fall back to each setting's default. The expected names per
GitHub environment are checked daily against
`scripts/ci/environment-settings.json` ([environment settings check](operations/environment-settings.md)).

Where a setting lives:

- **Secret** or **variable**: a GitHub **environment** secret or variable of
  `staging` or `production`. The backup workflows also use the
  `production-backup` and `staging-backup` environments.
- **Committed**: a line in `infra/docker/staging.env` or `production.env`.
- **Compose**: set in `docker-compose.deploy.yml` from other values, or a
  default there.
- **Repository**: a repository-level secret, the same for every environment.

### Core topology, rollout and backup gate

| Name | Where | What it does | Required / default | Environments |
|---|---|---|---|---|
| `CORE_POSTGRES_IMAGE` | variable | The core database image, pinned by digest: `postgres:17` or `18`, or `postgis/postgis:17-3.5` or `18-3.7`, each `@sha256:<64 hex>`. `render-env.py` rejects anything else | Required | staging, production |
| `CORE_REDIS_IMAGE` | variable | Redis image, `redis:7-alpine@sha256:<64 hex>` | Required | staging, production |
| `CORE_PRIVATE_IP` | variable | RFC1918 address of the core host; Postgres publishes port 5432 on it only (`docker-compose.deploy.yml`) | Required | staging, production |
| `CORE_PGDATA_VOLUME` | variable | Docker volume of the database data. Unset keeps `PGDATA_VOLUME` from the committed file. A volume named `...pgdata18` holds PostgreSQL 18, any other name 17; it must match the image major. Set it only together with an 18 image ([PostgreSQL 18 upgrade](operations/postgres-18-upgrade.md)); never export `PGDATA_VOLUME` itself | Optional | set at each environment's upgrade |
| `POSTGIS_RESTORE_VERIFIED` | variable | `true` records that a PostGIS image was restored into an isolated database first; a `postgis/` image is refused without it | Required with a PostGIS image | staging, production |
| `PITR_ENABLED` | variable | Point-in-time recovery of the core database ([runbook](operations/pitr.md#the-switch)). `true` loads the recovery overlay and requires the six `PITR_*` values below and an approved image in `scripts/production/recovery-image.txt`; `false` or unset ignores them; anything else fails the deploy | Optional, default off | none yet |
| `PITR_WALG_GENERATION`, `PITR_WALG_S3_PREFIX` | variables | Archive generation (`g1`, `g2`, ...) and `s3://<bucket>/<environment>/pitr` ([meaning of each](operations/pitr.md#config-in-the-repository)) | Required when `PITR_ENABLED` is `true` | none yet |
| `PITR_R2_ENDPOINT`, `PITR_R2_ACCESS_KEY_ID`, `PITR_R2_SECRET_ACCESS_KEY`, `PITR_WALG_PGP_PUBLIC_KEY` | secrets | Cloudflare R2 endpoint, the host's token for that environment's recovery bucket, and the armored **public** key | Required when `PITR_ENABLED` is `true` | none yet |
| `ROLLING_DEPLOY` | variable | `1` or `true` replaces routed services without a gap; `0`, `false` or unset keeps the previous behaviour; anything else fails the deploy | Optional, default off | tried on staging first |
| `AUTO_ROLLBACK_ENABLED` | repository variable | `true` lets `pipeline-prod.yml` redeploy the previous release when a release fails external acceptance, once and only without a contract migration ([release runbook](operations/release-runbook.md#automatic-rollback)). Anything else leaves a failed release for a person | Optional, default off; set to `true` since 2 Dec 2026 | production |
| `PROMOTE_STAGING_ENABLED` | repository variable | `true` lets `promote-staging.yml` open and merge the `dev` to `staging` PR at the hourly weekday cuts, 08:17 to 17:17 Grenada, and lets `staging-promotion-check.yml` check for missed starts at :48 ([staging promotion automation](operations/staging-promotion-automation.md)). Anything else skips both | Optional, default off; set to `true` since 2 Dec 2026 | staging |
| `PROMOTE_STAGING_HOLD` | repository variable | `true` pauses automatic staging cuts and missed-start checks. `staging-smoke.yml` tells the owner to set it after a failed smoke test. Delete it to resume | Optional, default unset | staging |
| `ROLLOUT_PARALLEL` | variable | Routed services roll out in batches of this size, 1 to 99 (1 is one at a time) | Optional; default 4 on staging, 2 on production | staging, production |
| `PULL_PARALLEL` | variable | Image pulls at a time, 1 to 99 | Optional, default 4 | staging, production |
| `DEPLOY_BACKUP_GATE` | variable | Pre-migration backup check: `off`, `warn` or `enforce`. Only `enforce` blocks a deploy whose newest backup is too old; anything else falls back to `warn` | Optional, default `warn` | staging, production |
| `DEPLOY_BACKUP_MAX_AGE_HOURS` | variable | Age after which the newest backup counts as too old | Optional, default 26 | staging, production |
| `DO_SPACES_READ_ACCESS_KEY_ID`, `DO_SPACES_READ_SECRET_ACCESS_KEY` | secrets | List-only key for the backup bucket: the backup gate (passed as `BACKUP_GATE_ACCESS_KEY_ID` / `_SECRET_ACCESS_KEY`), the restore drill and the major-upgrade workflow. Never the write key | Needed when the gate is not `off` | staging, production |
| `ALLOW_UNPROMOTED_DEPLOY`, `DEPLOY_BACKUP_GATE_OVERRIDE`, `DEPLOY_IMAGE_DIGESTS` | workflow inputs | Not settings: `deploy.yml` sets them from its manual inputs (a manual redeploy without a digest list; a recorded reason to continue past an enforced gate; the digests the promotion verified) | n/a | n/a |
| `GITHUB_TOKEN` | repository (automatic) | Supplied by GitHub Actions to every run; `deploy.yml` passes it to `core.sh` as `GHCR_TOKEN` to pull images. Never stored as a secret | Automatic | all |

### Monitoring, telemetry and release markers

| Name | Where | What it does | Required / default | Environments |
|---|---|---|---|---|
| `MONITORING_DEPLOY_ENABLED` | variable | `true` installs the declared probes after the application is accepted (`scripts/monitoring/install.sh`, needs administrator rights on the runner). Anything else skips the step | Optional, default off | staging, production (see [launch inputs](operations/launch-monitoring-inputs.md)) |
| `PROBE_HEARTBEAT_URL` | secret | Better Stack heartbeat the probe timer pings; must match `https://(incidents\|uptime).betterstack.com/api/v1/heartbeat/<id>` | Required when monitoring is installed | staging, production |
| `PROBE_INCIDENTS_ENABLED` | variable | `true` lets the probe open and close incidents through Better Stack (needs `BETTERSTACK_API_TOKEN`) | Optional, default `false` | staging, production |
| `PROBE_MAINTENANCE` | variable | JSON of maintenance windows the probe respects; empty is none | Optional | staging, production |
| `BETTERSTACK_API_TOKEN` | secret | Better Stack API token for incidents and the provider sync (`monitoring-provider.yml`) | Required when `PROBE_INCIDENTS_ENABLED` is `true` | staging, production |
| `CONTRACT_MEMBER_EMAIL`, `CONTRACT_MEMBER_PASSWORD` | secrets | The synthetic member account the probe runner signs in as for the live API contract subset; `deploy.yml` passes them to `scripts/monitoring/install.sh` ([live contract checks](operations/live-contract-checks.md)) | Optional; unset leaves the signed-in checks off | staging, production |
| `PROBE_ACCESS_CLIENT_ID`, `PROBE_ACCESS_CLIENT_SECRET` | secrets | Cloudflare Access service token for the probe runner (#2162). Sent only to hosts listed in `ACCESS_PROTECTED` in `scripts/monitoring/probe.py` (admin.barrels.gd) and to every https host under `staging.barrels.gd` (the staging column; never another production host); `deploy.yml` passes them to `scripts/monitoring/install.sh`. Create it in Zero Trust (Access controls, Service credentials) and add a Service Auth policy for it on the "Barrels admin" application | Optional; unset records admin as `access-gated` (not checked, not down) | production |
| `CF_ACCESS_CLIENT_ID`, `CF_ACCESS_CLIENT_SECRET` | secrets | Cloudflare Access service token (#3429) with a Service Auth policy. It is the only staging credential (the single-gate plan: there is no staging password any more) and goes to every `*.staging.barrels.gd` host: `scripts/production/smoke.mjs` sends it as `CF-Access-Client-Id` and `CF-Access-Client-Secret` on https requests to the staging domain or a subdomain (no port), never to production or any other host, and follows a redirect only while it stays inside that domain; `scripts/ops/staging-smoke.mjs` (Node) and `scripts/monitoring/probe.py` (Python, staging column only) do the same; the Staging Smoke journeys (`tests/staging/access-headers.ts`) add it in Node only, through a context route that fetches each https staging-host request with the headers and no redirect followed and hands the browser the response, so the browser never holds the token and a redirect to production or a third party leaves without it (strict service token authentication is on for our Zero Trust organisation and cannot be turned off, so Access returns no `CF_Authorization` cookie to a service token and every request must carry the headers); `deploy.yml` and `postgres-major-upgrade.yml` pass them to the smoke step | Required by the Staging Smoke workflow (it fails closed without them); optional for deploys, where unset sends nothing | staging |
| `STAGING_CONTRACT_{MEMBER,STAFF,ADMIN}_{EMAIL,PASSWORD}`, `STAGING_CONTRACT_STAFF_ORGANISATION` | repository secrets (the organisation is a variable) | Role accounts for the nightly staging contract sweep (`live-contract.yml`) | Optional; a role without both values is skipped | repository |
| `WORKER_HEARTBEAT_URL` | secret | Better Stack heartbeat the worker pings; deployment passes it to the API container's `TELEMETRY_WORKER_HEARTBEAT_URL` after checking it is a Better Stack heartbeat address | Optional | staging, production |
| `BACKUP_HEARTBEAT_URL` | secret | Heartbeat pinged by a verified core backup (`backup-database.yml`, `production-backup`) and by staging maintenance (`monitoring-maintenance.yml`, `staging-backup`). Not read by `deploy.yml` | Required for scheduled backups and staging maintenance | those environments |
| `MAINTENANCE_HEARTBEAT_URL` | secret | Production maintenance heartbeat (`monitoring-maintenance.yml`, "Production · maintenance" in Better Stack). A separate secret because production maintenance shares `production-backup` with `backup-database.yml`; it never falls back to `BACKUP_HEARTBEAT_URL` | Required for production maintenance | production-backup |
| `TELEMETRY_ENABLED` | variable | `true` or `false` (anything else fails the deploy); turns on the Redis request and job counters in the API, worker and nhc-worker | Optional, default `false` | staging, production |
| `SENTRY_CRONS_ENABLED` | variable | `true` makes the worker send Sentry Cron check-ins (default `false`; each monitor may be billable) | Optional | staging, production |
| `SENTRY_ORG` | variable | Sentry organisation slug for the post-deploy release marker | Optional, default `grenmet` | staging, production |
| `SENTRY_AUTH_TOKEN` | secret | Source-map upload at image build and the post-deploy release marker; the marker step is skipped without it | Optional | staging, production |
| `SENTRY_DSN_STAGING`, `SENTRY_DSN_PRODUCTION` | secrets | The environment's DSN. `render-env.py` routes it to each service as `SENTRY_DSN_<APP>` (API, worker and each web app) using `packages/ui/src/lib/service-catalogue.json`; `SENTRY_DSN` is the single-DSN form | Optional | one per environment |
| `WEATHER_STAGING_ENABLED`, `WEATHER_PRODUCTION_ENABLED` | variables | Must be unset or `false`: the core release scope refuses any other value (`scripts/ci/release-scope.mjs`); the weather pipelines read them too. They switch weather services in the Docker deploy only: SURFACE and wis2box on marcus100 are separate (docs/infrastructure.md, "Weather stack on marcus100") | Optional, default off | staging, production |

### Always-required secrets and the committed file

`render-env.py` refuses to render without these GitHub secrets: `POSTGRES_USER`,
`POSTGRES_PASSWORD`, `FASTAPI_DB_PASSWORD`, `SECRET_KEY`, `FIRST_SUPERUSER`,
`FIRST_SUPERUSER_PASSWORD`, `RESEND_API_KEY`, `EMAIL`, `USERNAME`,
`HASHED_PASSWORD`, `PAYLOAD_SECRET` (32+ characters), `TRUSTED_WEB_SECRET`
(32+ characters) and `<DOMAIN>_DB_PASSWORD` for `WXWATCH`, `WXPRODUCTS`,
`EREGISTER`, `TRANSPORT`, `JANITORIAL` and `CMS`. `FASTAPI_DB_PASSWORD` is the
password of the least-privilege `FASTAPI_DB_USER` login (committed, `app_runtime`)
that the API and worker use; `POSTGRES_USER` stays the migration and admin role.
`EMAIL` is the Let's Encrypt contact and `USERNAME`/`HASHED_PASSWORD` the Traefik
dashboard login (SSH tunnel only; build the hash with the stdin form in `docs/deployment.md`, "Generating `HASHED_PASSWORD`").

The committed files `staging.env` and `production.env` carry the non-secret
settings. `TAG` and `WEB_TAG` are not in them: the workflow computes both
(`<environment>-sha-<commit>`) and writes them to the runtime file.

| Name | Purpose |
|---|---|
| `ENVIRONMENT`, `BASE_DOMAIN`, `DOMAIN`, `ROUTER_SUFFIX` | Environment label, base domain (`barrels.gd`, `staging.barrels.gd`), API host (`api.<base>`) and the Traefik router-name suffix (empty on production) |
| `POSTGRES_DB`, `POSTGRES_SERVER`, `POSTGRES_PORT`, `*_DB_NAME`, `*_DB_USER` | Main database name and per-domain database names and users (`WXWATCH`, `WXPRODUCTS`, `EREGISTER`, `JANITORIAL`, `TRANSPORT`, `CMS`). Passwords are GitHub secrets |
| `FASTAPI_DB_USER` | Dedicated runtime role (`app_runtime`); render refuses an administrator name |
| `DB_HEALTH_START_PERIOD` | Database health-check grace period (60s staging, 30s production) |
| `REGISTRY`, `IMAGE_NAME`, `GHCR_OWNER` | Image coordinates (`ghcr.io`, `barrels-grenada/grenmet`) |
| `PROJECT_NAME`, `EMAILS_FROM_EMAIL`, `FRONTEND_HOST`, `REDIS_URL`, `BACKEND_CORS_ORIGINS` | API settings (see the FastAPI table). `BACKEND_CORS_ORIGINS` lists the browser origins allowed to call the API |
| `PGDATA_VOLUME`, `REDIS_VOLUME`, `CERTS_VOLUME` | Docker volume names; must match what already exists on the host. `CORE_PGDATA_VOLUME` overrides the first |
| `CMS_DB_USER`, `CMS_DB_NAME` | The CMS role and database |
| `SUBSCRIPTIONS_SITE_URLS` | Mailing-list redirect origins (JSON, single-quoted) |
| `COMPOSE_PROFILES`, `STAGING_WEB_MIDDLEWARES`, `STAGING_API_MIDDLEWARES` | Staging only: enable the Adminer profile and add the noindex middleware to the edge chains (production leaves them unset) |
| `EXTRA_RETURN_HOSTS` | Optional; appended as it is to the auth return-host allowlist, so it must start with a comma |
| `API_EXTRA_HOSTS_RULE` | Optional extra Traefik host rule appended to the API router |
| `WEB_CONCURRENCY`, `DB_POOL_SIZE`, `DB_MAX_OVERFLOW`, `DB_POOL_TIMEOUT`, `DB_POOL_RECYCLE`, `DB_IDLE_IN_TRANSACTION_TIMEOUT`, `MIGRATION_LOCK_TIMEOUT` | Optional tuning the compose file passes to the API, worker and prestart (defaults in the FastAPI table) |
| `EMAILS_FROM_NAME` | Optional CMS sender name (compose default `GMS Content`) |

### Integration inputs

`deploy.yml` passes these to the services shown. Optional integrations stay off
when the value is empty.

**Product switch or environment variable (#2374).** A switch the owner flips for a product (self sign-up, the newsletter digest, gifting) is a feature flag: audited, per environment, with an expiry. Infrastructure switches and kill switches stay deploy-time variables: Turnstile, Sentry crons, OpenSky and live Stripe money (`BILLING_STRIPE_LIVE_ENABLED`, which must stay a deploy-time gate). While a moved switch's flag has no row, its old variable answers (`feature_flags.service.is_enabled_or`); once the row exists the flag decides, so create it in admin with a success metric and audience `everyone` restricted by `environments`, then drop the variable from the GitHub environments.

| Setting | Kind | Goes to |
|---|---|---|
| `MBIA_CONTACT_RECIPIENT`, `BARRELS_CONTACT_RECIPIENT`, `GMS_DATA_REQUEST_RECIPIENT` | variables | API only (#2373: only `src/contact_forms/service.py` reads them) |
| `EREGISTER_OBS_RECIPIENTS` | secret first, then variable | API and worker. Set the secret only, because it holds addresses and the log of a deploy is public. |
| `NOTIFICATIONS_EMAIL_ALLOWED_DOMAINS` | variable | API and worker. The production domain filter is independent of the test recipient list. |
| `NON_PRODUCTION_RECIPIENTS` | secret (optional) | API and workers, staging only. A secret and not a variable, because it holds addresses and the log of a deploy is public. `render-env.py` refuses an entry that is no whole address, such as a domain |
| `EREGISTER_SEND_REQUIRE_ACCEPTED`, `WIS2BOX_S3_ENDPOINT_URL`, `WIS2BOX_S3_BUCKET`, `WIS2BOX_TOPIC_HIERARCHY`, `FLIGHTS_OPENSKY_ENABLED` | variables | API and worker |
| `MODELS_GUIDANCE_ENABLED`, `NASA_POWER_ENABLED` | variables | `MODELS_GUIDANCE_ENABLED`: API and worker; `NASA_POWER_ENABLED`: worker only (the NASA POWER climate fetch, #4189). `deploy.yml` passes both from GitHub environment variables, default `false` when unset. Set `true` on the staging environment only; leave unset in production |
| `WIS2BOX_S3_ACCESS_KEY_ID`, `WIS2BOX_S3_SECRET_ACCESS_KEY`, `OPENSKY_CLIENT_ID`, `OPENSKY_CLIENT_SECRET`, `COPERNICUSMARINE_SERVICE_USERNAME`, `COPERNICUSMARINE_SERVICE_PASSWORD`, `CDSAPI_KEY` | secrets | API and worker |
| `CDSAPI_URL` | variable (optional) | API and worker |
| `WEBPUSH_VAPID_PUBLIC_KEY`, `WEBPUSH_CONTACT` | variables | API and worker |
| `WEBPUSH_VAPID_PRIVATE_KEY` | secret | API and worker |
| `NEWSLETTER_DIGEST_ENABLED` | variable (`true`/`false`, empty is `false`); fallback for the flag `newsletter-digest` | worker only |
| `BOOKINGS_SELF_SIGNUP_ENABLED` | variable (`true`/`false`, empty is `false`); fallback for the flag `bookings-self-signup` | api only |
| `TURNSTILE_EMERGENCY_OFF` | variable (`true`/`false`, empty is `false`); normally absent | api only. Production emergency switch (#2665): see the FastAPI table |
| `EVENTS_TURNSTILE_ENABLED` | variable (`true`/`false`, empty is `false`) | api only. Set only once the Turnstile site key allows the events hostname |
| `EVENTS_TURNSTILE_HOSTNAMES` | not passed by `deploy.yml` (the API default lists the production and staging Events hosts); render-env.py checks it if set | api only |
| `PAYMENTS_WIPAY_FEE_STRUCTURE`, `PAYMENTS_WIPAY_METHOD`, `PAYMENTS_WIPAY_COUNTRY_CODE`, `PAYMENTS_WIPAY_ORIGIN` | variables (optional; blank takes the app default, render-env.py checks them) | API only |
| `ORG_SECRET_ENCRYPTION_KEYS` | secret | API, prestart, worker and nhc-worker |
| `PAYMENTS_STRIPE_SECRET_KEY` | secret | API and worker (refunds) |
| `PAYMENTS_STRIPE_WEBHOOK_SECRET` | secret | API only (verifies the Stripe payments webhook) |
| `PAYMENTS_STRIPE_SUCCESS_URL`, `PAYMENTS_STRIPE_CANCEL_URL` | variables | API and worker |
| `BILLING_STRIPE_SECRET_KEY`, `BILLING_STRIPE_WEBHOOK_SECRET` | secrets | API and worker (the seat sync job; the webhook secret is API only) |
| `BILLING_STRIPE_PRICES`, `BILLING_STRIPE_PRICE_ID`, `BILLING_CHECKOUT_SUCCESS_URL`, `BILLING_CHECKOUT_CANCEL_URL` | secret first, then variable | API (all); the worker gets the prices (not the price id or URLs) |
| `BILLING_STRIPE_LIVE_ENABLED` | variable (`true`/`false`, empty is `false`; production only) | API and worker |
| `META_PAGE_ID`, `META_INSTAGRAM_ACCOUNT_ID` | variables | worker only |
| `META_PAGE_ACCESS_TOKEN` | secret | worker only |
| `SOCIAL_LINK_HOSTS`, `SOCIAL_IMAGE_HOSTS` | variables | API only |
| `CMS_DISTRIBUTION_SECRET` | secret | API and the CMS (migration and runtime service) |
| `PAYSLIP_HMAC_KEYS` | secret | API only. Optional `keyid:secret` pairs (comma separated, current first), secrets of 32 or more letters, digits or `. _ ~ + / = -`; unset renders empty and the API then refuses to issue payslips. Never echoed by the deploy preflight. See the payslip signing keys section |
| `TURNSTILE_ENABLED` | variable (`true` or `false`, any case); production must be `true` (#2665) | API only. See the FastAPI table |
| `TURNSTILE_SECRET_KEY`, `AUTH_TURNSTILE_SECRET_KEY` | secrets; both required in production (#2665: render-env.py refuses the deploy without them), the second optional on staging | API only |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | variable; public by design | Every web container, read at run time (see "Public settings at run time"). A redeploy, not a rebuild, changes it |
| `NEXT_PUBLIC_AUTH_TURNSTILE_SITE_KEY` | variable (optional); public | `web-auth` only, read at run time. Its Cloudflare widget must list the auth host (`auth.barrels.gd` and the staging auth host). Set the site key first, then `AUTH_TURNSTILE_SECRET_KEY`, or every code request is refused |
| `EMAIL_HASH_PEPPER` | secret | API, worker and prestart. Required in staging and production (see the FastAPI table). Must be a single line |
| `EMAIL_RENDER_SECRET` | secret | API, worker and `web-auth`; setting it also sets the API's `EMAIL_RENDER_URL` to `http://web-auth:3000` |
| `RESEND_WEBHOOK_SECRET` | secret | API |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | secrets | API; set together |
| `CAP_SIGNING_CERT`, `CAP_SIGNING_KEY` | secrets (PEM contents) | API and worker; set together |
| `CAP_SIGNING_KEY_REF` | variable | API and worker (default `cap-signing-key`) |
| `STORAGE_*` (`ENDPOINT_URL`, `REGION`, `BUCKET`, `ACCESS_KEY_ID`, `SECRET_ACCESS_KEY`, `PUBLIC_BASE_URL`) | secrets | API, worker and nhc-worker, in every environment. Staging alone falls back to `DO_SPACES_*` (all but `STORAGE_PUBLIC_BASE_URL`) with a deprecation notice until its `STORAGE_*` are set; the renderer rejects a partial bundle |
| `DO_SPACES_ACCESS_KEY_ID`, `DO_SPACES_SECRET_ACCESS_KEY`, `DO_SPACES_BUCKET`, `DO_SPACES_ENDPOINT`, `DO_SPACES_REGION` | secrets | The backup store for the backup, restore, monitoring and weather workflows and the deploy backup gate; on staging also the temporary storage fallback (above). The write key is separate from the read-only `DO_SPACES_READ_*` pair |
| `WXWATCH_INGEST_TOKEN` | secret | API and all collectors for the environment use the same value |
| `WXWATCH_RECEIVER_TOKEN` | secret | API and the GeoNetCast receiver PC (`/etc/gnc-collector/check-env`), never the collectors. Optional: while unset, `receiver-alerts` falls back to `WXWATCH_INGEST_TOKEN`. On staging and production it is the GitHub environment secret of the same name, passed by `deploy.yml` and written by `scripts/production/render-env.py` on every deploy (empty allowed; must differ from `WXWATCH_INGEST_TOKEN` and every other distinct secret) (#4142) |
| `MONITORING_CLIENT_ERROR_FORWARD_PER_HOUR` | variable | API (default `600`). Phone-app error reports forwarded to Sentry per hour across all addresses (`src/monitoring/forward_budget.py`); above it reports are counted and kept back. Optional: the deploy does not pass it today, so the default applies |
| `MONITORING_PROBE_TOKEN` | secret | API. Bearer secret (32+ characters, `openssl rand -hex 32`) for `GET /api/v1/monitoring/admin/freshness/probe`, sent by Better Stack as an `Authorization: Bearer` request header. Unset or shorter than 32 characters, the route answers 404. Rotate by setting a new value and redeploying the API |
| `MONITORING_UPTIME_WEBSITE_URL` | variable | Worker. Public GMS website URL the `check_uptime` job (every 5 minutes) probes for the QMS availability target (99.5%). Unset: not checked. Optional; the deploy does not pass it yet |
| `MONITORING_UPTIME_CAP_FEED_URL` | variable | Worker. Public CAP feed URL probed for the 99.9% target. Unset: `API_BASE_URL` + `/api/cap/latest-active` outside local, nothing locally |
| `MONITORING_UPTIME_TIMEOUT_SECONDS`, `MONITORING_UPTIME_RETENTION_DAYS` | variable | Worker. Probe timeout (default `10`) and days of history kept by `purge_uptime_checks` (default `400`, minimum `30`) |
| `AUTH_PRIVILEGED_MFA_MODE`, `AUTH_TOTP_ENCRYPTION_KEYS` | variable, secret | API, worker and prestart. See "Privileged MFA rollout" |
| `*_SSO_CLIENT_SECRET` (`GAA_ADMIN`, `CMS`, `EVENTS`, `BARRELS_ADMIN`, `CAP`, `MBIA`, `SIGNAL`, `DOCS`, `GMSDASH`, `BOOKINGS`, `ACCOUNT`, `WEATHER`) | secrets | The API and the matching web app. Each 32 or more characters, different per app and different from `TRUSTED_WEB_SECRET` and `SECRET_KEY` |
| `TRUSTED_WEB_SECRET` | secret | API, `web-events`, `web-gms`, `web-bookings`; at least 32 characters |
| `CLOUDFLARE_PROXY_ENABLED`, `CLOUDFLARE_ORIGIN_SECRET`, `CLOUDFLARE_ORIGIN_SECRET_PREVIOUS` | variable, secrets | Edge: see "Staging and production" and [Cloudflare proxy](operations/cloudflare-proxy.md) |
| `ADMINER_BASIC_AUTH_USERS` | secret, staging only | Adminer's own Traefik basic-auth list (htpasswd bcrypt lines, validated by `render-env.py`) |

### Set by the workflow or derived (never set by hand)

| Name | Set by | Purpose |
|---|---|---|
| `DEPLOY_ENV`, `COMPOSE_PROJECT` | `deploy.yml` | The environment (`staging` or `production`) and the Compose project (`grenmet-staging` or `grenmet`) |
| `DEPLOY_IMAGE_TAG` | `deploy.yml` | `sha-<full commit SHA>`; `render-env.py` turns it into `TAG`, `WEB_TAG` and `SENTRY_RELEASE` |
| `BACKUP_GATE_BUCKET`, `BACKUP_GATE_ENDPOINT`, `BACKUP_GATE_REGION`, `BACKUP_GATE_ACCESS_KEY_ID`, `BACKUP_GATE_SECRET_ACCESS_KEY` | `deploy.yml` | The backup gate's view of the `DO_SPACES_*` bucket, using the read-only key |
| `CORE_POSTGRES_DATA_MOUNT` | `render-env.py` | Data directory inside the database container, derived from the image major (`/var/lib/postgresql/data` for 17, `/var/lib/postgresql` for 18); never set by hand |
| `CMS_DATABASE_URL`, `EREGISTER_DATABASE_URL`, `WXWATCH_DB_URL`, `WXPRODUCTS_DB_URL`, `JANITORIAL_DB_URL`, `TRANSPORT_DB_URL` | `render-env.py` | Database URLs built from the committed names and users and the GitHub passwords (URL-encoded) |
| `SENTRY_DSN_API`, `SENTRY_DSN_WORKER`, `SENTRY_DSN_AUTH`, `SENTRY_DSN_ACCOUNT`, `SENTRY_DSN_ADMIN`, `SENTRY_DSN_BOOKINGS`, `SENTRY_DSN_CAP`, `SENTRY_DSN_CMS`, `SENTRY_DSN_DOCS`, `SENTRY_DSN_EVENTS`, `SENTRY_DSN_GAA_ADMIN`, `SENTRY_DSN_GMS`, `SENTRY_DSN_GMSDASH`, `SENTRY_DSN_MBIA`, `SENTRY_DSN_SIGNAL` | `render-env.py` | Each service's Sentry DSN, chosen from the environment's DSN secret by the service catalogue |
| `TRAEFIK_*`, `VISITOR_IP_PROXY_HOPS` | `render-env.py` | Edge settings derived from `CLOUDFLARE_PROXY_ENABLED` (see "Staging and production") |

### GitHub names nothing in the deploy reads

Stored in GitHub, but `deploy.yml` never reads them. Each is either read by
another workflow or script, or is a leftover that can be deleted by the owner:

| Name | Verdict |
|---|---|
| `BACKUP_HEARTBEAT_URL` | In use, from other environments: `backup-database.yml` (`production-backup`) and staging maintenance in `monitoring-maintenance.yml` (`staging-backup`). The copy in `production` is read by nothing since #1582 moved production maintenance to `production-backup` (it uses `MAINTENANCE_HEARTBEAT_URL`). The copy stored in the `staging` environment is read by nothing |
| `BOOTSTRAP_CMS` | Leftover. Only `scripts/production/backup-core.py` reads it from the host shell, and no workflow sets it |
| `EVENTS_DB_PASSWORD` | Leftover: the owner deletes it from both environments. Events lives in the main database; no code, compose file or script uses it. The environment settings manifest no longer lists it (#2375), so the drift check names it until it is deleted |
| `SESSION_COOKIE_NAME` | Leftover: the owner deletes it from both environments. Each app has its own cookie name. Removed from the manifest like `EVENTS_DB_PASSWORD` |
| `NEXT_PUBLIC_GA_MEASUREMENT_ID` | Inert. The gms image has a build argument for it, but no workflow passes a value |
| `NEXT_PUBLIC_POSTHOG_KEY` | Secret; wired by deploy.yml to the render step (#2637). See the PostHog note under "GitHub environment secret names" |
