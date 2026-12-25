#!/usr/bin/env bash
# Local point-in-time recovery drill (#2195, docs/operations/pitr.md).
#
# Proves, on this machine only, that the image and the committed overlay and scripts
# can archive, back up and restore to a chosen time. It starts the db from the real
# docker-compose.pitr.yml with a throwaway S3-compatible store and a throwaway PGP key,
# and removes only the containers, volumes and network it created. A run that is killed
# can leave some behind: containers, volumes and a network named
# pitr-drill-<start time>-<number>, plus the S3 store's unnamed volume, which goes with
# `docker rm -fv` on its container.
#
#   docker build -t grenmet-pitr-postgres:local infra/postgres/pitr   # slow once, then cached
#   infra/postgres/pitr/pitr-drill.sh
#
# PITR_POSTGRES_IMAGE: the image to test (default grenmet-pitr-postgres:local).
# PITR_DRILL_SCALE: pgbench scale of the test data (default 5, about 75 MB).
#
# It does NOT prove Cloudflare R2, its bucket lock, or the recovery time on a server.
set -euo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
root=$(cd "$here/../../.." && pwd)
image="${PITR_POSTGRES_IMAGE:-grenmet-pitr-postgres:local}"
scale="${PITR_DRILL_SCALE:-5}"
# The S3 store WAL-G's own tests use, by the same digest.
s3_image=chrislusf/seaweedfs:4.40@sha256:52194fba4fecd0083c842158b3a902ba6e04a63619b2b0efcd08007bdb6a4602
id="pitr-drill-$(date +%s)-$RANDOM"
db="$id-db-1"
work=$(mktemp -d)
chmod 700 "$work"

step() { printf '\n== %s\n' "$1"; }
ok() { printf 'ok   %s\n' "$1"; }
die() {
  printf 'FAIL %s\n' "$1" >&2
  for c in "$db" "$id-restore" "$id-s3"; do
    docker inspect "$c" >/dev/null 2>&1 || continue
    printf -- '--- last log lines of %s\n' "$c" >&2
    docker logs --tail 15 "$c" >&2 2>&1 || true
  done
  exit 1
}

# Every name below holds this run's id, so nothing else can match. -v also removes the
# unnamed volume the S3 image creates for its data.
cleanup() {
  docker rm -fv "$id-keys" "$id-public-only" "$id-fetch" "$id-restore" "$db" "$id-s3" >/dev/null 2>&1 || true
  docker volume rm "$id-pgdata" "$id-restore" "$id-restore-2" >/dev/null 2>&1 || true
  docker network rm "$id" >/dev/null 2>&1 || true
  rm -rf -- "$work"
}
trap cleanup EXIT

wait_for() { # wait_for <seconds> <what> <command...>
  local limit=$1 what=$2 end
  shift 2
  end=$((SECONDS + limit))
  until "$@" >/dev/null 2>&1; do
    ((SECONDS < end)) || die "timed out after ${limit}s waiting for $what"
    sleep 0.5
  done
}

docker image inspect "$image" >/dev/null 2>&1 ||
  { echo "Image $image not found. Build it: docker build -t $image infra/postgres/pitr" >&2; exit 2; }

random() { od -An -tx1 -N20 /dev/urandom | tr -d ' \n'; }
host_key=host$RANDOM host_secret=$(random)
restore_key=restore$RANDOM restore_secret=$(random)
passphrase=$(random)

step "Throwaway PGP key, S3 store and buckets"
# The same command as the owner step, so gpg's default key type is what gets tested.
docker run --rm --name "$id-keys" -e P="$passphrase" "$image" sh -c '
  set -e
  export GNUPGHOME=$(mktemp -d)
  gpg --batch --quiet --pinentry-mode loopback --passphrase "$P" --quick-generate-key "pitr drill <drill@example.invalid>" default default never 2>/dev/null
  gpg --batch --armor --export
  echo =====
  gpg --batch --armor --pinentry-mode loopback --passphrase "$P" --export-secret-keys' >"$work/keys"
one_line() { awk '{printf "%s\\n", $0}'; }
public_key=$(sed '/^=====$/,$d' "$work/keys" | one_line)
private_key=$(sed '1,/^=====$/d' "$work/keys" | one_line)
[[ "$public_key" == *"PUBLIC KEY"* && "$private_key" == *"PRIVATE KEY"* ]] || die "PGP key generation"

docker network create "$id" >/dev/null
# Two identities, like the two R2 tokens: the host may write, the restore may only read.
s3_config=$(printf '{"identities":[{"name":"host","credentials":[{"accessKey":"%s","secretKey":"%s"}],"actions":["Read:pitr","Write:pitr","List:pitr"]},{"name":"restore","credentials":[{"accessKey":"%s","secretKey":"%s"}],"actions":["Read:pitr","List:pitr"]}]}' \
  "$host_key" "$host_secret" "$restore_key" "$restore_secret")
