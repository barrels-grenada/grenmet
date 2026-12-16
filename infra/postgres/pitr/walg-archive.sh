#!/bin/sh
# archive_command for PostgreSQL (#2195). PostgreSQL keeps the segment and retries
# while this exits non-zero, so a failed upload never loses a segment; the health
# check alerts on pg_stat_archiver and pg_wal size.
#
# The bucket lock refuses ANY overwrite of an object younger than 28 days
# (https://developers.cloudflare.com/r2/buckets/bucket-locks/), and PGP output
# differs on every push. So a retry after an upload that succeeded but whose
# answer was lost would fail forever. After a failed push, treat the segment as
# archived when its object is already in the bucket (R2 PUTs are atomic, so an
# existing object is complete).
set -u
file="$1"
name=$(basename "$file")
if wal-g wal-push "$file"; then
  exit 0
fi
if wal-g st ls wal_005/ 2>/dev/null | grep -F -q "$name."; then
  echo "wal-push failed but wal_005/$name.* is already archived; treating as done" >&2
  exit 0
fi
exit 1
