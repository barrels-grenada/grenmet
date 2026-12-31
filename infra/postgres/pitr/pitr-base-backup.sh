#!/bin/sh
# Takes a base backup, then removes the ones that no restore needs any more (#2195).
# Run it in the db container as postgres. On the host grenmet-base-backup@.timer does so
# every week, under the lock deploys use (docs/operations/pitr.md, "Weekly base backup").
# To take one by hand start its service, which takes the same lock.
#   sh /opt/grenmet/pitr/pitr-base-backup.sh             dry run: changes nothing
#   sh /opt/grenmet/pitr/pitr-base-backup.sh --confirm   takes the backup
# It leaves its result in $PITR_BASE_BACKUP. pitr-health.sh reports every result but a
# finished one, so a failure shows in the same alert as every other problem. It also lists
# the base backups that it made in $PITR_BASE_BACKUPS, and trusts no other. It remembers the
# oldest one that has to stay in $PITR_BASE_BACKUP_OLDEST, and fails when that one is gone, or
# when it does not know it any more.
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
case "$keep_days" in
  *[!0-9]*)
    echo "KEEP_DAYS must be a whole number of days" >&2
    exit 2
    ;;
esac
[ "$keep_days" -gt 28 ] || echo "KEEP_DAYS=$keep_days is within the bucket lock of 28 days" >&2

# Never two at once: they would share the result, the list and the removal. The lock of the
# service ends when that is stopped, but the run in the container goes on. This one ends with
# the last program that the run started.
if [ "$confirm" = yes ]; then
  exec 9>>"$PITR_BASE_BACKUP.lock"
  flock -n 9 || {
    echo "another base backup is still running: nothing was started" >&2
    exit 1
  }
fi

now() { date -u +%Y-%m-%dT%H:%M:%SZ; }
record() { # record <started|failed|done> <step or backup name>
  [ "$confirm" = yes ] || return 0
  printf '%s %s %s\n' "$1" "$(now)" "$2" >"$PITR_BASE_BACKUP.new"
  mv "$PITR_BASE_BACKUP.new" "$PITR_BASE_BACKUP"
}
refuse() {
  echo "$1" >&2
  exit 1
}
step=start
log=
ended() {
  status=$?
  [ -z "$log" ] || rm -f "$log"
  [ "$status" = 0 ] && return
  echo "Base backup FAILED, step: $step" >&2
  record failed "$step"
}
trap ended EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP
record started now

# Every question to the database and the bucket has a time limit, and is killed when it
# does not listen to it. Together they stay under the 30 minutes that a deploy waits for
# the lock.
step=settings
for setting in archive_mode data_checksums; do
  # Without the first a base backup cannot be restored to a later time, and without the
  # second WAL-G skips its check of the pages.
  [ "$(timeout -k 5 10 psql -Atc "show $setting")" = on ] || refuse "$setting is not on"
done

step=bucket
listing=$(timeout -k 10 40 wal-g backup-list --json 2>/dev/null)

# Only this server's own base backups may decide what is removed. Anybody who can write to
# the bucket can put another one there, and one made by hand was not checked.
only_ours() {
  unknown=$(printf '%s\n' "$listing" | pitr_unknown)
  [ "$unknown" = 0 ] || refuse "the bucket lists $unknown base backups that this server did not make: nothing is removed"
}
# Without this a run would take the next one for the oldest, and call that a success. In the
# first run nothing is remembered, and nothing but the new one is there.
new=
oldest_there() {
  oldest=$(pitr_oldest)
  there=$(printf '%s\n' "$listing" | pitr_backups | sed "s/^[^ ]* //")
  if [ -n "$oldest" ]; then
    printf '%s\n' "$there" | grep -qx "$oldest" ||
      refuse "$oldest is not in the bucket, but has to be: a restore cannot go back as far as it should. Nothing is removed"
  elif [ "$there" != "$new" ]; then
    refuse "this server does not remember the oldest base backup that has to be in the bucket, and others are there. Somebody has to name it (docs/operations/pitr.md, \"Name the oldest one\"). Nothing is removed"
  fi
}
both_lists() {
  sed 's/^/own /' "$PITR_BASE_BACKUPS" 2>/dev/null || true
  printf '%s\n' "$listing" | pitr_backups | sed 's/^/bucket /'
}
# The newest good one from before the window stays, because a restore to the window's first
# days starts from it. WAL-G's own "retain" counts backups instead: a few extra ones on one
# day would push out the older ones that the window still needs.
# Only the bucket's clock counts: its time for each backup, and for the new one as "now".
# By this server's clock, or the times on its list, a fresh one could count as old.
# WAL-G removes in the order of the names, which follow the log, so no clock changes it
# (--use-sentinel-time would: that is this server's clock). It gets the lowest name of all
# that must stay, so nothing newer than the one that is kept can go, whatever its name.
# Prints that name, then the name of the one that is kept.
oldest_needed() { # oldest_needed <time now> [<name of the new one, which is not an old one>]
  window=$(date -u -d "$1 $keep_days days ago" +%Y-%m-%dT%H:%M:%SZ)
  both_lists | awk -v window="$window" -v new="${2:-}" '
    $1 == "own" && $4 == "good" {good[$3] = 1}
    $1 == "bucket" {at[$3] = $2}
    END {
      for (name in at) if ((name in good) && name != new && at[name] <= window && at[name] > from) {from = at[name]; kept = name}
      if (from) for (name in at) if (at[name] >= from && (!keep || name < keep)) keep = name
      if (keep) print keep, kept
    }'
}

