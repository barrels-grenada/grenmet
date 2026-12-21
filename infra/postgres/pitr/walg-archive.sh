#!/bin/sh
# archive_command for PostgreSQL (#2195). PostgreSQL keeps the segment and retries
# while this exits non-zero, so a failed upload never loses a segment; the health
# check alerts on pg_stat_archiver and pg_wal size.
#
# The bucket lock refuses ANY overwrite of an object younger than 28 days
# (https://developers.cloudflare.com/r2/buckets/bucket-locks/), and PGP output
# differs on every push. So a retry after an upload that succeeded but whose
# answer was lost would fail forever. After a failed push, treat the segment as
# archived when exactly this object is already in this prefix AND it was uploaded
# after this segment was written.
#
# The time matters: a server put back from a snapshot keeps its identifier and
# generation and writes the same segment names again, with different content. The
# older object is then not this segment, and exiting 0 would let PostgreSQL delete
# WAL that is stored nowhere. Failing keeps it, and the health check alerts.
# Not covered: two servers archiving to one prefix at the same time, and a damaged
# object (docs/operations/pitr.md, "Stuck archive"). R2 PUTs are atomic, so an
# existing object is complete.
set -u
. /opt/grenmet/pitr/pitr-env.sh || exit 1
file="$1"
name=$(basename "$file")
if wal-g wal-push "$file"; then
  exit 0
fi
# Exact object name: <segment>.zst (never .partial or .backup variants). A line reads
# "obj <size> <date> <time> <offset> UTC <name>"; print its date, time and offset.
uploaded=$(wal-g st ls wal_005/ 2>/dev/null |
  awk -v n="$name.zst" -v m="wal_005/$name.zst" '$NF == n || $NF == m {print $(NF-4), $(NF-3), $(NF-2); exit}')
[ -n "$uploaded" ] || exit 1
uploaded=$(date -d "$uploaded" +%s 2>/dev/null) || exit 1
written=$(stat -c %Y "$file") || exit 1
# 60 seconds allows for a difference between this host's clock and the store's.
if [ "$((uploaded + 60))" -ge "$written" ]; then
  echo "wal-push failed but wal_005/$name.zst is already archived; treating as done" >&2
  exit 0
fi
echo "wal_005/$name.zst is older than this segment, so this database is a restored or rolled-back copy writing into its old archive: raise PITR_WALG_GENERATION (docs/operations/pitr.md, Stuck archive)" >&2
exit 1
