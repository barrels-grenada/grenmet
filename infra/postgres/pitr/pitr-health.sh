#!/bin/sh
# PITR health check (#2195). Run inside the db container:
#   docker exec grenmet-db-1 /opt/grenmet/pitr/pitr-health.sh
# Exit 0 = healthy; otherwise one line per problem.
# MAX_WAL_AGE_SECONDS: newest archived segment (default 900; archive_timeout is 300).
# MAX_PG_WAL_MB: size of pg_wal (default 2048). A failing archive keeps every
# segment and a full disk makes PostgreSQL PANIC, so this must alert first.
# MIN_DISK_FREE_PCT: free space on the data volume (default 20).
# MAX_BASE_AGE_HOURS: newest base backup (default 192 = weekly plus a day of slack).
set -eu
. /opt/grenmet/pitr/pitr-env.sh
max_wal="${MAX_WAL_AGE_SECONDS:-900}"
max_base="${MAX_BASE_AGE_HOURS:-192}"
max_pgwal="${MAX_PG_WAL_MB:-2048}"
min_free="${MIN_DISK_FREE_PCT:-20}"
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

latest=$(wal-g backup-list --json 2>/dev/null | sed -n 's/.*"time":"\([^"]*\)".*/\1/p' | tail -n 1)
if [ -z "$latest" ]; then
  fail "no base backup in the bucket"
else
  base_age=$(( ( $(date +%s) - $(date -d "$latest" +%s) ) / 3600 ))
  [ "$base_age" -le "$max_base" ] || fail "newest base backup is ${base_age}h old (limit ${max_base}h)"
fi

[ "$bad" = "0" ] && echo "PITR healthy: WAL ${age}s old, newest base backup ${latest:-none}"
exit "$bad"
