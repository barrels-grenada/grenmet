# PostgreSQL 18 upgrade and restore-drill runbook

**Status:** Stage 1 done: the restore drill runs on PostgreSQL 18 by default and passed on production dumps on 14 Nov, 22 Nov and 2 Dec 2026. Stage 2 (staging) done 2026-11-14. Stage 3 (production) not done; production is still on 17 (`CORE_POSTGRES_IMAGE`, checked 11 Dec 2026)  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-11  

The operator steps and stop rules for moving the core database from PostgreSQL 17
to 18 (issue #926 for the drill, issue #1024 item 4 for this runbook). The plan, the
safety rules for the switch, the **PostgreSQL major upgrade** workflow and the
rollback are in the [upgrade plan](postgres-18-upgrade.md), which also records the
staging run and its three lessons. Development, CI and the restore drill default run
18. Staging runs 18 since 2026-11-14. Production stays on 17 until it runs the
upgrade.

## Rules that apply to every step

1. **The restore drill must pass before PostgreSQL 18 reaches production.** A pass
   means the drill restored the latest production dumps into a PostgreSQL 18
   container, the Alembic revisions matched the release, row floors held and the
   total stayed under 2 hours.
2. **Any problem means stop and ask the owner.** A failed drill, a restore error, a
   row count that differs, a migration that does not reach its head, a timing far
   above the rehearsal, a service that will not become healthy. Do not retry, skip a
   check or work around it. Record the raw output and wait.
3. Staging is the rehearsal and is throwaway; production moves only with the owner
   present, after a staging run with recorded timings.
4. Development and CI move in the same change as staging, never earlier, so a
   migration that only works on 18 cannot pass locally and fail in production.
5. SURFACE (`infra/weather/docker-compose.surface.yml`, TimescaleDB on PostgreSQL 17)
   is a separate stack with its own plan and **stays on 17**.

## What PostGIS means here

Staging runs plain `postgres:18` (since 2026-11-14) and production plain `postgres:17`,
with `CORE_POSTGRES_IMAGE` checked by `scripts/production/render-env.py`. No application database creates the PostGIS
extension; the only extension migrations create is `btree_gist`. The PostGIS image
(`postgis/postgis:18-3.7`) is the local development and test image. So the PostGIS part of the move is a development and CI change; nothing in
production needs `ALTER EXTENSION postgis UPDATE` unless PostGIS is installed first.

## Stage 1: prove restore on PostgreSQL 18 (no production change)

1. Confirm the latest **Backup database** run succeeded and is under 24 hours old.
2. Dispatch **Restore Drill** (`restore-drill.yml`) with `environment=production`,
   `ref` empty (latest release) and `postgres_image` set to the reviewed PostgreSQL 18
   image, pinned by digest (the `CORE_POSTGRES_IMAGE` value in the
   [upgrade plan](postgres-18-upgrade.md#how-the-switch-stays-safe)). Leave `api_check` off for the
   first run. The drill restores into a tmpfs-backed throwaway container and never
   touches a live database. Run it off-peak: it shares the production runner.
3. Download the `restore-drill-result` artifact. Record the total and per-phase
   times, and that every database reached its migration head.
4. Once the first passes, run it a second time with the API check, by hand and not on the
   production host. The script does not check the API image: pull and check it yourself first
   ([restore drill](restore-drill.md#optional-api-check)).
5. If either run fails, or the dumps cannot be read by the 18 `pg_restore`, stop and
   ask the owner. A failure caused by the drill script is also a stop.

The drill has passed on 18 against production dumps (run 43600389622 on 14 Nov 2026,
then 22 Nov and the scheduled run of 2 Dec 2026). The run with the API check (step 4)
has not been done.

## Stage 2: staging rehearsal

**Done on 2026-11-14.** The workflow ran from the `staging` branch as a dry run, then
as an upgrade: 8 databases, about 109 MB, every phase ok, about 4 minutes from
stopping the services to passing smoke checks (reopen, 128 seconds, was the longest
phase). The record and the three lessons are in the
[upgrade plan](postgres-18-upgrade.md#staging-run-2026-11-14). The old 17 volume
stays untouched for at least 14 days.

For a repeat (for example after a rollback), follow "Run it" in the
[upgrade plan](postgres-18-upgrade.md#run-it-staging-first-then-production)
on staging: set both GitHub variables, run the workflow as a dry run, then as an
upgrade. Record every phase's time from the run summary.

## Stage 3: production (owner present)

1. Preconditions: stage 1 passed on production dumps, stage 2 recorded and clean
   (done 2026-11-14), the release that carries the workflow is on `main` (done:
   v1.0.8; GitHub only runs a `workflow_dispatch` workflow whose file is on the
   default branch), and the owner has booked and announced the write-freeze window.
   On the production droplet the work folder (`PG_UPGRADE_DIR`, default
   `/var/backups/grenmet/pg-major-upgrade`) exists and is writable by the runner
   user before the dry run; on staging it had to be created by hand. Between
   setting the two GitHub variables and running the upgrade, no production deploy
   runs.
2. Run **Backup database** immediately before, note the backup id in the release
   notes, and confirm the off-host copy.
3. Follow the same steps as staging, with the workflow dispatched from the release tag.
   The old 17 volume stays unchanged as the rollback for at least 14 days.
4. After the services reopen, run [launch-day checks](launch-day-run-sheet.md#verification)
   (health, smoke) and **Backup database** again; the backup then runs 18's `pg_dump`.

## Rollback

- **Before the services reopen:** set `CORE_POSTGRES_IMAGE` back to the 17 value, put
  `CORE_PGDATA_VOLUME` back to what it was before the upgrade, run the upgrade workflow with `mode` = `clear-marker` (deploys
  and backups are refused until then), and deploy. The old volume was never written by
  18. The workflow prints these steps with the exact values when it stops after the switch.
- **After reopening:** writes made on 18 exist only there, and a custom-format dump
  from 18 cannot be read by the 17 `pg_restore`. Do not decide this alone: stop and ask
  the owner. The options are a plain-SQL dump from 18 restored into a fresh 17 volume,
  or accepting the loss of post-upgrade writes by returning to the old volume.
- Application rollback ([release runbook](release-runbook.md#rollback--redeploy))
  does not touch the database and is independent.

## Gaps

- The drill has passed on PostgreSQL 18 against production dumps (stage 1), but never
  with the API check ([restore drill](restore-drill.md#optional-api-check)).
- `pg_upgrade` is unchecked. The upgrade script has run on real data once, on staging
  (2026-11-14); no separate check of the CMS on 18 is recorded beyond that run's smoke
  checks.
- A failed scheduled drill opens an issue; a run started by hand does not, so watch it.
- The final dumps of each upgrade stay on the droplet until removed by hand with the old
  volume, after at least 14 days and with the owner's go
  ([issue #1371](https://github.com/barrels-grenada/grenmet/issues/1371)):
  `rm -rf /var/backups/grenmet/pg-major-upgrade/<env>-<time>`.
