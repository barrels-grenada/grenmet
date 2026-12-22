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
# Not covered (docs/operations/pitr.md, "Stuck archive"): two servers archiving to one
# prefix at the same time, a damaged object, and someone with the host's token who
# stores junk under a segment's name before the segment exists. R2 PUTs are atomic,
# so an existing object is complete.
set -u
. /opt/grenmet/pitr/pitr-env.sh || exit 1
file="$1"
name=$(basename "$file")
# Only this segment, never the next ones in the background: for those WAL-G leaves a mark on
# the data volume and later answers "done" without looking at the store. On a volume that was
# put back, or in a new generation, that segment would be stored nowhere.
export TOTAL_BG_UPLOADED_LIMIT=0
if wal-g wal-push "$file"; then
  exit 0
fi
# Ask for this one object, never a listing: other objects' names must not be able to
# answer for it. The line reads "obj <size> <date> <time> <offset> UTC <name>", then a
# version id when the store returns one.
object="wal_005/$name.zst"
uploaded=$(TZ=UTC wal-g st stat "$object" 2>/dev/null |
  awk -v n="$object" '$1 == "obj" && $7 == n {print $3, $4, $5}')
[ -n "$uploaded" ] || exit 1
uploaded=$(date -d "$uploaded" +%s 2>/dev/null) || exit 1
written=$(stat -c %Y "$file") || exit 1
# 60 seconds allows for a difference between this host's clock and the store's.
if [ "$((uploaded + 60))" -ge "$written" ]; then
  echo "wal-push failed but $object is already archived; treating as done" >&2
  # Nobody reads that line, so leave a record for the health check. It never changes the answer.
  echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) $name" >>"$PITR_ALREADY_ARCHIVED" ||
    echo "cannot write $PITR_ALREADY_ARCHIVED" >&2
  exit 0
fi
echo "$object is older than this segment, so this database is a restored or rolled-back copy writing into its old archive: raise PITR_WALG_GENERATION (docs/operations/pitr.md, Stuck archive)" >&2
exit 1
