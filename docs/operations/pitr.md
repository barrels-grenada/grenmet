# Point-in-time recovery (PITR)

**Status:** Designed, not enabled (revised 16 Dec after security review). Config is committed behind a disabled-by-default overlay; nothing runs until the owner approves the image (step 0) and does the Cloudflare steps below. Issue [#2195](https://github.com/barrels-grenada/grenmet/issues/2195).  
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
| Encryption | WAL-G OpenPGP (`WALG_PGP_KEY`), same rule as the dump key: the private key never touches the host, CI or any runner. The WAL-G docs say to set the **public** key for `wal-push` and `backup-push` and the **private** key only for `wal-fetch` and `backup-fetch`, so the db host holds the public key alone. Restores and drills get the private key from the owner for that one run. (WAL-G cannot use age.) Confirm in the first staging drill that `backup-list` and `delete` work with the public key only; they read unencrypted metadata, but this has not been run here |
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
- `infra/postgres/pitr/pitr-env.sh`: builds the archive prefix `<base>/<generation>/<system identifier>`; source it (`. /opt/grenmet/pitr/pitr-env.sh`) before any manual `wal-g` command. The identifier does **not** make a restore a new cluster: `backup-fetch` copies `pg_control`, so a restored copy has its source's identifier. The **generation** (`PITR_WALG_GENERATION`: `g1`, then `g2`, ...) is what separates them. Raise it whenever a restore or a volume swap goes into production, and take a base backup first under the new prefix. Never enable the overlay on an older copy of a volume, and never point two clusters at one prefix.
- `infra/postgres/pitr/walg-archive.sh`: the `archive_command`.
- `infra/postgres/pitr/pitr-health.sh`: the health check.

Variables (names only; values go in the environment's runtime secrets, never in Git):

| Variable | Meaning |
| --- | --- |
| `PITR_POSTGRES_IMAGE` | Reviewed PostgreSQL 18 + WAL-G image, by digest |
| `PITR_WALG_S3_PREFIX` | Base prefix `s3://<bucket>/<environment>/pitr`. `pitr-env.sh` appends the generation and the system identifier: `<environment>/pitr/<generation>/<sysid>/` |
| `PITR_WALG_GENERATION` | `g1` first; a new value after any restore or volume swap goes into production |
| `PITR_R2_ENDPOINT` | `https://<account id>.r2.cloudflarestorage.com` |
| `PITR_R2_ACCESS_KEY_ID`, `PITR_R2_SECRET_ACCESS_KEY` | Key pair of the db host's token (secret) |
| `PITR_WALG_PGP_PUBLIC_KEY` | Armored PGP **public** key, newlines as `\n` (not secret). The private half stays offline with the owner and is only supplied to a restore or drill |

`core.sh` copies only the existing db scripts to `CORE_DB_SCRIPTS_DIR`
(`/opt/grenmet/infra/postgres`); until it also copies `pitr/`, copy that folder by
hand before enabling.

## Owner steps in Cloudflare

1. Create the R2 buckets at [R2 overview](https://dash.cloudflare.com/?to=/:account/r2/overview), Create bucket: `grenmet-pitr-staging` and `grenmet-pitr-production`. Public access off. No lifecycle (expiration) rules: an expiry on `pitr/` would delete WAL that base backups need.
2. Bucket lock (bucket, Settings, Bucket lock rules, Add rule): prefix `<environment>/pitr/`, retain for **28 days**. This stops anyone with the host token from deleting or overwriting archives younger than 28 days. It is a lock, not an expiry: nothing is deleted by it. 28 days is shorter than the 5-week (35-day) base backup window, so `wal-g delete` can still trim the oldest backups. Per Cloudflare's [bucket lock documentation](https://developers.cloudflare.com/r2/buckets/bucket-locks/), a lock blocks deleting and overwriting any object under the rule, whatever its content. PGP output differs on every push, so pushing a segment twice is always refused; `walg-archive.sh` therefore treats a segment already in the bucket as archived (see stuck archive below).
3. Create two tokens per bucket at [R2 API tokens](https://dash.cloudflare.com/?to=/:account/r2/api-tokens), Create API token, each scoped to that one bucket:
   - `pitr-<env>-host`: **Object Read & Write**. This goes on the db host. R2 has no write-only permission, and `wal-push` needs to read to check for duplicates, so this is the narrowest that works; the bucket lock above is what limits the damage.
   - `pitr-<env>-restore`: **Object Read only**. Used only by restores and drills; never stored on the host.
   Cloudflare shows each key id and secret once.
4. Retention (`wal-g delete retain FULL 5`) runs weekly. Prefer to run it from an operator machine with the restore token upgraded for that run, not from the host; from the host it only succeeds on objects older than the lock anyway.
5. Generate a **separate PGP key pair per environment** (staging and production never share one, so a staging drill never sees the production private key). Offline, `gpg --quick-generate-key`, no expiry or a long one; give the engineer only the armored **public** key (`gpg --armor --export`), and keep each private key and passphrase offline, as with the dump key.
6. Put the account id, the host token pair and the public key into the environment's runtime secrets, never in chat or Git.

## Preconditions for enabling production

Production stays off until all of these are true (staging may run without 2 and 3 while drilling):

1. A full staging drill has passed and its RTO is recorded.
2. Alerting is wired on `pitr-health.sh` (every 5 minutes, failure alerts the owner's channel). Alert wiring in a workflow is a `.github` change: owner-merge follow-up, not in this PR. A host timer that posts to the existing alert channel is the alternative.
3. The disk check is live: a failing archive keeps every WAL segment on disk, a full disk makes PostgreSQL PANIC and stops the whole site. `pitr-health.sh` alerts at 2 GB in `pg_wal` or under 20% free; confirm those limits suit the production volume before enabling.

## Enable (staging first)

1. Add the `PITR_*` values to the environment's runtime secrets and copy `infra/postgres/pitr/` to `/opt/grenmet/infra/postgres/pitr/` on the core host.
2. Start the db with the overlay (command in the overlay header). PostgreSQL restarts once (about a minute; `archive_mode` needs a restart). Do it in a quiet window; production with the owner present, after a fresh dump.
3. Take the first base backup, then check:

```bash
docker exec grenmet-db-1 sh -c '. /opt/grenmet/pitr/pitr-env.sh && wal-g backup-push "$PGDATA"'
docker exec grenmet-db-1 psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "select pg_switch_wal()"
docker exec grenmet-db-1 /opt/grenmet/pitr/pitr-health.sh
```

4. Schedule weekly (host cron or systemd timer, Sunday 03:00 UTC):
   `docker exec grenmet-db-1 sh -c '. /opt/grenmet/pitr/pitr-env.sh && wal-g backup-push "$PGDATA" && wal-g delete retain FULL 5 --confirm'`.

## Verify (health check)

`pitr-health.sh` fails when `archive_mode` is off, the last archive attempt failed,
the newest archived WAL is older than 15 minutes, or the newest base backup is older
than 8 days. Run it every 5 minutes from the host and report failures to the existing
alert channel (the heartbeat pattern of `monitoring-maintenance.yml`); wiring it into
a workflow is a `.github` change and is left as a follow-up for the owner. Also check
`select * from pg_stat_archiver` and `wal-g wal-verify integrity timeline` weekly.

## Restore to a timestamp (staging test procedure)

Never restore over a live database to test. Use a throwaway container and volume
from the same image. Drills use the **read-only restore token** and the private key supplied for the run (`WALG_PGP_KEY` set to the private key, plus `WALG_PGP_KEY_PASSPHRASE` if set), keep **`archive_mode` off** (do not use the overlay; a restored cluster must never push into the production archive), and never get the host token:

Set `WALG_S3_PREFIX` in the restore container to `<base>/<generation>/<source sysid>`, the prefix the source cluster archived to (not `pitr-env.sh`, which would read the empty new volume). Find the identifier: `pg_controldata <old PGDATA> | grep identifier` on the old volume, or, when the cluster is lost, list the base prefix with the read-only token (`WALG_S3_PREFIX=<base> wal-g st ls <generation>/`; each directory is a sysid). Run the restore container's `postgres` with `archive_mode` off.

```bash
export WALG_S3_PREFIX='s3://<bucket>/<env>/pitr/<generation>/<source sysid>'
T='2026-12-20 14:30:00+00'                       # target time, UTC
docker volume create pitr-test
docker run --rm -e WALG_S3_PREFIX -v pitr-test:/var/lib/postgresql --env-file <restore secrets: read-only R2 token, private PGP key> \
  "$PITR_POSTGRES_IMAGE" sh -c '
    D=/var/lib/postgresql/18/docker; mkdir -p "$D" && chmod 700 "$D"
    wal-g backup-fetch "$D" LATEST
    touch "$D/recovery.signal"
    cat >> "$D/postgresql.auto.conf" <<EOF
restore_command = '"'"'wal-g wal-fetch %f %p'"'"'
recovery_target_time = '"'"'$0'"'"'
recovery_target_action = promote
EOF' "$T"
docker run -d --name pitr-test -e WALG_S3_PREFIX -v pitr-test:/var/lib/postgresql --env-file <restore secrets: read-only R2 token, private PGP key> "$PITR_POSTGRES_IMAGE"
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

## Stuck archive (pg_wal growing, health check failing)

1. `psql -c "select last_archived_wal, last_failed_wal, last_failed_time, failed_count from pg_stat_archiver"` names the segment that fails. Read the db log for the `wal-g` error.
2. Credentials or network (expired or revoked host token, R2 outage): fix the cause. PostgreSQL retries by itself and the backlog uploads in order; check `pg_wal` shrinks.
3. Lock refusal (an `overwrite`/`object locked` error): the script already treats the exact object `<segment>.zst` in this cluster's prefix as done. It cannot tell a damaged object from a good one, so a refusal that persists means no such object name exists yet the lock still refuses (for example a leftover object under another name), or the listing format changed. Do not delete under the lock. Take a new base backup (`wal-g backup-push`) so recovery no longer depends on the broken segment, accept that recovery to times inside that gap is lost, and ask the owner to decide on the segment. The owner decides how to clear the stuck segment; do not improvise by deleting files in `pg_wal`.
4. Disk close to full before it clears: stop the bleeding in this order, free unrelated space first; as a last resort turn `archive_mode` off (restart) to let PostgreSQL recycle WAL. This breaks the PITR chain: record the gap here, then re-enable `archive_mode` (restart) **first** and only then take the new base backup, so the backup is followed by archived WAL.
5. `wal-g st ls wal_005/` lists archived segments; the script matches the exact object `<segment>.zst` in the last field of each line, so confirm that output format in the first staging drill. Whether the listing shows the object's last-modified time is not verified here; if it does, add a check that it is not older than the local segment file.

## Cost and limits

R2 storage is billed per GB-month with no egress charge; at the current database size
five base backups plus WAL is expected to stay in the free tier or a few dollars a
month (confirm with the first week's bucket size). Archiving adds a small write load
and the db container's 768 MB limit has room for one `wal-g` process at a time.
Do not archive during a major version upgrade: the upgrade script and the PITR
timeline both assume one cluster, so take a new base backup after the upgrade.
