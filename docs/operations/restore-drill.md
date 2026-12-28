# Restore drill

**Status:** Passed against the production backup. Run 41789991594 (2026-11-04) succeeded: the restore step took about 1.5 minutes and the whole run 1 minute 57 seconds. Run 42679143332 (2026-11-09) passed end to end and closed [#926](https://github.com/barrels-grenada/grenmet/issues/926). Runs twice a month, the 1st (newest set) and the 15th (oldest kept set) (see Schedule below); the scheduled runs of 1 and 15 December 2026 succeeded; the application check (`api_check`) has not been run.  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-26

Proves that the latest off-host backups rebuild every core database and match the
code, and once a month that the oldest backup set still kept restores too, so the whole
retention window is usable ([#1416](https://github.com/barrels-grenada/grenmet/issues/1416)). Decision and rationale: [ADR-0021](../adr/0021-timed-recovery-drill.md). The
workflow is `.github/workflows/restore-drill.yml`; the logic is
`scripts/production/restore-drill.py`.

## What it checks

1. Downloads one backup set from Spaces with a read-only credential: the newest
   (default) or the oldest still kept (`--pick oldest`, see below). Production has two
   sources and the drill looks at both: the scheduled backup's
   `production/YYYY/MM/DD/<database>_<timestamp>.dump.age` objects, and the
   `backup-core.py` sets under `production/core/`, which only a hand-run core backup
   writes. Staging has core sets only. Dumps must be encrypted, except in an `oldest` set
   from before encryption (see "Encrypted backups"). The size of the whole set is checked
   before the first dump is downloaded (see "Download limit"). The newest set must be 24 hours old or newer and hold every required database
   (`app_prod`, `wxwatch`, `wxproducts`, `janitorial`, `transport`, `eregister`); extra
   ones such as the CMS are restored too.
2. Restores each into a throwaway PostgreSQL container whose data lives in tmpfs, so
   nothing is written to disk. The drill mounts a tmpfs at every path the image declares
   as a volume (`/var/lib/postgresql/data` for 17, `/var/lib/postgresql` for 18) and
   fails if any mount of the container is backed by disk, because Docker would
   otherwise create an anonymous on-disk volume there. The container has no network and
   fixed memory, CPU, process and disk limits (see "Database limits"). It never connects to a
   live database.
3. Compares each database's Alembic revision with the head in the code of the latest
   release (the oldest set only needs a recorded revision), and checks that every
   database restored with data and meets the row floors.
4. Records time per phase and fails if the total exceeds 2 hours. A drill that hangs is
   stopped much earlier (see "Time limits and cleanup").
5. Always removes the container and the downloaded dumps, and fails if it cannot. The log
   and the result file hold table names, row counts and timings only, never row contents.

## Encrypted backups

Since [#2356](https://github.com/barrels-grenada/grenmet/issues/2356) every off-site
dump is encrypted with age to the public recipient in `infra/backups/age-recipients.txt`
(objects `<database>_<timestamp>.dump.age`, `<database>.dump.age` in core batches). The
private key is held offline by the owner and is never in CI, so the drill cannot decrypt.

What the scheduled drill now verifies, per database: the newest or oldest object exists and
is fresh, was downloaded, and begins with the age header addressed to an X25519 key (a
real age file, not a plaintext dump). It then reports "Encrypted, not restored" and starts
no database. It does **not** prove the data restores or that the key opens it.

`newest` accepts encrypted dumps only: a plaintext `.dump` in a fresh core set, or in any
nightly folder it reads, fails the drill with "Backup is not encrypted". `oldest` still
restores a plaintext set that the bucket received before 14 December 2026. The last
plaintext nightly dump is from 12 December, and the last core set that can be plaintext is
from 13 December. Under the 30-day rule both are gone by about 14 January 2027, so the 15
January drill should find only encrypted sets. After that, `ENCRYPTED_SINCE` and the
plaintext branch in `restore-drill.py` can be removed. With `--source-dir` the file's
modification time counts as the upload time; `aws s3 cp` keeps it.

To restore for real, or to run the full drill (owner, on a machine that holds the key),
see [manual bucket drills](#manual-bucket-drills) before using the bucket command below.

```bash
# Decrypt one object (never leave the plaintext on a shared disk)
age -d -i /path/on/the/medium/age-key.txt -o app_prod.dump app_prod_20261210_020000.dump.age
# Then restore as before (isolated host only)
RESTORE_CONTAINER=grenmet-restore-1 scripts/production/restore-core.sh app_prod.dump
# Or run the whole drill: it decrypts with the key file and restores in the throwaway database
python3 scripts/production/restore-drill.py production --heads heads.json --age-identity /path/on/the/medium/age-key.txt
```

**Monthly manual decrypt test (owner):** after the scheduled drill on the 1st or the 15th. It
takes about 10 minutes, and no file is written.

**The key file stays on its offline medium.** Use it only from there: never save it on the laptop
or in a synced folder (OneDrive, iCloud and the like), and never open it or copy its text. Never
send the key file, its text or the backup to anyone, an AI agent included.

1. Open <https://cloud.digitalocean.com/spaces>, **Buckets**, `grenmet-backups`, **Files**, then the folders `production`, year, month and the highest day.
2. Find the file `app_prod_<date>_<time>.dump.age` with the highest number, click **…** beside it, then **Download** (into the Windows Downloads folder).
3. Only what is needed runs while the key is connected, so open these steps on your phone. Close every agent session and every other program of this account, in Windows and in Ubuntu (WSL). Timers, background services and background agents count: `systemctl --user stop '*.timer'` stops the timers, `systemctl --user list-units --type=service` names the services, and `ps -u "$USER" -o pid,etime,args` shows what is left. `systemd`, `dbus` and the shell itself may stay. A user account nothing else runs under is better still, or a computer you can wipe afterwards.
4. In Ubuntu, fetch the published branch and run the script as it is there, not the one in the working copy:

   ```bash
   git -C ~/grenmet fetch origin dev && bash <(git -C ~/grenmet show origin/dev:scripts/production/test-backup-key.sh)
   ```

   If your Downloads folder is somewhere else, for example in OneDrive, use the same line with the path of the backup in quotes at its end:

   ```bash
   git -C ~/grenmet fetch origin dev && bash <(git -C ~/grenmet show origin/dev:scripts/production/test-backup-key.sh) 'C:\Users\<name>\OneDrive\Downloads\<file>'
   ```

5. When it asks for the key file, connect the medium, drag the file from there into the window and press Enter. Nothing shows while you do. If the key file has a passphrase, type it when it asks.
6. `PASSED: <n> tables, <n> rows`: put the line that it prints in the [practice record](run-it-alone.md#practice-record), in place of the row with the same name. If a number is much lower than the last time, raise it. The first time, run it once with each copy of the key.
7. No `PASSED` line, whatever else you see, means it did not pass. `FAILED: ...`: do what that line says. The script takes the newest backup in Downloads, so delete that one before you try the backup of the day before; after a change of key, a backup from before the change needs the old key. If you ask for help, share only the `FAILED` line. If the other copy of the key, a new download and the backup of the day before all fail, the backups are unreadable: stop and raise it at once.
8. At the end, also after `FAILED`: take the medium out and delete the download. Then run `wsl --shutdown` in PowerShell: the next start of Ubuntu brings the timers back.

`PASSED` proves that this copy of the key opens this file, that nothing of the file is missing, that
it is a dump of `app_prod`, and that every table and row in it can be read. It does not prove that
the other copy of the key works, that the data is right, who made the file, or that a database can
be built from it: the nightly backup job tries that before it encrypts the file. The date comes from
the file's name.

**If the text of the key was shown or pasted anywhere by mistake,** treat the key as exposed and act
at once:

1. Clear it everywhere it was. That limits who can still find it; it does not make the key safe again.
   - **Ubuntu window:** run `history -c && history -w`, then close it.
   - **PowerShell window:** run `Remove-Item (Get-PSReadLineOption).HistorySavePath`, then close it.
   - **Clipboard:** **Windows+V**, then **Clear all**. Pinned items stay, so delete those one by one.
   - **Chat or agent session:** delete the conversation, and the copy that an agent keeps on the computer (`~/.claude/projects`, `~/.codex/sessions`).
   - **Document, e-mail or message:** delete it, also from the bin, and its older versions.
2. Make a new key pair and replace the old line in `infra/backups/age-recipients.txt` at once, not after 30 days: [After a leak of the backup key](secret-rotation.md#after-a-leak-of-the-backup-key).
3. The new line counts only once it is on `main`; the same list has the fast way there. Look at the file on `main` first. Only then run the nightly backup by hand and test the new file with the new key, by the steps above. A backup from before that opens only with the old key, so `FAILED` with the new one does not mean that the backups are lost. If the new key fails on the new file, correct the new line; never bring the old one back.
4. The exposed key still opens every older backup. When the new one has passed, limit who can reach the older ones or delete them sooner than after 30 days. Keep the old key offline only as long as they are needed.

Losing the private key loses every encrypted backup, so keep two offline copies.

### File, Sutron and weather archives (#3486)

The same recipients file and helper (`scripts/production/age_backup.py`) now cover the
non-database archives; no new key, secret or variable name is introduced. Encrypted before
upload, with no plaintext fallback: object snapshots (`objects/<n>.age`), the Sutron SQLite
copy and handoff archive (`archive.sqlite.age`, `handoff.tar.gz.age`), and all seven weather
state archives (`<name>.tar.gz.age`, including `wis2box-auth`, `mosquitto-config` and
`grafana`). `backup-files.py` and `weather-backup.py` stop before reading sources or
stopping services when `age` is missing. The manifest checksums are of the encrypted
objects, so `restore-files.py` still verifies the download; it does not decrypt. Decrypt
afterwards, on the key holder's machine:

```bash
python3 scripts/production/restore-files.py success.json ./restored-batch   # verifies size and SHA-256
age -d -i /path/on/the/medium/age-key.txt -o handoff.tar.gz restored-batch/handoff.tar.gz.age
```

The freshness check (`check-backup-age.py`) now fails a marker that lists any plaintext
`.tar.gz`, `.sqlite` or `.dump` artifact or lacks an expected `.age` archive. Objects and
Sutron and weather markers from before this change fail it until the next encrypted backup runs.

Old plaintext archives (`wis2box-auth`, `mosquitto-config`, `grafana` and the rest, under
`production/weather/`, `production/objects/` and `production/sutron/` batches written before
2026-12-11) stay in the bucket for up to 30 days. They may hold credentials: the owner should
delete those batches or let the 30-day rule rotate them out.

The same old plaintext batches can sit under `staging/weather/`, `staging/objects/` and `staging/sutron/`
(same 30-day rule), so check the staging prefixes as well as `production/`.

Since #3678 the weather batch's Elasticsearch snapshot and MinIO object copies are also
archived and encrypted (`elasticsearch.tar.gz.age`, `minio.tar.gz.age`). Decrypt, then untar:

```bash
age -d -i /path/on/the/medium/age-key.txt -o minio.tar.gz restored-batch/minio.tar.gz.age && tar -xzf minio.tar.gz
```

An environment with no MinIO objects ships an empty `minio.tar.gz.age`, so the file is always present.

Weather batches from before this change hold plaintext `elasticsearch/` and `minio/`
trees and fail the freshness check until the next backup runs; they expire after 30 days.

### CMS media (Payload uploads)

The `cms-media` Docker volume (`/app/media` in `web-cms`) is archived by `backup-files.py`
with kind `cms-media`: one `media.tar.gz.age` per batch under `<environment>/cms-media/<batch>/`,
plus `success.json` and `<environment>/cms-media/latest-success.json`. It runs daily at 02:30 UTC
from the `grenmet-files-backup@cms-media` timer on the app droplet, with `/etc/grenmet/cms-media.json`:
`{"environment": "production", "kind": "cms-media", "volume": "<compose project>_cms-media", "archive_image": "<tar image>@sha256:<digest>"}`
(check the volume name with `docker volume ls`). Before the CMS media backup change these uploads had no backup. Restore:

```bash
python3 scripts/production/restore-files.py success.json ./restored-media   # verifies size and SHA-256
age -d -i /path/on/the/medium/age-key.txt -o media.tar.gz restored-media/media.tar.gz.age
mkdir media-check && tar -xzf media.tar.gz -C media-check   # inspect first
# Stop the web-cms container first (a copy into a running CMS can corrupt uploads),
# run this, then start web-cms again:
docker run --rm -v <project>_cms-media:/target -v "$PWD/media-check:/src:ro" <tar image> sh -c 'cp -a /src/. /target/'
```

The drill (`restore-drill.py`) restores databases only; it does not cover this archive, so
do the download and `tar -t` check above after setting the timer up and after any change.

Rotating the key: add the new recipient line to `infra/backups/age-recipients.txt`
(age encrypts to every line), keep the old key until the last backup made only for it has
expired (30 days), then remove the old line. After an exposure do not wait: see "If the text of the
key was shown" above.

## Newest and oldest backup

`--pick` (workflow input `pick`) chooses the set. `newest` is the default, so a run
that does not ask for anything else behaves as before.

| | `newest` (default) | `oldest` |
| --- | --- | --- |
| Which set | Production: the newer of the latest core set and the latest nightly dump of each database. Staging: the latest core set | The oldest complete set still in the bucket |
| Age limit | Under 24 hours (`--max-age-hours`) | None: it is old on purpose |
| Migration check | Revision must equal the release's head | Revision must be recorded; an older one is expected |
| API check | Allowed | Refused, because the release's API needs its own schema |
| Scheduled | 1st of the month | 15th of the month |

How `newest` treats the core marker, `production/core/latest-success.json`
([#3403](https://github.com/barrels-grenada/grenmet/issues/3403)):

- **Valid but over 24 hours old:** not used. The drill takes the nightly dumps and the
  summary says why the core set was not used. It fails if they are too old as well. An old
  marker may lack a database that became required after it was written.
- **Damaged, for another environment, dated in the future, or listing a database as
  absent:** the drill fails, even when the marker is old and the nightly dumps are fine.
  The same goes for a marker over 1 MiB, one whose object names do not have the exact form
  `backup-core.py` writes, one that mixes several sets, and one whose completion time is
  not within 6 hours after its set was started. So does a fresh marker without every
  required database, or with a plaintext dump. `backup-core.py` never publishes such a
  marker, so it means a bug or tampering. A nightly dump dated in the future fails the
  drill for the same reason.
- **No marker:** the nightly dumps are used and the summary says so. On staging, no marker
  or an old one fails.
- **The bucket cannot be read:** the drill fails. An access error never counts as "no
  marker".

What counts as a complete set for `oldest`:

- Daily layout (`production/YYYY/MM/DD/`): a day folder that holds a dump of every
  required database. Earlier days missing one are skipped. Within the day the earliest
  dump of each database is used.
- `backup-core.py` layout (`<environment>/core/<batch>/`): a batch with a
  `success.json` that lists no database as absent before provisioning, and whose dumps
  are all still listed. Batches without `success.json` (an interrupted run) are
  skipped. A marker for another environment, or one that points outside its own batch,
  fails the drill: that is tampering or a bug, not an incomplete set.
- Equal timestamps resolve by object key or batch name, so a rerun picks the same set.

The summary and the result file record the pick, its `source` (`core`, or `daily` for the
nightly dumps) and when the set was taken. For `newest` they say why a source had no
usable set; for `oldest` they add the age in days and how many incomplete sets were
skipped. If the age is far below the retention
in the [retention table](../infrastructure.md#retention-table), the lifecycle rule is
deleting copies too early. The oldest set is close to its expiry, so if Spaces removes
it during the download the run fails; dispatch it again.

## Download limit

The drill adds up the sizes of the set it picked and stops before downloading any dump if
the total is over **512 MiB**, or if the set lists more than 50 databases. A download
that turns out larger than the size read for it (or 1 MiB, if that is larger) is stopped
too, and choosing and downloading the backup may take 15 minutes at most. The seven
production dumps were 3.0 MiB together on 21 December 2026 and 2.3 MiB a month earlier,
so the limit is about 170 times today's size.
The summary shows "Download: … MiB of the 512 MiB limit" and the result file has
`download_bytes`, so growth is visible long before it matters.

If the drill stops with "over the 512 MiB download limit", first check that the databases
really grew: compare it with the dump sizes in the latest **Database Backup** run. Then:

- **One run with the script:** add `--max-download-mib 1024`.
- **The scheduled and dispatched drills:** raise `DEFAULT_MAX_DOWNLOAD_MIB` in
  `scripts/production/restore-drill.py` in a pull request with a clean security review. It
  counts once it is on `main`. Check the runner's free disk and the limits below as
  well, because the restored data is larger than the dumps.

## Database limits

The throwaway database gets a fixed share of the machine, because the drill runs on the
production host (2 CPUs, 3.8 GB of memory, of which the services use about 2.2 GB):

| Limit | Value | Why |
| --- | --- | --- |
| Network | none | Every command reaches it through `docker exec`. With the API check it is on the drill's own internal network instead, with no route out and no address of the host (needs Docker 28 or later) |
| Memory | 1 GB, no swap (`--memory`) | The restored data is kept in memory and counts towards this |
| Data | 768 MB (`--tmpfs-size`) | Fills up before the memory does, so an oversized restore stops with a message instead of a killed process |
| CPU | 1 | Leaves the other one to production |
| Processes | 100 | A drill used 23 at most |
| Core files | 0 bytes (`--ulimit core=0:0`) | Sets the soft and hard core-file limits for container processes |
| Disk | none, but a log of at most 10 MB | The container is read-only; `/tmp` and the socket folder are 16 MB in memory each |

The optional API container uses the same [Docker core-file limit](https://docs.docker.com/reference/cli/docker/container/run/).
A host configured to pipe core dumps to a collector can still receive them. See
[Linux core(5)](https://man7.org/linux/man-pages/man5/core.5.html).

How the memory was worked out, on 22 December 2026: made-up dumps with the tables and row
counts of the drill of 16 December (412 tables, 14,128 rows), restored the same way with no
memory limit and a 4 GB data limit, then by the drill with the limits above.

| Rows | Dumps | Restored data, with the write-ahead log | Peak memory, no limit | The drill with its limits |
| --- | --- | --- | --- | --- |
| Today's | 3.7 MiB | 212 MiB | 356 MiB | Passed, peak 345 MiB |
| 10 times | 37 MiB | 535 MiB | 710 MiB | Passed, peak 710 MiB |
| 16 times | 60 MiB | 754 MiB | 931 MiB | Passed, peak 935 MiB |
| 20 times | 76 MiB | 795 MiB | 975 MiB | Stopped with the message below |

So the limits hold about 16 times today's data, and are reached long before the download
limit. The write-ahead log is kept to about 128 MB (`max_wal_size`), because it shares the data
limit.

If the drill stops with "the data is over --tmpfs-size", first check that the databases
really grew, then:

- **One run with the script:** add for example `--tmpfs-size 3g --memory 3500m`, on a
  machine that has it free. The production host does not.
- **The scheduled and dispatched drills:** raise `DEFAULT_TMPFS_SIZE` and `DEFAULT_MEMORY`
  in `scripts/production/restore-drill.py` in a pull request with a clean security review. Keep
  the memory at least 256 MB above the data, and compare it with the
  [memory baseline](../infrastructure.md#memory-baseline-and-limits) of the host first.

## Time limits and cleanup

| Limit | Value | Why |
| --- | --- | --- |
| Choosing and downloading the backup | 15 minutes | It takes seconds |
| Restoring and checking, with the API check | 30 minutes | It takes a minute or two, and a drill holds up deploys and backups |
| Output of one command | 4 MiB | The drill keeps it in memory; the longest real one is about 30 KB |

At a limit the drill stops, cleans up and says which limit it was. The time limits are
`DOWNLOAD_SECONDS` and `RESTORE_SECONDS` in `scripts/production/restore-drill.py`.
`SIGQUIT` also requests an orderly stop through the usual cleanup and failure report.
The script, its commands (`aws`, `age`, `docker`) and its containers may not write core
files, which could hold a key or restored data.

It also cleans up when it is told to stop: by a cancelled job, Ctrl+C, SIGTERM or a closed
terminal. The summary and result file report a failure if a stop arrives during cleanup.
A cancelled job gives it only a few seconds. So the step after it in the workflow,
"Remove what a killed drill left", removes the containers and network that are left, and
fails if one stays.

At startup, a warning counts other restore work directories for the same user in the
temporary parent. Check the earlier drill's result and whether another run is active
before removing anything.

A drill that you started by hand and that was killed outright (`kill -9`) cannot clean up:

- The database container ends and removes itself after 35 minutes, and the restored data
  goes with it.
- The decrypted dumps stay in a `restore-drill-*` folder in the temporary directory. Delete it.
- With the API check or a rehearsal, its container and network stay. Find them with
  `docker ps --all --filter label=gd.barrels.restore-drill=local` and
  `docker network ls --filter label=gd.barrels.restore-drill=local`, and remove them soon: the
  API's log can quote restored data.

"**… was not removed**" means a container or network is still there after a minute of
trying, and the line ends with the command that removes it. Run it on the host that ran the
drill. If it was the database container, it still holds restored data and up to 1 GB of memory.

## How it relates to the manual restore

`scripts/production/restore-core.sh` restores downloaded dumps by hand onto an isolated
restore host and leaves the databases for a person to inspect. The drill automates the
same restore with the same safe flags (fatal on error, no owners or privileges) in a
container it creates and removes, and adds the migration, row-floor and timing checks.
Use the manual script to look at a backup, and the drill to prove the process works. To put a
backup in the place of the live database, follow [restore-live.md](restore-live.md).

## Optional API check

ADR-0021 step 4, built but **off by default and not yet run on real data**. Without it a
pass proves restoration, migration match and row floors only, not recovery of the
running application, and the recovery time stays unverified. **Do the first human-timed
run without it**, so the proven path is measured on its own, then try it as a second run.

Run it by hand with `--api-check --api-image <image>`, on a machine that may hold the data, with
Docker 28 or later and 3 GB of memory free. Leave the workflow's `api_check` input off: its job runs on the
production host, where the API and the database may take 2 GB together, more than is free
there, and it has no private key for the encrypted dumps.

**Check the image yourself first.** Only the workflow pulls the release's image and refuses a wrong
one. The script starts whatever `--api-image` names, next to the restored data, and does not look
at its labels. So by hand, in a checkout that has the release's tag:

```bash
release=<tag of the release in production>
image="ghcr.io/barrels-grenada/grenmet:production-sha-$(git rev-parse "$release^{commit}")"
docker pull "$image"   # if it is refused: docker login ghcr.io, with a token of scope read:packages
revision=$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$image")
git merge-base --is-ancestor "${revision:-none}" "$release" && echo "1. its commit is part of this release"
[ "$(docker image inspect --format '{{index .Config.Labels "gd.barrels.build-once"}}' "$image")" = true ] && echo "2. it is a release build"
docker image inspect --format '{{index .RepoDigests 0}}' "$image"
```

Go on only if lines 1 and 2 are both there. Pass the last line, the image by its digest, as
`--api-image`: a tag can point to another image later, a digest cannot.

After the restore and the migration and row checks pass, the drill:

1. Starts the API image on an `--internal` Docker network shared only with the
   throwaway PostgreSQL. The network has no route out, so nothing can reach production
   services or the internet. No volume is mounted and no port is published.
2. Points it at the restored databases with the variable names the deploy stack uses
   (`POSTGRES_*` for `app_prod`, and `EVENTS_`, `WXPRODUCTS_`, `WXWATCH_`, `EREGISTER_`,
   `JANITORIAL_` and `TRANSPORT_DATABASE_URL`). `SECRET_KEY` and the other secrets are
   random values made for the run. Redis is left unset (the API then uses in-memory rate
   limiting), and email, Stripe, Turnstile, storage and SSO settings are not passed.
3. Waits up to 5 minutes (`--api-timeout`) for `/api/v1/utils/health-check/` to return
   true.
4. Reads one active superuser id from the restored main database, mints a 15-minute
   access token inside the container with the app's own `create_access_token` and the
   drill key, and requires HTTP 200 from four read-only GET endpoints in
   `openapi.json`: `/api/v1/auth/users/me` (main database) and one-row lists from events,
   eRegister and wxwatch (each a separate database). No superuser is a **failure**,
   because authenticated recovery could not be proven.
5. Records `api_start`, `health` and `authenticated_reads` timings, which count toward
   the 2-hour total, and a pass or fail line per check in the summary and result file.
6. Always removes the API container and the network, including after a failure. Only
   paths, status codes and timings are logged; the token and secrets are passed by
   environment variable and never printed. Of an API that stopped, the log says the exit
   code, whether it was over its memory limit, the known kinds of error (such as `ValueError`)
   and the settings it named. The rest of its log is not shown, because a database error
   can quote restored data. To read it, start the same image by hand with the settings
   of the deploy file and an empty database. A fault that only the restored data causes
   does not show there: restore the dumps by hand as well, on a machine that may hold them.

The API container has limits of its own, on top of the [database's](#database-limits):
1 GB of memory without swap, as in the deploy, half a CPU, 100 processes, a read-only disk with 64 MB of
`/tmp` in memory, and a log of at most 10 MB. It ends itself after 35 minutes, as the
database does. Measured on 22 December 2026 with a development image and empty databases, on a
laptop, with the token and the reads: a peak of 650 MiB, 21 processes, and up to 66 seconds
until healthy (the limit is 5 minutes). Not measured: the production image, and restored data.
A [rehearsal's](#rehearse-the-next-releases-migrations) container has the same limits, but 768 MB, as
the deploy gives `prestart.sh`, and one CPU.

What it needs: the production API image for the release must exist in GHCR (the job gets
`packages: read` for the pull), the machine needs Docker and about 1 GB of extra disk
for the image, and the databases must be restored as `app_prod`, `events`, `eregister`
and `wxwatch` (a database that is not restored is simply not configured). It connects
as the throwaway `postgres` user, so the production runtime role and its grants are not
exercised.

A failed scheduled run opens or updates an issue (see "Schedule" below).

## Rehearse the next release's migrations

Answers one question before a release: do its migrations finish on last night's data, and how
long does each one take? The test suite migrates an empty database, so it cannot find a row that
breaks a new constraint, or a step that is slow on real tables
([#1147](https://github.com/barrels-grenada/grenmet/issues/1147)).

**When:** before a release whose migrations do more than add empty tables and columns: a
`CONTRACT` marker, a change to existing rows, or a new constraint or index on a table with rows.

**Where:** only on the machine that may hold the key and the data, like the full drill
([Encrypted backups](#encrypted-backups)). Never in GitHub Actions or on the production host.

```bash
python3 scripts/production/restore-drill.py production --heads heads.json \
  --age-identity /path/on/the/medium/age-key.txt --rehearse-image <image by digest>
```

`heads.json` is of the release that runs in production now, as for every drill. The image is the
one that staging runs, `ghcr.io/barrels-grenada/grenmet:staging-sha-<commit of the staging branch>`.
Check it and take its digest as under [Optional API check](#optional-api-check), with that commit
in place of the release. The script refuses a tag.

The copy is restored into the PostgreSQL version that production runs, the reviewed 17 image
of `restore-live-rehearsal.sh`, whatever `CORE_POSTGRES_IMAGE` says: a migration that needs 18
must fail here first. Production's [upgrade to 18](postgres-18-upgrade.md) changes
`REHEARSAL_POSTGRES_IMAGE` in the script. Until that is done the rehearsal stops, because 17
cannot read a dump of 18.

What is checked is who owns the objects. Each of the five domain databases gets an ordinary owner of
its own, restores with it and is migrated with it, as `infra/postgres/init-databases.sh` sets them
up: a migration that needs more than an owner may do fails here first. Production's privileges
(`GRANT` and `REVOKE`) are not restored, so a migration that fails on live because a privilege is
missing can pass here. The main database is restored and migrated as the
server's administrator, because the `prestart` service of a deploy does that too (`POSTGRES_USER`).
The image gets the settings of `prestart` and no others, with throwaway secrets.

Before anything is restored, the drill reads from each domain dump who owns what. A schema, table,
sequence, view, type, function or any other object that does not belong to the owner of its database
stops the drill and is named: the restore would give it to the right login, and then hide that the
deploy fails on it. The schema `public` may belong to `pg_database_owner`, PostgreSQL's own role for
whoever owns the database.

After the restore and its checks pass, the drill:

1. Starts the image on the closed network that the API check uses, and asks it which migrations are
   new for each of the six histories. If the image does not know the copy's revision, nothing runs.
2. Runs them, one history after the other, and takes the time of each revision.
3. Runs `scripts/prestart.sh`, the step that a deploy runs before the API starts.
4. Counts the rows of every table and compares them with the copy as it was restored.

It fails when a migration or `prestart.sh` fails, when a database does not end at the image's
newest revision, or when one revision takes more than 30 seconds (`--max-revision-seconds`). A
failure names the revision and the kind of error, never its text, because a database error can
quote data. It also gives the times of the revisions before it, which were only attempted: the
failure may have rolled them back. The report also lists each table that is gone or has fewer rows, with both counts. That
is no failure: read the list, and compare it with what the release is meant to remove.

**What it does not show:**

- Waiting for a lock behind live traffic, because the copy has none
  ([Migration lock timeouts](release-runbook.md#migration-lock-timeouts)).
- The CMS database, which has migrations of its own.
- Production's speed: the times are those of the machine it runs on.
- A history that `prestart.sh` leaves out, because the drill has run every history before it
  (`apps/api/fastapi/tests/operations/test_schema_release.py` fails on that before a release).
- The checks of `prestart.sh` on the old schema, such as its rollback preflight, and what it records
  after each history before the next one starts: the drill runs the migrations first, so
  `prestart.sh` only meets the finished schema.
- A missing privilege, as said above.
- Who owns an extension: the list of a dump does not say it, so the drill cannot check it.

Keep only the date and PASSED in the repository or the release notes. Row counts stay private.

## One-time setup

- Create a **read-only** Spaces key and add it to the `production-backup` GitHub
  environment as `DO_SPACES_READ_ACCESS_KEY_ID` and `DO_SPACES_READ_SECRET_ACCESS_KEY`.
  The drill refuses to run without them and never uses the backup job's write key.
- Dumps contain staff and client data and are restored on the self-hosted production
  runner. Run the drill off-peak, because it competes with production for disk and CPU.
  Make sure the runner has disk space for all the dumps and 1 GB of free memory for the
  database (see "Database limits").

## Run it

Dispatch **Restore Drill** from the Actions tab (environment `production`). Leave `ref`
empty to check against the latest published release, and set `pick` to `oldest` to
restore the oldest kept set. Use the reviewed core PostgreSQL
image for `postgres_image` so versions match production.

### Manual bucket drills

Use a machine approved to hold the restored data and get the owner's approval for the
drill. Have Docker, Python and the AWS CLI available. Generate `heads.json` using the
command below from a checkout of the exact release under test. Pass that file to the
reviewed drill script with `--heads`.

For direct bucket access, supply `DO_SPACES_BUCKET`, `DO_SPACES_ENDPOINT` and
`AWS_DEFAULT_REGION` for the selected backup store. Use the approved read-only Spaces
credential in `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`. The drill needs permission
to list the bucket and read the backup objects. For a full decrypt-and-restore, follow
the offline identity procedure above.

For an existing local directory laid out like the bucket, pass `--source-dir` instead.

```bash
scripts/agents/api-env.sh bash scripts/production/restore-drill-heads.sh > heads.json
python3 scripts/production/restore-drill.py production --heads heads.json --source-dir <dir>
python3 scripts/production/restore-drill.py production --pick oldest --heads heads.json --source-dir <dir>
```

## After the first run

Download the `restore-drill-result` artifact. Choose a floor for each key table (for
example 90 percent of the observed rows) and save them as
`docs/operations/restore-drill-floors.json`:

```json
{ "app_prod": { "hr.employment_record": 100 } }
```

Table names use `schema.table`. Floors are enforced from the next run, for the
oldest set too, so base them on the counts of an oldest-set run: a month-old copy has
fewer rows than today's.

## Schedule

The drill runs on the 1st and the 15th of each month at 05:30 UTC: the 1st against the newest production
backup set and the latest release (no API check), the 15th against the oldest kept set (below). GitHub can start it many hours late:
the runs of 1 and 15 December 2026 started 18 h 38 min and 19 h 57 min after their time.
A scheduled run uses the drill script on `main`, so a fix counts once it is merged there. On the 15th at 05:30 UTC it
restores the oldest kept production set instead. Two dates rather than two restores in
one run keep each run as short as before and never queue two drills together. A failed scheduled run opens (or adds
a comment to) the issue "friction: monthly restore drill failed". Dispatch it by hand
to choose a ref, the staging set or the API check.

The drill shares the `prod-droplet` queue with deploys and backups, and GitHub keeps
only one waiting run per queue, so a drill that is still waiting can be dropped by a
newer deploy or backup. A dropped run is cancelled, not failed, so it opens no issue:
if no drill ran in a month, dispatch it by hand.
