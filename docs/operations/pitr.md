# Point-in-time recovery (PITR)

**Status:** Designed, not enabled. Config is committed behind a disabled-by-default overlay; nothing runs until the owner approves the image (step 0) and does the Cloudflare steps below. Issue [#2195](https://github.com/barrels-grenada/grenmet/issues/2195).  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-16  

Continuous write-ahead log (WAL) archiving plus weekly base backups of the core
PostgreSQL 18 database, so it can be restored to any second inside the retention
window instead of the last nightly dump (today's worst case is 24 hours of lost
writes, see [backups](../infrastructure.md#backups-and-restore)). The nightly
age-encrypted dumps stay: they are the logical, per-database fallback.

## Decisions

| Question | Answer |
| --- | --- |
| Tool | WAL-G. Already the tool proposed in the [retention table](../infrastructure.md#retention-table); one static binary, S3-compatible, handles WAL and base backups. pgBackRest would need a repository daemon layout the single-container database does not have |
| Store | Cloudflare R2 (owner, 16 Dec 2026), a bucket separate from the dump bucket. R2 has no egress fee, which matters for restores |
| Encryption | WAL-G libsodium (`WALG_LIBSODIUM_KEY`), not age: WAL-G cannot use age. **The key must live on the db host to encrypt, so unlike the dump key it cannot be kept only offline.** Keep one offline copy with the owner for disaster recovery. Open point for the owner if "no job can decrypt" must also hold here; the alternative is WAL-G PGP, which has the same limit |
| Retention | Weekly base backup (Sunday 03:00 UTC), keep 5 (about 5 weeks), WAL kept from the oldest kept base backup. `wal-g delete` does this; **do not put an R2 lifecycle expiration rule on the `pitr/` prefix**, it would delete WAL a base backup needs |
| RPO / RTO | RPO at most 5 minutes (`archive_timeout=300`). RTO is not verified until the staging drill below is timed |
| Scope | The whole cluster (all seven databases) at once; PITR cannot restore one database |

## Step 0: image (owner approval needed)

The database runs a reviewed immutable image (`CORE_POSTGRES_IMAGE`). WAL-G must be
inside it because PostgreSQL runs `archive_command` in the db container. That means
a new image: the same reviewed PostgreSQL 18 base plus the pinned WAL-G release
binary (checksum verified), published and pinned by digest like the current one.
Building and approving it is "ask first" in `AGENTS.md`, so this PR does not do it.
Set `PITR_POSTGRES_IMAGE` to its digest. Until then the overlay refuses to start.

## Config in the repository

- `infra/docker/docker-compose.pitr.yml`: overlay that swaps the db image, turns on `archive_mode` and sets `archive_command`. Not loaded by the deploy workflow or `core.sh`.
- `infra/postgres/pitr/walg-archive.sh`: the `archive_command`.
- `infra/postgres/pitr/pitr-health.sh`: the health check.

Variables (names only; values go in the environment's runtime secrets, never in Git):

| Variable | Meaning |
| --- | --- |
| `PITR_POSTGRES_IMAGE` | Reviewed PostgreSQL 18 + WAL-G image, by digest |
| `PITR_WALG_S3_PREFIX` | `s3://<bucket>/<environment>/pitr` (separate prefix per environment) |
| `PITR_R2_ENDPOINT` | `https://<account id>.r2.cloudflarestorage.com` |
| `PITR_R2_ACCESS_KEY_ID`, `PITR_R2_SECRET_ACCESS_KEY` | R2 API token key pair (secret) |
| `PITR_WALG_LIBSODIUM_KEY` | 64 hex characters, `openssl rand -hex 32` (secret) |

`core.sh` copies only the existing db scripts to `CORE_DB_SCRIPTS_DIR`
(`/opt/grenmet/infra/postgres`); until it also copies `pitr/`, copy that folder by
hand before enabling.

## Owner steps in Cloudflare

1. Create two R2 buckets, one for staging and one for production, or one bucket with a prefix per environment: [R2 overview](https://dash.cloudflare.com/?to=/:account/r2/overview) then Create bucket. Suggested names `grenmet-pitr-staging` and `grenmet-pitr-production`, location hint Western North America or the nearest, standard storage class. Leave public access off.
2. Add **no** lifecycle rules to them (bucket, Settings, Object lifecycle rules).
3. Create an API token per bucket: [R2 API tokens](https://dash.cloudflare.com/?to=/:account/r2/api-tokens), Create API token, permission **Object Read & Write**, scoped to that one bucket only (not Admin, not all buckets), no IP filter unless the host has a fixed address, no expiry or one you will renew. Cloudflare shows the access key id and secret once.
4. Give the operator the account id (R2 overview, right sidebar), the key pair and the bucket names through the runtime secrets of the `staging` and `production` environments, never in chat or in Git.
5. Production only: keep one offline copy of `PITR_WALG_LIBSODIUM_KEY`.

## Enable (staging first)

1. Add the `PITR_*` values to the environment's runtime secrets and copy `infra/postgres/pitr/` to `/opt/grenmet/infra/postgres/pitr/` on the core host.
2. Start the db with the overlay (command in the overlay header). PostgreSQL restarts once (about a minute; `archive_mode` needs a restart). Do it in a quiet window; production with the owner present, after a fresh dump.
3. Take the first base backup, then check:

```bash
docker exec grenmet-db-1 wal-g backup-push /var/lib/postgresql/18/docker   # path is $PGDATA
docker exec grenmet-db-1 psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "select pg_switch_wal()"
docker exec grenmet-db-1 /opt/grenmet/pitr/pitr-health.sh
```

4. Schedule weekly (host cron or systemd timer, Sunday 03:00 UTC):
   `docker exec grenmet-db-1 sh -c 'wal-g backup-push "$PGDATA" && wal-g delete retain FULL 5 --confirm'`.

## Verify (health check)

`pitr-health.sh` fails when `archive_mode` is off, the last archive attempt failed,
the newest archived WAL is older than 15 minutes, or the newest base backup is older
than 8 days. Run it every 5 minutes from the host and report failures to the existing
alert channel (the heartbeat pattern of `monitoring-maintenance.yml`); wiring it into
a workflow is a `.github` change and is left as a follow-up for the owner. Also check
`select * from pg_stat_archiver` and `wal-g wal-verify integrity timeline` weekly.

## Restore to a timestamp (staging test procedure)

Never restore over a live database to test. Use a throwaway container and volume
from the same image:

```bash
T='2026-12-20 14:30:00+00'                       # target time, UTC
docker volume create pitr-test
docker run --rm -v pitr-test:/var/lib/postgresql --env-file <pitr secrets> \
  "$PITR_POSTGRES_IMAGE" sh -c '
    D=/var/lib/postgresql/18/docker; mkdir -p "$D" && chmod 700 "$D"
    wal-g backup-fetch "$D" LATEST
    touch "$D/recovery.signal"
    cat >> "$D/postgresql.auto.conf" <<EOF
restore_command = '"'"'wal-g wal-fetch %f %p'"'"'
recovery_target_time = '"'"'$0'"'"'
recovery_target_action = promote
EOF' "$T"
docker run -d --name pitr-test -v pitr-test:/var/lib/postgresql --env-file <pitr secrets> "$PITR_POSTGRES_IMAGE"
docker logs -f pitr-test    # wait for "recovery stopping before/at ... " then "database system is ready"
```

Pass criteria, all on staging:

1. Before the drill, insert a marker row (`create table pitr_marker(t timestamptz default now(), note text)`; insert one) and note the time `T1`; wait 2 minutes, insert a second row, note `T2`; wait for a WAL switch.
2. Restore with target `T1 + 1 minute`. The first row exists and the second does not.
3. Alembic revision matches the code head (as in [the restore drill](restore-drill.md)).
4. Record wall-clock time from `backup-fetch` start to ready: that is the RTO. Put it, the date and the run ID in this page's status line.
5. Remove with `docker rm -f pitr-test && docker volume rm pitr-test`. Drop the marker table on staging.

Repeat with `LATEST` replaced by the oldest kept base backup (`wal-g backup-list`) once a month, matching the oldest-copy drill.

A real production recovery follows the same fetch, then stops the app containers,
swaps the volume in the [upgrade runbook's](postgres-18-upgrade-runbook.md) way,
runs readiness checks and reopens only after the smoke checks.

## Cost and limits

R2 storage is billed per GB-month with no egress charge; at the current database size
five base backups plus WAL is expected to stay in the free tier or a few dollars a
month (confirm with the first week's bucket size). Archiving adds a small write load
and the db container's 768 MB limit has room for one `wal-g` process at a time.
Do not archive during a major version upgrade: the upgrade script and the PITR
timeline both assume one cluster, so take a new base backup after the upgrade.