docker run -d --name "$id-s3" --network "$id" --network-alias s3 -e CONFIG="$s3_config" --entrypoint sh "$s3_image" \
  -c 'printf "%s" "$CONFIG" >/tmp/s3.json && exec weed mini -dir=/data -s3.port=9000 -s3.config=/tmp/s3.json -bucket=pitr -admin.port.grpc=23647' >/dev/null

step "Source database from the real overlay (docker-compose.pitr.yml)"
cat >"$work/base.yml" <<EOF
services:
  db:
    image: $image
    mem_limit: 768m
    environment: { POSTGRES_USER: drill, POSTGRES_PASSWORD: drill, POSTGRES_DB: drill }
    volumes: ["pgdata:/var/lib/postgresql"]
    networks: [drill]
volumes:
  pgdata: { name: $id-pgdata }
networks:
  drill: { name: $id, external: true }
EOF
wait_for 60 "the S3 bucket" docker exec "$id-s3" wget -q --spider -T 2 http://127.0.0.1:8888/buckets/pitr/
up() { # up <generation>, or nothing for a database without the overlay
  local files=(-f "$work/base.yml")
  [[ -z "${1:-}" ]] || files+=(-f "$root/infra/docker/docker-compose.pitr.yml")
  POSTGRES_USER=drill POSTGRES_DB=drill \
    PITR_POSTGRES_IMAGE="$image" PITR_WALG_GENERATION="${1:-}" PITR_WALG_S3_PREFIX=s3://pitr/drill/pitr \
    PITR_R2_ENDPOINT=http://s3:9000 PITR_R2_ACCESS_KEY_ID="$host_key" PITR_R2_SECRET_ACCESS_KEY="$host_secret" \
    PITR_WALG_PGP_PUBLIC_KEY="$public_key" \
    docker compose -p "$id" "${files[@]}" up -d db 2>"$work/compose.log" ||
    { cat "$work/compose.log" >&2; die "the database did not start"; }
  # Over TCP: the image's first-start setup server listens on the socket only.
  wait_for 60 "the source database" docker exec "$db" pg_isready -q -h 127.0.0.1 -U drill
}
up g1
sql() { docker exec "$db" psql -U drill -d drill -v ON_ERROR_STOP=1 -qAtc "$1"; }
walg() { docker exec "$@"; }
in_env='. /opt/grenmet/pitr/pitr-env.sh && '
docker exec "$db" pgbench -q -i -s "$scale" >/dev/null 2>&1 || die "pgbench data"
sql "create table pitr_marker(t timestamptz default clock_timestamp(), note text)"
ok "PostgreSQL $(sql 'show server_version'), archive_mode $(sql 'show archive_mode'), database $(sql "select pg_size_pretty(pg_database_size('drill'))")"

step "Base backup, then rows on both sides of the target time"
# The committed script, as the weekly timer runs it.
base_backup() { docker exec -u postgres "$@" sh /opt/grenmet/pitr/pitr-base-backup.sh --confirm >"$work/base.log" 2>&1; }
take_base_backup() { base_backup "$@" "$db" || { tail -8 "$work/base.log" >&2; die "pitr-base-backup.sh --confirm"; }; }
base_names() { walg "$db" sh -c "$in_env"'wal-g backup-list 2>/dev/null' | awk '/^base_/ {print $1}' | sort; }
result=/var/lib/postgresql/pitr-base-backup
dry=$(docker exec -u postgres "$db" sh /opt/grenmet/pitr/pitr-base-backup.sh 2>&1) || { printf '%s\n' "$dry" >&2; die "the dry run of pitr-base-backup.sh"; }
[[ "$dry" == *"DRY RUN"*"next to 0 base backups"* && -z "$(base_names)" ]] || die "the dry run took a backup, or said nothing: $dry"
! docker exec "$db" test -e "$result" || die "the dry run left a result"
started=$SECONDS
take_base_backup
ok "a dry run changes nothing; the first base backup took $((SECONDS - started))s"
sql "insert into pitr_marker(note) values ('before')"
sleep 2
target=$(sql "select clock_timestamp()")
sleep 2
sql "insert into pitr_marker(note) values ('after')"
# A newer base backup, as after a week: a restore to the target must not start from it.
# With a window of 0 days the first one is the one that stays, and nothing is older.
take_base_backup -e KEEP_DAYS=0
# The backup ends on an empty segment, which PostgreSQL would not switch: write to it.
sql "select pg_create_restore_point('after-newer-backup')" >/dev/null
last_wal=$(sql "select pg_walfile_name(pg_current_wal_lsn())")
sql "select pg_switch_wal()" >/dev/null
archived() { [[ "$(sql "select coalesce(last_archived_wal >= '$last_wal', false) from pg_stat_archiver")" == t ]]; }
wait_for 60 "WAL segment $last_wal to be archived" archived
ok "WAL up to $last_wal archived; target time $target"

