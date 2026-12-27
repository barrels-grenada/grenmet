# Standing advisory auditor

**Status:** Active reference  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-12

The auditor helps Claude find errors. It never merges, synchronizes pull request
branches, changes rulesets, repairs applications, or makes its results required.
Only the required automated checks in `infra/github/rulesets.json` govern development merges. The separate
review worker posts comments at the exact reviewed commit, even when checks are
red or a branch is behind. Slow reviews do not hold merges.

## Schedule

Four systemd user timers run while this host and its Linux distribution are
available. Times are universal time, with up to one minute of jitter.

| Timer | Schedule | Scope |
| --- | --- | --- |
| grenmet-audit-hourly | Every hour at :10 | Current development workflow failures, persistent pull request problems, security alerts |
| grenmet-audit-sixhourly | 00:30, 06:30, 12:30, 18:30 | Clean pinned development checkout, type checks, lint, each app test script, backend tests, all migration chains, client drift, dependency audit |
| grenmet-audit-daily | 05:30 | Read-only staging and production health, readiness, certificates; operational aggregate reports only when the droplet runner path is not primary (see below) |
| grenmet-audit-weekly | Sunday 07:30 | Suppression baseline, oversized source modules, unfinished-work markers, dead-code reports |

Persistent timers catch up after downtime. They cannot run while the host sleeps.
Kernel locks prevent two runs of the same mode. A separate publication lock serializes issue reconciliation across every mode. Observation timestamps prevent older runs from overwriting newer results. Separate services keep hourly
metadata checks independent of long test runs. Heavy commands run sequentially
with low scheduling priority and bounded runtimes. Backend tests use the
repository's disposable verification databases, not the application databases.

Each failed command runs at most once more. A passing retry is reported as
intermittent; it is not silently treated as healthy. A failed dependency install
makes dependent checks unavailable. Every discovered Alembic configuration must
report exactly one head. No migration upgrades run against live services.

## Recorded oversized modules

The weekly scan flags tracked source over 1500 lines. These are accepted for
now and are not split by audit cleanup; split one only as part of a task that
already changes it. Alembic baseline and test files are cohesive by design.

| Module | Lines | Note |
| --- | --- | --- |
| `apps/api/fastapi/alembic/versions/2026-03-06_baseline_schema.py` | ~1740 | Squashed baseline migration; never edited |
| `apps/api/fastapi/src/eregister/rules.py` | ~1550 | Validation rule table; candidate to split per rule family |
| `apps/api/fastapi/src/hr/payroll/service.py` | ~1530 | Payroll calculation; candidate to split calculation from persistence |
| `apps/api/fastapi/src/payments/service.py` | ~1860 | Candidate to split per provider flow |
| `apps/api/fastapi/tests/events/test_org_orders_money.py` | ~1565 | Test module |
| `apps/api/fastapi/tests/test_eregister_send.py` | ~2180 | Test module |

The scan's marker count ignores the audit's own sources, which name the
markers they search for.

## Running and installation

Preview the timer schedule without running checks:

```bash
node scripts/agents/audit-worker.mjs --mode hourly --plan
```

Run a read-only check and preview issue changes, without writing to GitHub:

```bash
node scripts/agents/audit-worker.mjs --mode hourly
```

Add `--publish` to create or update advisory issues. Six-hourly and weekly runs
create their own detached worktree of a fetched, pinned `origin/dev`. Source
checkouts and environments are never shared with another agent. Normal Git
removal cleans only the checkout created by that run; unexpected changes retain
the checkout for inspection. Never force-remove retained worktrees.

Install reviewed source as a detached checkout at
`~/.local/share/grenmet-factory/audit-runner`, then copy the eight
`scripts/agents/systemd/grenmet-audit-*` units into
`~/.config/systemd/user/`. Reload the user manager and enable those four timers.
The runner needs Node, pnpm, uv, GitHub command-line authentication, Docker and
network access. It must not receive application credentials for test commands.

## Daily operational monitoring: the droplet runners are primary

