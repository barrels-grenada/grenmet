#!/bin/sh
# Takes a base backup, then removes the ones that no restore needs any more (#2195).
# Run it in the db container as postgres. On the host grenmet-base-backup@.timer does so
# every week, under the lock deploys use (docs/operations/pitr.md, "Weekly base backup").
#   sh /opt/grenmet/pitr/pitr-base-backup.sh             dry run: changes nothing
#   sh /opt/grenmet/pitr/pitr-base-backup.sh --confirm   takes the backup
# It leaves its result in $PITR_BASE_BACKUP. pitr-health.sh reports every result but a
# finished one, so a failure shows in the same alert as every other problem.
# KEEP_DAYS: a restore can go back at least this far (default 35). It must stay longer than
# the bucket lock (28 days), which refuses to delete anything younger.
set -eu
umask 077
. /opt/grenmet/pitr/pitr-env.sh
keep_days="${KEEP_DAYS:-35}"
case "$*" in
  '') confirm=no ;;
  --confirm) confirm=yes ;;
  *)
    echo "usage: pitr-base-backup.sh [--confirm]" >&2
    exit 2
    ;;
esac

record() { # record <started|failed|done> <step or backup name>
  [ "$confirm" = yes ] || return 0
  printf '%s %s %s\n' "$1" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$2" >"$PITR_BASE_BACKUP.new"
  mv "$PITR_BASE_BACKUP.new" "$PITR_BASE_BACKUP"
}
step=start
ended() {
  status=$?
  [ "$status" = 0 ] && return
  echo "Base backup FAILED, step: $step" >&2
  record failed "$step"
}
trap ended EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP
record started now

step=archiving
[ "$(psql -Atc 'show archive_mode')" = on ] || {
  echo "archive_mode is not on, so a base backup could not be restored to a later time" >&2
  exit 1
}

# Every question to the bucket has a time limit, and together they stay under the 30
# minutes that a deploy waits for the lock.
step=bucket
before=$(timeout 60 wal-g backup-list --json 2>/dev/null)
before=$(printf '%s\n' "$before" | pitr_backups)

# The newest backup from before the window stays, because a restore to the window's first
# days starts from it. WAL-G's own "retain" counts backups instead: a few extra ones on one
# day would push out the older ones that the window still needs.
window=$(date -u -d "$keep_days days ago" +%Y-%m-%dT%H:%M:%SZ)
oldest_needed() { awk -v window="$window" '$1 <= window {name = $2} END {print name}'; }

if [ "$confirm" = no ]; then
  size=$(psql -Atc 'select pg_size_pretty(sum(pg_database_size(oid))) from pg_database')
  echo "DRY RUN, nothing changes. --confirm would back up $size, next to $(printf '%s\n' "$before" | grep -c . || true) base backups."
  keep=$(printf '%s\n' "$before" | oldest_needed)
  if [ -n "$keep" ]; then
    echo "It would keep $keep and everything newer, and remove:"
    step=retention
    timeout 180 wal-g delete before "$keep" --use-sentinel-time
  else
    echo "It would remove nothing: no base backup is older than $keep_days days."
  fi
  exit 0
fi

# It ends only once the WAL that the backup needs is archived too: PostgreSQL waits for
# that itself (pg_backup_stop). WAL-G's --wait-for-archive asks the bucket instead, once a
# minute, and walg-archive.sh already answers for the bucket.
# --verify: WAL-G checks every page, but only notes a damaged one (looked up below).
step=push
timeout 1200 wal-g backup-push "$PGDATA" --verify

step=listing
after=$(timeout 60 wal-g backup-list --json 2>/dev/null)
after=$(printf '%s\n' "$after" | pitr_backups)
new=$(printf '%s\n' "$after" | before="$before" awk '
  BEGIN { n = split(ENVIRON["before"], old, "\n"); for (i = 1; i <= n; i++) seen[old[i]] }
  NF && !($0 in seen) { print $2 }')
[ "$(printf '%s\n' "$new" | grep -c .)" = 1 ] || {
  echo "the bucket does not list exactly one new base backup" >&2
  exit 1
}

step=pages
files=$(timeout 60 wal-g st cat "basebackups_005/$new/files_metadata.json" 2>/dev/null)
case "$files" in
  *'"CorruptBlocks":{'*)
    echo "$new holds damaged pages: nothing older is removed" >&2
    exit 1
    ;;
  *'"Files":{'*) ;;
  *)
    echo "cannot read the file list of $new" >&2
    exit 1
    ;;
esac

step=retention
keep=$(printf '%s\n' "$after" | oldest_needed)
if [ -n "$keep" ]; then
  timeout 180 wal-g delete before "$keep" --use-sentinel-time --confirm
fi
record done "$new"
echo "Base backup $new finished"