step "The committed health check and the archive fallback"
backups=$(walg "$db" sh -c "$in_env"'wal-g backup-list 2>/dev/null' | awk '/^base_/ {print $1, $2}')
[[ "$(grep -c . <<<"$backups")" == 2 ]] || die "expected 2 base backups, found: $backups"
newest=$(sort -k2 <<<"$backups" | tail -1 | cut -d' ' -f2)
health=$(walg -u postgres "$db" sh /opt/grenmet/pitr/pitr-health.sh) || { printf '%s\n' "$health" >&2; die "pitr-health.sh on a healthy database"; }
[[ "$health" == *"newest base backup ${newest%Z}"* ]] || die "the health check did not read the newest base backup ($newest): $health"
! docker exec -u postgres -e MAX_PG_WAL_MB=0 "$db" sh /opt/grenmet/pitr/pitr-health.sh >/dev/null || die "pitr-health.sh passed with pg_wal over its limit"
ok "$health"
# A retry of a segment already in the bucket must succeed even when the store refuses the
# write (R2's bucket lock does). A missing segment must not, and neither must one written
# after the stored copy: that is a restored server repeating old names. The read-only key
# stands in for the lock: it refuses every write.
fallback() { # fallback <segment> <when it was written>
  # As postgres, which runs archive_command: it must be able to leave its record.
  docker exec -u postgres -e AWS_ACCESS_KEY_ID="$restore_key" -e AWS_SECRET_ACCESS_KEY="$restore_secret" "$db" \
    sh -c 'f=$(mktemp -d)/$1; head -c 16777216 /dev/zero >"$f"; touch -d "$2" "$f"; sh /opt/grenmet/pitr/walg-archive.sh "$f"' sh "$1" "$2" >"$work/fallback.log" 2>&1
}
fallback "$last_wal" '1 hour ago' || { tail -5 "$work/fallback.log" >&2; die "an archived segment was not recognised after a refused write"; }
grep -q 'already archived' "$work/fallback.log" || die "the read-only key could write to the bucket"
! fallback 0000000100000000000000FE '1 hour ago' || die "a segment that is not in the bucket was reported as archived"
! fallback "$last_wal" '1 hour' || die "a segment written after the stored copy was reported as archived"
grep -q PITR_WALG_GENERATION "$work/fallback.log" || die "a segment written after the stored copy was refused for another reason"
ok "a refused write counts as archived only when that segment is in the bucket and not older than it"
unhealthy() { # unhealthy <text the health check must print>
  local report
  ! report=$(docker exec -u postgres "$db" sh /opt/grenmet/pitr/pitr-health.sh) || die "pitr-health.sh passed, expected: $1"
  [[ "$report" == *"$1"* && "$(grep -c UNHEALTHY <<<"$report")" == 1 ]] || die "expected only '$1' from pitr-health.sh, got: $report"
}
unhealthy "1 refused pushes counted as already archived"
docker exec -u postgres "$db" rm /var/lib/postgresql/pitr-already-archived
docker exec -u postgres "$db" sh /opt/grenmet/pitr/pitr-health.sh >/dev/null || die "pitr-health.sh still fails after the record was deleted"
ok "the health check reports that record until it is deleted"
# A base backup that fails must show at once, also while the older ones are still fresh.
! base_backup -e AWS_ACCESS_KEY_ID="$restore_key" -e AWS_SECRET_ACCESS_KEY="$restore_secret" -e WALG_S3_MAX_RETRIES=0 "$db" || die "a base backup passed with the read-only key"
grep -q "FAILED, step: push" "$work/base.log" || { tail -8 "$work/base.log" >&2; die "the base backup failed at another step"; }
unhealthy "the last base backup failed"
# WAL-G waits for the archive and ignores a stop signal meanwhile: it must still end.
archive=/opt/grenmet/pitr/walg-archive.sh
docker exec -u root "$db" mv "$archive" "$archive.off"
started=$SECONDS
! base_backup -e WALG_STOP_BACKUP_TIMEOUT=5s "$db" || die "a base backup passed while nothing is archived"
docker exec -u root "$db" mv "$archive.off" "$archive"
grep -q "FAILED, step: push" "$work/base.log" || { tail -8 "$work/base.log" >&2; die "the base backup without an archive failed at another step"; }
stuck=$((SECONDS - started))
((stuck < 60)) || die "a base backup without an archive ended only after ${stuck}s"
# A new segment wakes the archiver, which otherwise tries again after a minute.
sql "select pg_create_restore_point('archive-back')" >/dev/null
sql "select pg_switch_wal()" >/dev/null
caught_up() { [[ "$(sql "select last_archived_time > last_failed_time from pg_stat_archiver")" == t && "$(sql "select count(*) from pg_ls_archive_statusdir() where name like '%.ready'")" == 0 ]]; }
wait_for 90 "the archive to catch up" caught_up
# A base backup from outside the script: reported, and nothing is removed because of it.
walg "$db" sh -c "$in_env"'wal-g backup-push "$PGDATA"' >"$work/push.log" 2>&1 || { tail -5 "$work/push.log" >&2; die "backup-push by hand"; }
foreign=$(base_names | tail -1)
docker exec -u postgres "$db" sh -c 'echo "done $(date -u +%Y-%m-%dT%H:%M:%SZ) base_0" >"$1"' sh "$result"
unhealthy "lists 1 base backups that this server did not make"
had=$(base_names)
! base_backup -e KEEP_DAYS=0 "$db" || die "old base backups were removed next to a foreign one"
grep -q "FAILED, step: unknown" "$work/base.log" || { tail -8 "$work/base.log" >&2; die "the foreign base backup was not what failed"; }
[[ "$(base_names | head -n -1)" == "$had" ]] || die "a base backup was removed next to a foreign one: $(base_names)"
# The runbook's line for one that somebody here made by hand.
docker exec -u postgres "$db" sh -c 'echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) $1 made" >>/var/lib/postgresql/pitr-base-backups' sh "$foreign"
# A damaged page: WAL-G only notes it, the script must not. In its rows, then in its header.
# Without autovacuum: when it reads the table, PostgreSQL writes its good pages back over the damage.
for place in 12000 8204; do
  sql "create table damaged with (autovacuum_enabled = off) as select generate_series(1, 5000) n; checkpoint" >/dev/null
  docker exec -u postgres "$db" sh -c 'printf "damage" | dd of="$PGDATA/$1" bs=1 seek="$2" conv=notrunc 2>/dev/null' sh "$(sql "select pg_relation_filepath('damaged')")" "$place"
  ! base_backup "$db" || die "a base backup with a page damaged at $place passed"
  grep -q "FAILED, step: pages" "$work/base.log" || { tail -8 "$work/base.log" >&2; die "the page damaged at $place was not what failed"; }
  [[ $place != 12000 ]] || damaged=$(base_names | tail -1)
  unhealthy "the last base backup failed"
  sql "drop table damaged; checkpoint" >/dev/null
