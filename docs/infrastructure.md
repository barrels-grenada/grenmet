# Infrastructure Guide

**Status:** Active reference  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-11

This guide documents the operational infrastructure implemented in this repo today. For first-time server setup see [deployment.md](deployment.md). For local development failures see [troubleshooting.md](troubleshooting.md).

## Runtime Topology

Staging and production run as Docker Compose stacks on dedicated DigitalOcean droplets:

| Environment | Compose project | Compose file | Domains |
| --- | --- | --- | --- |
| Staging | `grenmet-staging` | `infra/docker/docker-compose.deploy.yml` + `staging.env` | `*.staging.barrels.gd` |
| Production | `grenmet` | `infra/docker/docker-compose.deploy.yml` + `production.env` | `*.barrels.gd` |

Both core droplets are DigitalOcean `s-2vcpu-4gb` (4 GB, 2 vCPU, region `nyc1`)
since 2026-11-12, each running Ubuntu 24.04 and Docker Engine 29.

Live state (the release each environment runs, pending reboots, the database
version on production) is not recorded here: check `gh release list --repo
barrels-grenada/grenmet`, the readiness probes below, and the
[host hardening runbook](operations/host-hardening.md) for SSH and sudo.

Each stack includes:

- `db`: PostgreSQL, image from `CORE_POSTGRES_IMAGE` (18 on staging since 2026-11-14; production moves to 18 with [the PostgreSQL 18 upgrade plan](operations/postgres-18-upgrade.md), where the image, data mount and volume move together). The same server hosts separate databases for FastAPI (which also holds the `events` schema, ADR-0003), `wxwatch`, `wxproducts`, `janitorial`, `transport`, `eregister` and the CMS (`gms_cms`).
- `api`: FastAPI backend on internal port `8000`.
- `prestart`: one-shot FastAPI migration/bootstrap container, including all domain Alembic histories and create-once catalogue seeds.
- `redis` + `worker`: Redis and the arq background worker (CAP publish jobs, notification and email outboxes, retention purge; see `src/worker/AGENTS.md`). `nhc-worker` is the separate NHC collection worker (`src/nhc/AGENTS.md`).
- `web-cms`, `web-auth`, `web-admin` (Barrels staff console), `web-gmsadmin` (GMS/GAA portal), `web-docs`, `web-gms`, `web-signal`, `web-mbia`, `web-events`, `web-cap`, `web-gmsdash`, `web-bookings` and `web-account`: thirteen configured web services (recounted from `docker-compose.deploy.yml`). The former `wxwatch`/`wxproducts`/`hr`/`salesbus` apps remain path-prefixed routes inside `web-gmsadmin`.
- `proxy`: Traefik v3, terminating HTTPS and routing by host, reading Docker through the read-only `traefik-socket-proxy`.
- `adminer`: present in staging only in the current compose files.

### Memory baseline and limits

