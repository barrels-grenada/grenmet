#!/bin/sh
# PITR health check (#2195). Run inside the db container:
#   docker exec -u postgres grenmet-db-1 sh /opt/grenmet/pitr/pitr-health.sh
# Exit 0 = healthy; otherwise one line per problem. A deploy prints them in its public
# log, so they hold numbers, states and times only, never text from a file or the bucket.
# MAX_WAL_AGE_SECONDS: newest archived segment (default 900; archive_timeout is 300).
# MAX_PG_WAL_MB: size of pg_wal (default 2048). A failing archive keeps every
# segment and a full disk makes PostgreSQL PANIC, so this must alert first.
# MIN_DISK_FREE_PCT: free space on the data volume (default 20).
# MAX_BASE_AGE_HOURS: newest base backup (default 192 = weekly plus a day of slack).
# MAX_BASE_MINUTES: a base backup that takes longer was cut off (default 60).
set -eu
. /opt/grenmet/pitr/pitr-env.sh
max_wal="${MAX_WAL_AGE_SECONDS:-900}"
max_base="${MAX_BASE_AGE_HOURS:-192}"
max_pgwal="${MAX_PG_WAL_MB:-2048}"
min_free="${MIN_DISK_FREE_PCT:-20}"
max_minutes="${MAX_BASE_MINUTES:-60}"
bad=0
fail() { echo "PITR UNHEALTHY: $1"; bad=1; }

mode=$(psql -Atc "show archive_mode")
[ "$mode" = "on" ] || fail "archive_mode is $mode"

row=$(psql -Atc "select coalesce(extract(epoch from now()-last_archived_time)::int, -1), coalesce(last_failed_time > last_archived_time, last_archived_time is null)::int from pg_stat_archiver")
age=${row%%|*}
failing=${row##*|}
[ "$failing" = "0" ] || fail "latest WAL archive attempt failed (see pg_stat_archiver)"
if [ "$age" -lt 0 ] || [ "$age" -gt "$max_wal" ]; then
  fail "newest archived WAL is ${age}s old (limit ${max_wal}s)"
fi

pgwal=$(psql -Atc "select coalesce(sum(size),0)/1048576 from pg_ls_waldir()" | cut -d. -f1)
[ "$pgwal" -le "$max_pgwal" ] || fail "pg_wal holds ${pgwal} MB (limit ${max_pgwal} MB): archiving is falling behind"
used=$(df -P "$(psql -Atc 'show data_directory')" | awk 'NR==2 {gsub("%","",$5); print $5}')
free=$((100 - used))
[ "$free" -ge "$min_free" ] || fail "data volume has ${free}% free (minimum ${min_free}%)"

# With a wrong key or no network WAL-G retries for minutes without a word, so both
# questions to the bucket have a time limit.
listing=$(timeout 40 wal-g backup-list --json 2>/dev/null) || listing=
latest=$(printf '%s\n' "$listing" | pitr_backups | tail -n 1)
# Whoever can write to the bucket can put a base backup there, and a restore could start
# from it.
unknown=$(printf '%s\n' "$listing" | pitr_unknown)
[ "$unknown" = 0 ] || fail "the bucket lists $unknown base backups that this server did not make"
newest=${latest#* }
latest=${latest%% *}
if [ -z "$latest" ]; then
  fail "no base backup in the bucket, or the bucket did not answer"
else
  base_age=$(( ( $(date +%s) - $(date -d "$latest" +%s) ) / 3600 ))
  [ "$base_age" -le "$max_base" ] || fail "newest base backup is ${base_age}h old (limit ${max_base}h)"
  # What pitr-base-backup.sh left here says more than the bucket does: a failure shows
  # at once, and the newest one in the bucket must be the last one made here.
  state= at= made=
  [ ! -f "$PITR_BASE_BACKUP" ] || read -r state at made <"$PITR_BASE_BACKUP" || true
  since=$(date -d "${at:-1970-01-01}" +%s 2>/dev/null) || since=0
  since=$(( ( $(date +%s) - since ) / 60 ))
  [ "$since" -ge 0 ] || fail "the last base backup is dated in the future"
  # A restore starts only from a base backup with a "good" line, and takes its time from it.
  listed_good() { grep -Eqx "[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:]{8}Z $1 good" "$PITR_BASE_BACKUPS"; }
  case "$state" in
    done)
      if [ "$unknown" != 0 ]; then
        : # said above
      elif [ "$made" != "$newest" ]; then
        fail "the newest base backup in the bucket is not the last one this server made"
      # A list that was lost and written again holds no good one, and a restore starts only
      # from a good one.
      elif ! listed_good "$newest"; then
        fail "the newest base backup is not marked good on this server's list: take a new one"
      fi
      [ "$base_age" -gt "$max_base" ] || [ "$since" -le $((max_base * 60)) ] ||
        fail "this server made its last base backup $((since / 60))h ago (limit ${max_base}h)"
      ;;
    started) [ "$since" -le "$max_minutes" ] || fail "the last base backup started $((since / 60))h ago and did not finish" ;;
    failed) fail "the last base backup failed" ;;
    *) fail "this server has no record of a base backup: start grenmet-base-backup@.service" ;;
  esac
  # Every finished run leaves the name of the oldest one that has to stay.
  oldest=$(pitr_oldest)
  if [ -n "$oldest" ] || [ "$state" = done ]; then
    if ! printf '%s\n' "$listing" | pitr_backups | grep -q " $oldest\$"; then
      fail "the oldest base backup that has to be in the bucket is not there: a restore cannot go back as far as it should"
    elif ! listed_good "$oldest"; then
      fail "the oldest base backup that has to stay is not marked good on this server's list: a restore refuses it"
    fi
  fi
  # Every check above also passes when older WAL was never stored, and a restore from
  # before such a gap stops at it. Segments still waiting here are late, not missing.
  waiting=$(psql -Atc "select count(*) from pg_ls_archive_statusdir() where name like '%.ready'")
  verified=$(WALG_INTEGRITY_MAX_DELAYED_WALS="$waiting" timeout 40 wal-g wal-verify integrity 2>/dev/null) || true
  integrity=$(printf '%s\n' "$verified" | sed -n 's/.*integrity check status: *\([A-Z]*\).*/\1/p')
  # A lost range is a failure wherever it is; WAL-G only warns about some of them.
  case "$verified" in *MISSING_LOST*) integrity=LOST ;; esac
  case "$integrity" in
    OK | WARNING) ;;
    *) fail "WAL is missing between the oldest base backup and now (wal-verify: ${integrity:-no answer})" ;;
  esac
fi

if [ -s "$PITR_ALREADY_ARCHIVED" ]; then
  fail "$(grep -c . "$PITR_ALREADY_ARCHIVED") refused pushes counted as already archived: check them, then delete $PITR_ALREADY_ARCHIVED"
fi

# The runbook takes "healthy" with a time, in the summary of a deploy, as the record that this
# base backup was good. A run that is not finished, or was killed, has not checked its own.
if [ "$bad" != "0" ]; then
  :
elif [ "$state" = started ]; then
  echo "PITR in progress: WAL ${age}s old, a base backup is not finished, so none is named"
else
  echo "PITR healthy: WAL ${age}s old, newest base backup $(date -u -d "$latest" +%Y-%m-%dT%H:%M:%SZ)"
fi
exit "$bad"