done
take_base_backup
docker exec -u postgres "$db" sh /opt/grenmet/pitr/pitr-health.sh >/dev/null || die "pitr-health.sh still fails after a good base backup"
ok "a refused, a stuck (${stuck}s), a foreign and a damaged base backup are reported; the next good one clears it"
# The runbook's lock test, with the read-only key for the two writes the lock must refuse.
lock_test() { docker exec -e WALG_S3_MAX_RETRIES=0 "$@"; }
listed() { lock_test "$db" sh -c "$in_env"'wal-g st ls' 2>/dev/null | grep lock-test; }
lock_test "$db" sh -c "$in_env"'wal-g st put /etc/hostname lock-test' >"$work/lock.log" 2>&1 || { tail -3 "$work/lock.log" >&2; die "st put"; }
first=$(listed) || die "the test object is not listed"
sleep 1
for write in 'put -f /etc/hostname lock-test' 'rm lock-test.zst'; do
  lock_test -e AWS_ACCESS_KEY_ID="$restore_key" -e AWS_SECRET_ACCESS_KEY="$restore_secret" "$db" \
    sh -c "$in_env wal-g st $write" >"$work/lock.log" 2>&1 || true
  # Refused by the store, not a wrong name that never reached the object.
  grep -q -i -E 'access ?denied|forbidden' "$work/lock.log" || { tail -3 "$work/lock.log" >&2; die "the store did not refuse: st $write"; }
done
[[ "$(listed)" == "$first" ]] || die "a refused overwrite or delete changed the test object"
ok "the runbook's lock test shows an unchanged object when the store refuses both writes"