Every deploy service has a `mem_limit` (issue #2657, ADR-0073 phase 0); the reasoning is in the comment block at the top of `infra/docker/docker-compose.deploy.yml`, and `scripts/guardrails/compose-memory-limits.test.mjs` keeps it. Each host has 3.8 GB RAM and 2 GB swap. `docker stats` baseline, 4 Dec 2026, in MiB:

| Service | Production | Staging | Limit |
| --- | --- | --- | --- |
| api | 327 | 359 | 1g |
| worker | 233 | 226 | 768m |
| nhc-worker | 213 | 96 | 640m |
| db | 106 | 105 | 768m |
| proxy | 52 | 57 | 256m |
| redis | 26 | 26 | 128m |
| traefik-socket-proxy | 3 | 3 | 64m |
| web apps (13) | about 1,200 together | about 1,300 together | 128m to 384m each |

## Deployments

Images are built once on `dev` (`dev-images.yml`, tagged `tree-<git tree>`). A push
to `staging` runs `pipeline-staging.yml`, which retags those digests as
`staging-sha-<commit>` and deploys them. Publishing a release runs `pipeline-prod.yml`,
which promotes the digests staging deployed and verified for the same git tree; nothing
is rebuilt. Merging to `main` does not build deployment images or deploy. The full
sequence is in [deployment.md](deployment.md#pipeline-overview) and the
[release runbook](operations/release-runbook.md).

The shared `deploy.yml` runs `scripts/production/core.sh`, which layers the committed
environment file with a temporary `runtime/.env.local` rendered from the GitHub
environment secrets, validates Compose, starts Postgres, ensures databases exist, and
starts the stack with migrations and health checks. It removes that file in cleanup.
Runtime containers still hold their configured environment values.

The **Deploy**, **Deploy to Production**, and **Deploy to Staging** manual entry
points redeploy existing images. Supply an explicit tag and use the matching
release workflow ref for rollback. See the [release runbook](operations/release-runbook.md).
For a fallback without CI, use the [manual procedure](deployment.md#manual-deploy-fallback--no-ci).

This inventory describes the configured target layout. Confirm the relevant
pipeline succeeded before treating a new service or domain as live.

## Health Checks

FastAPI exposes two implemented probes:

| Probe | URL | Expected response | Meaning |
| --- | --- | --- | --- |
| Liveness | `/api/v1/utils/health-check/` | JSON `true` | Process is running |
| Readiness | `/api/v1/utils/ready/` | `{"status":"ready"}` | App can reach Postgres and the bot check is configured (required in production, #2665). `"bot_check":"emergency_off"` in the answer means production runs with that requirement switched off |

Environment URLs:

| Environment | Liveness | Readiness |
| --- | --- | --- |
| Local | `http://localhost:8000/api/v1/utils/health-check/` | `http://localhost:8000/api/v1/utils/ready/` |
| Staging | `https://api.staging.barrels.gd/api/v1/utils/health-check/` | `https://api.staging.barrels.gd/api/v1/utils/ready/` |
| Production | `https://api.barrels.gd/api/v1/utils/health-check/` | `https://api.barrels.gd/api/v1/utils/ready/` |

Deployment requires FastAPI liveness and the health checks for every routed web container (`/api/health`). External web-root checks are logged but non-fatal. FastAPI readiness (`/utils/ready/`) gates traffic: the API container's Compose healthcheck and Traefik's load-balancer check both use it, so a container that is not ready leaves rotation. It answers 503 when the database is unreachable or its schema is behind the release, and 200 when the schema is current or ahead (an older image during a deploy or a rollback, which additive migrations keep working).

### Workers web apps without a Docker service (hr, ops)

HR and Ops are Cloudflare Workers only (ADR-0073); `deploy-hr-workers.yml` and `deploy-ops-workers.yml` deploy them, and nothing in the Compose deploy health-checks them. Check them from outside once the owner attaches the Worker domains (staging sits behind Cloudflare Access, so send the Access service-token headers):

| Service | Staging check | Production check | Expected |
| --- | --- | --- | --- |
| HR | `https://hr.staging.barrels.gd/api/health` | `https://hr.barrels.gd/api/health` | `{"service":"web-hr","status":"ok"}`; `/` answers 307 to `/signin` |
| Ops | `https://ops.staging.barrels.gd/api/health` | `https://ops.barrels.gd/api/health` | `{"service":"web-ops","status":"ok"}`; `/` answers 307 to `/signin` |

Rollback is `wrangler rollback` per Worker (runbooks: [HR](operations/hr-on-workers.md), [Ops](operations/ops-on-workers.md)).

### Database PITR (once enabled)

| Check | Command | Expected |
| --- | --- | --- |
| WAL archiving and base backup age | `docker exec -u postgres grenmet-db-1 sh /opt/grenmet/pitr/pitr-health.sh` | `PITR healthy: ...`, exit 0 ([runbook](operations/pitr.md)) |

### Weather stack on marcus100

SURFACE and a local wis2box run on the home server behind a Cloudflare Tunnel (owner decision 15 Dec 2026, #4083). Both are running on staging (`surface.staging.barrels.gd`, `wis2box.staging.barrels.gd`), served from the marcus100 home server through the tunnel; the production names below are not live yet. Both bind loopback only and the tunnel connects locally. Run the local checks first, then the public ones; steps in [weather-marcus100](operations/weather-marcus100.md).

| Service | Local check | Public check | Expected |
| --- | --- | --- | --- |
| SURFACE | `http://127.0.0.1:8081/health/ready/` (Host `surface.barrels.gd`) | `https://surface.barrels.gd/health/ready/` | `{"status":"ready"}`; sign-in required for data |
| wis2box | `http://127.0.0.1:8082/oapi/collections` | `https://wis2box.barrels.gd/oapi/collections` | JSON collections list |
| wis2box Elasticsearch | `docker inspect -f '{{.State.Health.Status}}' elasticsearch` | none | `healthy` |
| Memory | `docker stats --no-stream` | none | every service under its cap (about 3.1 GiB in total) |

Staging names `surface.staging.barrels.gd` and `wis2box.staging.barrels.gd` are the running staging copies.

A timer on marcus100 runs the local checks (and, with a service token, the staging names) every five minutes and alerts on the `factory-landed` issue after two failures in a row, and on recovery: `scripts/monitoring/weather_health.py`, install steps in [weather-marcus100](operations/weather-marcus100.md#scheduled-health-check-4083). Not installed until the owner runs them.

### Staging access and noindex on the Pages hosts

`janitor`, `salesbus`, `shopkeeper` and `scan` (`.staging.barrels.gd`) are Cloudflare Pages, not Traefik. Access is the one Cloudflare Access gate over `*.staging.barrels.gd`; their staging builds only add `X-Robots-Tag: noindex, nofollow` to `out/_headers` and ship no `_worker.js`. Production builds have neither. Details: `docs/deployment.md`, "Shop Keeper and Salesbus (Cloudflare Pages)".

## Incident Triage

Start with the smallest failing boundary:

1. DNS and TLS: verify the host resolves to the expected droplet and Traefik can issue certificates.
2. Stack status: inspect the target project with `docker ps` and the configured container health states.
3. API liveness and readiness: check both probes above.
4. Logs: inspect `prestart`, `api`, `proxy`, `db`, then the specific web service.
5. Database: verify `db` is healthy and the target database exists.
6. Recent deploy: compare the failing service image tag with the last successful workflow run.

Emergency, bot check: a production deploy is refused unless the bot check is fully configured (#2665). The same requirement applies to a rollback deploy and to the database upgrade workflow, because each renders the production environment again. `TURNSTILE_EMERGENCY_OFF=true` (GitHub production variable) is the way past it; it does not switch any form's check off, and it must be removed afterwards (`docs/env.md`).

Useful commands on a server (confirm names with `docker ps -a`):

```bash
docker ps -a --filter label=com.docker.compose.project=grenmet
docker compose -p grenmet logs api --tail 100
docker logs grenmet-prestart-1 --tail 100
docker logs grenmet-proxy-1 --tail 100
docker logs grenmet-db-1 --tail 100
```

For staging, use project/prefix `grenmet-staging`. Compose operations require the
explicit Compose file, committed environment file, temporary secrets, and project
arguments shown in the [manual procedure](deployment.md#manual-deploy-fallback--no-ci).

## Backups and Restore

`.github/workflows/backup-database.yml` runs daily at 02:00 UTC on the self-hosted production runner and can also be dispatched manually. Its credentials come from the `production-backup` GitHub environment. The existing Spaces bucket and `production/YYYY/MM/DD/` layout are retained. Set environment variable `CMS_BACKUP_ENABLED=true` there when production CMS is provisioned to include `gms_cms`; until then the six other databases are required (Events lives in the main database). The staging monitoring pilot adds opt-in daily backups and weekly restore drills; see [activation gates](operations/analytics-monitoring.md#cicd-ownership-and-activation).

Implemented backup behavior:

- Dumps `app_prod`, `wxwatch`, `wxproducts`, `janitorial`, `transport` and `eregister`, plus `gms_cms` when `CMS_BACKUP_ENABLED=true`, with `pg_dump --format=custom --compress=9`.
- Encrypts every dump with [age](https://age-encryption.org) before it leaves the host (#2356). The public recipient is committed in `infra/backups/age-recipients.txt`; the private key is held offline by the owner and is in no repository, runner or GitHub setting, so no job can decrypt. Only `<database>_<timestamp>.dump.age` objects are uploaded (daily layout), `<database>.dump.age` in the `backup-core.py` batches and `surface.dump.age` in the weather backup. The plaintext dump is deleted right after upload and by an always-run cleanup step.
- Needs `age` on the production runner. The job stops at its first step with a clear error when it is missing and never falls back to a plaintext upload. One-time owner step on the runner host: `sudo apt-get install -y age` (Ubuntu package, no unpinned download).
- Restores each dump into a temporary database to verify integrity (before encryption).
- Uploads each encrypted dump to DigitalOcean Spaces under `production/YYYY/MM/DD/`.
- Keeps the local `.dump.age` files for `BACKUP_RETENTION_DAYS=30`.
- Restore: download the `.age` object, decrypt it with the owner-held key (`age -d -i <key file> -o <name>.dump <name>.dump.age`) and restore as described in [the restore runbook](operations/restore-drill.md#encrypted-backups). Objects written before 2026-12-10 are plain `.dump` files until the 30-day lifecycle rule expires them.

### Hosts that need `age` (#2356)

Every host that runs a backup needs the `age` binary, because each backup stops before any dump when it is missing and never uploads plaintext:

| Host | Backup that runs there |
| --- | --- |
| Production core runner (`self-hosted, production`) | `backup-database.yml` (daily), pre-deploy `backup-core.py` |
| Staging core runner | `backup-core.py` before a staging deploy and the staging monitoring backups |
| Both weather droplets (staging and production) | `weather-backup.py`, run by `scripts/production/weather.py` before every weather deploy |
| Hosts that run object backups (`core.sh backup`, or the `grenmet-files-backup@objects` timer) | `backup-files.py` (objects) |
| The app droplet of each environment (`grenmet-files-backup@cms-media` timer, config `/etc/grenmet/cms-media.json`) | `backup-files.py` (kind `cms-media`: the `cms-media` Docker volume, i.e. Payload CMS uploads; needs Docker and `age`). Before the CMS media backup change this volume had no backup at all |
| The Sutron edge host | `backup-files.py` (Sutron SQLite and handoff files, `grenmet-files-backup@sutron` timer): needs `age` too, or its backup stops |

On each host, once, as a sudo user (Ubuntu package, no unpinned download), then check it:

```bash
sudo apt-get install -y age
command -v age && age --version   # must print a path and a version
python3 scripts/production/age_backup.py check && echo "age and recipient OK"
```

Run the last line from a checkout of the repository on that host. A weather deploy on a droplet without `age` fails at the backup step, before any service is stopped.

The weekly isolated restore in `monitoring-maintenance.yml` has no private key: for `.age` objects it checks the age header only and starts no restore container. The report status is then `encrypted-not-restored` (or `partially-restored` with older plain objects), with restored and header-checked counts apart, and the run raises a warning annotation instead of a pass (`.dump` objects from before encryption are still restored until they expire).

### Retention table

Idea taken from wmo-raf/climweb-backup-sync (archived; its README gives daily database copies for 10 days and weekly media archives). Nothing here copies code.

Checked against the code on 2026-11-29 (`backup-database.yml`, `backup-core.py`, `backup-files.py`, `weather-backup.py`, `monitoring-maintenance.yml`, `restore-drill.yml`). Production and staging differ, so each has its own column.

| Copy | Production (as implemented) | Staging (as implemented) | Proposed with WAL-G |
| --- | --- | --- | --- |
| Daily database dump on Spaces (`backup-database.yml`) | One a day at 02:00 UTC under `production/YYYY/MM/DD/`. The workflow never deletes old dumps; the bucket's lifecycle rule decides. Since 9 Dec 2026 `grenmet-backups` has one rule, `production-30-days` (prefix `production/`, expiration 30 days, enabled, set by the owner), which covers this prefix. Nothing in CI checks that a rule covers it | None: this workflow is production only | Keep 10 days (owner approval; the bucket rule keeps 30 days) |
| Daily dump files on the runner | 30 days (`BACKUP_RETENTION_DAYS`) in `/var/backups/grenmet` | None | Same |
| Core backup sets (`backup-core.py`) | `production/core/<batch>/` with a `success.json` per set. The script refuses to run unless an enabled 30-day expiration rule covers the prefix, so 30 days. Runs only when started by hand (`core.sh backup`, or a manual monitoring-maintenance dispatch) | `staging/core/<batch>/`, 30 days, enforced the same way. Daily at 02:17 UTC by monitoring-maintenance, only once `MONITORING_MAINTENANCE_ENABLED=true` in `staging-backup` | Replaced by base backups |
| Core set files on the host | 30 days under `/var/backups/grenmet/production/` | 30 days under `/var/backups/grenmet/staging/` | Same |
| Object, Sutron, CMS media and weather snapshots (`backup-files.py`, `weather-backup.py`) | `production/objects/`, `production/sutron/`, `production/cms-media/` and `production/weather/`; CMS media with its `grenmet-files-backup@cms-media` timer (daily 02:30 UTC); each script refuses to run without a 30-day expiration rule, so 30 days. Objects with `core.sh backup` (by hand); Sutron with its `grenmet-files-backup@sutron` timer; weather before each weather deploy. Archives are age-encrypted before upload (#3486), see [restore drill](operations/restore-drill.md#file-sutron-and-weather-archives-3486). The weather Elasticsearch snapshot and MinIO copies are archived and encrypted too (#3678). Old plaintext archives from before 2026-12-11 stay in the bucket until the 30-day rule expires them | Same prefixes under `staging/`, 30 days | Weekly, keep 5 weeks (media tier) |
| Weekly full base backup (WAL-G) | Sunday 03:00 UTC to R2, on a server where `PITR_ENABLED` is `true` and the owner has installed the timer ([PITR runbook](operations/pitr.md#weekly-base-backup)) | Same | At least 35 days back, by age |
| Continuous write-ahead logs | To R2, where `PITR_ENABLED` is `true` ([PITR runbook](operations/pitr.md#the-switch)) | Same | Keep from the oldest kept base backup to now |
| Restore drill, newest copy | 1st of the month (`restore-drill.yml`, [restore drill](operations/restore-drill.md)) | Weekly on Sunday at 04:17 UTC by monitoring-maintenance, once enabled; or dispatch `restore-drill.yml` with `environment: staging` | Same |
| Restore drill, oldest kept copy | 15th of the month (`restore-drill.yml`, `pick: oldest`) | Dispatch `restore-drill.yml` with `environment: staging` and `pick: oldest` | Restore the oldest base backup plus its logs |

The WAL-G rows depend on `PITR_ENABLED`, a variable of each GitHub environment; unset counts as off. The [PITR runbook](operations/pitr.md#preconditions-for-enabling-production) lists what must be true before the owner sets it to `true` for production.
Retention values are a policy choice and stay proposals until the owner confirms them. The 30-day rules are checked by the scripts each time they run; the daily dump prefix has no such check. Its coverage rests on the single bucket rule `production-30-days` (prefix `production/`, 30 days, set 9 Dec 2026), which also covers the core, objects, sutron and weather prefixes; if the rule is ever changed, re-read it in the Spaces console.

Until a shorter schedule is implemented, the practical RPO is at most 24 hours for data covered by this workflow. RTO must be proven by restore drills; the internal programme target is under 2 hours, but that should not be treated as verified until a timed restore has passed.

Restore drill outline:

```bash
# On a controlled server, never directly on production first.
docker exec -i grenmet-db-1 createdb -U "$POSTGRES_USER" restore_test
docker cp /path/to/app_prod_YYYYMMDD_HHMMSS.dump grenmet-db-1:/tmp/restore.dump
docker exec -i grenmet-db-1 pg_restore -U "$POSTGRES_USER" -d restore_test /tmp/restore.dump
docker exec -i grenmet-db-1 psql -U "$POSTGRES_USER" -d restore_test -c "\dt"
docker exec -i grenmet-db-1 dropdb -U "$POSTGRES_USER" restore_test
```

### Restore a live database

This order holds for each of the six databases of the API (main, weather products, wxwatch, eRegister, janitorial and transport) and for the CMS database.

1. **Stop the apps.** Stop the containers that use the database (API, workers and web apps). Leave the database container running.
2. **Restore** to the exact target database. The main database holds the record of how far the other five are (`public.schema_history_release`), so when you restore more than one, take them from the same backup set.
3. **Delete the record of finished migrations** on the server, as in [make the next deploy run the migrations](operations/release-runbook.md#make-the-next-deploy-run-the-migrations). Without this step a deploy of the same release can skip the migrations.
4. **Deploy** with the Deploy workflow. The log must not say `Unchanged prestart` or `Unchanged cms-migrate`.
5. **Check** readiness (`/api/v1/utils/ready/`) and run the application smoke tests before you reopen the service.

## Access Review

Review these access points at least quarterly and after staff changes:

- GitHub repository collaborators and branch protection.
- GitHub environment secrets and required reviewers.
- Self-hosted runner access on each droplet.
- SSH users on droplets.
- Traefik and Adminer basic-auth credentials.
- FastAPI superusers, roles, permissions, and role assignments.
- Resend, Sentry, PostHog, GHCR, and DigitalOcean access.

Owner hardening runbooks (step-by-step, with verify and undo for each step):

- [Host hardening](operations/host-hardening.md): updates, SSH, fail2ban, DigitalOcean Cloud Firewall, runner least privilege.
- [Cloudflare proxy](operations/cloudflare-proxy.md): orange cloud, Traefik trusted ranges, visitor hops, origin firewall and cache rules, switched by `CLOUDFLARE_PROXY_ENABLED`.
- [Domain security](operations/domain-security.md): registrar lock, DNSSEC, wildcards, CAA, Microsoft 365 mail, DMARC.
- [Account 2FA checklist](operations/account-2fa-checklist.md): provider 2FA and read-only audit tokens.
- [Sentry hardening](operations/sentry-hardening.md): organization privacy and scrubbing settings.

## Current Operational Gaps

These are not implemented as repo-level controls yet:

- Centralized log storage and retention. API and worker warnings and errors go to Sentry Logs, scrubbed (`apps/api/fastapi/AGENTS.md`, Sentry Logs); the full container output (including Traefik access logs) still stays on each host for its Docker log rotation (3 × 10 MB per container) and is lost when a container is replaced.
- On-call paging. External uptime monitoring is in place with Better Stack (ADR-0037): monitors and heartbeats are defined in `scripts/monitoring/betterstack.json`, alerts go by email and the Better Stack phone app (`docs/operations/analytics-monitoring.md`); which monitors are switched on is a dashboard fact.
- OpenTelemetry for the FastAPI app. It uses Sentry plus request logs.
- Verified Redis-backed rate limiting in each environment. `src/rate_limit.py` uses `REDIS_URL` (set in `docker-compose.deploy.yml`); only a deployed check is missing.
- Timed, end-to-end recovery drills proving application recovery and RTO. The backup workflow already restores each database dump into a temporary database and checks for tables. The [restore drill](operations/restore-drill.md) (ADR-0021) now restores every database into a throwaway container and checks migrations and row floors; it passed against the production backup on 2026-11-04 and end to end on 2026-11-09 ([#926](https://github.com/barrels-grenada/grenmet/issues/926)). It now runs twice a month (the 1st and the 15th, 05:30 UTC; the scheduled runs of 1 and 15 December 2026 succeeded) and a failed run opens an issue. Still open: the opt-in `api_check` that starts the application, which is built but unrun.