Since the owner chose it on 2026-10-31, the primary path for the seven daily operational sources
(`sentry`, `eregister-sends`, `wis2-sends`, `worker-jobs`, `notification-sweeps`,
`secrets`, `backups`, reported as issues #644 to #648) is
`.github/workflows/monitoring-daily.yml`. It runs at 04:50 UTC on each
environment's own self-hosted runner, so it reaches the private database and
Redis containers directly and runs while this host is off.
`scripts/monitoring/daily_receipts.py` writes one aggregate-only receipt per
environment. A GitHub-hosted job then runs `scripts/agents/audit-runner-publish.mjs`,
which merges the two halves into the receipt shape below and publishes through
the same `aggregateReceipt`, root-cause grouping and `publishObservations`
code as this host. Keys, titles and markers are identical, so the same issues
open, update and close. A missing, stale or incomplete half is a coverage gap
and never closes an issue. The one exception is backups on staging: a
staging half with no `MONITORING_BACKUP_KINDS` reports backups as not
applicable, and the source then follows production alone (production can never
be skipped; issue #648). Each started collect job always hands over a file
(its receipt or a disabled marker), so a crashed collector fails the run after
publishing its gap, and a run where nothing reported fails without touching
the issues. The workflow is off until the owner sets
`MONITORING_DAILY_ENABLED=true`; the inputs and the read-only role, key and
token are listed in [launch monitoring inputs](../operations/launch-monitoring-inputs.md).

This WSL auditor stays available as an optional advisory path. When the runner
path is enabled, set `"dailySources": "runner"` in `audit.json`: the daily mode
then keeps its health and certificate probes but neither collects nor publishes
the seven sources. Without that switch both paths publish the same keys and the
later one (this host, at 05:30) would overwrite the runner's result. To fall
back, remove the switch and configure `operationsConfig` as described below.

## Operational coverage and private configuration

Place a protected configuration file at
`~/.config/grenmet-factory/audit.json` (mode 0600). The example at
`scripts/agents/audit-config.example.json` contains no credentials. Direct probes
accept credential-free HTTPS endpoints and do not follow redirects or store
response bodies. The default endpoints check the main application database and
its migration state; they do not prove separate database health.

Operational collectors supply private aggregate reports, not raw records.
Each report must be a mode-0600 regular file, at most 64 kilobytes, and fresh
within 26 hours. Example shape:

```json
{
  "source": "sentry",
  "via": "sentry-mcp",
  "observedAt": "2026-10-26T05:00:00Z",
  "complete": true,
  "environments": {
    "staging": { "failures": 0 },
    "production": { "failures": 0 }
  }
}
```

Sentry receipts count new and regressed issues without copying titles, event
bodies, identities or request data. Accepted provenance is `via: "sentry-mcp"`
(a connector-backed job on this host) or `via: "sentry-api"` (the runner
collector, which uses a read-only API token). This host has no Sentry connector
configured, so on this path Sentry stays an owner coverage issue.

The remaining sources are `eregister-sends`, `wis2-sends`, `worker-jobs`,
`notification-sweeps`, `secrets` and `backups`. Counts must cover both
environments. Delivery collectors query only aggregate counts of failed sends
(created in the last 7 days) and overdue queued sends. Job and sweep collectors must check freshness as well as failures;
empty telemetry is unknown, not zero. Backup collectors validate off-host
completion markers and coverage. Secret collectors use expiry metadata only;
never export secret values. Missing, partial or stale reports create a monitoring
coverage issue for the owner.

## Reporting and privacy

Issues carry `codex-audit`, a severity (blocker, high, normal or low), a suggested
owner (Claude or the owner), the evidence command, safe structured output and
the development commit. A stable root-cause marker finds existing issues,
including closed ones. A recurrence reopens the existing issue; a confirming
successful probe closes it. Unknown or unobserved checks never close issues.
Claude fixes findings; the auditor does not implement automatic repairs.

The command output and detailed reports stay under
`~/.local/state/grenmet-factory/audit/runs/` with private permissions.
Each command log is capped at one megabyte plus a bounded final tail. Recognized owned run evidence is retained for 14 days or the newest 100 runs; unfamiliar files are preserved. The packages the daily check installs in its run folder (`.venv` and `home`) are removed as soon as its last source has finished; if that fails, they go with the run after its retention time, whatever they hold. The marker `owned-run.json` goes last, so a removal that stops halfway is finished by the next audit; a file that arrives at the last moment is kept, and the marker is put back. A receipt that was cut off while it was written goes with its run. New issues are limited to ten per run, with severe findings first; deferred findings remain private and are reconsidered next run. Existing updates and closures still run. Public issue bodies never contain raw logs, event details, secrets or personal
data. Blockers also go to the main checkout's `SESSION_LOG.md`.

The publisher verifies the authenticated GitHub identity and modifies only generated issues authored by that identity or by `github-actions[bot]` (the runner workflow). The runner workflow cannot read its own identity, so it names `github-actions[bot]` explicitly and also trusts the repository owner, who authored the existing issues. Public marker text alone is not trusted. Dependency advisories and repeated code-scanning locations are grouped into root-cause keys. If investigation
shows two check failures share one underlying defect, consolidate them into one
issue and map their check keys through the protected rootCauses configuration object before adding further monitors.
Report-only dead-code scans require human assessment before a cleanup proposal.

## Execution isolation and operational adapters

Source commands run in a systemd filesystem sandbox. The host home, Windows
mounts and runtime sockets are hidden, the resolver is bound back read-only,
and only the owned checkout is writable. Node and Python tools are bound
read-only. Tests receive a fresh home and no application or GitHub credentials.
The reviewed host verifier creates disposable backend services; only its test
command runs inside the sandbox.

The included `audit-operations.py` collector supports fixed read-only send
aggregates, existing backup freshness checks and expiry metadata. Configure
`operationsConfig` with the path of a protected local operations file to refresh
those receipts before daily checks. Its `environments` object has `staging` and
`production`, each with `databaseUrl` for a read-only database role,
`telemetryRedisUrl` for read-only telemetry, `backupKinds` (core, weather,
objects or sutron), and a `secrets` list containing expiry dates only.
Database values are passed through the subprocess environment, never arguments.
Backup read credentials remain in the protected service environment. No
credential values belong in the example, issues or repository.

Job and sweep collectors read the previous, fully elapsed UTC day
(`python -m src.metrics_report --complete-day`, or one `HGETALL` of that day's
job hash on the runner). Failures count for every job the worker counts. On the
runner the report is `complete` when the four tracked jobs (`process_cap_jobs`,
`ingest_cap_feeds`, `send_notification_emails`, `run_notification_sweeps`)
recorded an outcome that day. `metrics_report --complete-day` is stricter: it needs
an outcome of every job in `operational_metrics.JOBS`. A rolling "today"
window is never complete, because the daily sweep runs at 10:00 UTC, after the
audit. Empty or disabled telemetry stays unknown, never zero.
## Security issue consolidation

Detection reads every Dependabot, code-scanning and secret-scanning alert.
Dependabot reporting uses one stable package-plus-manifest identity and lists all
alert numbers. Exact resolved versions from pinned `origin/dev` are compared
conservatively with the patched release and vulnerable range. Unknown syntax,
prereleases, missing versions and mixed vulnerable resolutions remain actionable.
Main-only alerts already fixed on dev await release instead of creating work.

Existing coverage takes precedence: #721 tracks fixes awaiting release, #722
tracks `surface/api/requirements.txt`, and #733 tracks brotlicffi, filelock,
Twisted and gdal in `uv.lock`, plus the GDAL pin in
`geonetcast/pyproject.toml`. Changed alert sets get at most one comment per
UTC day per tracker. Comments persist fingerprints across runner restarts.
An empty successful scan can clear a previous tracker snapshot. A closed tracker
with assigned groups stops publication until coverage is reviewed.
The publisher closes its own generated per-alert issues only after a replacement
exists and links it in the closure comment. Deferred groups stay open.

Trivy's main `ci-api.yml:docker` findings share one Debian 12 summary, grouped by
severity and package with CVEs and unavailable fixed versions. Main scan results
do not establish whether dev is affected. Other scanners keep their existing
reporting. New-issue intake remains capped at ten per run.

Systemd starts a WSL login shell to select the host Node runtime. Isolated checks
invoke pnpm through corepack in that runtime, avoiding a home-dependent wrapper
hidden by `ProtectHome`. Separate HOME/cache and credential isolation remain.
Runner changes get a clean `security-reviewer` pass before an agent merges them; any that touch enforcement files (hooks, settings, rulesets) are owner-merge. Host validation does not merge the PR.

Turbo checks explicitly select the disposable checkout and its `.turbo/cache`.
Git worktree discovery can otherwise resolve the main checkout as the cache
root, which is intentionally read-only inside the sandbox. The sandbox does not
grant write access to the main checkout to accommodate a tool cache.

Trivy summary CVE counts include only `CVE-YYYY-NNNN` identifiers. Other
vulnerability identifiers stay in the report as non-CVE findings and retain
their alert numbers; duplicate alerts do not inflate the distinct count.

Turbo also launches pnpm for individual tasks. The executor creates a quoted
corepack wrapper in a fresh bin directory under its confined disposable home
and adds it to the child PATH. This avoids exposing a host-home pnpm wrapper.

The disposable backend runs its package-manager prerequisite probe inside the
sandbox. Host-side Docker orchestration retains the trusted host PATH; it must
never execute wrappers or package-manager caches writable by sandboxed tasks.

Host orchestration also selects the trusted host home and Docker configuration.
Docker can load executable CLI plugins from its configuration directory, so a
sandbox-writable home must never control host-side Docker plugin discovery.
The isolated package-manager and test commands keep their disposable home.
