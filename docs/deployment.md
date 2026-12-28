# Barrels Grenada — Deployment Guide

**Status:** Active reference  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-11

> Current releases use `docker-compose.deploy.yml` and the canonical domain table
> at the end of this guide. The per-environment `docker-compose.prod.yml` and
> `docker-compose.staging.yml` files describe the retired prototype layout.

This monorepo uses GitHub Actions with self-hosted runners to deploy the Docker stack
(`infra/docker/docker-compose.deploy.yml`) to staging and production. Each environment
runs on its own dedicated Digital Ocean droplet.
The static sites (Barrels homepage, Babydoll, Elections, `commit.barrels.gd`) are on Cloudflare Pages ([ADR-0036](adr/0036-hosting-split.md) amendment), with `main` as the production branch and, since 18 Dec 2026, a `staging` project each for the homepage, Commit and Elections (note below the domain table); Elections has [its own deployment guide](web/elections-deployment.md). The phone apps on Pages are listed in the [domain table](#canonical-app-domains).

Under [ADR-0073](adr/0073-web-front-ends-on-cloudflare.md) the Next.js front ends are moving to Cloudflare Workers. `deploy-<app>-workers.yml` builds and deploys `gms`, `gmsdash`, `events`, `bookings`, `account`, `hr` and `ops` as Workers (staging when the `staging` branch moves; production as jobs of the release's one `Production Pipeline` run, so one `production` approval covers the droplet and every Worker, or by manual run on a release tag, which asks for its own approval). `gaa-admin` and `admin` have the same kind of workflow. Those workflows never switch a custom domain: that is an owner step in each app's runbook (`operations/<app>-on-workers.md`), and the Docker service keeps serving until then. Which hosts have switched is a live fact; check the runbook, not this guide.

Cloudflare configuration (DNS, domains, Access, R2, zone rules) is moving to code under `infra/cloudflare/tofu`; see [ADR-0083](adr/0083-cloudflare-configuration-as-code.md). Until it lands, changes follow the current process.

For operational SSH access, use the `deploy` account on both production and
staging. On staging it has sudo, and root login and password login over SSH are
off (checked by the owner on 2026-11-13: root refused, `deploy` accepted). Authenticate with the existing SSH key; DigitalOcean API authentication
through `doctl` does not unlock an encrypted SSH key.

## Pipeline overview

Promotion follows `dev → staging → main → release`. Use pull requests for branch
promotion; the user merges them and publishes the release. See the
[release runbook](operations/release-runbook.md) for the full sequence.

Images are built once, when a change lands on `dev`, and promoted by digest
(issue #1019; full description and recovery steps in the
[release runbook](operations/release-runbook.md#build-once-promote-by-digest)):

- A push to `dev` runs `dev-images.yml`: it builds, smoke-tests and scans only
  the images the change touches and tags every release image `tree-<git tree>`;
  unchanged images reuse the previous tree's digest. Dev builds use the `build`
  GitHub environment for production's build-time Sentry values.
- A push to `staging` runs `pipeline-staging.yml`. Staging is a merge of dev, so
  its commit has the same git tree as the dev commit it came from.
  `scripts/ci/promote-images.mjs` finds that dev commit, checks the required
  status checks passed on it (`infra/github/rulesets.json`), retags the exact
  `tree-<tree>` digests as `staging-sha-<commit>` and deploys them. Nothing is
  rebuilt or re-tested. After `staging-smoke.yml` passes both its smoke and its journeys on that commit (the end-to-end testing decision (#3077)), its final job tags the
  digests `staging-journeys-verified-tree-<tree>`; a red or aborted run leaves the tree unverified and production refuses it.
- Merging to `main` does not build deployment images or deploy production.
- Publishing a release runs `pipeline-prod.yml`: it promotes only the
  `staging-journeys-verified-tree-<tree>` digests for the release commit's tree, so
  production runs exactly what staging ran, and fails if staging never deployed
  that tree. The same run deploys the Cloudflare Workers, behind the same single
  `production` approval ([runbook section 4](operations/release-runbook.md#4-publish-the-release-deploys-prod)). `latest` and the release tag move after the production deploy.
- `core.sh` refuses any image whose digest is not in the promotion's list
  (`DEPLOY_IMAGE_DIGESTS`).
- Promotion checks, before any retag: the required checks passed by the same
  GitHub App the dev ruleset names (rules read from the dev commit), and every
  image's `org.opencontainers.image.revision` label names the promoted dev
  commit or an ancestor of it that itself passed the required checks, and its
  `gd.barrels.tree` label is that commit's tree (a reused image keeps the labels
  of the commit that built it). Only `dev-images.yml` can write `tree-*` tags.
  Known gap: build provenance is a BuildKit attestation inside the image, not a
  GitHub artifact attestation, so `gh attestation verify` does not apply;
  integrity rests on registry write access, the labels and the digest list.
- If the dev images for a tree are missing, the staging pipeline dispatches
  `dev-images.yml` for that commit and waits (see the release runbook).
- The `build` GitHub environment needs the secrets `SENTRY_AUTH_TOKEN`,
  `SENTRY_DSN_PRODUCTION` and `SENTRY_DSN_STAGING`. A dev web build fails when
  the catalogue routes the app to Sentry but the DSN is empty (apps the
  catalogue does not route to Sentry are skipped).
- Server deploy speed (PR #1020, merged): `core.sh` pulls only images missing
  on the host (`PULL_PARALLEL`) and, with `ROLLING_DEPLOY=1`, rolls routed
  services in batches (`ROLLOUT_PARALLEL`). The code defaults are 4 pulls, and
  batches of 4 on staging and 2 on production; the repository variables set
  `PULL_PARALLEL=2` and `ROLLOUT_PARALLEL=1`, so both environments roll one
  service at a time today.
- A manual **Deploy** dispatch redeploys existing images; it does not build them.
  Supply an explicit image tag: `sha-<full commit>` of the branch or release tag you run
  from. The **Deploy to Production** entry point requires it.

Both environments use `infra/docker/docker-compose.deploy.yml`, layered with
`staging.env` or `production.env` and a temporary `runtime/.env.local` that
`scripts/production/render-env.py` renders from the GitHub environment secrets
(`core.sh`). The deploy deletes that file during cleanup; containers still
receive their configured runtime secrets.

The main `worker` uses the same database settings as the API for its jobs.
Compose requires the existing rendered values in both environments.

| Worker setting | Rendered value | Jobs |
| --- | --- | --- |
| `WXPRODUCTS_DATABASE_URL` | `WXPRODUCTS_RUNTIME_DB_URL` | Overdue forecasts, forecast scoring, aviation draft cleanup and the public newsletter |
| `WXWATCH_DATABASE_URL` | `WXWATCH_DB_URL` | New NHC products, failed NHC requests and stale image feeds |
| `EREGISTER_DATABASE_URL` | `EREGISTER_DATABASE_URL` | Register alerts, forecast scoring, observation checks and WIS2 publishing |

When the public newsletter is enabled, the worker can now include forecast
lines in each issue. A forecast alone does not trigger an issue.

The worker uses the API's existing WxWatch login because the archive has no
restricted login yet. The first image feed check can send one notice for each
collector that ran in the last 14 days and is now stale. Each recipient gets
at most one notice per collector every 24 hours. To silence paused collectors,
set `WXWATCH_FEED_IGNORED_SOURCES` to a comma-separated list of source names
in `infra/docker/staging.env` or `production.env`. The default is empty.

The worker is deliberately not given `JANITORIAL_DATABASE_URL`: the photo sweep
it would start deletes uploads and has never run on the servers. Switching it on
is the owner's decision.

Only `prestart` uses the weather-products owner URL. The separate `nhc-worker`
uses the WxWatch archive for requested downloads. The main worker also gets
`AUTH_FRONTEND_URL`, `BOOKINGS_APP_URL` and `EVENTS_APP_URL` for email links.

FastAPI publishes as `ghcr.io/barrels-grenada/grenmet:<tag>`. Web apps use
`ghcr.io/barrels-grenada/barrelsgd-<app>:<tag>`; see the
[image inventory](web/deployment.md#docker-images).

---

## Local validation

Before promoting to staging, validate locally from the repo root:

```bash
pnpm start    # Start shared infra (Postgres, Adminer, Mailcatcher) + FastAPI
pnpm status   # Show container status
pnpm stop     # Stop all services
```

Local service endpoints:

- FastAPI Swagger: `http://localhost:8000/swagger`
- FastAPI ReDoc: `http://localhost:8000/redoc`
- FastAPI Scalar: `http://localhost:8000/scalar`
- Health check: `http://localhost:8000/api/v1/utils/health-check/`
- Adminer: `http://localhost:8080`
- MailCatcher: `http://localhost:1080`

Infrastructure compose files used locally:

- Shared infra: `infra/docker/docker-compose.yml`
- FastAPI: `apps/api/fastapi/docker-compose.yml`

Staging and production use the shared deployment Compose file, not the local
stack. For an operational fallback, use the [manual procedure](#manual-deploy-fallback--no-ci).

For API-specific steps (migrations, smoke checks), see [docs/api/deployment.md](api/deployment.md).

---

## Part 1 — GitHub setup (do once)

### 1.1 Create GitHub Environments

Go to your repo → **Settings → Environments → New environment**.

Create two environments, named exactly:

- `staging`
- `production`

These two carry the deploy secrets below. Other workflows use their own
environments (`build`, `cloudflare-preview`, `production-backup`,
`staging-backup` and others): `docs/env.md` → "GitHub environment secret names"
says which secret lives where.

For `production`, consider adding yourself as a **Required reviewer** under Protection rules
so that production deployments require manual approval before running.

### 1.2 Add secrets to each environment

Go into each environment and add the following secrets. Staging and production use the
**same secret names** but **different values**.

| Secret name                | What it is                            | Example / how to generate                                      |
| -------------------------- | ------------------------------------- | -------------------------------------------------------------- |
| `SECRET_KEY`               | FastAPI JWT signing key               | `python -c "import secrets; print(secrets.token_urlsafe(32))"` |
| `POSTGRES_USER`            | Postgres superuser name               | `app`                                                          |
| `POSTGRES_PASSWORD`        | Postgres superuser password           | Generate with the command above                                |
| `FIRST_SUPERUSER`          | Bootstrap admin email                 | `admin@weather.gd`                                             |
| `FIRST_SUPERUSER_PASSWORD` | Bootstrap admin password              | Strong random string                                           |
| `WXWATCH_DB_PASSWORD`      | wxwatch DB user password              | Generate with the command above                                |
| `WXPRODUCTS_DB_PASSWORD`   | wxproducts DB user password           | Generate with the command above                                |
| `JANITORIAL_DB_PASSWORD` | Janitorial database password | Generate a separate random value |
| `TRANSPORT_DB_PASSWORD` | Transport database password | Generate a separate random value |
| `GAA_ADMIN_SSO_CLIENT_SECRET` | GMS Admin single sign-on secret    | `openssl rand -base64 32` (different per environment and per app)   |
| `CAP_SSO_CLIENT_SECRET` | CAP warning desk single sign-on secret (`cap.${BASE_DOMAIN}/desk`; empty keeps its sign-in off, public alert pages unaffected) | `openssl rand -base64 32` (different per environment and per app) |
| `BARRELS_ADMIN_SSO_CLIENT_SECRET` | Barrels staff console single sign-on secret (empty keeps its sign-in off; superusers only) | `openssl rand -base64 32` (different per environment and per app) |
| `HR_SSO_CLIENT_SECRET` | Barrels HR single sign-on secret (`hr.${BASE_DOMAIN}`; empty keeps its sign-in off) | `openssl rand -base64 32` (different per environment and per app) |
| `OPS_SSO_CLIENT_SECRET` | Operations picture desk single sign-on secret (`ops.${BASE_DOMAIN}`; empty keeps its sign-in off) | `openssl rand -base64 32` (different per environment and per app) |
| `CMS_SSO_CLIENT_SECRET`    | CMS single sign-on secret             | `openssl rand -base64 32` (different per environment and per app)   |
| `GMSDASH_SSO_CLIENT_SECRET` | GMS Pro single sign-on secret (optional; empty keeps sign-in off) | `openssl rand -base64 32` (different per environment and per app) |
| `BOOKINGS_SSO_CLIENT_SECRET` | Bookings single sign-on secret (optional; empty keeps sign-in off; the API must register `bookings` first) | `openssl rand -base64 32` (different per environment and per app) |
| `ACCOUNT_SSO_CLIENT_SECRET` | Account single sign-on secret (optional; empty keeps sign-in off; the API must register `account` first). Compose passes it to `api` and `web-account`; `render-env.py` and `deploy.yml` carry it (PR #1360). Account sign-in was reported live on production in a 2 Dec 2026 audit (not re-verified); that the secret is set on each host is unconfirmed, since agents cannot read it. The API and `web-account` must get the same value. | `openssl rand -base64 32` (different per environment and per app) |
| `EVENTS_SSO_CLIENT_SECRET` | Events single sign-on secret (required for anyone to sign in) | `openssl rand -base64 32` (different per environment)        |
| `RESEND_API_KEY`           | Email sending via Resend              | From your resend.com dashboard                                 |
| `EMAIL`                    | Let's Encrypt registration email      | Your real email address                                        |
| `USERNAME`                 | Traefik dashboard login (SSH tunnel only) | e.g. `admin`                                               |
| `HASHED_PASSWORD`          | Bcrypt hash of the dashboard password | See note below                                                 |
| `ADMINER_BASIC_AUTH_USERS` | **Staging only.** Adminer login, separate from the dashboard's | bcrypt `htpasswd` line, built with the stdin form shown below |
| `SENTRY_DSN_STAGING` (staging) or `SENTRY_DSN_PRODUCTION` (production) | Error tracking (optional); the single-DSN form `SENTRY_DSN` still works | From sentry.io, or leave empty string |

The complete runtime and build-time inventory is in [docs/env.md](env.md).
Google login needs `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`; object storage
needs the `STORAGE_*` inputs consumed by `deploy.yml`. Configure these when enabling
those integrations.

**Generating `HASHED_PASSWORD`:**

On Linux / macOS (or your staging server once set up):

```bash
IFS= read -rsp 'Password: ' pw; echo   # typed, so it stays out of shell history
printf '%s' "$pw" | docker run --rm -i httpd:2.4 htpasswd -niB admin | cut -d: -f2; unset pw
```

Save only the hash part (starting with `$2y$...`). The `USERNAME` secret holds the username
separately — the compose file combines them as `${USERNAME}:${HASHED_PASSWORD}`.

**Generating the Adminer basic-auth secret** (`ADMINER_BASIC_AUTH_USERS`; staging web
hosts have no password, access is Cloudflare Access): store the whole `htpasswd` bcrypt line,
user included:

```bash
IFS= read -rsp 'Password: ' pw; echo
printf '%s' "$pw" | docker run --rm -i httpd:2.4 htpasswd -niB reviewer; unset pw
# reviewer:$2y$05$...
```

Several users go in one secret, comma-separated. Paste the hash exactly as printed:
do **not** double the `$` signs — `render-env.py` escapes them for Compose and
rejects anything that is not a bcrypt `htpasswd` line. Production must not have this
secret; the workflow passes it only to staging.

> Note: `SECRET_KEY`, `POSTGRES_PASSWORD`, `WXWATCH_DB_PASSWORD`, `WXPRODUCTS_DB_PASSWORD`
> and `FIRST_SUPERUSER_PASSWORD` **must be different** between staging and production.

---

## Part 2 — Server setup (repeat for staging, then production)

Do this once per droplet. Staging and production are identical steps — just use different
runner labels (`staging` vs `production`).

### 2.1 Provision the droplet

**Recommended spec:**

- OS: Ubuntu 24.04 LTS
- Size: 4 GB RAM / 2 vCPU minimum (size for the enabled services and measured workload).
  Both core droplets run `s-2vcpu-4gb` since 2026-11-12. At 2 GB, production had
  used 1.9 of its 2 GB swap, with no room for the second container a rolling
  deploy starts briefly.
- Region: closest to your users
- Add your SSH key at creation time

### 2.2 Point DNS to the server

In your DNS provider, create records pointing to the droplet's IP.
A wildcard record is simplest if your provider supports it:

**Staging:**

```text
*.staging.barrels.gd  →  <staging droplet IP>   (A record, TTL 300)
```

**Production:**

```text
*.barrels.gd          →  <production droplet IP>  (A record, TTL 300)
```

If your DNS provider doesn't support wildcards, add individual A records for each subdomain.
See the [URLs section](#urls) at the bottom of this file for the full list.

Verify propagation before deploying (Let's Encrypt will fail if DNS isn't resolving):

```bash
nslookup api.staging.barrels.gd
nslookup auth.staging.barrels.gd
```

### 2.3 Install Docker

SSH into the droplet (as root on a brand-new droplet; as `deploy` with `sudo` on the existing ones), then run:

```bash
curl -fsSL https://get.docker.com | sh
```

Verify:

```bash
docker --version        # Docker 26+
docker compose version  # Docker Compose v2.x
```

### 2.4 Create a dedicated runner user

Using a dedicated user (rather than root) limits what the runner can access. Keep it out
of the `sudo` group.

The name can differ per server. On a server that already has a runner, this shows it:

```bash
ps -o user:32= -C Runner.Listener | sort -u
```

In the commands on this page, put that name in place of `<account>`, and its home folder
(`getent passwd <account> | cut -d: -f6`) in place of `<home>`. For a new server, choose a
name:

```bash
adduser <account>
usermod -aG docker <account>
sudo -l -U <account>   # must say that it is not allowed to run sudo
```

### 2.5 Open firewall ports

```bash
ufw allow 22    # SSH
ufw allow 80    # HTTP (Traefik redirects to HTTPS)
ufw allow 443   # HTTPS
ufw enable
ufw status
```

`ufw` does not filter ports that Docker publishes. The control that matters is a
DigitalOcean Cloud Firewall attached to the droplet: see
[host hardening](operations/host-hardening.md) step 4, and the
[Cloudflare proxy runbook](operations/cloudflare-proxy.md) for limiting 80 and 443
to Cloudflare.

### 2.6 Install the GitHub Actions self-hosted runner

On GitHub, go to **Settings → Actions → Runners → New self-hosted runner**.
Select **Linux / x64**. GitHub will show you the exact download URL and token for your repo.

Switch to the runner user and follow the on-screen commands:

```bash
sudo su - <account>

mkdir actions-runner && cd actions-runner

# Download (use the URL GitHub shows you — do not copy this example verbatim)
curl -o actions-runner-linux-x64-2.x.x.tar.gz -L https://github.com/actions/runner/releases/...
tar xzf ./actions-runner-linux-x64-2.x.x.tar.gz

# Configure — when prompted for labels, enter the environment name exactly
./config.sh --url https://github.com/barrels-grenada/grenmet --token YOUR_TOKEN_FROM_GITHUB
# When asked: "Enter any additional labels (comma separated)"
# → type:  staging        (for the staging server)
# → type:  production     (for the production server)
```

Install as a system service so it restarts on reboot:

```bash
exit   # back to root

cd <home>/actions-runner

./svc.sh install <account>   # run as the runner user
./svc.sh start
./svc.sh status           # should show: active (running)
```

Back on GitHub, refresh the **Settings → Actions → Runners** page.
The runner should appear as **Idle** (green dot). If it shows offline, check:

```bash
./svc.sh status
journalctl -u actions.runner.* -n 50
```

---

### Database scripts path

`scripts/production/core.sh` (and the PostgreSQL major upgrade script) copy
`infra/postgres/{init-databases,grant-api-runtime,grant-wxproducts-runtime}.sh` to
`/opt/grenmet/infra/postgres` (override: `CORE_DB_SCRIPTS_DIR`), overwriting in place, and the
db container mounts them from there, never from the runner workspace, which other workflows
(the Database Backup sparse checkout) rewrite (#3917). Do this once on each core host, staging
and production, before the change merges (`/opt/grenmet` already holds the monitoring revision;
check whether it is a symlink first): `sudo install -d -o <runner user> -m 0755 /opt/grenmet/infra/postgres`.
The first deploy after the change recreates the db container automatically because its mount
sources changed. `pgdata` is a named volume and is kept, the init scripts only run on an empty
volume, and the old app containers keep serving while the db restarts.

## Part 3 — First deploy to staging

1. Run `pnpm fix`, `pnpm type-check`, and the pre-merge checks on `dev`.
2. Push the reviewed changes and open a PR from `dev` to `staging`.
3. Wait for required checks, then merge the PR on GitHub.
4. Watch **Staging Pipeline**. Its CI jobs gate the applicable API/web image
   builds and deployment on the self-hosted `staging` runner. The web image
   matrix has one target per entry in `webImages` (`scripts/ci/release-scope.mjs`),
   including the CMS migration runner.
5. Verify the [configured app domains](#canonical-app-domains). New routes are
   available only after the environment has successfully deployed this configuration.

For a fresh droplet only, create the external volumes named by `PGDATA_VOLUME`,
`REDIS_VOLUME`, and `CERTS_VOLUME` in `staging.env` before the first deployment.
Existing droplets must retain their existing volumes. Compose deliberately fails
if a required external volume is missing instead of silently creating an empty database.
The GitHub variable `CORE_PGDATA_VOLUME`, when set, replaces `PGDATA_VOLUME` for the
PostgreSQL 18 move; `render-env.py` refuses a database image and volume of different
majors ([PostgreSQL 18 upgrade](operations/postgres-18-upgrade.md)).

The deployment starts Postgres, ensures the configured databases exist, then
starts the remaining services with migrations enforced through dependencies.
It requires API liveness and the configured web container health checks to
pass. It also logs external web-root responses; those external checks are non-fatal.

Check database readiness and the user flows separately:

```bash
curl -fsS https://api.staging.barrels.gd/api/v1/utils/health-check/
curl -fsS https://api.staging.barrels.gd/api/v1/utils/ready/
```

Verify login, return URLs, and any data-backed pages you changed.

## Part 4 — Deploy to production

1. Open a PR from `staging` to `main`; wait for checks and merge on GitHub.
2. Go to **Releases → Draft a new release**.
3. Choose a new, increasing `vX.Y.Z` tag (`gh release list --repo barrels-grenada/grenmet --limit 1` shows the latest) targeting `main` and publish the release.
4. Watch **Production Pipeline** promote the images staging built and tested for that tree and deploy them.
5. Verify the production domains and API readiness as above.

The production runner needs label `production`, its own GitHub environment
secrets, and the external volumes named in `production.env`. Bootstrap those
volumes only on a fresh droplet; preserve existing data on an established server.

To retry an existing release, use **Actions → Deploy → Run workflow**, use the
workflow from that release's tag (`vX.Y.Z`), and set `environment=production` and
`image_tag=sha-<commit>` (the full commit of that tag). To find the commit of a tag: 
`git fetch --tags`, then `git rev-parse vX.Y.Z^{commit}`.
The **Deploy to Production** wrapper delegates to this same workflow.

---

### Adding a deployed service or a required secret

The service registry in `scripts/ci/release-scope.mjs` is the single list of
core services, split into data (`db`, `redis`), migration and app roles.
`core.sh` starts exactly those lists, so a service you add to
`docker-compose.deploy.yml` must also be added to the registry. CI enforces
this: `scripts/production/deploy-preflight.test.mjs` (part of
`pnpm test:delivery`) renders the staging and production Compose models with
synthetic secrets, with no real credentials, and fails when a service is
missing or unregistered, an app service has no healthcheck, or an image does not
map to the registry. Live credentials are still checked by `core.sh` on the
deployment host.

A new required secret goes in `REQUIRED_SECRETS` in
`scripts/production/render-env.py` and in the `deploy.yml` env block; the same
test fails if either is missing.

A new web app also brings a new hostname. Besides the port list in
[ports.md](ports.md#where-each-web-app-port-lives), re-apply the Cloudflare
origin-secret rule for each environment after the release that adds the host
(`python3 scripts/production/cloudflare-origin-header.py --environment <env> --apply`;
[Cloudflare proxy runbook](operations/cloudflare-proxy.md), step 3). The rule lists
hostnames, so a host missing from it answers 403 on every request once the proxy
gate is on. Before launch, also add the host and its staging host to the
allowlist of the Cloudflare "Unbuilt and unknown hosts" redirect rule
([below](#unbuilt-and-unknown-hosts)); a host missing from that list is sent to
the homepage with a 302 and never reaches the app.

### Image pulls

The `pull-verify` phase pins every image by digest in `runtime/deploy.lock.yml`,
then pulls only images not already on the host, `PULL_PARALLEL` (default 4) at
a time. An image already present under that digest is byte-for-byte the one
wanted, so unchanged services cost no download.

### Rolling starts (no gap while containers are replaced)

By default the `start` phase recreates every app service, which stops each
service's only container before its replacement is healthy. Traefik then has no
backend, so every route returns 404 for up to the start period (seen on staging
run 37131928180).

Set the GitHub environment variable `ROLLING_DEPLOY` to `1` (or `true`) to start routed
services (`api` and every `web-*`, the `routed` role in
`scripts/ci/release-scope.mjs`) in parallel batches instead (`ROLLOUT_PARALLEL`:
code default 4 on staging and 2 on production, set to `1`, one at a time, by
the repository variable today):

1. Start a second container from the new image beside the old one.
2. Wait until it is healthy. Traefik only routes to healthy containers.
3. Stop and remove the old container.

The `api` and `web-*` healthchecks set `start_interval: 2s`, so a new container is
probed every 2 seconds during its start period, so a rolling start no longer waits
up to 30 seconds for the first probe. This needs Docker Engine 25 or later:
the deploy checks the engine in its `disk` phase and stops there, before anything
changes, on an older one.

If the new container never becomes healthy, it is removed, the old one keeps
serving, and the deploy fails in the `start` phase. Workers are not rolled:
after the routed services they start one at a time, each healthy before the
next, so two workers loading the app together do not starve the API on a
small host.

A routed service whose running container is healthy and whose Compose config
hash (digest-pinned image, environment, labels) is unchanged is kept as it is.
Every service in a batch finishes before the next batch starts; after a failure
no later batch starts. Log lines are prefixed with the service name.

Stopped leftover containers of a routed service are removed before each
rolling start. If a deploy fails or is cancelled mid-rollout, the unfinished new
container is removed. Any other value of `ROLLING_DEPLOY` stops the deploy
before anything changes.

Constraints and known gaps:

- A routed service cannot publish host ports or set `container_name`, because
  two copies must run at once. The release-scope check rejects either.
- During the overlap, old and new code serve requests together against the
  already-migrated schema, so migrations must stay backward compatible
  (additive).
- Traefik drops a router whose containers disagree on its `traefik.*` labels.
  A release that changes a routed service's labels (router rule, extra hosts,
  port or healthcheck path) can still return 404 briefly while both containers
  run.
- The old container keeps receiving requests until it stops (up to 30
  seconds), so a few in-flight requests can fail with 502.
- Container numbers keep increasing (`api-2`, `api-3`, …). Read logs by service:
  `docker compose -p <project> logs api`.

Turn it on for `staging` first and confirm that the smoke checks and logs are
clean before you set it for `production`.

## Troubleshooting

### Runner is offline

```bash
# On the server, with sudo:
cd <home>/actions-runner
./svc.sh status
./svc.sh start
```

### Reading a failed deploy

`core.sh deploy` prints each phase (render-config, auth, disk, pull-verify,
databases, migrations, grants, start, smoke) as a collapsible, timestamped log
group, and the job summary shows a duration table. On failure it prints an
`::error::` naming the failed and last completed phase, whether the previous
release should still be serving, and — once containers have changed — a
bounded (`DIAGNOSTIC_TIMEOUT`, default 30 s) report: every container's state,
exit code, restart count and OOM flag, plus the recent health-probe output and
last 200 log lines of each unhealthy, restarting or failed container. It never
prints full `docker inspect` output, which contains the environment. The final
`up` uses `--remove-orphans`, so containers of services removed from
`docker-compose.deploy.yml` are retired on the next deploy.

### Deploy fails — "no space left on device" or "Not enough free disk space"

The disk phase also requires 2 GB free in the runner's temp directory
(`RUNNER_MIN_FREE_GB`); a full runner disk failed staging on 2026-10-07 with
`No space left on device` while writing the step summary.

Each deploy pulls a full set of `sha-…` images and used to leave the old ones
behind, which filled the staging disk on 2026-10-11 (`failed to extract layer …
no space left on device`). `core.sh` now prunes unused images older than 72 hours
(`IMAGE_PRUNE_AGE`) before it pulls. If less than 6 GB is then free
(`DEPLOY_MIN_FREE_GB`), it removes every image no container uses, whatever its
age: several deploys in one day leave every old image younger than the age limit
(staging, 2026-12-22: 3 GB free, nothing old enough to prune). The running
release keeps its images, a rollback pulls its own by digest again, and volumes
are never touched. Only if space is still short does it stop with `Not enough
free disk space to pull images`. That check runs before anything is pulled or
restarted, so the running stack is untouched.

A re-run of a failed deploy uses that run's commit, so a deploy that failed
before this fallback reached its branch still needs space freed by hand. Free
space on the runner host and re-run the failed deploy:

```bash
df -h /
docker system df
docker image prune -a -f   # unused images only; never prune volumes: they hold data
gh run rerun <run-id> --failed
```

Images used by running containers are never removed. On 2026-10-11 this freed
about 26 GB on staging; Docker volumes were only 175 MB.

### Deploy fails — "secret not found" or blank value

Check that the secret name in **Settings → Environments → staging** exactly matches
what the workflow expects (case-sensitive). Compare the runtime inputs in `deploy.yml` with the environment inventory in [docs/env.md](env.md). Optional integrations require their own credentials when enabled.

### Let's Encrypt / HTTPS not working

DNS must resolve before Traefik can obtain a certificate. Verify:

```bash
nslookup auth.staging.barrels.gd    # must return your droplet IP
```

Then check Traefik logs:

```bash
docker logs grenmet-staging-proxy-1 --tail 100
```

### API health check fails after deploy

Check the prestart (migrations) container first — it runs before the API:

```bash
docker logs grenmet-staging-prestart-1 --tail 50
docker compose -p grenmet-staging logs api --tail 50
```

### A web app container keeps restarting

```bash
docker compose -p grenmet-staging logs web-auth --tail 50
# Replace web-auth with the failing service name
```

Most likely cause: a required env var is missing from the compose file or GitHub secret.

### Rollback to previous version (production)

Dispatch **Deploy** from the previous release's tag (`vX.Y.Z`) with
`environment=production` and `image_tag=sha-<commit>` (the full commit of that tag).
To find the commit of a tag: `git fetch --tags`, then `git rev-parse vX.Y.Z^{commit}`. This
keeps image names, Compose layout,
and code from the same release together. Do not republish an old release to retry it.
See the [release runbook](operations/release-runbook.md#rollback--redeploy).

Application rollback does not reverse database migrations or restore data.
Assess migration compatibility before reverting application code.

## Docs static export (Cloudflare Pages)

`apps/web/docs` (docs.barrels.gd) is the one docs host and carries Barrels documentation
only (#2908). The GAA and GMS documents (hurricane plan, department checklists, staff guides)
are served behind sign-in at `gms.barrels.gd/docs` by `apps/web/gaa-admin`; `public/_redirects`
sends every old docs.barrels.gd path there with a 301 (`apps/web/docs/scripts/redirects.test.mjs`
keeps the two in step). The redirects only help once the GMS portal's `/docs` is in production.
The docs app is a static export (`output: "export"`), like Elections.
Cloudflare Pages builds it (project `barrels-docs-staging`; `barrels-docs` is created at the
cutover, steps in [`operations/pages-cutover.md`](operations/pages-cutover.md)); the DigitalOcean
`web-docs` container keeps serving the same `out/` until its removal release.

| Setting | Value |
| --- | --- |
| Root directory | repository root |
| Build command | `pnpm install --frozen-lockfile --filter '@barrelsgd/web-docs...' && pnpm --filter '@barrelsgd/web-docs^...' run --if-present build && pnpm --filter @barrelsgd/web-docs build` |
| Build output directory | `apps/web/docs/out` |
| `NODE_VERSION` | `24` (required: the build scripts use `import.meta.main`, added in Node 24.2, and fail loudly on older Node) |
| Production branch | `main` (docs.barrels.gd) |
| Branch previews | None |
| Watch paths and build variables | One list for the three sites ([cutover guide](operations/pages-cutover.md#pages-projects)) |

The API address is chosen at build time (`apps/web/docs/scripts/static-export.mjs`):
`CF_PAGES_BRANCH=main` builds against `https://api.barrels.gd`; every other build,
including previews, against `https://api.staging.barrels.gd`. `NEXT_PUBLIC_API_URL`
overrides both.

Known gaps, accepted for the interim:

- **Feedback on the staging DigitalOcean container** (`docs.staging`) is built with the
  production API address by default (the image's `NEXT_PUBLIC_API_URL` build argument), so
  it reaches `api.barrels.gd`, which does not list the staging docs origin in CORS. The
  answer is refused until the container is removed. Accepted for the interim.
- **Pages preview hosts (`*.pages.dev`) are not on any CORS list** (production or staging),
  so feedback fails on previews. Production (`docs.barrels.gd`) works.

`pnpm build` runs `scripts/pages-headers.mjs` (with `NEXT_PUBLIC_SENTRY_DSN` set, it adds
Sentry's ingest origin to `connect-src`; the policy names no report address) and
`scripts/verify-static-export.mjs`. The check fails the build when a page or header is
missing, when a sign-in or runtime-config route was produced, or when `out/_headers`
names a report address. Sign-in is removed for now (owner decision,
30 Nov 2026); `DOCS_SSO_CLIENT_SECRET` can be deleted from the environments after the Pages
switch.

## Pull request previews (Cloudflare Pages)

Two workflows (#2760). `pages-preview-build.yml` runs on a pull request into `dev` that
changes `apps/web/barrels` or `apps/web/commit`: it runs the pull request's code with no
secret and uploads one artifact per app holding the static output only.
`pages-preview-deploy.yml` runs on `workflow_run` of the build, so GitHub always uses the
`main` copy of it, in the `cloudflare-preview` environment (deployment branches limited to
`main`), which holds `CLOUDFLARE_API_TOKEN`; `CLOUDFLARE_ACCOUNT_ID` stays a repository
variable. It takes the pull request number from the run, recomputes the changed apps from the
pull request's file list (never from the artifact), allows only the projects `barrels` and
`commit`, refuses an artifact with `_worker.js`, `_routes.json`, a `functions` folder,
`wrangler.*` files or symlinks (`scripts/ci/pages-preview/check-artifact.mjs`), installs a
pinned wrangler with `npm install --ignore-scripts`, and deploys with `--branch
pr-<number>`: a branch preview at `https://pr-<number>.<project>.pages.dev`, never
production (the production branch is `main`). Fork and Dependabot pull requests are skipped.
One comment per pull request carries the address and the result of the UI smoke, which runs
against the preview (`UI_SMOKE_BASE_URL`). The deploy workflow is on `main`, so previews work. To add an app, add it to `PREVIEW_APPS` in `scripts/ci/pages-preview/plan.mjs`, to the
allowlist in the deploy workflow and to the build workflow's artifacts, once its Pages
project name and build variables are checked. Docs, Elections, Babydoll, Shop Keeper and
Salesbus are listed there as not yet.
Cleanup: nothing needs to run for previews to work. Pages keeps every preview deployment;
delete old ones in the dashboard or through the Pages deployments API if the list grows.

## Signal static export (Cloudflare Pages)

`apps/web/signal` (signal.barrels.gd) is a static export (`output: "export"`), like Docs
above, served by Cloudflare Pages (ADR-0073 phase 1, #2658): `barrels-signal` since
27 Dec 2026 and `barrels-signal-staging`. The `web-signal` container still runs as the way back
([`operations/pages-cutover.md`](operations/pages-cutover.md)).

| Setting | Value |
| --- | --- |
| Pages project | `barrels-signal` (production, branch `main`) and `barrels-signal-staging` (branch `staging`, behind Cloudflare Access) |
| Root directory | repository root |
| Build command | `pnpm install --frozen-lockfile --filter '@barrelsgd/web-signal...' && pnpm --filter '@barrelsgd/web-signal^...' run --if-present build && pnpm --filter @barrelsgd/web-signal build` |
| Build output directory | `apps/web/signal/out` |
| `NODE_VERSION` | `24` (the build scripts use `import.meta.main`, Node 24.2 or later) |
| Production branch | `main` (signal.barrels.gd) |
| Branch previews | None |
| Watch paths and build variables | One list for the three sites ([cutover guide](operations/pages-cutover.md#pages-projects)) |

The API address is chosen at build time (`apps/web/signal/scripts/static-export.mjs`), the
same rule as Docs: `CF_PAGES_BRANCH=main` builds against `https://api.barrels.gd`, every
other build against `https://api.staging.barrels.gd`; `NEXT_PUBLIC_API_URL` overrides both.
The newsletter form posts from the browser to FastAPI `POST /api/v1/subscriptions`
(Turnstile and rate limits are checked by the API). `signal.barrels.gd` and
`signal.staging.barrels.gd` are already on the API's CORS lists; `*.pages.dev` previews are
not, so sign-up fails there.

Headers live in `apps/web/signal/public/_headers`: the same security headers Traefik
sends today (HSTS one year, `X-Frame-Options: DENY`, nosniff, referrer and permissions
policy) and the shared report-only Content-Security-Policy (`app: "signal"`, still
report-only, never enforced). `pnpm build` runs `scripts/pages-headers.mjs` (with a Sentry DSN, it adds
Sentry's ingest origin to `connect-src`; no report address) and `scripts/verify-static-export.mjs`,
which fails the build when a page or header is missing, a report address is named, a sign-in, API or runtime-config route was produced, or a
source map would ship. `scripts/static-export.test.mjs` fails when any route handler other
than the prerendered `llms.txt`, a server action, `cookies()` or `next/headers` appears.

Known gaps, accepted for the interim:

- **Sign-in is removed** (owner decision, 30 Nov 2026): no `/auth/*`, no account button.
  `SIGNAL_SSO_CLIENT_SECRET` can be deleted from the environments after the switch.
- **Run-time settings.** The page loads `/runtime-env.js` like the other apps, and
  `src/lib/env.ts` prefers it over the value inlined at build time. The container writes it
  at start-up from its own `NEXT_PUBLIC_*` environment (API origin, PostHog key and host,
  release, Turnstile key, Sentry), served `no-store`, so one image serves staging and
  production and no API build argument is needed. The Pages build writes a static copy from
  its build variables (`scripts/pages-headers.mjs`), so add `NEXT_PUBLIC_POSTHOG_KEY` and
  `NEXT_PUBLIC_POSTHOG_HOST` (and `NEXT_PUBLIC_RELEASE`) to the Pages build variables to keep
  analytics on. Only the listed public keys are written, never another setting.
- **Security headers in the container.** Traefik's `secure-headers` middleware sets HSTS,
  `X-Frame-Options`, nosniff, referrer and permissions policy on every response, so
  `serve-out.mjs` sends only the report-only CSP from `_headers`. Pages sends all of them from
  `_headers`.

**Cutover:** done on 27 Dec 2026; the way back is in the
[cutover guide](operations/pages-cutover.md#rollback). The `web-signal` service stays on for at
least one release after that date.

## MBIA static export (Cloudflare Pages)

`apps/web/mbia` (mbia.barrels.gd) is a static export (`output: "export"`), like Signal above
(ADR-0073 phase 1, #2658), served by Cloudflare Pages: `barrels-mbia` since 27 Dec 2026 and
`barrels-mbia-staging`. The `web-mbia` container still runs as the way back. Steps and rollback:
[`operations/pages-cutover.md`](operations/pages-cutover.md).

| Setting | Value |
| --- | --- |
| Pages project | `barrels-mbia` (production, branch `main`) and `barrels-mbia-staging` (branch `staging`, behind Cloudflare Access) |
| Root directory | repository root |
| Build command | `pnpm install --frozen-lockfile --filter '@barrelsgd/web-mbia...' && pnpm --filter '@barrelsgd/web-mbia^...' run --if-present build && pnpm --filter @barrelsgd/web-mbia build` |
| Build output directory | `apps/web/mbia/out` |
| `NODE_VERSION` | `24` |
| Production branch | `main` (mbia.barrels.gd) |
| Branch previews | None |
| Watch paths and build variables | One list for the three sites ([cutover guide](operations/pages-cutover.md#pages-projects)) |

The API address is chosen at build time (`apps/web/mbia/scripts/static-export.mjs`), the
same rule as Docs and Signal: `CF_PAGES_BRANCH=main` builds against `https://api.barrels.gd`,
every other build against `https://api.staging.barrels.gd`; `NEXT_PUBLIC_API_URL` overrides
both. The browser calls the API directly for the flight board and the contact form;
`mbia.barrels.gd` and `mbia.staging.barrels.gd` are already on the API's CORS lists,
`*.pages.dev` previews are not.

What changed from the container build, all accepted for Pages:

- **Sign-in removed** (owner decision, 30 Nov 2026): no `/auth/*`, no account button.
  `MBIA_SSO_CLIENT_SECRET` can be deleted from the environments after the switch.
- **Flight board is fetched in the browser.** `/` and `/flights` are prerendered with the
  labelled sample board; `useFlightData` then fetches `GET /api/v1/flights/board` and swaps in
  live rows when the API says they are available. Visitors with scripts off, or while the API
  is down, see the labelled sample board (never presented as live).
- **Contact form posts from the browser** to `POST /api/v1/contact/public/mbia/messages`
  (`src/lib/contact-api.ts`); Turnstile and the per-site rate limit are checked by the API,
  which now sees the visitor's own address. `/api/contact`, `TRUSTED_WEB_SECRET` and
  `VISITOR_IP_PROXY_HOPS` are no longer used by this site. The form needs scripts on (it
  already did).
- **Run-time settings** work as for Signal: the container writes `/runtime-env.js` from its
  environment; the Pages build writes a static copy from its build variables.
- `sitemap`, `robots` and `llms.txt` are prerendered (`force-static`) from
  `NEXT_PUBLIC_SITE_URL`, so a Pages preview lists its own build-time address.
- Headers live in `apps/web/mbia/public/_headers` (Traefik's security headers and the shared
  report-only CSP, `app: "mbia"`, which now lists the API origins in `connect-src`).
  `pnpm build` runs `scripts/pages-headers.mjs` and `scripts/verify-static-export.mjs`, which
  fails the build if a page or header is missing, a sign-in, API or runtime-config route was
  produced, or a source map would ship.

## GAA corporate static export (Cloudflare Pages)

`apps/web/gaa`, on staging since 27 Dec 2026 (`barrels-gaa-staging`) and live since
28 Dec 2026 (`barrels-gaa`). A Pages project also answers on
`<project>.pages.dev`, outside the staging pass and the host list, so whoever knows
that address reads the site with the Authority's logo. The site is published only with
the owner's release approval. In this order:

1. **Staging project (done, 27 Dec 2026; kept for a rebuild).** Create it with production branch `staging` and no preview
   branches. Put a Cloudflare Access application on its `pages.dev` address and its
   branch addresses (`*.<project>.pages.dev`) before its first build is finished; cancel
   that build when the pass is not ready. Then attach `gaa.staging.barrels.gd`, with its
   own Access application.
2. **Live redirect rule.** `gaa` is on both lists in `cloudflare-hosts.json`, which opens
   nothing by itself. Add only `gaa.staging.barrels.gd` to the live rule by hand. Do not
   use `--apply` for it: see [Unbuilt and unknown hosts](#unbuilt-and-unknown-hosts).
3. **Production project (done, 28 Dec 2026; kept for a rebuild).** Only after the owner's release approval. Production branch
   `main`, no preview branches, then `gaa.barrels.gd` in the live rule in the same way.
   `GAA_LAUNCHED` comes last.

| Setting | Value |
| --- | --- |
| Build command | `pnpm install --frozen-lockfile --filter '@barrelsgd/web-gaa...' && pnpm --filter '@barrelsgd/web-gaa^...' run --if-present build && pnpm --filter @barrelsgd/web-gaa build` |
| Output directory | `apps/web/gaa/out` |
| Watch paths | `apps/web/gaa/**`, `packages/ui/**`, `packages/tsconfig/**`, `scripts/ops/csp-report-headers.mjs`, `pnpm-lock.yaml`, `package.json`, `pnpm-workspace.yaml` |
| Variables | `NODE_VERSION=24`; the site's own settings: [env.md](env.md) |

## Shop Keeper and Salesbus (Cloudflare Pages)

`apps/pwa/shopkeeper` and `apps/pwa/salesbus` are static exports (`output: "export"`):
browser-only apps that call the API across origins (ADR-0063, ADR-0073). They combine two
patterns already in use. Cloudflare Pages builds them from the repository, like the docs
site above. Each environment is its own Pages project with its own API address, like the
ticket scanner (`printix-scanner` and `events-scanner-staging`).

No workflow or compose service in the repository deploys them: Cloudflare Pages builds
each project from the repository (issue #2697). The projects now exist (below).

**Live (Shop Keeper and Salesbus checked 9 Dec 2026, Janitor 11 and 15 Dec 2026, Bus 24 and 27 Dec 2026):** the eight projects exist with the settings below, and each host
answers 200 with its app and a `connect-src` naming its own API.

| Pages project | Production branch | Build output directory | `NEXT_PUBLIC_API_URL` | Custom domain | Status |
| --- | --- | --- | --- | --- | --- |
| `barrels-shopkeeper-staging` | `staging` | `apps/pwa/shopkeeper/out` | `https://api.staging.barrels.gd` | https://shopkeeper.staging.barrels.gd | Live, 200 (9 Dec 2026) |
| `barrels-shopkeeper` | `main` | `apps/pwa/shopkeeper/out` | `https://api.barrels.gd` | https://shopkeeper.barrels.gd | Live, 200 (9 Dec 2026) |
| `barrels-salesbus-staging` | `staging` | `apps/pwa/salesbus/out` | `https://api.staging.barrels.gd` | https://salesbus.staging.barrels.gd | Live, 200 (9 Dec 2026) |
| `barrels-salesbus` | `main` | `apps/pwa/salesbus/out` | `https://api.barrels.gd` | https://salesbus.barrels.gd | Live, 200 (9 Dec 2026) |
| `barrels-janitor-staging` | `staging` | `apps/pwa/janitor/out` | `https://api.staging.barrels.gd` | https://janitor.staging.barrels.gd | Live, 200 (11 Dec 2026) |
| `barrels-janitor` | `main` | `apps/pwa/janitor/out` | `https://api.barrels.gd` | https://janitor.barrels.gd | Live, 200 (15 Dec 2026); no cleaning organisation on production yet (waits for the pilot) |
| `barrels-bus-staging` | `staging` | `apps/pwa/bus/out` | `https://api.staging.barrels.gd` | https://bus.staging.barrels.gd | Live, 200 (24 Dec 2026) |
| `barrels-bus` | `main` | `apps/pwa/bus/out` | `https://api.barrels.gd` | https://bus.barrels.gd | Live, 200 (27 Dec 2026); nobody has a bus role on production yet |
| `barrels-park-staging` | `staging` | `apps/pwa/carpark/out` | `https://api.staging.barrels.gd` | https://park.staging.barrels.gd | Created 27 Dec 2026 behind Cloudflare Access; builds `staging` since 27 Dec 2026. Sign-in needs its address in `BACKEND_CORS_ORIGINS` (`infra/docker/staging.env`) |
| `barrels-park` | `main` | `apps/pwa/carpark/out` | `https://api.barrels.gd` | https://park.barrels.gd | Not created yet; made with the release that opens the app, with its address in `BACKEND_CORS_ORIGINS` of `production.env` |

Bus and Games (`barrels-games`) are in `packages/ui/src/lib/service-catalogue.json`. The probes
watch them only after `scripts/monitoring/install.sh` has run with this catalogue (a deploy runs it
only when `MONITORING_DEPLOY_ENABLED` is `true`). Until a result for both is seen, treat them as
not watched. `scripts/pwa/hosts.test.mjs` does not cover Bus yet.

When a host goes live, write `Live` at the start of its Status cell and set that
environment's `deployment` to `unverified` in `packages/ui/src/lib/service-catalogue.json`
in the same change: the probe runner skips a `pending` host, and
`scripts/pwa/hosts.test.mjs` fails when the two disagree.

The Janitor app (`apps/pwa/janitor`, ADR-0079, #2891) is built and deployed the same way,
with the same settings and launch steps (`<app>` is `janitor`). The organisation is a path
on its one host (`janitor.barrels.gd/<org>`, the cleaning organisation's slug): the export's
`404.html` opens the app for it, so the host needs no extra rule.

Settings the projects share (`<app>` is `shopkeeper`, `salesbus`, `janitor`, `bus` or `carpark`; Barrels Parking is `carpark` in the code and `park` in its address and project names):

| Setting | Value |
| --- | --- |
| Repository | `barrels-grenada/grenmet` |
| Framework preset | None |
| Root directory | repository root (leave empty) |
| Build command | `pnpm install --frozen-lockfile --filter '@barrelsgd/pwa-<app>...' && pnpm --filter '@barrelsgd/pwa-<app>^...' run --if-present build && pnpm --filter @barrelsgd/pwa-<app> build` |
| Variables | `NODE_VERSION` = `24`, `SKIP_DEPENDENCY_INSTALL` = `1` (the build command installs only this app's dependencies) and `NEXT_PUBLIC_API_URL` from the table above, in the project's Production environment, and `NEXT_PUBLIC_AUTH_URL` (see "Sign-in address" below). Nothing else and no secret: the app id is fixed in the code |
| pnpm | Read from `packageManager` in the root `package.json` (pnpm 12.18.0), as for the docs and Elections projects, which set no pnpm variable. If a build log shows another version, add `PNPM_VERSION` = `12.18.0` |
| Preview deployments | None, so pull requests and other branches never build |
| Production branch check | In each production project (`barrels-shopkeeper`, `barrels-salesbus`, `barrels-janitor`), the production branch is `main` and preview deployments are off for every branch (checked through the Pages API, 9 Dec 2026); keep it that way. The build step also refuses any branch but `main` and `staging` (`pwa-kit-pages-headers`), so a preview build fails instead of deploying |
| Build watch paths | `apps/pwa/<app>/**`, `packages/pwa-kit/**`, `packages/ui/**`, `packages/api-client/**`, `packages/tsconfig/**`, `pnpm-lock.yaml`, `package.json`, `pnpm-workspace.yaml` |

**Staging access and noindex (#3638).** The staging Pages apps and the scanner
(`scan.staging.barrels.gd`) sit behind the one Cloudflare Access gate over
`*.staging.barrels.gd`: staff emails plus the CI service token, one-month session. There is no
password and no Pages worker. The build step `pwa-kit-staging-gate`
(`packages/pwa-kit/scripts/staging-gate.mjs`; the name is historical) adds
`X-Robots-Tag: noindex, nofollow` to `out/_headers` on a staging build only (Pages branch
`staging`, or `STAGING_GATE=1` for a build made by hand). A `main` build gets nothing, so
production stays unchanged. The step refuses a staging build that calls the production API.
The Pages projects need no staging variable. Probes and smoke checks send the Access service
token. Test: `packages/pwa-kit/scripts/staging-gate.test.mjs`.

How a build gets its environment:

- **API address.** Next.js writes `NEXT_PUBLIC_API_URL` into the bundle (`src/env.ts`).
  Unset, the app opens as "not connected" and calls nothing.
- **Sign-in address (Salesbus, Shop Keeper, Janitor, Bus and Parking, ADR-0086).** All five sign in at auth.barrels.gd and
  return to their own address. Owner steps for the switch: set `NEXT_PUBLIC_AUTH_URL` =
  `https://auth.staging.barrels.gd` in `barrels-salesbus-staging`,
  `barrels-shopkeeper-staging`, `barrels-janitor-staging`, `barrels-bus-staging` and `barrels-park-staging` (unset, a build signs in at `https://auth.barrels.gd`). In the production projects (`barrels-<app>`) set it to
  `https://auth.barrels.gd`, never the staging address. Then
  make sure the API's `SALESBUS_APP_URL`, `SHOPKEEPER_APP_URL`, `JANITOR_APP_URL`, `BUS_APP_URL` and `CARPARK_APP_URL` name the same
  environment's app address (`https://shopkeeper.staging.barrels.gd` on staging): the
  API registers that address plus `/` as the only return address. Real-phone check on an
  iPhone and an Android home-screen install before production.
- **Content-Security-Policy.** `public/_headers` allows the production API in `connect-src`
  and nothing else. The last build step, `pwa-kit-pages-headers`
  (`packages/pwa-kit/scripts/pages-headers.mjs`), rewrites that one origin in `out/_headers`
  from the same variable, so a staging build may call the staging API only.
- **Wrong-environment guard.** On Pages (`CF_PAGES=1`) the same step passes two builds
  only: branch `main` with exactly `https://api.barrels.gd`, and branch `staging` with
  exactly `https://api.staging.barrels.gd`. The value is compared as text, so a wildcard
  host, a trailing dot, a path or any other host fails the build, as does a missing value
  or any other branch. Local builds are never refused.
- **Caching.** `/_next/static/*` (content-named files) is `immutable` for a year, and
  `/manifest.webmanifest` is `no-cache`. The page keeps the Pages default
  (`max-age=0, must-revalidate`). Neither app has a service worker.
- **Unknown addresses.** Each app has one page. The export's `404.html`
  (`src/app/not-found.tsx`) sends the browser to `/`. There is no `_redirects` file: Pages
  ignores a `/* /index.html 200` rule as a loop.

What the API side needs is already in the repository, per environment:

- `BACKEND_CORS_ORIGINS` lists the two staging origins in `infra/docker/staging.env` and the
  two production origins in `infra/docker/production.env`, never the other environment's.
  A `*.pages.dev` address is on neither list, so the app cannot sign in from there.
- `SHOPKEEPER_APP_URL`, `SALESBUS_APP_URL` and `JANITOR_APP_URL` are
  `https://<app>.${BASE_DOMAIN}` (`docker-compose.deploy.yml`), and each origin is in the
  auth app's `AUTH_ALLOWED_RETURN_HOSTS`.
- The CORS headers allow `Idempotency-Key`, which both apps send from the browser.
- No cookie is set for these apps (the session is held in the tab), so no cookie domain
  applies. The commerce routes admit an app session by the app key in its token, not by host.
- Tests: `apps/api/fastapi/tests/test_browser_app_cors.py` and `scripts/pwa/hosts.test.mjs`.

### Launch steps (owner)

Staging first. Use `shopkeeper` for `<app>`, then repeat with `salesbus` and `janitor`.

1. Wait until the change that added this section is on the `staging` branch
   (`git log origin/staging --oneline -- packages/pwa-kit/scripts/pages-headers.mjs` prints a
   commit) and the staging API has been deployed from it. A project created earlier builds
   without the header step and its app cannot reach the API.
2. Cloudflare dashboard → **Workers & Pages** → create a **Pages** project from Git
   (import `barrels-grenada/grenmet`). Project name `barrels-<app>-staging`, production branch
   `staging`, and the settings and four variables above. **Save and Deploy**.
3. In the project's build settings: set the preview branches to **None** (Branch control)
   and add the build watch paths.
4. **Custom domains** → **Set up a custom domain** → `<app>.staging.barrels.gd`. Cloudflare
   offers to add the DNS record itself: a proxied CNAME `<app>.staging` to the project's
   `pages.dev` address. Accept it. This one record takes the name out of the
   `*.staging.barrels.gd` wildcard.
5. `barrels.gd` → **Rules** → **Redirect Rules** → **Unbuilt and unknown hosts to the
   Barrels homepage** → edit the expression → add `<app>.staging.barrels.gd` to the hosts
   that are not redirected → **Save**.
6. Check:
   - `curl -sS -o /dev/null -w '%{http_code}\n' https://<app>.staging.barrels.gd/` prints
     `200`.
   - `curl -sSI https://<app>.staging.barrels.gd/ | grep -i content-security-policy` names
     `https://api.staging.barrels.gd` and not `https://api.barrels.gd`.
   - `curl -sS -o /dev/null -D - -X OPTIONS https://api.staging.barrels.gd/api/v1/commerce/org/sales -H 'Origin: https://<app>.staging.barrels.gd' -H 'Access-Control-Request-Method: POST' -H 'Access-Control-Request-Headers: authorization,content-type,idempotency-key,x-barrels-organisation'`
     answers 200 with `access-control-allow-origin: https://<app>.staging.barrels.gd`.
   - On a phone: open the address, sign in with the emailed code, then complete a sale
     (Shop Keeper) or open Today (Salesbus). The account needs the `shopkeeper-member` or
     `salesbus-member` role, and its business the commerce and app rows in
     `org.organisation_app` on staging (`apps/api/fastapi/src/commerce/AGENTS.md`).
     Janitor: sign in with an account that has the `janitor-member` role, then open Today
     and Me; Today says the shift list is not available yet until issue #2892 ships.
   - Janitor's monitor is the probe runner, switched on in step 8. A Better Stack monitor
     and status-page component (checklist #2872 point 2) need a free monitor slot, which is
     an owner decision: the free plan's ten are in use
     (`docs/operations/analytics-monitoring.md`, "Adding a monitor").
7. Production, after the change is on `main` and released: repeat steps 2 to 6 with project
   `barrels-<app>`, production branch `main`, `NEXT_PUBLIC_API_URL` =
   `https://api.barrels.gd`, `NEXT_PUBLIC_AUTH_URL` = `https://auth.barrels.gd` (never the
   staging address: sign-in would then go to staging), custom domain `<app>.barrels.gd` (CNAME `<app>`), allowlist
   host `<app>.barrels.gd`, and the production addresses in the checks. Before the first
   deploy, confirm in the project's build settings that its production branch is `main`
   and its preview branches are **None**.
8. Record it: in the table above write `Live` in the Status cell, set `deployment` to
   `unverified` for that environment in the service catalogue, and update the
   [domain table](#canonical-app-domains) and the allowlist count below.

Rollback: roll the project back to an earlier deployment in the Pages dashboard. To take a
host down, remove its custom domain from the Pages project and the host from the redirect
allowlist; the name then redirects to the homepage again.

## CAP desk cutover (done)

The CAP warning desk runs at `cap.<domain>/desk` (ADR-0054) and is the only
place warnings are issued. The cutover was confirmed on 16 Dec 2026 and the
GMS/GAA portal's own `/cap` pages are gone (#2277). Every `https://gms.<domain>/cap`
URL, with its query string, answers HTTP 307 to the matching page on
`cap.<domain>/desk` (`apps/web/gaa-admin/src/lib/cap-desk-paths.ts`), so old
bookmarks still work. The destination is `CAP_DESK_URL`, set by Compose.

The redirect is always on and there is no rollback switch (the former
`CAP_DESK_CUTOVER` variable was removed in #4182).

## Manual deploy (fallback — no CI)

Use a checkout of the release being deployed on the target server. Authenticate
Docker to GHCR with package-read access. In `infra/docker`, securely prepare a
mode-600 temporary `.env.secrets`, using the `env:` block of the **Run serialized core delivery** step in
[deploy.yml](../.github/workflows/deploy.yml) as the exact input inventory (the names
`scripts/production/render-env.py` reads).
Include `TAG` and `WEB_TAG` set to the same existing image tag and the derived
module database URLs. Non-secret settings come from the committed environment file;
do not copy the retired `.env.staging` / `.env.prod` templates.

After preparing the secrets file, run this from Bash on the staging server:

```bash
cd /path/to/grenmet/infra/docker
set -euo pipefail
chmod 600 .env.secrets
trap 'rm -f .env.secrets' EXIT
compose=(docker compose --env-file staging.env --env-file .env.secrets
  -f docker-compose.deploy.yml -p grenmet-staging)
"${compose[@]}" config --quiet
"${compose[@]}" up -d --wait db
"${compose[@]}" exec -T db bash /docker-entrypoint-initdb.d/init-databases.sh
"${compose[@]}" pull
"${compose[@]}" up -d --pull always --remove-orphans
"${compose[@]}" ps
"${compose[@]}" logs --tail 50 prestart cms-migrate api
```

`--remove-orphans` matches the final `up` of `core.sh`. On a host that may still hold
legacy containers, do the inventory in [Legacy service retirement](#legacy-service-retirement)
first, because it removes services absent from the Compose file.

For production, use `production.env` and project `grenmet`. Check API liveness,
readiness, and every web container's health before considering the deploy
successful, following the health-check step in `deploy.yml`. Do not delete data volumes.

For routine diagnostics after workflow cleanup, use `docker ps` and
`docker logs <container-name>`; Compose commands need the same environment files
and project arguments as deployment.

---

## URLs

The app inventory is maintained once in the [canonical table](#canonical-app-domains).
Additional operational routes are:

| Service | Production | Staging |
| --- | --- | --- |
| API documentation | Disabled | https://api.staging.barrels.gd/swagger |
| Adminer | Disabled by profile | https://adminer.staging.barrels.gd |
| Traefik dashboard | SSH tunnel only (below) | SSH tunnel only (below) |

Adminer requires `ADMINER_BASIC_AUTH_USERS` credentials, its own layer on top of
Access because it is a database tool. Every staging host sits behind one Cloudflare Access
gate over `*.staging.barrels.gd` (staff emails plus the CI service token, one-month session)
and answers with `X-Robots-Tag: noindex, nofollow`. `api.staging` is open by an Access
bypass, because the browser apps call it cross-origin, and sends the noindex header. Traefik
itself holds no staging password. Production has neither.

The Traefik dashboard has no public host. It listens on the droplet's loopback
interface only (`127.0.0.1:8080`, Traefik's internal `traefik` entrypoint) and
still asks for the `USERNAME`/`HASHED_PASSWORD` login:

```bash
ssh -L 8080:127.0.0.1:8080 <user>@<droplet>   # then open http://localhost:8080/dashboard/
```

## Canonical app domains

Every live and planned host, in one table. Hosting is either **Cloudflare
Pages** (static sites, production only, each with its own DNS record) or
**DigitalOcean** (the Traefik stack in `infra/docker/docker-compose.deploy.yml`,
run with `production.env` or `staging.env`, reached through the `*.barrels.gd`
and `*.staging.barrels.gd` wildcard records). Barrels Grenada builds and runs
every app; the Owner column is whose product or data it is (ADR-0033). Ports,
reserved names and the Traefik router check live in [docs/ports.md](ports.md).

Status is a live `curl -sS -o /dev/null -w '%{http_code}' https://<host>/` on
30 Nov 2026 (issue #1657), production first, then staging; the unbuilt and
unknown hosts were re-checked on 1 Dec 2026, after the edge redirect rule
([Unbuilt and unknown hosts](#unbuilt-and-unknown-hosts)). Every staging web
host redirects to the Cloudflare Access login by design, and
the API host answers normally. Every Pages site has a staging host (a second
Pages project); the table says which are behind Cloudflare Access (owner decision of 18 Dec 2026, #4360, below). Re-run the loop at
the end of this section after a host change.

| App | Local port | Production | Staging | Owner | Hosting | Status, 30 Nov 2026 |
| --- | --- | --- | --- | --- | --- | --- |
| Barrels company homepage (`apps/web/barrels`) | Static | https://barrels.gd | https://barrels.staging.barrels.gd | Barrels | Cloudflare Pages (`barrels`; staging `barrels-site-staging`, branch `staging`, behind Cloudflare Access) | Live: 200 |
| Homepage alias | Static | https://www.barrels.gd | None | Barrels | Cloudflare Redirect Rule in the `barrels.gd` zone | 301 to the apex since 30 Nov 2026 ([how it is configured](#wwwbarrelsgd-redirect)) |
| Barrels ID sign-in (`apps/web/auth`) | 3000 | https://auth.barrels.gd | https://auth.staging.barrels.gd | Barrels | DigitalOcean | Live: 200; staging 401 |
| Barrels account (`apps/web/account`) | 3018 | https://account.barrels.gd | https://account.staging.barrels.gd | Barrels | DigitalOcean | Live: 307 to `/signin`; staging 401 |
| Barrels staff and superuser console (`apps/web/admin`) | 3012 | https://admin.barrels.gd | https://admin.staging.barrels.gd | Barrels | DigitalOcean, behind Cloudflare Access | Live: 302 to the Cloudflare Access sign-in; staging 401 |
| FastAPI | 8000 | https://api.barrels.gd | https://api.staging.barrels.gd | Barrels | DigitalOcean | Live: 404 at `/` (health is `/api/v1/utils/health-check/`); staging 404 at `/` |
| Barrels Bookings (`apps/web/bookings`) | 3015 | https://bookings.barrels.gd | https://bookings.staging.barrels.gd | Barrels | DigitalOcean | Live: 200; staging 401 |
| Barrels Events (`apps/web/events`) | 3009 | https://events.barrels.gd | https://events.staging.barrels.gd | Barrels | DigitalOcean | Live: 200; staging 401 |
| Signal (`apps/web/signal`) | 3004 | https://signal.barrels.gd | https://signal.staging.barrels.gd | Barrels | Cloudflare Pages (`barrels-signal`, `barrels-signal-staging`, [settings](#signal-static-export-cloudflare-pages)) | Live: 200; staging behind Cloudflare Access |
| Elections Grenada (`apps/web/elections`) | 3007 | https://elections.barrels.gd | https://elections.staging.barrels.gd | Barrels | Cloudflare Pages (staging `elections-site-staging`, branch `staging`, behind Cloudflare Access) | Live: 200 |
| Commit, the engineering blog (`apps/web/commit`) | 3019 | https://commit.barrels.gd | https://commit.staging.barrels.gd | Barrels | Cloudflare Pages (staging `commit-site-staging`, branch `staging`, behind Cloudflare Access) | Live: 200 |
| Printix ticket scanner PWA (`apps/pwa/printix`) | 3064 | https://scan.barrels.gd | https://scan.staging.barrels.gd | Barrels (Printix collaboration, ADR-0064) | Cloudflare Pages (`printix-scanner`, uploaded by hand; staging `events-scanner-staging`, branch `staging`, [details](products/events-scanner-app.md#address-and-api-origin)) | Live: 200; staging behind Cloudflare Access |
| GMS Admin (`apps/web/gaa-admin`) | 3001 | https://gms.barrels.gd | https://gms.staging.barrels.gd | GAA/GMS (client) | DigitalOcean | Live: 307 to `/signin`; staging 401 |
| Public weather site (`apps/web/gms`) | 3003 | https://weather.barrels.gd | https://weather.staging.barrels.gd | GAA/GMS (client) | DigitalOcean | Live: 200; staging 401 |
| Public CAP alert hub (`apps/web/cap`) | 3010 | https://cap.barrels.gd | https://cap.staging.barrels.gd | GAA/GMS (client) | DigitalOcean | Live: 200; staging 401 |
| GMS Pro (`apps/web/gmsdash`) | 3013 | https://gmspro.barrels.gd (`gmsdash.barrels.gd` redirects, #4264) | https://gmspro.staging.barrels.gd | GAA/GMS (client) | DigitalOcean | Live: 200; staging 401 |
| Payload CMS for GMS editorial content (`apps/web/cms`) | 3006 | https://cms.barrels.gd | https://cms.staging.barrels.gd | GAA/GMS (client) | DigitalOcean | Live: 200; staging 401 |
| Docs (`apps/web/docs`, Barrels documentation only; GMS documents are at `gms.barrels.gd/docs`) | 3002 | https://docs.barrels.gd | https://docs.staging.barrels.gd | Barrels Grenada | DigitalOcean; staging on Cloudflare Pages (`barrels-docs-staging`) | Live: 200; staging behind Cloudflare Access |
| MBIA airport site (`apps/web/mbia`) | 3005 | https://mbia.barrels.gd | https://mbia.staging.barrels.gd | GAA (client) | Cloudflare Pages (`barrels-mbia`, `barrels-mbia-staging`) | Live: 200; staging behind Cloudflare Access |
| GAA corporate site (`apps/web/gaa`) | 3060 | https://gaa.barrels.gd | https://gaa.staging.barrels.gd | GAA (client) | Cloudflare Pages (`barrels-gaa`, `barrels-gaa-staging`) | Live since 28 Dec 2026; staging behind Cloudflare Access |
| Babydoll Beauty Bar site (`apps/web/babydoll`) | 3014 | https://babydollbeautybar.com | https://babydoll.staging.barrels.gd | Babydoll Beauty Bar (client) | Cloudflare Pages (`babydoll-site`; the client's zone, on Barrels' Cloudflare account; staging `babydoll-site-staging`, branch `staging`) | Live: 200; staging behind Cloudflare Access (27 Dec 2026); `www.babydollbeautybar.com` 301 to the apex |
| Babydoll site, Barrels address (same Pages project) | Static | https://babydoll.barrels.gd | None | Babydoll Beauty Bar (client) | Cloudflare Pages (explicit DNS record) | Live: 301 to `https://babydollbeautybar.com/` |
| Adminer database browser | 8080 | None (staging profile only) | https://adminer.staging.barrels.gd | Barrels | DigitalOcean | Staging 401 (basic auth); `adminer.barrels.gd` answers 302 to the homepage from the `unused-host` router |
| Barrels HR (`apps/web/hr`), in development (staff list and record, Add staff, my leave and leave request, Advanced page) | 3016 | https://hr.barrels.gd (Worker `hr-web`, [owner go-live runbook](operations/hr-on-workers.md)) | https://hr.staging.barrels.gd (Worker `hr-web-staging`, behind Cloudflare Access) | Barrels | Cloudflare Workers (`deploy-hr-workers.yml`, ADR-0073) | The 22 Dec 2026 runbook records the staging domain attached and the production hostname redirecting to the homepage. The old 403 is [resolved](#hrbarrelsgd-403-resolved). |
| Operations picture desk (`apps/web/ops`, `ops.barrels.gd/<org>`) | 3044 | https://ops.barrels.gd (Worker `ops-web`, [owner go-live runbook](operations/ops-on-workers.md)) | https://ops.staging.barrels.gd (Worker `ops-web-staging`, behind Cloudflare Access) | Barrels | Cloudflare Workers (`deploy-ops-workers.yml`, ADR-0073) | The 22 Dec 2026 runbook records the staging domain attached and the production hostname redirecting to the homepage. |
| Shopkeeping, reserved | 3008 | https://shop.barrels.gd (planned) | https://shop.staging.barrels.gd (planned) | Barrels | DigitalOcean, `unused-planned` router | 302 to the homepage for a browser GET (HEAD: 307, Traefik's redirect answers non-GET with 307); staging 401 |
| Bus PWA (`apps/pwa/bus`, ADR-0079) | 3062 | https://bus.barrels.gd | https://bus.staging.barrels.gd | Barrels | Cloudflare Pages (`barrels-bus`, `barrels-bus-staging`; [settings](#shop-keeper-and-salesbus-cloudflare-pages)); its own DNS records keep visitors away from the `unused-planned` router | 200 on staging behind Access (24 Dec 2026) and on production (27 Dec 2026) |
| Status page | — | https://status.barrels.gd (live 8 Dec 2026) | none (staging is throwaway) | Barrels | Better Stack hosted (DNS-only CNAME; [status page runbook](operations/status-page.md)) | Better Stack's page; `status.staging.barrels.gd` gets the edge 302 to barrels.gd (off the allowlist 11 Dec 2026, #3054) |
| Reserved mail name, no app | — | https://mail.barrels.gd (reserved) | https://mail.staging.barrels.gd (reserved) | Barrels | DigitalOcean, `unused-planned` router | 302 to the homepage for a browser GET (HEAD: 307, Traefik's redirect answers non-GET with 307); staging 401 |
| Shop Keeper till PWA (`apps/pwa/shopkeeper`, ADR-0063) | 3043 | https://shopkeeper.barrels.gd | https://shopkeeper.staging.barrels.gd | Barrels | Cloudflare Pages (`barrels-shopkeeper`, `barrels-shopkeeper-staging`; [settings](#shop-keeper-and-salesbus-cloudflare-pages)) | 200 on production and staging, 9 Dec 2026 |
| Salesbus van-sales PWA (`apps/pwa/salesbus`, ADR-0063) | 3030 | https://salesbus.barrels.gd | https://salesbus.staging.barrels.gd | Barrels | Cloudflare Pages (`barrels-salesbus`, `barrels-salesbus-staging`; [settings](#shop-keeper-and-salesbus-cloudflare-pages)) | 200 on production and staging, 9 Dec 2026 |
| Janitor PWA (`apps/pwa/janitor`, ADR-0079) | 3061 | https://janitor.barrels.gd | https://janitor.staging.barrels.gd | Barrels | Cloudflare Pages (`barrels-janitor`, `barrels-janitor-staging`), both projects live ([settings and launch steps](#shop-keeper-and-salesbus-cloudflare-pages)) | 200 on staging (11 Dec 2026) and production (15 Dec 2026; CSP names https://api.barrels.gd) |
| Barrels Parking PWA (`apps/pwa/carpark`) | 3039 | https://park.barrels.gd (planned) | https://park.staging.barrels.gd | Barrels | Cloudflare Pages (`barrels-park-staging`; `barrels-park`, not created yet; [settings](#shop-keeper-and-salesbus-cloudflare-pages)) | Production: 302 to barrels.gd (Cloudflare rule); staging behind Cloudflare Access (27 Dec 2026) |
| Barrels Games (`apps/web/games`) | 3045 | https://games.barrels.gd | https://games.staging.barrels.gd | Barrels | Cloudflare Pages (`barrels-games`, `barrels-games-staging`) | 200 on production (27 Dec 2026); staging behind Cloudflare Access |
| Bishop, staging only, no app in this repository | — | None | https://bishop.staging.barrels.gd | Barrels | Cloudflare, behind Cloudflare Access | Signed out: the Cloudflare Access sign-in (27 Dec 2026) |
| Developer portal, reserved | 3020 | https://developers.barrels.gd (reserved) | None | Barrels | Planned | 302 to barrels.gd (Cloudflare rule) |
| Any other `*.barrels.gd` or `*.staging.barrels.gd` name, including the retired ones | — | None | None | — | Cloudflare Redirect Rule in the `barrels.gd` zone, ahead of the DigitalOcean wildcard | 302 to barrels.gd (Cloudflare rule); only `/.well-known/` paths reach the origin |

Reserved production hosts `shop` and `mail` have Traefik's
`unused-planned` router and their own certificates and send a temporary
redirect to `https://barrels.gd/` from the origin (issue #1657). Observed on 11 Dec 2026 (`curl`, `server: cloudflare`): a **GET** to production `shop`
or `mail` gets a **302** to the homepage and a **HEAD** (`curl -I`) gets a **307**.
Both are on the edge rule's allowlist, so both methods reach the origin, where
Traefik's temporary redirect middleware answers 302 for GET and 307 for any other
method (HEAD included). The router still names `bus`, but both Bus hosts have their own DNS record to Cloudflare Pages.
Staging answers with the Cloudflare Access gate unless the request carries the service token. Probe with a GET
(`curl -s -o /dev/null -w '%{http_code}'`), not `curl -I`. `status` left
that router on 8 Dec 2026: `status.barrels.gd` is a DNS-only CNAME to Better
Stack, and `status.staging.barrels.gd` has no router or certificate on the
origin, so the Redirect Rule below sends it to the homepage (it left the
allowlist on 11 Dec 2026, #3054).
`developers`, the retired names and
any other name under the wildcard never reach the origin: since 30 Nov 2026 a Cloudflare
Redirect Rule answers them with a 302 to `https://barrels.gd/` at the edge
([Unbuilt and unknown hosts](#unbuilt-and-unknown-hosts)). Before the rule they
answered 403 (`hr`) or Cloudflare error 526 (the rest). The repository added
`hr` and `ops` to the allowlist on 20 Dec 2026.
Planned moves (owner decisions, 22 Nov 2026, issue #1656): the whole CAP module
moves to `cap.barrels.gd`, salesbus to `salesbus.barrels.gd`, janitor to
`janitor.barrels.gd` (a PWA) and bus to its own app or PWA. ADR-0079 (7 Dec 2026) settles both: Janitor and Bus PWAs, Barrels products with the organisation in the path. Domains held by
others, not controlled by Barrels yet: `weather.gd` (timed out on 30 Nov 2026)
and `gaa.gd` (answers 200 from a host Barrels does not run).

Re-check every host with:

```bash
for h in barrels.gd www.barrels.gd babydollbeautybar.com www.babydollbeautybar.com \
  auth account admin api bookings events signal elections commit scan gms weather cap gmsdash cms docs mbia \
  babydoll adminer hr ops shop bus mail shopkeeper salesbus janitor games developers; do
  case $h in *.*) hosts=$h ;; *) hosts="$h.barrels.gd $h.staging.barrels.gd" ;; esac
  for host in $hosts; do
    printf '%s %s\n' "$host" "$(curl -sS -o /dev/null --max-time 15 -w '%{http_code}' "https://$host/")"
  done
done
```

### www.barrels.gd redirect

`www.barrels.gd` redirects to the apex with a 301, keeping the path and query
string. The owner added the rule on 30 Nov 2026 (issue #1657); before that `www`
served a second copy of the homepage with 200. It is not in the repository:
Cloudflare Pages' `_redirects` file does not support domain-level (host-based)
redirects, and a Pages Function would turn every static request into a Worker
run. It is one free Cloudflare Single Redirect rule in the `barrels.gd` zone,
recorded here so it can be rebuilt:

1. Cloudflare dashboard → `barrels.gd` → **Rules** → **Overview** →
   **Create rule** → **Redirect Rule**, from the **Redirect from WWW to root**
   template.
2. **Request URL** (wildcard pattern): `https://www.*`.
3. **Target URL:** `https://${1}`, **Status code** 301, **Preserve query
   string** on.
4. **Deploy.** The `www` DNS record must stay proxied (orange cloud), or the
   rule never runs. The `www` custom domain can stay on the Pages project.
5. Check: `curl -sSI 'https://www.barrels.gd/contact/?x=1'` answers 301 with
   `location: https://barrels.gd/contact/?x=1` (verified 30 Nov 2026), and
   `curl -sSI https://barrels.gd/` still answers 200. Keep
   `https://www.barrels.gd` in production `BACKEND_CORS_ORIGINS` for a while; a
   cached old page may still post from it.

### Unbuilt and unknown hosts

Since 30 Nov 2026 (owner: "fix them or redirect to the Barrels homepage",
issue #1657) a second Cloudflare Single Redirect rule in the `barrels.gd` zone,
**Unbuilt and unknown hosts to the Barrels homepage**, sends every
`*.barrels.gd` and `*.staging.barrels.gd` name that is not a live host to
`https://barrels.gd/` with a **302** (temporary, so a host can leave the rule
when its app ships). It runs at the edge, so these names never reach Traefik.
Since #2941 it is written by `scripts/production/cloudflare-redirect-rules.py`, with its
allowlist generated from `cloudflare_rulesets.py` and `cloudflare-hosts.json`; until the
owner's first `--apply` this is the record of the dashboard rule. Add a launching host to
those files (the test pins the list). Re-run the script only under the condition in
"Every site has a staging host" below.

- **Matches:** `ends_with(http.host, ".barrels.gd")` (the apex `barrels.gd`
  does not match), except paths under `/.well-known/`, which still reach the
  origin so certificate challenges keep working, and except the allowlist.
- **Allowlist in the repository, 67 hosts (27 Dec 2026).** The live rule admits all of them since
  28 Dec 2026, when `hr.barrels.gd`, `ops.barrels.gd` and `gaa.barrels.gd` opened. Production (31): `www`, `auth`, `account`, `admin`,
  `api`, `bookings`, `events`, `signal`, `elections`, `commit`, `scan`, `gms`,
  `weather`, `cap`, `gmsdash`, `gmspro`, `cms`, `docs`, `mbia`, `babydoll`, `adminer`,
  `shop`, `bus`, `mail`, `shopkeeper`, `salesbus`, `janitor`, `games`, `gaa`, `hr`, `ops`. Staging (36, each `<name>.staging.barrels.gd`):
  `auth`, `account`, `admin`, `api`, `bookings`, `events`, `signal`, `gms`,
  `weather`, `cap`, `gmsdash`, `gmspro`, `cms`, `docs`, `mbia`, `scan`, `adminer`,
  `shop`, `bus`, `mail`, `shopkeeper`, `salesbus`, `janitor`, `park`, `games`, `learn`, `gaa`, `surface`, `wis2box`,
  `barrels`, `commit`, `elections`, `babydoll`, `hr`, `ops`, `bishop` (27 Dec 2026, staging only; signed out, it answers with the Cloudflare Access sign-in). `admin.barrels.gd` is listed and stays
  behind Cloudflare Access, which answers before the app. `status.barrels.gd` and
  `status.staging.barrels.gd` left the list on 11 Dec 2026 (the production record is
  a DNS-only CNAME to Better Stack, so the rule never sees it; the staging name now
  gets the edge 302 to the homepage, #3054). `janitor.staging.barrels.gd` joined it the
  same day, when Janitor went live on staging (#3301). `janitor.barrels.gd` joined on
  15 Dec 2026: Janitor is on `main` (v1.26.1) and `barrels-janitor.pages.dev` answers 200
  (#3301). The live rule was updated on 15 Dec 2026 and `janitor.barrels.gd` answers 200.
- **Every site has a staging host (owner decision, 18 Dec 2026, #4360).** `barrels`,
  `commit` and `elections` staging are Pages projects `barrels-site-staging`,
  `commit-site-staging` and `elections-site-staging` (production branch `staging`,
  branch previews off), each behind Cloudflare Access. The staging list also includes
  `games`, `learn`, `surface` and `wis2box`. SURFACE and wis2box use the home server's Cloudflare
  Tunnel. After a change here the owner runs
  `python3 scripts/production/cloudflare-redirect-rules.py` and reads the plan. **Use `--apply`
  only once every listed host is attached to its Worker or Pages project:** it admits all of
  them, and visitors of a host that is not attached get an error instead of the homepage.
  Until then add a single host to the live rule by hand. `hr.barrels.gd`, `ops.barrels.gd` and
  `gaa.barrels.gd`, the last ones missing, are attached since 28 Dec 2026.
- **Games (27 Dec 2026).** `games.barrels.gd` is on the production list. Its Pages project
  `barrels-games` builds `main` and has the domain attached; the staging project is
  `barrels-games-staging`. The live rule was updated on 27 Dec 2026 and the site answers 200.
  Only this host was added, by hand.
- **Learn (27 Dec 2026).** `learn.staging.barrels.gd` is on the list and in the live rule
  (Pages project `barrels-learn-staging`, behind Cloudflare Access). `learn.barrels.gd` is not on the list and joins it at its go-live.
- **Babydoll (27 Dec 2026).** `babydoll.staging.barrels.gd` is on the staging list and in the
  live rule. Its Pages project `babydoll-site-staging` builds `staging`, behind Cloudflare Access.
  Links to the client's live site on other staging sites come here
  (`packages/ui/src/lib/staging-address.ts`). A release tag without this host would remove it
  from the live rule on `--apply`.
- **HR and Ops (20 Dec 2026, #2273, #1887).** The repository lists both Worker hosts in
  `cloudflare-hosts.json`. Follow the full production go-live checklist in the
  [HR runbook](operations/hr-on-workers.md) and [Ops runbook](operations/ops-on-workers.md).
  In steps 5–7, the owner attaches the production domains while the homepage redirect
  is in place, applies the redirect rule from a release tag that has every live host, `games` included, and
  verifies both hosts.
- **Redirected:** everything else, for example
  `developers`, the retired names (`gmsadmin`, `gaa-admin`, `wxwatch`,
  `wxproducts`, `hurricane`, `spice`, `sales`, `proxy`, `grenmet`) and any
  unknown name, on both environments.
- **A new app host must be added to the allowlist in both environments
  before launch** (`<name>.barrels.gd` and `<name>.staging.barrels.gd`), or
  its visitors land on the homepage. Edit it in the Cloudflare dashboard →
  `barrels.gd` → **Rules** → **Redirect Rules** → **Unbuilt and unknown hosts
  to the Barrels homepage** → edit the expression → **Save**. This is in
  addition to the origin-header step for a new host
  ([Adding a deployed service or a required secret](#adding-a-deployed-service-or-a-required-secret)).
- **Check:**
  `curl -sS -o /dev/null -w '%{http_code} %{redirect_url}\n' https://developers.barrels.gd/`
  prints `302 https://barrels.gd/` (verified 1 Dec 2026 for `hr`,
  `janitor`, `developers`, the retired names and an unknown name, on
  production and staging), and
  every live host still answers as in the table above.

### hr.barrels.gd 403 (resolved)

The 30 Nov 2026 edge redirect resolved the former HR origin-gate 403. HR runs on
Cloudflare Workers. The 22 Dec runbook records `hr.staging.barrels.gd` attached
behind Access and `hr.barrels.gd` still redirecting to the homepage. Follow the
[HR runbook](operations/hr-on-workers.md) for the production launch sequence.

### DNS, certificates and rollout

Cloudflare wildcard A records point `*.barrels.gd` to the production droplet and
`*.staging.barrels.gd` to the staging droplet (IPs: see the DigitalOcean dashboard). Staging has been behind the Cloudflare proxy since 1 Nov 2026 and production since 17 Nov 2026
(`CLOUDFLARE_PROXY_ENABLED=true`); the origin firewall was applied on 18 Nov 2026 and checked from outside on 6 Dec 2026.
Traefik obtains host certificates through the existing ACME challenge. See the
[Cloudflare proxy runbook](operations/cloudflare-proxy.md).

Roll out staging first and verify every app health endpoint, login return URLs,
and API CORS. Promote through main and a new release after staging succeeds.
The final `up --remove-orphans` in `core.sh` removes containers of services no
longer in the deployment file; for containers from another Compose project or
a hand-started one, follow the retirement procedure below after verifying ownership.
Database and uploaded-data volumes retain their existing names and contents.
Rollback uses the previous release's committed workflow and Compose definition:
run it from the previous release's tag, with `image_tag=sha-<commit>` (the full commit
of that tag).

MBIA's flight board shows labelled sample rows until the API reports live ones
(`apps/web/mbia/AGENTS.md`). The Hono API (`hapi`) was retired on
2026-09-23 ([ADR-0015](adr/0015-retire-hono-python-backend.md)).


## Admin host move

Done (owner decision 2026-10-21). `admin.*` is the Barrels staff and superuser
console (`apps/web/admin`, ADR-0039, compose service `web-admin`, Traefik labels
`web-barrels-admin`) and `gms.*` is GMS Admin (`apps/web/gaa-admin`,
compose service `web-gmsadmin`, labels `web-gms-portal`); `apps/web/gms` is still the
public weather site at `weather.*`. `gmsadmin.*` is no longer served. The portal is
listed before the console in `scripts/ci/release-scope.mjs`, `check-release-scope.mjs
--compose` fails if the two share a host, and `render-env.py` refuses to render when two
apps share one single sign-on secret.

## Legacy service retirement

`docker-compose.prod.yml` and `docker-compose.staging.yml` are retired prototype
layouts. Current releases use `docker-compose.deploy.yml`. Do not add retired
hurricane/spice domains to CORS merely because an old container still exists.

Run this read-only inventory from a checkout containing the inventory command
on the staging Docker host:

```bash
bash scripts/production/inventory.sh --services-only --project grenmet-staging
```

For production, use `--project grenmet`. The command compares container service
labels with the current Compose service inventory, includes stopped containers,
and reports unexpected services for review. It includes image IDs and available
registry digests, restart policy, selected routing labels, networks, and mounts with writable
flags. It excludes environment values and middleware credentials and performs
no database queries or Docker mutations. Missing registry digests remain empty;
a mutable tag is not a substitute for a retained recovery image.

An empty project report is not proof that another project or host is clean.
The report cannot establish traffic usage or whether container writable layers
contain unique data. Inspect those separately before retirement. Unknown
services are review findings, not automatic deletion candidates; tools and
one-off containers need their own ownership check.

Retirement sequence, staging before production:

1. Record host, project, container IDs, routing labels, image digests, mounts,
   and current external application checks. Confirm replacement routes work.
2. Review traffic and writable data for `web-hurricaneplan` and `web-spicewx`.
   Preserve any unique data and retain recovery images before stopping them.
3. Prepare an explicit list of container IDs and have the operator stop only
   those verified legacy containers. Record their restart policies and set
   `--restart=no` on only these containers so a Docker restart cannot revive
   them. Keep stopped containers through the next successful staging deployment
   so they can be restarted if retirement causes a problem.
4. Verify replacement routes and authentication, and confirm the old routers
   are gone. If checks fail, restore the recorded restart policies, restart the
   retained containers, and investigate.
5. Remove the verified stopped containers after acceptance. Preserve volumes
   and recovery records. Repeat the inventory to confirm no unintended changes.

No app redirects are needed for the retired `hurricane.` and `spice.` hosts (owner decision, 2026-10-03). Since 30 Nov 2026 the Cloudflare edge rule answers them with a 302 to `https://barrels.gd/` ([Unbuilt and unknown hosts](#unbuilt-and-unknown-hosts)), not a 404.

Do not use blanket `--remove-orphans` as the initial cleanup: it removes services
absent from the supplied Compose definition, including ones not reviewed for
retirement. Historical releases retain their own committed Compose definitions.

The two staging legacy containers (`web-hurricaneplan`, `web-spicewx`) were stopped
this way on 8 September 2026; whether any host still holds them is a live fact, so
run the inventory above before acting.

Removed from compose on 2026-12-15: the `web-hurricaneplan` and `web-spicewx`
services (and their dormant weather.gd cutover lines) no longer exist in
`infra/docker/docker-compose.prod.yml` or `docker-compose.staging.yml`, and the
retired hosts are gone from the example `BACKEND_CORS_ORIGINS`. This changes the
files only. Containers already running on a host are not touched until someone
acts: the owner must stop them using the retirement sequence above (inventory
first, no blanket `--remove-orphans`). Be aware that the deploy's own final
`up --remove-orphans` (see above) would also remove them on the next deploy of
that environment, so do the inventory and data review before that deploy.
`scripts/production/inventory.py` keeps flagging them as legacy until they are
stopped; drop that entry afterwards.

Retained recovery images:

- Hurricane: `ghcr.io/marcus100/grenmet-web-hurricaneplan@sha256:eba1e7732f398df4ba99168f288302863f1552cd16cb2b5620391169d1e2fada`
- Spice: `ghcr.io/marcus100/grenmet-web-spicewx@sha256:30b7e4c7ab7d36482cb6c673558963e5798fc94ee897816152ffb3f7a0d94a66`