step "Restore to $target with the read-only key"
sysid=$(docker exec "$db" sh -c 'pg_controldata "$PGDATA"' | awk -F': *' '/^Database system identifier/ {print $2}')
restore_env() { # restore_env <file> <pgp key> [generation]
  (
    umask 077
    cat >"$1" <<EOF
WALG_S3_PREFIX=s3://pitr/drill/pitr/${3:-g1}/$sysid
AWS_ENDPOINT=http://s3:9000
AWS_REGION=auto
AWS_S3_FORCE_PATH_STYLE=true
AWS_ACCESS_KEY_ID=$restore_key
AWS_SECRET_ACCESS_KEY=$restore_secret
WALG_PGP_KEY=$2
WALG_PGP_KEY_PASSPHRASE=$passphrase
EOF
  )
}
restore_env "$work/restore.env" "$private_key"
restore_env "$work/public-only.env" "$public_key"
if docker run --rm --name "$id-public-only" --network "$id" --env-file "$work/public-only.env" -e WALG_DOWNLOAD_FILE_RETRIES=0 "$image" \
  timeout 20 wal-g backup-fetch /tmp/x LATEST >"$work/public-only.log" 2>&1; then
  die "the public key alone could read a backup"
fi
grep -q -i -E 'decrypt|private key|openpgp' "$work/public-only.log" || { tail -3 "$work/public-only.log" >&2; die "backup-fetch failed for another reason than the missing private key"; }
ok "the key on the database host cannot read a backup"

