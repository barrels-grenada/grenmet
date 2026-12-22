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
  docker volume rm "$id-pgdata" "$id-restore" >/dev/null 2>&1 || true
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
started=$SECONDS
walg "$db" sh -c "$in_env"'wal-g backup-push "$PGDATA"' >"$work/push.log" 2>&1 || { tail -5 "$work/push.log" >&2; die "backup-push"; }
ok "backup-push took $((SECONDS - started))s"
sql "insert into pitr_marker(note) values ('before')"
sleep 2
target=$(sql "select clock_timestamp()")
sleep 2
sql "insert into pitr_marker(note) values ('after')"
# A newer base backup, as after a week: a restore to the target must not start from it.
walg "$db" sh -c "$in_env"'wal-g backup-push "$PGDATA"' >"$work/push2.log" 2>&1 || { tail -5 "$work/push2.log" >&2; die "second backup-push"; }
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
restore_env() { # restore_env <file> <pgp key>
  (
    umask 077
    cat >"$1" <<EOF
WALG_S3_PREFIX=s3://pitr/drill/pitr/g1/$sysid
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
docker volume create "$id-restore" >/dev/null
restore_started=$(date +%s.%N)
docker run --rm --name "$id-fetch" --network "$id" -v "$id-restore:/var/lib/postgresql" --env-file "$work/restore.env" "$image" sh -c '
  set -e
  D=/var/lib/postgresql/18/docker; mkdir -p "$D" && chmod 700 "$D"
  wal-g backup-fetch "$D" "$1"
  touch "$D/recovery.signal"
  cat >> "$D/postgresql.auto.conf" <<EOF
restore_command = '"'"'wal-g wal-fetch %f %p'"'"'
recovery_target_time = '"'"'$0'"'"'
recovery_target_action = promote
EOF' "$target" "$base" >"$work/fetch.log" 2>&1 || { tail -5 "$work/fetch.log" >&2; die "backup-fetch"; }
fetched=$(date +%s.%N)
# The runbook's check before starting a restored database: a backup can carry settings that
# run commands. Only our own restore_command may be there.
commands=$(docker run --rm --name "$id-fetch" -v "$id-restore:/var/lib/postgresql" "$image" sh -c '
  cd /var/lib/postgresql/18/docker && grep -hiE "^[[:space:]]*(include|data_directory|jit_provider|[a-z_.]*(command|librar))" postgresql.conf postgresql.auto.conf' || true)
[[ "$commands" == "restore_command = 'wal-g wal-fetch %f %p'" ]] || die "unexpected commands in the restored settings: $commands"
docker run -d --name "$id-restore" --network "$id" -v "$id-restore:/var/lib/postgresql" --env-file "$work/restore.env" "$image" >/dev/null
rsql() { docker exec "$id-restore" psql -v ON_ERROR_STOP=1 -U drill -d drill -qAtc "$1"; }
promoted() { [[ "$(rsql 'select pg_is_in_recovery()')" == f ]]; }
end=$((SECONDS + 90))
until promoted 2>/dev/null; do
  # PostgreSQL stops itself when the archive ends before the target time.
  [[ "$(docker inspect -f '{{.State.Running}}' "$id-restore")" == true ]] || die "the restored database stopped before the target time"
  ((SECONDS < end)) || die "timed out after 90s waiting for recovery"
  sleep 0.5
done
ready=$(date +%s.%N)
docker logs "$id-restore" 2>&1 | grep -E 'recovery stopping|archive recovery complete' || die "no recovery stop in the log"

[[ "$(rsql "select string_agg(note, ',' order by t) from pitr_marker")" == before ]] || die "expected only the row written before the target, got: $(rsql 'select string_agg(note, $$,$$) from pitr_marker')"
[[ "$(sql "select string_agg(note, ',' order by t) from pitr_marker")" == before,after ]] || die "the source database changed"
[[ "$(rsql 'select count(*) from pgbench_accounts')" == "$((scale * 100000))" ]] || die "restored row count"
[[ "$(rsql 'show archive_mode')" == off ]] || die "the restored copy must not archive"
ok "the row before the target is there, the row after it is not, all $((scale * 100000)) data rows are back"

step "Retention with the public key only"
walg "$db" sh -c "$in_env"'wal-g delete retain FULL 1 --confirm' >"$work/delete.log" 2>&1 || { tail -5 "$work/delete.log" >&2; die "wal-g delete"; }
left=$(walg "$db" sh -c "$in_env"'wal-g backup-list 2>/dev/null' | grep -c '^base_' || true)
[[ "$left" == 1 ]] || die "expected 1 base backup after delete, found $left"
verify=$(walg "$db" sh -c "$in_env"'wal-g wal-verify integrity 2>/dev/null') || die "wal-verify"
grep -q 'integrity check status: OK' <<<"$verify" || { printf '%s\n' "$verify" >&2; die "WAL is missing after the oldest backup was deleted"; }
ok "backup-list, delete and wal-verify work without the private key, and no WAL is missing"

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
walg "$db" sh -c "$in_env"'wal-g backup-push "$PGDATA"' >"$work/push3.log" 2>&1 || { tail -5 "$work/push3.log" >&2; die "backup-push in the new generation"; }
write_wal 1
wait_for 60 "WAL segment $last_wal to be archived" archived
docker exec -u postgres "$db" sh /opt/grenmet/pitr/pitr-health.sh || die "pitr-health.sh fails after a new generation and a base backup"
ok "the health check finds the gap; a new generation and a base backup close it"

awk -v a="$restore_started" -v b="$fetched" -v c="$ready" -v s="$(sql "select pg_size_pretty(pg_database_size('drill'))")" 'BEGIN {
  printf "\nPITR drill passed. LOCAL restore time: %.1fs (fetch %.1fs, start and replay %.1fs) for a %s database.\nThis is not the staging recovery time.\n", c-a, b-a, c-b, s}'
