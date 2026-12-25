# Launch monitoring inputs (operator checklist)

**Status:** Active checklist, partly done (names re-read on 11 Dec 2026). Steps 1, 4 and 8 are done and step 5 is mostly done (`MONITORING_SECRET_EXPIRY_DATES` is not set, and `MONITORING_BACKUP_KINDS` in production must change from `core` to `dumps`, see [below](#change-production-from-core-to-dumps-3403)). The runner opens and closes the five issues itself, so read their state on GitHub rather than here  
**Owner:** Barrels Grenada engineering (operator: repository owner)  
**Last updated:** 2026-12-21

The five daily monitoring issues
([#644](https://github.com/barrels-grenada/grenmet/issues/644) sentry,
[#645](https://github.com/barrels-grenada/grenmet/issues/645) eregister-sends,
[#646](https://github.com/barrels-grenada/grenmet/issues/646) worker-jobs,
[#647](https://github.com/barrels-grenada/grenmet/issues/647) secrets,
[#648](https://github.com/barrels-grenada/grenmet/issues/648) backups) all say the same
thing: no fresh, complete aggregate observation exists, so configure a read-only
collector. This page lists exactly what only the owner can supply.

This page holds names and procedures only. Never put a value, token, URL with a
key, database address, email address or screenshot of a secret in this
repository, an issue or a pull request.

> Statuses of GitHub secrets and variables in this page go stale quickly. The "Provider settings" table and the #648 rows were re-read on 11 Dec 2026 with `gh secret list --env <name>` and `gh variable list --env <name>` (names only). Re-check them with the same commands before acting.

## How these issues are produced (read this first)

**Primary path (chosen by the owner on 2026-10-31): the droplet runners.**
[`monitoring-daily.yml`](../../.github/workflows/monitoring-daily.yml) runs every
day at 04:50 UTC, from `main` only:

1. A `collect` job runs on each environment's own self-hosted runner
   (`[self-hosted, <environment>, core]`, the same runners as deploys and
   `monitoring-maintenance.yml`). `scripts/monitoring/daily_receipts.py` reads the
   private database and Redis containers directly, plus Spaces and Sentry, and
   writes one aggregate-only receipt for that environment. The job summary shows
   each source as complete or not, with its count and a fixed reason.
2. A `publish` job on a GitHub-hosted runner merges the staging and production
   receipts and runs `scripts/agents/audit-runner-publish.mjs` with an
   `issues: write` token. It uses the same code as the WSL auditor, so the same
   five issues open, update and close. Any new per-environment failure (for
   example "production backups needs attention") becomes its own issue.

Both environments are needed for a source to pass: a missing, stale or
incomplete half keeps the issue open as "needs configuration". An unknown result
never closes an issue.

One exception (owner decision, 5 December 2026): **backups are not checked on
staging.** Staging is throwaway and has no backup bucket. While staging has no
`MONITORING_BACKUP_KINDS`, its receipt reports backups as "not applicable"
(shown that way in the job summary, and different from "incomplete"), and #648
passes or fails on production's result alone. The staging collector must still
run and report: a missing or stale staging receipt is still a gap. This applies
to backups on staging only. Production can never be skipped: with no backup
kinds in production the source stays "needs configuration", so removing the
variable everywhere cannot make the check pass. Residual risk: if
`MONITORING_BACKUP_KINDS` is unset on staging by mistake, staging's backups are
skipped without an issue, and the only sign is "not applicable" in the staging
job summary.

Which backup kind to list in production (#3403): `core` reads
`production/core/latest-success.json`, which only `backup-core.py` writes. In
production that runs only by hand (`core.sh backup`, or a hand-dispatched
Monitoring maintenance backup), because scheduled production maintenance is not
enabled. The marker therefore goes stale after 24 hours and the check fails while the nightly
backups are healthy. `dumps` checks what actually runs on a schedule: every
database the Database Backup workflow dumps (`app_prod`, `wxwatch`,
`wxproducts`, `janitorial`, `transport`, `eregister`, `gms_cms`) must have a
dump under `production/YYYY/MM/DD/` no older than 24 hours and of at least 10 KB (the
smallest real one was 40 KB on 21 December 2026). An unencrypted file in those folders, or
a dump dated more than 5 minutes ahead by its name or its folder, fails the check too. So
does a dump that the storage received more than 5 minutes before the time in its name, or
more than an hour after it: the backup job uploads within 30 minutes. Use `dumps` until
production maintenance writes the `core` marker on a schedule. The steps are
[below](#change-production-from-core-to-dumps-3403).

Nothing is collected or published until
`MONITORING_DAILY_ENABLED=true` is set (step 8). Because the jobs run on the
droplets, they work while the owner's PC is off.

The run fails (a red workflow, which GitHub emails about) when monitoring cannot
report:

- **A collector failed:** its half is published as a coverage gap, and then the job fails.
- **No collector reported at all** (runner offline, or the job never started): the job fails without touching the issues.

A run where every environment is disabled passes and changes nothing.

**Optional advisory path: the WSL auditor.** The daily systemd service on the
owner's WSL host (`scripts/agents/systemd/grenmet-audit-daily.service`, see
[advisory audit](../agents/advisory-audit.md)) can still collect the same
sources from private files in `~/.config/grenmet-factory`. Once the runner path is
on, switch the WSL auditor to runner mode (step 7), or the two paths overwrite
each other's results every morning.

### Change production from `core` to `dumps` (#3403)

Checked 21 Dec 2026: `production-monitoring` still has `MONITORING_BACKUP_KINDS=core`.
The last production run that wrote that marker was 13 Dec 2026, so "production backups
needs attention" stays open while the nightly dumps are healthy. The order matters,
because the daily run uses the collector on `main`:

1. **Release first.** `dumps` is on `dev` and `staging` but not in v1.28.0. A
   collector without it rejects the value, reports "backup coverage config
   unavailable" and reopens #648. This prints a number above 0 once `main` has it:

   ```bash
   gh api 'repos/barrels-grenada/grenmet/contents/scripts/monitoring/daily_receipts.py?ref=main' -H 'Accept: application/vnd.github.raw' | grep -c dumps
   ```

2. **Then set the variable** on the `production-monitoring` environment. The
   `production` environment is the wrong place: this workflow never reads it. Use
   [Settings, Environments](https://github.com/barrels-grenada/grenmet/settings/environments),
   `production-monitoring`, Environment variables, or:

   ```bash
   gh variable set MONITORING_BACKUP_KINDS --repo barrels-grenada/grenmet --env production-monitoring --body dumps
   ```

3. **Confirm with a dry run.** It changes no issues:

   ```bash
   gh workflow run monitoring-daily.yml --repo barrels-grenada/grenmet --ref main -f environment=production -f mode=dry-run
   ```

   Open the new run under [Monitoring daily receipts](https://github.com/barrels-grenada/grenmet/actions/workflows/monitoring-daily.yml)
   and look only at the `backups` row of the table "Daily monitoring receipt: production".
   Ignore the publish table: it reports a backups gap because staging was not collected.

   | `backups` row | Meaning |
   | --- | --- |
   | Complete, 0 failures | The alert is fixed. The next scheduled run closes the issue by itself |
   | Complete, 1 failure | A database has no dump from the last 24 hours, its newest one is under 10 KB, a file is not encrypted, a dump is dated ahead, or one was uploaded at another time than its name says (replaced or put back by hand; it counts until its day folder is 3 days old): open the latest [Database Backup run](https://github.com/barrels-grenada/grenmet/actions/workflows/backup-database.yml) |
   | `backup marker unavailable` | The bucket listing failed. The likely reason is that the read-only Spaces key cannot list: `core` only fetched one object, `dumps` lists four day folders. Replace it with a Limited Access key, Read, for the backup bucket only (the owner checklist's "Step 3: create a read-only Spaces key"); never use the backup job's own key |
   | Any other reason | Fix that input before the next daily run, which otherwise reopens #648 |

   `dumps` reads file names, sizes and upload times only. It proves that all seven databases have a
   recent dump, not that a dump is good. The Database Backup run test-restores each dump before it
   encrypts and uploads it. The scheduled [restore drill](restore-drill.md) cannot decrypt
   the uploaded copies: only the full drill, run by the owner with the offline key, proves
   that one restores.

## How an alert reaches the owner

Two separate paths, and they are not the same thing:

1. **Audit issues (this page's subject).** A failing or unconfigured source opens
   or updates a GitHub issue in this repository, labelled `codex-audit`.
   Reach the owner through normal GitHub issue notification. This path runs daily
   on the droplets. It is advisory and is **not** a paging system.
2. **Live alerts.** Better Stack monitors and heartbeats, Sentry alert rules and
   DigitalOcean droplet alerts email the owner-authorised address (see
   [analytics and monitoring](analytics-monitoring.md)). These detect an outage
   in minutes; the audit issues only report that a daily receipt is missing or
   bad.

Neither path pages anyone out of hours. Decide before launch whether email is
enough, and who watches the inbox; see
[incident runbook](incident-runbook.md#who-to-contact).

## Owner checklist (runner path)

Do the steps in order. Each environment is independent; you can finish staging
first and test it with `environment=staging` (step 9), but the five issues only
close once production is complete too. Backups are the exception: staging needs
no backup inputs at all (see "How these issues are produced").

### Step 1: create two monitoring environments (done: `staging-monitoring` and `production-monitoring` exist)

The existing `production` environment requires a reviewer, so a daily job there
would wait for approval every day. The monitoring jobs use their own
environments instead, holding only the read-only inputs below, so they get no
deploy secrets from GitHub's secret store. That is the only separation: the
self-hosted runner hosts themselves hold the deploy files (`runtime/.env.local`
and Docker access), so any job that reaches a droplet runner can read them. The
real boundary is the `main`-only branch policy below plus who has write access
to the repository.

GitHub creates an environment automatically, **with no branch policy**, the
first time a job references it. So create both environments and their
`main`-only policy **before** adding any secret to them, and before this
workflow first runs.

- [ ] Create `staging-monitoring` and `production-monitoring` (Settings,
      Environments, New environment). No required reviewers. Under Deployment
      branches and tags choose **Selected branches and tags** and add `main` only.

The same from a terminal (repeat with `production-monitoring`):

```bash
gh api -X PUT repos/barrels-grenada/grenmet/environments/staging-monitoring \
  -F 'deployment_branch_policy[protected_branches]=false' \
  -F 'deployment_branch_policy[custom_branch_policies]=true'
gh api -X POST repos/barrels-grenada/grenmet/environments/staging-monitoring/deployment-branch-policies \
  -f name=main
```

- [ ] Verify each environment allows `main` and nothing else:

```bash
gh api repos/barrels-grenada/grenmet/environments/staging-monitoring/deployment-branch-policies --jq '[.branch_policies[].name]'     # ["main"]
gh api repos/barrels-grenada/grenmet/environments/production-monitoring/deployment-branch-policies --jq '[.branch_policies[].name]'  # ["main"]
```

- [ ] Confirm workflows from fork pull requests need approval before they run
      (Settings, Actions, General, "Approval for running fork pull request
      workflows from contributors"; choose at least "Require approval for
      first-time contributors", or stricter). This repository is public and its
      runners sit on the droplets.

### Step 2: create the read-only database role (once per droplet)

The eRegister and WIS2 send checks read five columns of one table,
`public.eregister_send`, through `docker exec` into the database container, as a
role that has no password. With no password it cannot sign in over the network;
it is reachable only from the droplet itself. The collector still wraps its
query in `BEGIN READ ONLY` with a 3 second timeout.

`eregister_send` is created by the main API migrations, so it lives in the
**app database**, not the separate eRegister database. The app database is
`app_staging` on staging and `app_prod` on production (`POSTGRES_DB` in
`infra/docker/<environment>.env`). The eRegister database needs no grant.

- [ ] On each droplet, open `psql` as the database superuser in the app
      database. If the role already exists from an earlier version of this step
      (roles are shared by the whole database server), skip `CREATE ROLE` and the
      two `ALTER ROLE` lines and run only the grants.

```bash
# staging droplet (production: project grenmet, database app_prod)
db=$(docker ps -q --filter label=com.docker.compose.project=grenmet-staging --filter label=com.docker.compose.service=db)
docker exec -it "$db" psql -U "<superuser name from runtime/.env.local>" -d app_staging
```

```sql
CREATE ROLE grenmet_monitor LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
  NOREPLICATION NOINHERIT CONNECTION LIMIT 2;
ALTER ROLE grenmet_monitor SET default_transaction_read_only = on;
ALTER ROLE grenmet_monitor SET statement_timeout = '5s';
-- Run in the app database (app_staging; production: app_prod).
GRANT USAGE ON SCHEMA public TO grenmet_monitor;
GRANT SELECT (status, target, next_retry_at, created_at, refused_by_policy)
  ON public.eregister_send TO grenmet_monitor;
```

Migration `eregsendpolicy20261208` also grants `refused_by_policy` to the role
when it exists. If that grant is missing, the daily receipt marks the source
incomplete. Only the optional advisory audit retries the query and counts
recent failures including policy refusals.

`CONNECT` on the app database comes from PostgreSQL's default grant to
`PUBLIC`, so there is no `GRANT CONNECT` line.

- [ ] Confirm it can count the sends:

```bash
docker exec -i "$db" psql -U grenmet_monitor -d app_staging -c "SELECT COUNT(*) FROM public.eregister_send"  # a number
```

- [ ] Confirm three negative checks. Another table in the app database is
      denied:

```bash
docker exec -i "$db" psql -U grenmet_monitor -d app_staging -c "SELECT COUNT(*) FROM public.alembic_version"  # permission denied
```

A column other than the five is denied:

```bash
docker exec -i "$db" psql -U grenmet_monitor -d app_staging -c "SELECT last_error FROM public.eregister_send LIMIT 1"  # permission denied
```

And a network (non-socket) login fails. This connects to the container's own
network address, not the local socket, without a password:

```bash
docker exec -i "$db" sh -c 'psql -w -h "$(hostname -i | cut -d" " -f1)" -U grenmet_monitor -d app_staging -c "SELECT 1"'
# fe_sendauth: no password supplied (or password authentication failed)
```

If any of these commands succeeds instead, stop and tell engineering before
going on.

To use a different role name, set `MONITORING_DB_ROLE` (step 5).

### Step 3: create a read-only Spaces key (per environment; done for production: the four `MONITORING_SPACES_*` secrets exist in `production-monitoring`)

Production only for now: staging has no backup bucket, so skip this step for
staging (its backups are "not applicable", see step 5).

- [ ] DigitalOcean control panel, Spaces Object Storage, Access Keys, Create
      Access Key. Choose **Limited Access**, select only the backup bucket, and give it
      **Read** permission. Name it `grenmet-monitoring-read-staging` (and
      `-production`). Copy the key ID and secret straight into the environment
      secrets in step 5. Never reuse the backup job's write key.

### Step 4: create a read-only Sentry token (done: `MONITORING_SENTRY_TOKEN` exists in both environments)

- [ ] Sentry, Settings, Developer Settings, Custom Integrations, Create New
      Integration, **Internal Integration**, named `grenmet-monitoring-read`.
      Permissions: Project **Read**, Issue & Event **Read**, Organization **Read**,
      everything else No Access. No webhooks, no alert rule actions. Save and copy
      its token into `MONITORING_SENTRY_TOKEN` (step 5).
- [ ] Do not reuse the deploy token `SENTRY_AUTH_TOKEN`; it can write releases.

The collector counts, per project, unresolved issues first seen in the last 24
hours plus unresolved regressed issues seen in the last 24 hours. It keeps only
the count; no titles, events or identities leave Sentry.

### Step 5: set the environment secrets and variables (mostly done; `MONITORING_SECRET_EXPIRY_DATES` is still missing)

Set each item in **both** `staging-monitoring` and `production-monitoring`
unless the table says otherwise. Use `gh variable set <name> --env <environment>
--body <value>` for variables, and `gh secret set <name> --env <environment>`
(it prompts for the value, so it stays out of shell history) for secrets.

| Name                             | Kind               | Value                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| -------------------------------- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MONITORING_SENTRY_ORG`          | variable           | Sentry organisation slug                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `MONITORING_SENTRY_PROJECT`      | variable           | `grenmet-staging` in staging, `grenmet-production` in production                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `MONITORING_SENTRY_TOKEN`        | secret             | Token from step 4                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `MONITORING_SENTRY_URL`          | variable, optional | Only if the organisation lives on a regional address such as `https://de.sentry.io`; default `https://sentry.io`                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `MONITORING_SPACES_BUCKET`       | secret             | Backup bucket name                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `MONITORING_SPACES_ENDPOINT`     | secret             | Spaces endpoint, for example `https://<region>.digitaloceanspaces.com` (no bucket, no path)                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `MONITORING_SPACES_KEY_ID`       | secret             | Key ID from step 3                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `MONITORING_SPACES_SECRET_KEY`   | secret             | Secret from step 3                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `MONITORING_SPACES_REGION`       | variable, optional | Spaces region; default `us-east-1`, which Spaces accepts                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `MONITORING_BACKUP_KINDS`        | variable           | **Production: required.** Comma-separated kinds that are genuinely backed up in that environment: any of `dumps`, `core`, `weather`, `objects`, `sutron`, `cms-media`. Use `dumps`, the nightly Database Backup, but only once `main` has it ([order](#change-production-from-core-to-dumps-3403)). Listing a kind that is not backed up fails the check. `pitr` is the [point-in-time recovery health check](pitr.md#verify-health-check): add it only where recovery is on and once `main` has it; it needs no Spaces secret, so staging can use it alone. **Staging: otherwise leave unset** (and skip the four `MONITORING_SPACES_*` secrets there): backups are then "not applicable" on staging and #648 follows production alone. If staging ever gets backups, set the kinds and the Spaces secrets there and it is checked like production. Unset or empty in production is never a skip: #648 stays open |
| `MONITORING_SECRET_EXPIRY_DATES` | variable           | Comma-separated expiry dates of every credential in that environment that expires, each an ISO timestamp with a timezone, for example `2027-01-31T00:00:00Z,2027-03-15T00:00:00Z`. Dates only, never names. Any date within 21 days counts as a failure                                                                                                                                                                                                                                                                                                                |
| `MONITORING_DB_ROLE`             | variable, optional | Role from step 2; default `grenmet_monitor`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `MONITORING_DAILY_ENABLED`       | variable           | `true`, set last (step 8)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

### Step 6: turn on worker telemetry (#646)

- [x] Set variable `TELEMETRY_ENABLED=true` in the existing **deploy**
      environments `staging` and `production` (read by `deploy.yml`), then deploy.
      `production` was already set; `staging` was set on 2026-11-28.
      Read the environment rather than trusting dates in this table, which were
      stale for two weeks and sent an agent down the wrong path. Ask for a full page
      or the count: the API returns only the first 10 variables by default, which
      cuts the list off before `SENTRY_*` and `TELEMETRY_*` and reads as absent.

  ```bash
  gh api 'repos/barrels-grenada/grenmet/environments/<env>/variables?per_page=100' \
    --jq '.total_count, [.variables[] | "\(.name)=\(.value)"]'
  ```
- [ ] Wait one full UTC day. The worker-jobs check reads the previous, fully
      elapsed UTC day of job counters, and needs every tracked job
      (`process_cap_jobs`, `ingest_cap_feeds`, `send_notification_emails` and
      `run_notification_sweeps`, which runs once a day at 10:00 UTC) to have run.
      The first complete receipt is the morning after the first full day.

### Step 7: switch the WSL auditor to runner mode

- [ ] If the WSL daily timer is enabled, add `"dailySources": "runner"` to
      `~/.config/grenmet-factory/audit.json` (mode 0600). The WSL daily run then
      keeps its health and certificate probes but leaves the seven sources to the
      runners. Without this it reopens the issues at 05:30 with "needs configuration".

### Step 8: enable (done: `MONITORING_DAILY_ENABLED` is set in both environments)

- [ ] The workflow only runs from `main`, so it starts once this change has been
      promoted to `main`.
- [ ] Set `MONITORING_DAILY_ENABLED=true` in `staging-monitoring`, and in
      `production-monitoring` when its inputs are ready.

### Step 9: run it once by hand and confirm the issues close

```bash
# 1. Dry run: collect and show what would change, without touching issues.
gh workflow run monitoring-daily.yml --ref main -f environment=both -f mode=dry-run
gh run watch "$(gh run list --workflow monitoring-daily.yml --limit 1 --json databaseId --jq '.[0].databaseId')"
```

- [ ] In the run's summary, each `collect` job lists all seven sources as
      complete `yes`. A `no` shows a fixed reason, for example `backup marker
  unavailable` or `Sentry read token unavailable`; fix that input and repeat. The
      `publish` summary lists every `coverage:daily:*` observation as `pass` and the
      issues it would close.

```bash
# 2. Publish.
gh workflow run monitoring-daily.yml --ref main -f environment=both -f mode=publish
# 3. Confirm: the five issues are CLOSED.
for n in 644 645 646 647 648; do gh issue view "$n" --json number,state --jq '"\(.number) \(.state)"'; done
```

- [ ] Any new `codex-audit` issue such as "production eregister-sends needs
      attention" is a real problem, not a configuration problem; follow its runbook
      below. From now on the 04:50 UTC schedule keeps the issues current.

## Per-monitor detail

### #644 sentry

| Field                         | Detail                                                                                                                                                                                                                                                                                         |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Inputs                        | `MONITORING_SENTRY_ORG`, `MONITORING_SENTRY_PROJECT`, `MONITORING_SENTRY_TOKEN` (steps 4 and 5).                                                                                                                                                                                               |
| What is counted               | Unresolved issues first seen in the last 24 hours plus unresolved regressed issues seen in the last 24 hours, per environment project. Count only.                                                                                                                                             |
| Also needed for the live path | Sentry projects `grenmet-staging` and `grenmet-production`; production secret `SENTRY_DSN_PRODUCTION`; the five alert rules in [analytics and monitoring](analytics-monitoring.md#sentry-releases-crons-and-alert-rules); organisation hardening from [Sentry hardening](sentry-hardening.md). |
| Alert to owner                | Sentry issue and metric alert rules by email; #644 and "\<environment\> sentry needs attention" as GitHub issues.                                                                                                                                                                              |

### #645 eregister-sends

The issue covers two sources, `eregister-sends` (email) and `wis2-sends`, both
read from the `eregister_send` table in the app database (`POSTGRES_DB`:
`app_staging` or `app_prod`), not the eRegister database.

| Field           | Detail                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Inputs          | The read-only role (step 2); optional `MONITORING_DB_ROLE`.                                                                                                                                                                                                                                                                                                                                                                                |
| What is counted | `failed` sends created in the last 7 days (refusals by design, `refused_by_policy`, are left out; a refusal for a missing configuration still counts, except on staging, where it is a refusal by design (#2788); the query reads only the five granted columns) plus `queued` sends over 15 minutes late, per target and environment. Non-zero is a real delivery problem: follow [WIS2 publishing runbook](wis2-publishing-runbook.md).  |
| Alert to owner  | #645 as a GitHub issue. There is no live email alert for a stuck send; eRegister staff see failed sends in the app.                                                                                                                                                                                                                                                                                                                        |

#### When a WIS2 or email delivery alert can be closed

The daily run closes the "needs attention" issue automatically when a fresh,
complete receipt shows zero for that target and environment. Both environments
must report. A missing or incomplete receipt cannot close the issue.

If the count stays above zero, check the target (`wis2` or `email`), status and
age. The count is the sum of these two groups.

- `failed` sends created in the last seven days count unless
  `refused_by_policy` is true. A failure drops out on its own once it is more
  than seven days old, even if its status never changes.
- `queued` sends count when they are more than 15 minutes overdue. Measure
  from `next_retry_at` if set, otherwise from `created_at`. There is no age
  limit for an overdue send.

Never inspect or share report contents, addresses or keys for this check.

### #646 worker-jobs

The issue covers `worker-jobs` and `notification-sweeps`.

| Field           | Detail                                                                                                                                                                                                                     |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Inputs          | `TELEMETRY_ENABLED=true` in the deploy environments (step 6). No Redis credential: the runner reads one key, `telemetry:v1:<environment>:jobs:<previous UTC day>`, from the Redis container with a single `HGETALL`.       |
| What is counted | Failed runs of every job the worker counts (`notification-sweeps`: of that one job) on the previous full UTC day. The report is complete only when the four tracked jobs recorded an outcome. Counters are best effort (a dropped increment is possible), so a count is a lower bound. |
| Alert to owner  | Better Stack worker heartbeat (1 minute period, 2 minute grace) by email; Sentry cron monitors if `SENTRY_CRONS_ENABLED=true` reaches the worker; #646 as a GitHub issue.                                                  |

### #647 secrets

| Field           | Detail                                                                                                                                                                                             |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Inputs          | `MONITORING_SECRET_EXPIRY_DATES` per environment (step 5).                                                                                                                                         |
| What is counted | How many listed dates fall within 21 days. Add a calendar reminder for rotation so the issue is never the first warning, and update the list after each rotation.                                  |
| Alert to owner  | #647 as a GitHub issue. Better Stack also alerts 14 days before TLS certificate expiry. Rotation procedure for the authenticator key: [privileged MFA](privileged-mfa.md#encryption-key-rotation). |

### #648 backups

| Field                             | Detail                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Inputs                            | `MONITORING_BACKUP_KINDS` and the four `MONITORING_SPACES_*` secrets in production (steps 3 and 5). Staging needs none of them: with no backup kinds there, staging is "not applicable" and the issue closes on production's result alone.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| What is counted                   | `dumps`: an encrypted dump under 24 hours old and of at least 10 KB, received by the storage when its name says, for every database the nightly workflow backs up. Other kinds: each kind's `latest-success.json` marker in Spaces, checked by the same rules as `scripts/production/check-backup-age.py` (under 24 hours old, full coverage). A readable but stale or incomplete marker is a failure; an unreadable marker leaves the issue open as "needs configuration".                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Production backup workflow inputs | Environment `production-backup` already holds `DO_SPACES_*` and `POSTGRES_USER`. Still unset on 11 Dec 2026: variable `BACKUP_MARKERS_ENABLED`, and variables `WEATHER_BACKUP_ENABLED` and `SUTRON_BACKUP_ENABLED` if those backups are wanted. Variable `CMS_BACKUP_ENABLED` exists.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Maintenance workflow inputs       | Production: the three variables and `MAINTENANCE_HEARTBEAT_URL` are set in `production-backup` (8 Dec 2026); production maintenance runs only when dispatched by hand (scheduled runs select staging). `staging-backup` holds nothing, so staging maintenance is off. In general `monitoring-maintenance.yml` (scheduled backup and weekly restore test) is off until variables `MONITORING_MAINTENANCE_ENABLED`, `MONITORING_REVISION` (a full approved commit SHA that matches the installed monitoring revision) and `MONITORING_STORAGE_VERIFIED=true` are set, and the heartbeat secret exists. Production maintenance runs in the `production-backup` environment (`production` accepts only release tags, and this workflow runs only from `main`, #1582): put the three variables there with secret `MAINTENANCE_HEARTBEAT_URL`, the "Production · maintenance" heartbeat. It is separate from the `BACKUP_HEARTBEAT_URL` that `backup-database.yml` pings from the same environment, and the workflow never falls back to it; the `DO_SPACES_*` secrets are already there. Staging maintenance runs in the `staging-backup` environment (no branch rule, because schedules run from `main`, which the `staging` environment refuses): put the variables and the backup-storage secrets (`DO_SPACES_BUCKET`, `DO_SPACES_ENDPOINT`, `DO_SPACES_ACCESS_KEY_ID`, `DO_SPACES_SECRET_ACCESS_KEY`, `DO_SPACES_REGION`, `BACKUP_HEARTBEAT_URL`) there. Staging maintenance is off by the owner's decision (#648). The restore check needs 1 GiB of available memory (the throwaway container is capped at 768 MiB with no swap, `--oom-score-adj 1000` so the kernel kills it before a live service, Postgres run with `shared_buffers=64MB` and `maintenance_work_mem=32MB`, plus a 256 MiB margin) and max(5 GiB, 10x the dump size) free disk; a memory refusal reports only `capacity: memory` and writes the needed and available MiB to the server log (#1582). The workflow runs the revision in `MONITORING_REVISION`, which must equal `/opt/grenmet/monitoring-revision`: after a change to `scripts/monitoring` merges, the next production deploy with `MONITORING_DEPLOY_ENABLED=true` installs it, then set `MONITORING_REVISION` in `production-backup` to the deployed full SHA (the file's content) and run the restore manually. |
| Alert to owner                    | Better Stack backup heartbeat (24 hour period, 2 hour grace) by email; #648 as a GitHub issue.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

## Optional: the WSL advisory path

The WSL auditor can still collect these sources itself if the runner path is off.
It reads three private, local-only files (mode 0600, outside any repository):

| Local input                                            | Purpose                                                                                                                                                                                              |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `~/.config/grenmet-factory/audit.json`                 | Main auditor config. Shape: `scripts/agents/audit-config.example.json`. Needs `operationsConfig` (path of the next file) and, for Sentry, `receipts.sentry`. Leave out `dailySources` for this path. |
| The operations config file named by `operationsConfig` | Per-environment (`staging`, `production`) read-only `databaseUrl`, `telemetryRedisUrl`, `backupKinds`, and `secrets` expiry dates.                                                                   |
| `~/.config/grenmet-factory/audit-operations.conf`      | systemd `EnvironmentFile` with the read-only Spaces credentials (`DO_SPACES_BUCKET`, `DO_SPACES_ENDPOINT`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_DEFAULT_REGION`).                      |

This path needs network access from the WSL host to both private databases and
Redis instances, and only runs while the host is awake; that is why the runner
path is primary. Shapes: [advisory audit](../agents/advisory-audit.md#operational-coverage-and-private-configuration).

## Provider settings that back the live alerts

These are not read by the five audit issues but they are what actually tells the
owner something is down. Status on 11 Dec 2026 is from `gh secret list` and
`gh variable list` names only (values never read).

| Environment       | Name                                                    | Kind                          | State                                                                                                                                                                                                                                                                                                      |
| ----------------- | ------------------------------------------------------- | ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| production        | `BETTERSTACK_API_TOKEN`                                 | secret                        | present (set 2026-11-09; was missing on 2026-10-30)                                                                                                                                                                                                                                                        |
| production        | `PROBE_HEARTBEAT_URL`                                   | secret                        | present (set 2026-11-14)                                                                                                                                                                                                                                                                                   |
| production-backup | `BACKUP_HEARTBEAT_URL`                                  | secret                        | present (set 2026-11-14; read by `backup-database.yml`)                                                                                                                                                                                                                                                    |
| production        | `WORKER_HEARTBEAT_URL`                                  | secret                        | present (set 2026-11-14)                                                                                                                                                                                                                                                                                   |
| production        | `TELEMETRY_ENABLED`                                     | variable                      | **present, `true`** on `production` and, since 2026-11-28, on `staging` too                                                                                                                                                                                                                                |
| production        | `MONITORING_DEPLOY_ENABLED`                             | variable                      | set to `false` on `production` (2026-12-01), so production deploys skip the monitoring install; not set on `staging`, where the deploy step failed with "sudo: a password is required" on 2026-11-14 ([known gap](analytics-monitoring.md#known-gap-staging-probes-and-the-monitoring-install-2026-11-14)) |
| production        | `SENTRY_CRONS_ENABLED`                                  | variable (reaches the worker) | **present, `true`** on both `production` and `staging`, and `SENTRY_DSN_<ENV>` reaches the worker (`render-env.py` includes `worker`), so every ARQ cron job does send Sentry check-ins                                                                                                                    |
| production        | `AUTH_TOTP_ENCRYPTION_KEYS`, `AUTH_PRIVILEGED_MFA_MODE` | secret, variable              | the secret holds the authenticator encryption keys; the variable switches privileged two-step enforcement on per environment (`enforce`) and the deploy renderer writes `disabled` when it is unset; see [privileged MFA](privileged-mfa.md)                                                                                                                                                                              |
| production        | `SENTRY_AUTH_TOKEN`, `SENTRY_DSN_PRODUCTION`            | secrets                       | present                                                                                                                                                                                                                                                                                                    |

The Better Stack production apply is done: ten monitors and three heartbeats are
running ([analytics and monitoring](analytics-monitoring.md#production-monitoring-as-code-2026-10-20)).
To prove delivery, dispatch **Monitoring provider configuration** with
`operation=test-alert` and then `resolve-test-alert`, and confirm both the open
and recovery emails arrive.

## Order of work

1. Steps 1 and 2: monitoring environments and read-only roles (unblocks #645).
2. Steps 3 and 5 for Spaces and `MONITORING_BACKUP_KINDS` (clears #648 quickly).
3. `MONITORING_SECRET_EXPIRY_DATES` (clears #647).
4. Step 4 Sentry token (clears #644).
5. Step 6 telemetry, then wait a full UTC day (clears #646).
6. Steps 7 to 9: WSL runner mode, enable, dry run, publish, confirm.
7. Better Stack test alert and recovery email (the production apply is done).

## Unknowns to settle with the owner

- Whether email to one inbox is acceptable out of hours, or a phone-reaching channel is needed.
- Which backup kinds are genuinely in production use (`weather`, `objects`, `sutron`, `cms-media`).
- The Sentry plan limits for cron monitors and retained events.
- Whether the Sentry organisation uses the default or a regional API address.

## Features with no separate monitor

The month summary, the Marine Forecast, the Climate Bulletin and the CAP feed
validation have no uptime monitor of their own. Where a failure of each one shows
is listed in `docs/operations/analytics-monitoring.md` (table "Where a failure
shows") so the operator knows what to look for.