if [ "$confirm" = no ]; then
  size=$(timeout -k 5 10 psql -Atc 'select pg_size_pretty(sum(pg_database_size(oid))) from pg_database')
  echo "DRY RUN, nothing changes. --confirm would back up $size, next to $(printf '%s\n' "$listing" | pitr_backups | grep -c . || true) base backups."
  step=unknown
  only_ours
  step=oldest
  oldest_there
  # There is no new one to take the bucket's time from, and nothing is removed here.
  keep=$(oldest_needed "$(now)")
  keep=${keep% *}
  if [ -n "$keep" ]; then
    echo "By this server's clock it would keep $keep and everything newer, and remove:"
    step=retention
    timeout -k 10 60 wal-g delete before "$keep"
  else
    echo "By this server's clock it would remove nothing: no good base backup of this server is older than $keep_days days."
  fi
  exit 0
fi

# It ends only once the WAL that the backup needs is archived too: PostgreSQL waits for
# that itself (pg_backup_stop). When archiving is stuck that wait has no end and WAL-G does
# not stop for a signal, so it gets a limit of its own. --verify: WAL-G checks every page,
# but only notes a damaged one (looked up below).
step=push
WALG_STOP_BACKUP_TIMEOUT="${WALG_STOP_BACKUP_TIMEOUT:-5m}"
export WALG_STOP_BACKUP_TIMEOUT
log=$(mktemp)
pushed=0
timeout -k 30 1080 wal-g backup-push "$PGDATA" --verify >"$log" 2>&1 || pushed=$?
# On the list before anything else can fail. Only the name that WAL-G says it wrote: it
# also says one when it starts, before it knows whether that name is already taken.
new=$(sed -n 's/.*Wrote backup with name \(base_[0-9A-F]\{24\}\).*/\1/p' "$log" | tail -n 1)
made=$(now)
[ -z "$new" ] || echo "$made $new made" >>"$PITR_BASE_BACKUPS"
cat "$log"
[ "$pushed" = 0 ] || exit "$pushed"

step=listing
[ -n "$new" ] || refuse "WAL-G did not say which base backup it made"
listing=$(timeout -k 10 40 wal-g backup-list --json 2>/dev/null)
stored=$(printf '%s\n' "$listing" | pitr_backups | sed -n "s/ $new\$//p")
[ -n "$stored" ] || refuse "the bucket does not list $new"

step=pages
! grep -q 'Invalid page header' "$log" || refuse "$new holds a page with a damaged header: nothing older is removed"

step=folder
# What a restore asks of it, asked now, while there is time to take another one. It ends with
# 4 when the backup's own record names damaged pages.
status=0
sh /opt/grenmet/pitr/pitr-fetch.sh --check "$new" "$made" || status=$?
[ "$status" != 4 ] || step=pages
[ "$status" = 0 ] || refuse "nothing older than $new is removed"
# With the time that was just compared. The journal gets the same line, in case the list is lost.
echo "$made $new good" | tee -a "$PITR_BASE_BACKUPS"

step=unknown
only_ours

step=oldest
oldest_there
remember() { # remember <name of the oldest one that has to stay>
  printf '%s %s\n' "$1" "$gen/$sysid" >"$PITR_BASE_BACKUP_OLDEST.new"
  mv "$PITR_BASE_BACKUP_OLDEST.new" "$PITR_BASE_BACKUP_OLDEST"
}
keep=$(oldest_needed "$stored" "$new")
kept=${keep#* }
# While nothing is old enough to go, the oldest one is the one remembered before, and in the
# first run the new one.
kept=${kept:-${oldest:-$new}}
# A restore to the window's first days has only this one. It was good when it was made, but a
# file of it can be gone since, and WAL-G lists it all the same: compare its files in every run.
if [ "$kept" != "$new" ]; then
  listed=$(awk -v name="$kept" '$2 == name && $3 == "good" {time = $1} END {print time}' "$PITR_BASE_BACKUPS")
  sh /opt/grenmet/pitr/pitr-fetch.sh --check "$kept" "$listed"
fi
# Before the removal: cut off after it, the health check would miss one that had to go.
remember "$kept"
if [ -n "$keep" ]; then
  step=retention
  timeout -k 10 150 wal-g delete before "${keep% *}" --confirm
fi
record done "$new"
echo "Base backup $new finished"
