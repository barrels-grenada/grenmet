# Point-in-time recovery (PITR)

> **You have to restore now? Start here.**
>
> 1. **Leave the old database as it is.** Start no deploy, and remove no container and no volume.
> 2. **Write down the last moment when the data was still right, in UTC.** Grenada is four hours
>    behind UTC all year, so in the evening UTC already has the next day:
>
>    | Grenada | UTC, as the restore needs it |
>    | --- | --- |
>    | 20 December 2026, 21:15 | `2026-12-21 01:15:00+00` |
>
> 3. **Tell the owner,** who has the read-only token and the private key that a restore needs. Ask
>    at once: may the apps go on writing to the damaged database, or do we stop them? What they
>    write after the moment in point 2 is not in the copy.
> 4. **Restore into a separate container** with [these steps](#restore-to-a-timestamp-staging-test-procedure).
>    They are the same as for the test in staging, and change nothing in the live database.
> 5. **Look at the copy, then decide with the owner** what goes back. A nightly backup takes the
>    place of the live database with [these steps](restore-live.md). They do not take a copy made on
>    this page yet; that has to be added and rehearsed before recovery is switched on for
>    production ([preconditions](#preconditions-for-enabling-production)).
>
> For a time when recovery was off, only the
> [nightly dumps](../infrastructure.md#backups-and-restore) have the data.

**Status:** Runs only where the variable `PITR_ENABLED` of the GitHub environment is `true` ([the switch](#the-switch)). That needs an approved image in [`recovery-image.txt`](../../scripts/production/recovery-image.txt), and for production the [preconditions](#preconditions-for-enabling-production) and the owner's approval. The image, the config and the switch passed a local drill on 21 Dec 2026 (4.8 s to restore an 83 MB database on a laptop, 9 to 11 s when it was busy; **not** the staging recovery time). The local drill does not cover Cloudflare R2. Issue [#2195](https://github.com/barrels-grenada/grenmet/issues/2195).  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-23  

Continuous write-ahead log (WAL) archiving plus weekly base backups of the core
PostgreSQL 18 database, so it can be restored to any second inside the retention
window instead of the last nightly dump (today's worst case is 24 hours of lost
writes, see [backups](../infrastructure.md#backups-and-restore)). The nightly
age-encrypted dumps stay: they are the logical, per-database fallback.

## Owner steps, in order

1. **Switch recovery off in writing**: set the variable `PITR_ENABLED` to `false` on both the `staging` and the `production` [environment](https://github.com/barrels-grenada/grenmet/settings/environments). Unset is off too, but an unset name takes the value of the repository or the organisation if there is one, and a written `false` does not. So do this before the first image is approved, and once [`environment-settings.json`](../../scripts/ci/environment-settings.json) on `main` has the name: before that, the daily settings check reports it as unknown.
2. **Review and publish the image** ([step 0](#step-0-image)) when its [scan is green](#wal-g-from-its-source), run the drill on it, then merge the pull request that puts its digest in [`recovery-image.txt`](../../scripts/production/recovery-image.txt). Recovery cannot be switched on before that.
3. **Create the R2 buckets, locks and tokens** ([Cloudflare details](#cloudflare-details), points 1 to 3; [R2 overview](https://dash.cloudflare.com/?to=/:account/r2/overview), [R2 API tokens](https://dash.cloudflare.com/?to=/:account/r2/api-tokens)).
4. **Make one PGP key pair per environment**, offline ([Cloudflare details](#cloudflare-details), point 5). Engineering gets only the public keys.
5. **Check that the deploy passes the values**: `deploy.yml` names `PITR_ENABLED` ([the switch](#the-switch)).
6. **Enter the values** from steps 3 and 4 on the [`staging` environment](https://github.com/barrels-grenada/grenmet/settings/environments), then with engineering [switch it on in staging](#enable-staging-first), which takes the first base backup, and run the [staging drill](#restore-to-a-timestamp-staging-test-procedure).
7. **Move production to PostgreSQL 18** ([upgrade plan](postgres-18-upgrade.md)). Production runs 17 (checked 21 Dec 2026) and this image is 18 only.
8. **Approve production** once [preconditions](#preconditions-for-enabling-production) 1, 2, 3, 5, 6 and 8 are true; 4 and 7 follow right after it is switched on. In short: the staging drill has passed with its time recorded, and the alert and the disk check are live.

## Decisions

| Question | Answer |
| --- | --- |
| Tool | WAL-G. Already the tool proposed in the [retention table](../infrastructure.md#retention-table); one static binary, S3-compatible, handles WAL and base backups. pgBackRest would need a repository daemon layout the single-container database does not have |
| Store | Cloudflare R2 (owner, 16 Dec 2026), a bucket separate from the dump bucket. R2 has no egress fee, which matters for restores. WAL-G v3.0.10 needs a store with conditional writes; [R2 has them](https://developers.cloudflare.com/r2/api/s3/conditional-operations/), Backblaze B2 does not ([wal-g#2874](https://github.com/wal-g/wal-g/issues/2874)) |
| Encryption | WAL-G OpenPGP (`WALG_PGP_KEY`), same rule as the dump key: the private key never touches the host, CI or any runner. The WAL-G docs say to set the **public** key for `wal-push` and `backup-push` and the **private** key only for `wal-fetch` and `backup-fetch`, so the db host holds the public key alone. Restores and drills get the private key from the owner for that one run. (WAL-G cannot use age.) The local drill shows `backup-list` and `delete` work with the public key only, and that the public key cannot read a backup |
| Retention | [Weekly base backup](#weekly-base-backup) (Sunday 03:00 UTC). A restore can go back at least 35 days: the newest base backup from before that stays, with everything after it. `wal-g delete before` does this; **do not put an R2 lifecycle expiration rule on the `pitr/` prefix**, it would delete WAL a base backup needs |
| RPO / RTO | RPO at most 5 minutes while archiving works (`archive_timeout=300`). RTO is not verified until the staging drill below is timed |
| Scope | The whole cluster (all seven databases) at once; PITR cannot restore one database |

## Step 0: image

PostgreSQL runs `archive_command` inside the db container, so WAL-G has to be in the
image. [`infra/postgres/pitr/Dockerfile`](../../infra/postgres/pitr/Dockerfile) adds to
the PostgreSQL 18 image staging already runs, pinned by the same digest:

- **WAL-G v3.0.10**, [built from its source](#wal-g-from-its-source). Its
  [release notes](https://github.com/wal-g/wal-g/releases/tag/v3.0.10) list PostgreSQL 18 in the
  integration tests. v3.0.11 is a pre-release. v3.0.10 has one known fault, `backup-mark` can
  change which backup `LATEST` means ([#2846](https://github.com/wal-g/wal-g/pull/2846)):
  **do not use `wal-g backup-mark`**.
- **CA certificates.** The PostgreSQL image has none, so WAL-G cannot verify R2 and hangs
  without an error ([wal-g#2550](https://github.com/wal-g/wal-g/issues/2550)).
- **Debian security fixes**, with PostgreSQL's own packages held at 18.7.
- **[`gosu.sh`](../../infra/postgres/pitr/gosu.sh)** in place of the base image's `gosu`, which its
  start scripts use only to go from root to the `postgres` user. Ours calls `setpriv`, which gets
  Debian's fixes. The build stops if a new base's `docker-*.sh` scripts call `gosu` in another way.
- **The scripts [below](#config-in-the-repository)**, at `/opt/grenmet/pitr/`. They are not mounted from the server: a
  copy that is empty or cut short, as a full disk leaves it, would tell PostgreSQL that a segment
  is stored when it is not. A change to a script needs a new image.

### WAL-G from its source

The owner approves an image only when its [scan](../security.md#image-vulnerability-policy) is
green. It is no required check, so read it: `recovery-image-scan.yml` runs on a pull request that
changes the image, on the pull request that approves it, and then every day.

WAL-G's own release file cannot pass it. On 22 December 2026 the newest full release, v3.0.10, has
Go 1.27.4 and `golang.org/x/net` 0.62.0, and the pre-release v3.0.11 has Go 1.27.4 and 0.63.0, all
with known findings. The file also carries no version number that the scan can read, so the scan
takes it for a version before 1.1 and reports
[CVE-2021-38599](https://github.com/advisories/GHSA-vrmr-f2qh-3hhf).

So the Dockerfile builds v3.0.10 itself: the commit of that release, with Go 1.27.5 and
`golang.org/x/net` 0.65.0, as on WAL-G's main branch, and with its version number in it. The compiler
is pinned by digest, the source by its commit and by one checksum over all its files, without
the builder's own `.git` file, and every module by WAL-G's `go.sum`. That takes two to three minutes. The build has only what recovery uses:
Zstandard compression and OpenPGP encryption, not Brotli, LZO or libsodium. A base backup or a
segment that another build of WAL-G wrote with one of those cannot be read with it.

When the scan is red for `wal-g`:

| It names | What to do in the Dockerfile |
| --- | --- |
| `stdlib` | Raise the `golang` image, tag and digest, to the Go version that the scan asks for. It has to stay on Debian 13 (`trixie`), like the database image |
| `golang.org/x/net`, or another module | Raise it with `go get`, one line for each. The build then stops and prints the new checksum; read in its output which modules changed, then put it in |
| WAL-G itself | Take a newer release: its commit, its version number and the new checksum, and the tag in the commands below. Leave out the `go get` line when its `go.mod` already has that version |

Then build it and run the [local drill](#local-drill). **This build can go** once WAL-G has a full
release with Go 1.27.5 and `golang.org/x/net` 0.64.0 or newer, whose file tells the scan its
version: then download that file again, with its checksum. The
[releases page](https://github.com/wal-g/wal-g/releases) and `go.mod` at the release's tag show it;
the scan decides.

### Publish it

From a checkout of the merged commit:

1. Create a [classic token](https://github.com/settings/tokens/new?scopes=write:packages&description=grenmet-postgres-walg) with `write:packages`, then `docker login ghcr.io -u <your GitHub login>` and paste it when asked. Give the token a 7-day expiry: it can publish every package you can.
2. Build and push:

   ```bash
   docker buildx build --platform linux/amd64 --push -t ghcr.io/barrels-grenada/postgres-walg:18.7-walg3.0.10 infra/postgres/pitr
   ```

3. Read the digest:

   ```bash
   docker buildx imagetools inspect ghcr.io/barrels-grenada/postgres-walg:18.7-walg3.0.10 --format '{{.Manifest.Digest}}'
   ```

4. Test what you published, because every build picks up that day's Debian fixes:

   ```bash
   docker pull ghcr.io/barrels-grenada/postgres-walg@<digest>
   PITR_POSTGRES_IMAGE=ghcr.io/barrels-grenada/postgres-walg@<digest> infra/postgres/pitr/pitr-drill.sh
   ```

5. Approve it: a pull request that puts `ghcr.io/barrels-grenada/postgres-walg@<digest>` on its own line in [`scripts/production/recovery-image.txt`](../../scripts/production/recovery-image.txt), in place of the old one. That pull request scans the image: merge it only when the scan is green, after a clean security review. Like any other change, it reaches staging first and production with the next release.
6. End the access: `docker logout ghcr.io`, then [delete the token](https://github.com/settings/tokens).
7. A new package is private. In [the organisation's packages](https://github.com/orgs/barrels-grenada/packages) either make it public (it holds no secrets) or give this repository Read access, because the servers pull with the deploy's token.

## Local drill

```bash
docker build -t grenmet-pitr-postgres:local infra/postgres/pitr
infra/postgres/pitr/pitr-drill.sh
```

[`pitr-drill.sh`](../../infra/postgres/pitr/pitr-drill.sh) takes one to two minutes
once the image is built. It starts the real overlay with a throwaway S3 store and PGP key, takes a base
backup, writes one row before and one after a chosen time, takes a newer base backup,
then restores to that time with a read-only key. It fails unless only the first row is
there. It puts another timeline into the archive and restores twice more: a restore must ignore
that timeline, and must follow it once `recovery_target_timeline` is left out. The base backups come from the [weekly script](#weekly-base-backup); the drill also
makes one fail, runs one while nothing is archived, damages data pages and takes one by hand,
and expects the health check to report each. It runs `wal-g wal-verify integrity`, checks that `walg-archive.sh` accepts a
refused write only when the stored copy is that same segment, adds a file to a base backup's
folder and then replaces one, which must each stop the restore. It makes the server forget its
oldest base backup, then deletes a data file of that one, which the next run must report. It switches recovery off and
on again to see the gap reported, puts a restored copy in the server's place, and restores again
from a base backup of that one. After any
change to the image, the overlay or these scripts, build the image again and run it.
CI does not run the drill; it runs [`pitr-recovery.test.mjs`](../../scripts/guardrails/pitr-recovery.test.mjs), which
checks the same scripts against stand-ins for PostgreSQL and WAL-G.

It does not prove R2, the bucket lock, how a backlog drains after an outage, that 768 MB is
enough under load, or how long a server takes.

## Config in the repository

- `infra/docker/docker-compose.pitr.yml`: overlay that swaps the db image, turns on `archive_mode` and sets `archive_command`. `core.sh` loads it when [the switch](#the-switch) is on.
- `infra/postgres/pitr/pitr-env.sh`: builds the archive prefix `<base>/<generation>/<system identifier>`; source it (`. /opt/grenmet/pitr/pitr-env.sh`) before any manual `wal-g` command. The identifier does **not** make a restore a new cluster: `backup-fetch` copies `pg_control`, so a restored copy has its source's identifier. The **generation** (`PITR_WALG_GENERATION`: `g1`, then `g2`, ...) is what separates them. Raise it whenever a restore or a volume swap goes into production, and take a base backup first under the new prefix. Never enable the overlay on an older copy of a volume, and never point two clusters at one prefix.
- `infra/postgres/pitr/walg-archive.sh`: the `archive_command`. It switches off WAL-G's background uploads. With them, WAL-G marks the next segments on the data volume as uploaded and later answers "done" without asking the store. On a volume that was put back, or in a new generation, such a segment would be stored nowhere (seen with v3.0.10, 21 Dec 2026).
- `infra/postgres/pitr/pitr-health.sh`: the health check.
- `infra/postgres/pitr/pitr-base-backup.sh`: the [weekly base backup](#weekly-base-backup).
- `infra/postgres/pitr/pitr-fetch.sh`: fetches a base backup for a [restore](#restore-to-a-timestamp-staging-test-procedure), checks its folder and its settings, and writes the settings of the restore.

Settings (names only; values go in the environment's variables and secrets, never in Git). The image is not one of them: it comes from [`recovery-image.txt`](../../scripts/production/recovery-image.txt).

| Variable | Meaning |
| --- | --- |
| `PITR_ENABLED` | The switch: `true` or `false`, unset is off |
| `PITR_WALG_S3_PREFIX` | Base prefix `s3://<bucket>/<environment>/pitr`. `pitr-env.sh` appends the generation and the system identifier: `<environment>/pitr/<generation>/<sysid>/` |
| `PITR_WALG_GENERATION` | `g1` first; a new value after any restore or volume swap goes into production |
| `PITR_R2_ENDPOINT` | `https://<account id>.r2.cloudflarestorage.com` |
| `PITR_R2_ACCESS_KEY_ID`, `PITR_R2_SECRET_ACCESS_KEY` | Key pair of the db host's token (secret) |
| `PITR_WALG_PGP_PUBLIC_KEY` | Armored PGP **public** key, newlines as `\n`. Not secret, but store it as a secret, so a wrong paste never shows in a log. The private half stays offline with the owner and is only supplied to a restore or drill |

## Cloudflare details

1. Create the R2 buckets at [R2 overview](https://dash.cloudflare.com/?to=/:account/r2/overview), Create bucket: `grenmet-pitr-staging` and `grenmet-pitr-production`. Public access off. Add no lifecycle (expiration) rule: an expiry on `pitr/` would delete WAL that base backups need. Keep the default rule that ends unfinished uploads after 7 days.
2. Bucket lock (bucket, Settings, Bucket lock rules, Add rule): prefix `<environment>/pitr/`, retain for **28 days**. This stops anyone with the host token from deleting or overwriting archives younger than 28 days. It is a lock, not an expiry: nothing is deleted by it. 28 days is shorter than the 5-week (35-day) base backup window, so `wal-g delete` can still trim the oldest backups. Per Cloudflare's [bucket lock documentation](https://developers.cloudflare.com/r2/buckets/bucket-locks/), a lock blocks deleting and overwriting any object under the rule, whatever its content. PGP output differs on every push, so pushing a segment twice is always refused; `walg-archive.sh` therefore treats a segment already in the bucket as archived, unless the stored copy is older than the segment (see stuck archive below).
3. Create two tokens per bucket at [R2 API tokens](https://dash.cloudflare.com/?to=/:account/r2/api-tokens), Create API token, each scoped to that one bucket:
   - `pitr-<env>-host`: **Object Read & Write**. This goes on the db host. R2 has no write-only permission, and `wal-push` needs to read to check for duplicates, so this is the narrowest that works; the bucket lock above is what limits the damage.
   - `pitr-<env>-restore`: **Object Read only**. Used only by restores and drills; never stored on the host.
   Cloudflare shows each key id and secret once.
4. Retention runs in the [weekly script](#weekly-base-backup), right after the base backup, and only removes what is older than 35 days, so the lock never refuses it. WAL-G also keeps one small marker per base backup under `backup_reservations/` and [never removes it](https://github.com/wal-g/wal-g/blob/v3.0.10/docs/PostgreSQL.md): leave those alone.
5. Generate a **separate PGP key pair per environment** (staging and production never share one, so a staging drill never sees the production private key). On an offline machine, once per environment:

   ```bash
   gpg --quick-generate-key "grenmet pitr staging" default default never
   ```

   Keep `never`: a key that expires cannot be relied on to encrypt new backups. This prints the **public** key on one line, which is the value of `PITR_WALG_PGP_PUBLIC_KEY`; give engineering only this:

   ```bash
   gpg --armor --export "grenmet pitr staging" | awk '{printf "%s\\n", $0}'
   ```

   Keep each private key and passphrase offline, as with the dump key. A wrong public key does not show: every backup succeeds and none can be read, so production needs its own proof ([preconditions](#preconditions-for-enabling-production)).
6. Put the account id, the host token pair and the public key into the environment's secrets, never in chat or Git.

## The switch

`PITR_ENABLED=true` turns recovery on at the next deploy; unset, empty or `false` turns it
off, and any other value stops the deploy. Off, a deploy is the same as before the feature
existed, even with every other value filled in. The values come from GitHub through
[`deploy.yml`](../../.github/workflows/deploy.yml), which has to pass them (a separate change); a deploy that does not get them runs with recovery off. On,
a deploy:

1. **Checks all six values** ([`render-env.py`](../../scripts/production/render-env.py)) and
   stops before any change when one is missing or malformed. The prefix must name the
   environment being deployed, so staging cannot write to production's archive. A private
   key is refused.
2. **Loads the overlay**, so the database keeps the image and archiving across deploys.
3. **Accepts one image** besides the promoted ones: the digest in
   [`recovery-image.txt`](../../scripts/production/recovery-image.txt). No setting can choose
   another. It must also be built on the image in `CORE_POSTGRES_IMAGE` (a label in the image
   says which). `CORE_POSTGRES_IMAGE` is not used while recovery is on, so an update there alone
   stops every deploy with a clear message: publish a new recovery image and change both together.
4. **Runs the health check at the end** and shows the answer in the run summary. It only warns.

Rules:

- **Enter the values on the environment**, `staging` or `production`, never on the repository or
  the organisation, where the other environment and other workflows would get them too.
- **When both environments have them**, move their names from `pending` to `shared` in
  [`environment-settings.json`](../../scripts/ci/environment-settings.json), so the drift check
  reports one that disappears. The names are there once `deploy.yml` passes the values.
- **Every time recovery is switched on again, raise `PITR_WALG_GENERATION` and take a base
  backup.** What was written in between is stored nowhere. A restore from an older base backup
  would stop at that gap, and the health check reports it as "WAL is missing".
- **Before a rollback with recovery on, look at that release's `recovery-image.txt`**
  (`git show <release tag>:scripts/production/recovery-image.txt`). A rollback brings back that
  release's file, and with it the image approved then; the switch and the other values stay
  today's. When no image was approved yet, or it was built on another base than today's
  `CORE_POSTGRES_IMAGE`, the rollback stops before it touches a running service. Then set
  `PITR_ENABLED` to `false`, roll back, and switch on again later with a new generation. Setting
  `CORE_POSTGRES_IMAGE` back to that image's base keeps recovery on, but do that only when both
  bases have the same PostgreSQL version and the same C library.
- **Rolling back to a release from before the switch existed turns recovery off.** Treat it
  like switching off.
- **The database does not start with recovery on:** set `PITR_ENABLED` to `false` and deploy.
  No automatic rollback runs for this failure: that needs a deploy that failed only in the checks
  after the start.
- **Switch recovery off before a PostgreSQL major upgrade.** The
  [upgrade script](../../scripts/production/postgres-major-upgrade.sh) starts the database
  without the overlay, so it refuses to run while recovery is on.

### Still missing

1. The timer of the [weekly base backup](#weekly-base-backup) on each server: the owner
   installs it by hand, once recovery runs there.
2. A check every 5 minutes ([production precondition 2](#preconditions-for-enabling-production)).
   The [daily check](#verify-health-check) exists.

## Preconditions for enabling production

Do not switch production on until 1, 2, 3, 5, 6 and 8 are true (staging may run without 2 and 3 while drilling). Points 4 and 7 need the production archive running: do 7 straight after the connection check ([Enable, step 3](#enable-staging-first)) and 4 after the first base backup. Until both pass, production recovery is not proven: keep relying on the nightly dumps.

1. A full staging drill has passed and its RTO is recorded, and production runs PostgreSQL 18.
2. Alerting is wired on `pitr-health.sh` (every 5 minutes, failure alerts the owner's channel). Alert wiring in a workflow is a `.github` change and needs a clean security review. A host timer that posts to the existing alert channel is the alternative.
3. The disk check is live: a failing archive keeps every WAL segment on disk, a full disk makes PostgreSQL PANIC and stops the whole site. With `archive_timeout=300` and steady writes that is at least 4.6 GB a day. `pitr-health.sh` alerts at 2 GB in `pg_wal` or under 20% free; confirm those limits suit the production volume before enabling.
4. The owner has opened a production backup with the production private key: after the first production base backup, `pitr-fetch.sh` and one `wal-g wal-fetch`, off the server. Then delete the container, the volume and the secrets file. Repeat it with the [monthly decrypt test](restore-drill.md).
5. The production recovery procedure is written and rehearsed. The [outline below](#restore-to-a-timestamp-staging-test-procedure) does not say how the restored volume reaches the core host without the private key, which volume name to use, or when to raise the generation.
6. The production bucket's lock rule has been read back, because a mistyped prefix protects nothing and shows no error: in the bucket's Settings, or with `npx wrangler r2 bucket lock list grenmet-pitr-production`. Its prefix and 28 days match [Cloudflare details](#cloudflare-details).
7. The lock test ([pass criterion 5](#restore-to-a-timestamp-staging-test-procedure)) has passed on production's container. If it fails, correct the rule and run it again before relying on the archive; a rule also protects objects that are already there.
8. The release that runs in production, and the image it names, hold the folder check of a restore ([`pitr-fetch.sh`](../../infra/postgres/pitr/pitr-fetch.sh)).

## Enable (staging first)

The commands name staging's container, `grenmet-staging-db-1`. In production it is
`grenmet-db-1`, and the service in step 4 is `grenmet-base-backup@production`, which picks the
database and the lock.

1. Check that `deploy.yml` passes the values, and what is [still missing](#still-missing) for this environment. Do not start the overlay by hand: a deploy deletes its secrets file when it ends, and the next one undoes the change.
2. Check that `recovery-image.txt` holds the digest you tested. Add the `PITR_*` values, set `PITR_ENABLED` to `true` and deploy. The run warns that there is no base backup yet; step 4 takes it. PostgreSQL restarts once (about a minute; `archive_mode` needs a restart). Do it in a quiet window; production with the owner present, after a fresh dump.
3. Prove the R2 connection first. This must answer within seconds; zero retries makes a
   certificate or key problem show as an error instead of a hang:

```bash
docker exec -e WALG_S3_MAX_RETRIES=0 grenmet-staging-db-1 sh -c '. /opt/grenmet/pitr/pitr-env.sh && timeout 30 wal-g st ls'
```

   If listing works but a push is refused with a checksum or chunked-upload error, set
   `AWS_REQUEST_CHECKSUM_CALCULATION=WHEN_REQUIRED` (a [WAL-G setting](https://github.com/wal-g/wal-g/blob/v3.0.10/docs/STORAGES.md)) in the overlay. Not needed locally; not tried on R2.

4. Take the first base backup. First a dry run, which changes nothing:

```bash
docker exec -u postgres grenmet-staging-db-1 sh /opt/grenmet/pitr/pitr-base-backup.sh
```

   Then [install the timer](#install-the-timer): the first start of its service takes the base
   backup, under the lock that deploys use. Then check:

```bash
docker exec grenmet-staging-db-1 psql -c "select pg_switch_wal()"
docker exec -u postgres grenmet-staging-db-1 sh /opt/grenmet/pitr/pitr-health.sh
docker exec grenmet-staging-db-1 sh -c '. /opt/grenmet/pitr/pitr-env.sh && wal-g st stat "wal_005/$(wal-g st ls wal_005/ | awk "END{print \$7}")"'
```

   The last command asks R2 for one stored segment, as the archive script does after a
   refused push. Its 7th column must be that segment's name; a version id after it is fine.

5. Turn on the daily alert, once `main` has this code: add `pitr` to the environment's
   `MONITORING_BACKUP_KINDS` ([daily monitoring](launch-monitoring-inputs.md)).

## Weekly base backup

[`pitr-base-backup.sh`](../../infra/postgres/pitr/pitr-base-backup.sh) is in the recovery image.
Without `--confirm` it is a dry run: it asks the database and the bucket, says what it would
back up and remove, and changes nothing. With `--confirm` it:

1. takes a base backup, which counts as finished only once the WAL it needs is archived too
   (PostgreSQL waits for that), and has WAL-G compare every page with its checksum (`--verify`),
   so PostgreSQL's `data_checksums` must be on;
2. stops if the bucket does not list the new base backup, if a page is damaged, if a restore
   would refuse its [folder](#when-the-folder-check-stops), or if the bucket lists one that
   this server did not make;
3. stops if the oldest base backup that has to exist is not in the bucket any more, if this
   server does not remember [which one that is](#name-the-oldest-one), or if a
   restore would now refuse its [folder](#when-the-folder-check-stops). It compares that folder in
   every run, also when nothing is old enough to be removed;
4. removes what no restore to the last 35 days needs. It keeps the newest good base backup from
   before those 35 days, because a restore to the first of them starts there. Extra backups on
   one day push nothing out, and a damaged or unchecked one never counts. The ages come from the
   bucket's clock, so a wrong clock on the server cannot make a new backup look old;
5. leaves its result in `/var/lib/postgresql/pitr-base-backup`, beside the data. The
   [health check](#verify-health-check) reports every result but a finished one, so a failure
   shows in the daily alert the same morning, and as a warning in the next deploy. A run that
   never started shows after 8 days.

It also keeps a list of the base backups it made in `/var/lib/postgresql/pitr-base-backups`:
`made` once one exists, `good` once its pages and its folder are checked. A restore starts only
from one that is `good` there, and needs the time on that line. In
`/var/lib/postgresql/pitr-base-backup-oldest` it remembers the oldest one that has to stay, so that
the run and the health check notice when that one is gone.

**Every Monday, copy the list to another place,** because it goes with the server. The base backup
runs on Sunday, so a copy is never more than a week behind. Do it after one by hand too. Run this
on your own computer, not on the server and not in a workflow, and keep the last five copies there.
The first line is the database's user name, which a restore needs too. The list holds names and
times, no secrets. The private key stays offline and is not needed:

```bash
ssh <server> 'docker exec grenmet-staging-db-1 printenv POSTGRES_USER && docker exec grenmet-staging-db-1 cat /var/lib/postgresql/pitr-base-backups' > "pitr-base-backups-staging-$(date -u +%Y%m%d)"
```

The last line of the copy has to end with `good` and be from that Sunday. If not, look at the
[failed run](#when-it-failed).

**By hand, start the service**, never the script with `--confirm`:
`sudo systemctl start grenmet-base-backup@staging.service`. The service takes the same lock as a
deploy, so a deploy cannot restart the database halfway. The script itself only makes sure that
no other base backup is running.

**An old generation is never removed by itself.** After `PITR_WALG_GENERATION` was raised, for
example from `g1` to `g2`, the run sees only `g2`. Everything under `g1` stays and costs storage. It
is also the only way back to a time before the first base backup of `g2`, so it has to stay until
that one is more than 35 days old. By then the bucket's lock on it has ended too. After that the
owner decides whether it goes, and deletes its folder in the Cloudflare dashboard. Nobody lifts the
lock for it, and no command here does it.

**Nothing checks the old generation any more:** the weekly run and the health check see only the
new one. So check each `good` base backup of the old one by hand, right after the change and then
once a month until it goes. The name and the time are on the server's list. This compares its
files, not the archived log after it:

```bash
docker exec -u postgres -e PITR_WALG_GENERATION=g1 grenmet-staging-db-1 sh -c '. /opt/grenmet/pitr/pitr-env.sh && sh /opt/grenmet/pitr/pitr-fetch.sh --check <name> <its time on the list>'
```

**How often.** The [PostgreSQL 18 manual](https://www.postgresql.org/docs/18/continuous-archiving.html#BACKUP-BASE-BACKUP)
gives no number: choose the interval by the storage the WAL takes, and by how long you accept
for replaying it. A quiet database here writes at most 2,016 segments a week
(`archive_timeout=300`). In a local restore on 22 December 2026, 400 nearly empty segments
added about 9 seconds, so a quiet week takes under a minute. A real bucket is slower: at half
a second a segment, a guess until the staging drill measures it, a week takes 17 minutes. That
is well inside the [internal target of 2 hours](../infrastructure.md), so weekly is enough to
start with. A busy database writes more, and full segments take longer. For a shorter recovery,
change `OnCalendar` in the timer to daily: retention goes by age, so nothing else changes.

**Why not `wal-g delete retain FULL 5`.** It counts backups, so a few taken by hand on one day
would remove the older ones that the window still needs. The
[WAL-G manual](https://github.com/wal-g/wal-g/blob/v3.0.10/docs/PostgreSQL.md#delete-retention-ordering-and---use-sentinel-time)
also asks for a dry run first, which the script has. It adds `--use-sentinel-time` for a bucket
path that holds backups of several clusters. Here each cluster and each generation has its own
path, and that option would order backups by the server's clock, so the script leaves it out:
WAL-G then goes by the names, which follow the log.

### Install the timer

Nothing installs it by itself, and no deploy starts it. On the server, as a user with `sudo`,
with `<commit>` the full 40-character commit of the release that runs there (a tag can move):

```bash
cd "$(mktemp -d)"
```

```bash
for f in service timer; do curl -fsSLO "https://raw.githubusercontent.com/barrels-grenada/grenmet/<commit>/infra/postgres/systemd/grenmet-base-backup@.$f"; done
```

Read both files before you install them:

```bash
cat grenmet-base-backup@.service grenmet-base-backup@.timer
```

```bash
sudo install -m 0644 grenmet-base-backup@.service grenmet-base-backup@.timer /etc/systemd/system/
```

Check that `User=` in the service is the user that runs the deploys (`ps -o user= -C Runner.Listener`),
and that `id <that user>` lists the group `docker`. Then run it once and read what it said:

```bash
sudo systemctl daemon-reload && sudo systemctl start grenmet-base-backup@staging.service
```

```bash
journalctl -u grenmet-base-backup@staging.service -n 40
```

Only when that worked, switch the timer on:

```bash
sudo systemctl enable --now grenmet-base-backup@staging.timer
```

In production the name is `grenmet-base-backup@production`. It waits up to 30 minutes for a deploy
to finish, and a deploy waits for it. Before recovery is switched off, stop the timer:
`sudo systemctl disable --now grenmet-base-backup@staging.timer`.

### When it failed

`journalctl -u grenmet-base-backup@staging.service` names the step:

| Step | What to do |
| --- | --- |
| `settings` | `archive_mode is not on`: the database runs without the recovery overlay, or did not answer; see [the switch](#the-switch). `data_checksums is not on`: switch it on with [`pg_checksums`](https://www.postgresql.org/docs/18/app-pgchecksums.html) while the database is stopped, in a quiet window |
| `bucket`, `listing` | The bucket refused or did not answer: run the connection check of [Enable, step 3](#enable-staging-first) |
| `push` | The same check first. If the journal says that the name was already taken, go on as in the last sentence of `unknown`. Otherwise look at the archive: a base backup also fails when its WAL is not archived within 5 minutes ([stuck archive](#stuck-archive-wal-growing-health-check-failing)) |
| `pages` | Start the service again first: a page that was being written during the copy can look damaged. If it fails again, look for `invalid page` in the database's log and check with [`pg_amcheck`](https://www.postgresql.org/docs/18/app-pgamcheck.html); restore to before the damage if it is real. Nothing older was removed, and this backup never replaces a good one. WAL-G also counts the pages of an unlogged table as damaged; the platform has none |
| `folder` | A restore would refuse this base backup, so it is not `good`, and nothing older was removed. If the line above says `more than the ... that this check reads`, the database has outgrown the check: raise `MAX_RECORD_BYTES` in [`pitr-fetch.sh`](../../infra/postgres/pitr/pitr-fetch.sh), which needs a new image. If the line above says `later than the server's list says`, the server's clock is behind the store's; `long before the server's list says` means ahead of it: correct it. Then start the service again. If the only lines say that `metadata.json`, `files_metadata.json` or both are `newer than the finish marker`, start it again too. If any other line says `is not in the backup's record` or `is newer than the finish marker`, do what `unknown` says for a backup that is not ours. If the next one fails here too, tell the owner |
| `unknown` | The bucket lists a base backup that this server did not make. The new one is good, and nothing was removed. First check whether it is [one of ours](#one-of-ours-that-is-not-on-the-list). If not, treat the bucket's token as leaked: replace it, raise `PITR_WALG_GENERATION` and take a new base backup ([stuck archive](#stuck-archive-wal-growing-health-check-failing), point 5) |
| `oldest` | The new backup is good, and nothing was removed. If the line above says `does not remember the oldest`, [name it](#name-the-oldest-one). If it says `is not in the bucket, but has to be`, see [The oldest one is gone](#the-oldest-one-is-gone). If it says `"" is not a time`, that one is not `good` on the server's list: see [One of ours that is not on the list](#one-of-ours-that-is-not-on-the-list). Otherwise the base backup that a restore to the start of the 35 days needs would now be refused; the lines above name it and say why. If they say that the store did not answer, start the service again. If not, tell the owner, do what `unknown` says for a backup that is not ours, and then what [The oldest one is gone](#the-oldest-one-is-gone) says. This step fails every time until then |
| `retention` | The new backup is good, but old ones could not be removed. If the bucket answers `ObjectLockedByBucketPolicy`, compare the lock rule with [28 days](#cloudflare-details) |
| No step | The lock was not free for 30 minutes, or the container was not running. The alert shows this only after 8 days, because the script never ran. `another base backup is still running`: stopping the service does not stop the run in the container. It ends by itself within 30 minutes |

Then start the service again. The next good run clears the alert.

### The oldest one is gone

Either it is not in the bucket any more, or it is still listed and a restore would refuse it,
because one of its files is gone or changed. In both cases a restore can go back less far than 35
days, and the bucket itself does not show it. So the weekly run fails until somebody has looked,
and the health check reports that. The script never removes this backup, so find out what did.

1. [List the base backups](#one-of-ours-that-is-not-on-the-list). The oldest **other** one that is
   `good` on the server's list is the earliest start that is left. Write its time down, tell the
   owner, and keep the [nightly dumps](restore-drill.md) from before it for as long as those days
   matter.
2. Look for the cause: the bucket's lock rule and its lifecycle rules
   ([Cloudflare details](#cloudflare-details)), and who has a token that can delete. When nobody of
   us did it, treat the token as leaked, as `unknown` says above.
3. Only then take `good` away from it with this command and the name that the run gave, so that
   nobody restores from it. Its line stays, as `made`: it is still one of ours.

   ```bash
   docker exec -u postgres grenmet-staging-db-1 sh -c 'sed -i "s/ <name> good\$/ <name> made/" /var/lib/postgresql/pitr-base-backups'
   ```

4. [Name](#name-the-oldest-one) the one from point 1 instead, and start the service.

### Name the oldest one

The bucket does not show that a base backup is gone, so the server remembers the oldest one that
has to be there. By itself it only goes on to a newer one that is old enough. When it remembers
none and the bucket has others than the new one, it cannot know what is missing, and every run
fails with `does not remember the oldest` until somebody has looked. That happens when the record
was lost, or when the very first run left one that is not good.

1. On the server's list find the newest `good` one from more than 35 days ago, or the first `good`
   one when none is that old.
2. That one and every later `good` one has to be [in the bucket](#one-of-ours-that-is-not-on-the-list).
   If one is not, do points 1 to 3 of [The oldest one is gone](#the-oldest-one-is-gone) for it.
3. Name the oldest of them that is there, and start the service. It compares the files of that one:

```bash
docker exec -u postgres grenmet-staging-db-1 sh -c '. /opt/grenmet/pitr/pitr-env.sh && echo "<name> $gen/$sysid" >"$PITR_BASE_BACKUP_OLDEST"'
```

### One of ours that is not on the list

This shows the names and times in the bucket:

```bash
docker exec -u postgres grenmet-staging-db-1 sh -c '. /opt/grenmet/pitr/pitr-env.sh && wal-g backup-list'
```

A base backup of ours can be missing from the server's list in three ways:

- somebody here made it by hand with WAL-G (take base backups only with the service);
- a run was killed just after it reached the bucket: its time matches a run in the journal
  that did not finish. If the journal says that the name was already taken, it is not ours;
- the list itself was lost: then every one is unknown.

A real name is `base_` and 24 characters from `0-9` and `A-F`. Never paste anything else into a
command: it is not ours. Ask the person who made one by hand, because adding a name silences
the alert.

**One is `good` only when a record outside the bucket says so.** The same record gives its time,
which every later check compares. There are three such records:

1. **The last [Monday copy](#weekly-base-backup).** Put it back without its first line, from the
   computer that has it:

   ```bash
   tail -n +2 <copy> | ssh <server> "docker exec -i -u postgres grenmet-staging-db-1 sh -c 'cat >>/var/lib/postgresql/pitr-base-backups'"
   ```

2. **The journal of the server,** for those made since. Every good one left its line there:

   ```bash
   journalctl -u grenmet-base-backup@staging.service -o cat | grep -E '^20[^ ]+Z base_[0-9A-F]{24} good$' | docker exec -i -u postgres grenmet-staging-db-1 sh -c 'cat >>/var/lib/postgresql/pitr-base-backups'
   ```

3. **The run summary of a deploy on GitHub:** `PITR healthy: ... newest base backup <time>`. The
   health check says that only after a finished run, when the newest one is good. In the bucket
   it is the one with that time. A line with `PITR in progress` names none: a run was not
   finished, or was killed.

This adds one line by hand. Write `good` with the time from such a record. Without a record write
`made`, with any time. Such a one is never kept and never restored from, and goes once a newer
good one is older than 35 days:

```bash
docker exec -u postgres grenmet-staging-db-1 sh -c 'echo "<time> <name> <good or made>" >>/var/lib/postgresql/pitr-base-backups'
```

When the name of the oldest one was lost too, [name it](#name-the-oldest-one). If the newest one is
not `good` now, the health check fails. Start the service: it makes and checks a new one.

### Leftovers

A base backup that was cut off leaves files that the weekly removal skips. When the bucket is
larger than expected and the health check reports no unknown base backup, look at what WAL-G
would remove from before the oldest base backup. Read that dry run, then run it again with
`--confirm`. The local drill does not cover this command:

```bash
docker exec grenmet-staging-db-1 sh -c '. /opt/grenmet/pitr/pitr-env.sh && wal-g delete garbage BACKUPS'
```

## Verify (health check)

`pitr-health.sh` fails when:

- `archive_mode` is off, the last archive attempt failed, or the newest archived WAL is older
  than 15 minutes;
- `pg_wal` or the disk is too full;
- there is no base backup from the last 8 days;
- the last [base backup](#weekly-base-backup) failed or was cut off, or the newest one in the
  bucket is not the last one this server made, or is not `good` on the server's list;
- the oldest base backup that has to exist [is gone](#the-oldest-one-is-gone) or is not `good` on
  the server's list, or this server does not remember [which one that is](#name-the-oldest-one);
- the bucket lists a base backup that this server did not make;
- WAL is missing between the oldest base backup and now (`wal-g wal-verify integrity`);
- a refused push was counted as [already archived](#already-archived) and nobody has looked at it yet.

It runs at the end of every deploy (a warning in the run summary) and once a day in
[Monitoring daily receipts](../../.github/workflows/monitoring-daily.yml), where the `pitr` backup
kind opens or updates the backups issue. That check also counts "no answer" as a failure, so it
notices a deploy that dropped recovery. Once a day is not enough for production: it still needs
the check every 5 minutes.

### Already archived

When R2 refuses a push, `walg-archive.sh` accepts the segment if that object is already there and
not older than the segment. That is right after a lost answer, and wrong if someone put another
object there. So it writes the time and the segment to `/var/lib/postgresql/pitr-already-archived`
on the data volume, and the health check fails until that file is deleted.

1. Read the file and the database log around those times. A network or R2 error just before means
   a lost answer.
2. If there is no such error, treat the object as suspect: raise `PITR_WALG_GENERATION`, take a base
   backup and replace the host token ([stuck archive](#stuck-archive-wal-growing-health-check-failing), point 5).
3. Then delete the record:

```bash
DB=grenmet-staging-db-1    # for production: DB=grenmet-db-1
docker exec "$DB" rm /var/lib/postgresql/pitr-already-archived
```

## Restore to a timestamp (staging test procedure)

Never restore over a live database to test. Use a throwaway container and volume
from the same image. Drills use the **read-only restore token** and the private key supplied for the run (`WALG_PGP_KEY` set to the private key, plus `WALG_PGP_KEY_PASSPHRASE` if set), keep **`archive_mode` off** (do not use the overlay; a restored cluster must never push into the production archive), and never get the host token:

Use a machine with Docker that is **not** a core host, because the private key must never reach one. Best is one you can wipe afterwards, or at least a user account nothing else runs under: any program of the same user can read the secrets, and a backup from a server someone broke into can carry settings that run commands with the key loaded. If the server was broken into, replace the key pair after the restore. Put these in a file only you can read (`chmod 600`), here `~/pitr-restore-secrets`:

| Name | Value |
| --- | --- |
| `AWS_ENDPOINT` | The R2 endpoint, as in `PITR_R2_ENDPOINT`. Without it WAL-G talks to Amazon |
| `AWS_REGION`, `AWS_S3_FORCE_PATH_STYLE` | `auto`, `true` |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | The **read-only** restore token |
| `WALG_PGP_KEY`, `WALG_PGP_KEY_PASSPHRASE` | The private key on one line, and its passphrase |

The owner writes the key's line on the computer that has the private key, and brings the file
over. For production the name is `grenmet pitr production`:

```bash
(umask 077; printf 'WALG_PGP_KEY=%s\n' "$(gpg --armor --export-secret-keys "grenmet pitr staging" | awk '{printf "%s\\n", $0}')" >> ~/pitr-restore-secrets)
```

`docker inspect` shows these values until the container is removed, so finish with the clean-up in step 6.

**Run every command of this section in bash.** The usual shell on a Mac stumbles over the comments
in them: type `bash` there first.

**Three values come from the server**, while its database container still runs. Set `DB` first:

```bash
DB=grenmet-staging-db-1    # for production: DB=grenmet-db-1
docker exec "$DB" sh -c '. /opt/grenmet/pitr/pitr-env.sh && echo "$WALG_S3_PREFIX"'   # the prefix
docker exec "$DB" grep ' good$' /var/lib/postgresql/pitr-base-backups                  # LISTED and BASE, in this order
docker exec "$DB" printenv POSTGRES_USER                                               # to look at the copy
```

When the server is lost, take the user name (its first line) and the list from the last [Monday copy](#weekly-base-backup), and put the prefix together: `<base>/<generation>/<source sysid>`, where the source cluster archived to. The identifier is what `pg_controldata <old PGDATA> | grep identifier` says on the old volume. Without that volume, list the base prefix with the read-only token (`WALG_S3_PREFIX=<base> wal-g st ls <generation>/`; each directory is a sysid).

**A base backup without a `good` line is not restored.** The bucket cannot say whether it ever
passed its checks. When the list is lost, look for the line in the
[other records](#one-of-ours-that-is-not-on-the-list): the Monday copy, the server's journal, the
last deploys on GitHub. If none has it, take an older one that has a line. It reaches the same time.
If there is none, use the [nightly dumps](restore-drill.md).

**No base backup from before the target?** The generation was raised since then. Use the one before it in the prefix, `g1` instead of `g2`.

Then on the machine for the restore, the image and the base backups that are there:

```bash
docker login ghcr.io                             # only while the image is private; token scope read:packages
export PITR_POSTGRES_IMAGE='ghcr.io/barrels-grenada/postgres-walg@<digest>'   # the line in scripts/production/recovery-image.txt
export WALG_S3_PREFIX='s3://<bucket>/<env>/pitr/<generation>/<source sysid>'
docker run --rm -e WALG_S3_PREFIX --env-file <(grep -v "^WALG_PGP_KEY" ~/pitr-restore-secrets) "$PITR_POSTGRES_IMAGE" wal-g backup-list   # needs no key
```

Choose the time and the base backup:

```bash
T='2026-12-21 01:15:00+00'       # target time, UTC: 20 December, 21:15 in Grenada
BASE=base_...                    # the newest one BEFORE T that is "good" on the server's list, not LATEST
LISTED='2026-12-20T03:04:05Z'    # the time on the same line
```

Now paste all of this at once. **It stops at the first error and starts nothing then:**

```bash
(
set -eu
# A copy from an earlier attempt would look like this one.
for kind in container volume; do
  if docker "$kind" inspect pitr-test >/dev/null 2>&1; then echo "STOP: a $kind named pitr-test is already there. Delete it first, see below"; exit 1; fi
done
docker volume create pitr-test
# Not wal-g backup-fetch: this checks the backup first, and writes the settings of the restore.
docker run --rm -e WALG_S3_PREFIX -v pitr-test:/var/lib/postgresql --env-file ~/pitr-restore-secrets \
  "$PITR_POSTGRES_IMAGE" sh /opt/grenmet/pitr/pitr-fetch.sh /var/lib/postgresql/18/docker "$BASE" "$LISTED" "$T"
docker run -d --name pitr-test -e WALG_S3_PREFIX -v pitr-test:/var/lib/postgresql --env-file ~/pitr-restore-secrets "$PITR_POSTGRES_IMAGE"
docker logs -f pitr-test    # wait for the LAST line below, then Ctrl+C
)
```

That it started does not prove the backup is safe: code stored in the database can also run commands.

The log says these, in this order. **After the first one the copy is not complete yet**, although it already answers:

1. `database system is ready to accept read-only connections`
2. `recovery stopping before commit of transaction ...`, with a time just after the target
3. `archive recovery complete`
4. `database system is ready to accept connections`

This must then print `f`, for finished. `t` means that it still replays:

```bash
docker exec pitr-test psql -U <POSTGRES_USER> -d postgres -Atc 'select pg_is_in_recovery()'
```

**Then take the settings of this restore out again.** A base backup of this database would carry them
along, and a later restore would find old ones beside its own:

```bash
docker exec pitr-test psql -U <POSTGRES_USER> -d postgres -c 'alter system reset restore_command' -c 'alter system reset recovery_target_time' -c 'alter system reset recovery_target_timeline' -c 'alter system reset recovery_target_action'
```

**To try again,** delete the copy with these two commands. Keep `~/pitr-restore-secrets`, which the
next attempt needs:

```bash
docker rm -f pitr-test
docker volume rm pitr-test
```

`FATAL: recovery ended before configured recovery target was reached` means one of two
things. The base backup is newer than the target: choose an older one. Or the archive ends
before the target: choose an earlier time, or wait for the next segment (at most 5
minutes). Then delete the copy and try again.

`recovery_target_timeline = current` keeps the restore on the timeline of its base backup, also
when the archive holds another one. PostgreSQL's own default is the newest timeline that it finds.

Pass criteria, all on staging:

1. Before the drill, insert a marker row (`create table pitr_marker(t timestamptz default now(), note text)`; insert one) and note the time `T1`; wait 2 minutes, insert a second row, note `T2`; wait for a WAL switch.
2. Restore with target `T1 + 1 minute`. The first row exists and the second does not.
3. Alembic revision matches the code head (as in [the restore drill](restore-drill.md)).
4. Record wall-clock time from the start of `pitr-fetch.sh` to ready: that is the RTO on that machine. Put it, the machine, the date and the run ID in this page's status line.
5. The bucket lock works. This writes a small test object, tries to overwrite and delete it, and lists it. Both attempts must be refused (R2 answers `ObjectLockedByBucketPolicy`), and the listing must still show it with its **first** time. It then stays for 28 days, which is harmless:

   ```bash
   docker exec -e WALG_S3_MAX_RETRIES=0 grenmet-staging-db-1 sh -c '. /opt/grenmet/pitr/pitr-env.sh && wal-g st put /etc/hostname lock-test && wal-g st ls | grep lock-test; sleep 5; wal-g st put -f /etc/hostname lock-test; wal-g st rm lock-test.zst; wal-g st ls | grep lock-test'
   ```

   Then start `grenmet-base-backup@staging.service` once: it must end without an error while the bucket's lock is on.
6. Clean up: `docker rm -f pitr-test && docker volume rm pitr-test`, delete `~/pitr-restore-secrets`, drop the marker table on staging, and if you logged in to pull the image, `docker logout ghcr.io` and delete that token.

Repeat from the oldest kept base backup, with a target just after it, once a month, matching the oldest-copy drill.

A real production recovery follows the same fetch. The order for the rest (stop, check, switch the
volume, deploy, the way back) is the one in [restore-live.md](restore-live.md), and no other. Its
script takes nightly dumps only and refuses while recovery is on, so this has to be added to it
first. Two things are special to recovery. Take the settings of the restore out before the switch,
as above. And the database is then on a new timeline: raise `PITR_WALG_GENERATION` ([why](#config-in-the-repository)) and take a new base
backup at once, before you rely on an older one.

### When the folder check stops

`pitr-fetch.sh` compares the backup's folder with what the backup recorded, before the download
and after it. When it stops, start nothing from that volume, and delete it, but not
`~/pitr-restore-secrets`, which the next attempt needs:

```bash
docker rm -f pitr-test
docker volume rm pitr-test
```

Its last line says which of three cases it is.

**`STOPPED by the error above`**: it could not tell. The connection failed, a time limit passed,
the disk is full, a value was mistyped or the volume was used before. Correct that and run it
again. The line above names the question that got no answer. After the download it asks up to
five times, so that one failed answer does not throw the download away. `more than the ... that
this check reads`: the backup's record has outgrown the limit; run it again with
`-e MAX_RECORD_BYTES=<more>` on the `docker run`, and raise the limit in the script.
`can run other commands than this restore's`: do not correct that. Show the owner the lines below
it, and restore from the next older base backup. If that one has them too, the server had them.
Only when the owner knows every line and none does harm, rename the folder `18/docker.unchecked` in
the volume to `18/docker`, and run the last two commands of the block by hand.

**`base_... was made with damaged pages`**: it was never `good` on the server's list. Restore from
the next older base backup, which reaches the same time.

**`the folder of base_... is not as the backup left it`**: do not fetch this backup in another
way.

1. If the only line above says `later than the server's list says` or `long before the server's
   list says`, compare `LISTED` with the list first, and run it again if it was mistyped.
2. Keep the output, tell the owner, and replace the bucket's token.
3. Restore from the next older base backup that is `good` on the server's list. It reaches the
   same time and only replays more WAL.
4. If no older one passes either, the owner can try to repair one. With the token replaced, lift
   the bucket's lock rule and open this backup's own folder, `basebackups_005/<backup>/`, in the
   Cloudflare dashboard, with its subfolder `tar_partitions/`. Delete only files there that were stored after
   `basebackups_005/<backup>_backup_stop_sentinel.json`, whatever the lines above name or cannot
   read. Never delete an older file, or one in another folder. Put the rule back,
   [test it](#restore-to-a-timestamp-staging-test-procedure) (pass criterion 5) and run the check
   again. If it still stops, this backup cannot be repaired: restore from the
   [nightly dumps](restore-drill.md).
5. Afterwards raise `PITR_WALG_GENERATION` and take a new base backup.

## Stuck archive (WAL growing, health check failing)

1. `psql -c "select last_archived_wal, last_failed_wal, last_failed_time, failed_count from pg_stat_archiver"` names the segment that fails. Read the db log for the `wal-g` error.
2. Credentials or network (expired or revoked host token, R2 outage): fix the cause. PostgreSQL retries by itself and the backlog uploads in order; check `pg_wal` shrinks.
3. Lock refusal (`ObjectLockedByBucketPolicy` on R2). The script treats the stored `<segment>.zst` as done only when it was uploaded after the local segment was written. So a refusal that persists means one of these:
   - **The log says the stored copy is older than the segment.** This database is a restored or rolled-back copy writing into its old archive.
   - The stored object has another name, or WAL-G's answer has another format.

   For both: raise `PITR_WALG_GENERATION` (this restarts the db), which gives an empty prefix where the waiting segments upload, **then** take a base backup. A base backup alone does not help: PostgreSQL archives in order, so its own WAL waits behind the stuck segment. Recovery to times before the new base backup uses the old generation, up to its last good segment. Do not delete under the lock or in `pg_wal`.
4. Disk close to full before it clears: stop the bleeding in this order, free unrelated space first; as a last resort turn `archive_mode` off (restart) to let PostgreSQL recycle WAL. This breaks the PITR chain: record the gap here, then switch it on again with a **new generation** (restart) **first** and only then take the new base backup, so the backup is followed by archived WAL.
5. `wal-g st ls wal_005/` lists archived segments. The script asks for the one object `wal_005/<segment>.zst` (`wal-g st stat`), which the local drill confirms for WAL-G v3.0.10. The answer shows the object's last-modified time, which the script compares with the local segment file. It cannot see a damaged object, a second server writing to the same prefix at the same time, or junk that someone with the host's token stored under a segment's name just before the segment was written. So treat `already archived` in the db log outside a network or R2 problem as suspect: take a base backup under a new generation and replace the token.

## Cost and limits

R2 storage is billed per GB-month with no egress charge; at the current database size
six or seven base backups plus WAL is expected to stay in the free tier or a few dollars a
month (confirm with the first week's bucket size). Archiving adds a small write load.
PostgreSQL and WAL-G share the db container's 768 MB, so the overlay keeps WAL-G to two
upload streams. Watch `docker stats` in staging. Production adds
a load that staging does not have: twice a day `backup-database.yml` restores dumps inside
this container to check them, which sends those whole databases through WAL.
Do not archive during a major version upgrade: the upgrade script and the PITR
timeline both assume one cluster, so take a new base backup after the upgrade.