# The newest base backup taken before the target, as the runbook says. LATEST is too new.
target_utc=$(sql "select to_char(timestamptz '$target' at time zone 'utc', 'YYYY-MM-DD\"T\"HH24:MI:SS')")
base=$(sort -k2 <<<"$backups" | awk -v t="$target_utc" '$2 < t {b=$1} END {print b}')
[[ -n "$base" && "$base" != "$(sort -k2 <<<"$backups" | tail -1 | cut -d' ' -f1)" ]] || die "no base backup from before the target in: $backups"
# Its time on the server's own list, which the folder check compares with.
good_since() { docker exec "$db" cat /var/lib/postgresql/pitr-base-backups | awk -v b="$1" '$2 == b && $3 == "good" {print $1}'; }
listed=$(good_since "$base")
[[ -n "$listed" ]] || die "$base is not good on the server's list"
copy="$id-restore"
restore() { # restore <target time> [the setting to leave out]: into a new volume $copy
  docker rm -f "$id-restore" >/dev/null 2>&1 || true
  docker volume rm "$copy" >/dev/null 2>&1 || true
  docker volume create "$copy" >/dev/null
  restore_started=$(date +%s.%N)
  local pgdata=/var/lib/postgresql/18/docker end
  docker run --rm --name "$id-fetch" --network "$id" -v "$copy:/var/lib/postgresql" --env-file "$work/restore.env" "$image" \
    sh /opt/grenmet/pitr/pitr-fetch.sh "$pgdata" "$base" "$listed" "$1" >"$work/fetch.log" 2>&1 || { tail -5 "$work/fetch.log" >&2; die "pitr-fetch.sh"; }
  fetched=$(date +%s.%N)
  commands=$(docker run --rm --name "$id-fetch" -v "$copy:/var/lib/postgresql" "$image" sh -c '
    [ -z "$2" ] || sed -i "/^$2 = /d" "$1/postgresql.auto.conf"
    grep -c "^restore_command = " "$1/postgresql.auto.conf"' sh "$pgdata" "${2:-}")
  end=$((SECONDS + 90))
  docker run -d --name "$id-restore" --network "$id" -v "$copy:/var/lib/postgresql" --env-file "$work/restore.env" "$image" >/dev/null
  until promoted 2>/dev/null; do
    # PostgreSQL stops itself when the archive ends before the target time.
    [[ "$(docker inspect -f '{{.State.Running}}' "$id-restore")" == true ]] || die "the restored database stopped before the target time"
    ((SECONDS < end)) || die "timed out after 90s waiting for recovery"
    sleep 0.5
  done
  ready=$(date +%s.%N)
}
rsql() { docker exec "$id-restore" psql -v ON_ERROR_STOP=1 -U drill -d drill -qAtc "$1"; }
promoted() { [[ "$(rsql 'select pg_is_in_recovery()')" == f ]]; }
restored_rows() { rsql "select string_agg(note, ',' order by t) from pitr_marker"; }
restore "$target"
first_restore=("$restore_started" "$fetched" "$ready")
docker logs "$id-restore" 2>&1 | grep -E 'recovery stopping|archive recovery complete' || die "no recovery stop in the log"

[[ "$(restored_rows)" == before ]] || die "expected only the row written before the target, got: $(restored_rows)"
[[ "$(sql "select string_agg(note, ',' order by t) from pitr_marker")" == before,after ]] || die "the source database changed"
[[ "$(rsql 'select count(*) from pgbench_accounts')" == "$((scale * 100000))" ]] || die "restored row count"
[[ "$(rsql 'show archive_mode')" == off ]] || die "the restored copy must not archive"
ok "the row before the target is there, the row after it is not, all $((scale * 100000)) data rows are back"

step "The archive holds another timeline"
# The restored copy is on timeline 2. Put a row there, and its history and WAL into the archive.
# A restore to a later time must bring back the rows of the server that made the backup.
rsql "insert into pitr_marker(note) values ('other timeline')"
sleep 1
later=$(sql "select clock_timestamp()")
sleep 1
rsql "insert into pitr_marker(note) values ('too late')"
sql "insert into pitr_marker(note) values ('too late')"
other_wal=$(rsql "select pg_walfile_name(pg_switch_wal())")
last_wal=$(sql "select pg_walfile_name(pg_switch_wal())")
wait_for 60 "WAL segment $last_wal to be archived" archived
others=$(docker exec "$id-restore" sh -c 'cd "$PGDATA/pg_wal" && LC_ALL=C ls' |
  awk -v last="$other_wal" '$0 == "00000002.history" || (length($0) == 24 && /^00000002/ && ($0 "") <= (last ""))')
[[ "$others" == 00000002.history*"$other_wal" ]] || die "expected a history file and WAL of timeline 2, found: $others"
for name in $others; do
  docker exec "$id-restore" sh -c 'cat "$PGDATA/pg_wal/$1"' sh "$name" |
    docker exec -i -u postgres "$db" sh -c 'cat >"/tmp/$1" && sh /opt/grenmet/pitr/walg-archive.sh "/tmp/$1" && rm "/tmp/$1"' sh "$name" >"$work/put.log" 2>&1 ||
    { tail -5 "$work/put.log" >&2; die "archiving $name"; }
done
restore "$later"
[[ "$(restored_rows)" == before,after ]] || die "expected the rows of the source, got: $(restored_rows)"
# The same restore without the setting must go wrong, or the line above proves nothing.
restore "$later" recovery_target_timeline
[[ "$(restored_rows)" == "before,other timeline" ]] || die "expected the rows of the other timeline without recovery_target_timeline, got: $(restored_rows)"
for name in $others; do
  docker exec "$db" sh -c "$in_env"'wal-g st rm "$1"' sh "wal_005/$name.zst" >"$work/put.log" 2>&1 || die "st rm $name"
done
ok "a restore stays on the timeline of its base backup; without recovery_target_timeline it does not"

step "A base backup whose folder changed is not restored"
put() { # put <file in the backup's folder>: stores a small archive there
  docker exec "$db" sh -c "$in_env"'cd "$(mktemp -d)" && echo changed >note && tar cf part.tar note && wal-g st put -f part.tar "$1"' \
    sh "basebackups_005/$base/tar_partitions/$1" >"$work/put.log" 2>&1 || { tail -5 "$work/put.log" >&2; die "st put $1"; }
}
stopped() { # stopped <text that pitr-fetch.sh must print>
  docker run --rm --name "$id-fetch" --network "$id" --env-file "$work/restore.env" "$image" sh -c '
    ! sh /opt/grenmet/pitr/pitr-fetch.sh /tmp/restored "$1" "$2" "$3" || exit 1
    [ ! -e /tmp/restored ] && [ ! -e /tmp/restored.unchecked ]' sh "$base" "$listed" "$target" >"$work/fetch.log" 2>&1 ||
    { tail -5 "$work/fetch.log" >&2; die "the restore did not stop before the download: $1"; }
  grep -qF "$base: $1" "$work/fetch.log" || { tail -5 "$work/fetch.log" >&2; die "the restore stopped for another reason than: $1"; }
}
put part_999.tar
stopped "tar_partitions/part_999.tar.zst is not in the backup's record"
docker exec "$db" sh -c "$in_env"'wal-g st rm "$1"' sh "basebackups_005/$base/tar_partitions/part_999.tar.zst" >"$work/put.log" 2>&1 || die "st rm"
put part_001.tar
stopped "tar_partitions/part_001.tar.zst is newer than the finish marker"
! grep -q "not in the backup's record" "$work/fetch.log" || die "the added file is still there"
ok "one added file and one replaced file each stop the restore before the download"
# On the list it is made and never good. With that time, its own record says that a page is damaged.
base=$damaged listed=$(docker exec "$db" awk -v b="$damaged" '$2 == b {print $1}' /var/lib/postgresql/pitr-base-backups) stopped "1 of its files held damaged pages"
base=$damaged listed='' stopped '"" is not a time as the server'"'"'s list writes it for a good one'
ok "a base backup with a damaged page is not restored, and none without a time from the list"

step "Retention with the public key only"
# With a window of 0 days the newest one from before this run is the oldest needed. When its
# folder changed, the older ones must stay.
had=$(base_names)
base=$(tail -1 <<<"$had")
put part_999.tar
! base_backup -e KEEP_DAYS=0 "$db" || die "old base backups were removed although the one to keep was changed"
grep -q "FAILED, step: oldest" "$work/base.log" || { tail -8 "$work/base.log" >&2; die "the changed base backup was not what failed"; }
[[ "$(base_names | head -n -1)" == "$had" ]] || die "a base backup was removed next to a changed one: $(base_names)"
ok "nothing older is removed when the base backup to keep has changed"
had=$(base_names)
base_backup -e KEEP_DAYS=0 "$db" || { tail -8 "$work/base.log" >&2; die "pitr-base-backup.sh with a window of 0 days"; }
expected=$({ tail -1 <<<"$had"; base_names | tail -1; } | sort -u)
[[ "$(base_names)" == "$expected" && "$(grep -c . <<<"$expected")" == 2 ]] || die "expected to keep $expected, found: $(base_names)"
verify=$(walg "$db" sh -c "$in_env"'wal-g wal-verify integrity 2>/dev/null') || die "wal-verify"
grep -q 'integrity check status: OK' <<<"$verify" || { printf '%s\n' "$verify" >&2; die "WAL is missing after the oldest backup was deleted"; }
ok "backup-list, delete and wal-verify work without the private key, and no WAL is missing"
# The server's list was lost, and no record says that one of them was good.
list=/var/lib/postgresql/pitr-base-backups
docker exec -u postgres "$db" sh -c 'cp "$1" "$1.kept" && sed -i "s/ good\$/ made/" "$1"' sh "$list"
! report=$(docker exec -u postgres "$db" sh /opt/grenmet/pitr/pitr-health.sh) || die "pitr-health.sh passed without a good base backup on the list"
[[ "$report" == *"the newest base backup is not marked good"* && "$report" == *"the oldest base backup that has to stay is not marked good"* && "$(grep -c UNHEALTHY <<<"$report")" == 2 ]] || die "expected the newest and the oldest one as not good, got: $report"
docker exec -u postgres "$db" mv "$list.kept" "$list"
name_oldest() { # name_oldest <name>: as the runbook says, once somebody has looked
  docker exec -u postgres "$db" sh -c '. /opt/grenmet/pitr/pitr-env.sh && echo "$1 $gen/$sysid" >"$PITR_BASE_BACKUP_OLDEST"' sh "$1"
}
# The name of the oldest one was lost too. A new good one must not take its place by itself.
docker exec -u postgres "$db" rm /var/lib/postgresql/pitr-base-backup-oldest
! base_backup "$db" || die "the weekly run passed although nobody knows the oldest base backup"
grep -q "FAILED, step: oldest" "$work/base.log" && grep -q "does not remember the oldest" "$work/base.log" || { tail -8 "$work/base.log" >&2; die "the forgotten oldest base backup was not what failed"; }
grep -qx "$(docker exec "$db" tail -1 "$list")" "$work/base.log" || die "the journal does not get the line of the list"
name_oldest "$(head -1 <<<"$expected")"
forget() { # forget <name> <the next good one>: as the runbook says, once somebody has looked
  docker exec -u postgres "$db" sed -i "s/ $1 good\$/ $1 made/" "$list"
  name_oldest "$2"
}
# A data file of the oldest one is gone. Its finish marker is still there, so WAL-G lists it as
# if nothing was missing. No base backup is older than the 35 days, so none would be removed.
oldest=$(head -1 <<<"$expected")
docker exec "$db" sh -c "$in_env"'wal-g st rm "$1"' sh "basebackups_005/$oldest/tar_partitions/part_001.tar.zst" >"$work/put.log" 2>&1 || die "st rm of a data file"
! base_backup "$db" || die "the weekly run passed although the oldest base backup lost a file"
grep -q "FAILED, step: oldest" "$work/base.log" || { tail -8 "$work/base.log" >&2; die "the incomplete oldest base backup was not what failed"; }
grep -q "$oldest: a recorded file is missing" "$work/base.log" || { tail -8 "$work/base.log" >&2; die "the oldest base backup failed for another reason"; }
forget "$oldest" "$(tail -1 <<<"$expected")"
take_base_backup
# The oldest one that has to stay is gone. WAL-G lists the later ones as if nothing was missing.
oldest=$(docker exec "$db" awk '{print $1}' /var/lib/postgresql/pitr-base-backup-oldest)
[[ "$oldest" == "$(tail -1 <<<"$expected")" ]] || die "expected the next good base backup to be the oldest, found: $oldest"
docker exec "$db" sh -c "$in_env"'wal-g st rm "$1"' sh "basebackups_005/${oldest}_backup_stop_sentinel.json" >"$work/put.log" 2>&1 || die "st rm of the oldest finish marker"
unhealthy "the oldest base backup that has to be in the bucket is not there"
! base_backup -e KEEP_DAYS=0 "$db" || die "the weekly run passed although the oldest base backup is gone"
grep -q "FAILED, step: oldest" "$work/base.log" || { tail -8 "$work/base.log" >&2; die "the missing oldest base backup was not what failed"; }
forget "$oldest" "$(docker exec "$db" awk '$3 == "good" {name = $2} END {print name}' "$list")"
take_base_backup
docker exec -u postgres "$db" sh /opt/grenmet/pitr/pitr-health.sh >/dev/null || die "pitr-health.sh still fails after the oldest one was named again"
ok "a list without a good one, an oldest base backup that is forgotten, lacks a file or is missing are reported"

step "Recovery switched off and on again"
write_wal() { # write_wal <segments>
  for _ in $(seq "$1"); do
    sql "insert into pitr_marker(note) values ('more')" >/dev/null
    last_wal=$(sql "select pg_walfile_name(pg_switch_wal())")
  done
}
up
[[ "$(sql 'show archive_mode')" == off ]] || die "the database still archives without the overlay"
write_wal 4
sql checkpoint
up g1
write_wal 4
wait_for 60 "WAL segment $last_wal to be archived" archived
unhealthy "WAL is missing"
[[ -z "$(docker exec "$db" sh -c 'find "$PGDATA" -path "*walg_archive_status/*"')" ]] || die "WAL-G marked segments as uploaded on the data volume"
up g2
take_base_backup
write_wal 1
wait_for 60 "WAL segment $last_wal to be archived" archived
docker exec -u postgres "$db" sh /opt/grenmet/pitr/pitr-health.sh || die "pitr-health.sh fails after a new generation and a base backup"
ok "the health check finds the gap; a new generation and a base backup close it"

step "A second restore, from a base backup of the restored server"
# The restored copy takes the server's place, as after a real recovery: its volume, under the
# overlay, with a new generation. The first base backup still has the settings of its restore.
docker rm -f "$id-restore" "$db" >/dev/null
sed -i "s/pgdata: { name: .* }/pgdata: { name: $id-restore, external: true }/" "$work/base.yml"
up g3
take_base_backup
untidy=$(base_names)
# The runbook's step after a restore.
docker exec "$db" psql -U drill -d drill -v ON_ERROR_STOP=1 -q -c 'alter system reset restore_command' -c 'alter system reset recovery_target_time' \
  -c 'alter system reset recovery_target_timeline' -c 'alter system reset recovery_target_action' || die "the recovery settings could not be taken out"
take_base_backup
tidy=$(base_names | tail -1)
sql "insert into pitr_marker(note) values ('second before')"
sleep 1
second=$(sql "select clock_timestamp()")
sleep 1
sql "insert into pitr_marker(note) values ('second after')"
last_wal=$(sql "select pg_walfile_name(pg_switch_wal())")
wait_for 60 "WAL segment $last_wal to be archived" archived
docker exec -u postgres "$db" sh /opt/grenmet/pitr/pitr-health.sh || die "pitr-health.sh fails on the restored server"
restore_env "$work/restore.env" "$private_key" g3
copy="$id-restore-2"
for base in "$tidy" "$untidy"; do
  listed=$(good_since "$base")
  restore "$second"
  # PostgreSQL takes the last of two, so a forgotten step does not stop a restore.
  [[ "$commands" == "$([[ $base == "$tidy" ]] && echo 1 || echo 2)" ]] || die "unexpected number of recovery settings from $base: $commands"
  [[ "$(restored_rows)" == "before,other timeline,second before" ]] || die "expected the rows up to the second target from $base, got: $(restored_rows)"
done
ok "a restored server can be restored again, also when its recovery settings were left in"

awk -v a="${first_restore[0]}" -v b="${first_restore[1]}" -v c="${first_restore[2]}" -v s="$(sql "select pg_size_pretty(pg_database_size('drill'))")" 'BEGIN {
  printf "\nPITR drill passed. LOCAL restore time: %.1fs (fetch %.1fs, start and replay %.1fs) for a %s database.\nThis is not the staging recovery time.\n", c-a, b-a, c-b, s}'
