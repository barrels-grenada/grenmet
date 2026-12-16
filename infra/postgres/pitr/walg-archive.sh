#!/bin/sh
# archive_command for PostgreSQL (#2195). PostgreSQL keeps the segment and retries
# while this exits non-zero, so a failed upload never loses a segment; the health
# check alerts on pg_stat_archiver and pg_wal size.
#
# The bucket lock refuses ANY overwrite of an object younger than 28 days
# (https://developers.cloudflare.com/r2/buckets/bucket-locks/), and PGP output
# differs on every push. So a retry after an upload that succeeded but whose
# answer was lost would fail forever. After a failed push, treat the segment as
# archived when exactly this object is already in this cluster's prefix (the
# prefix holds the system identifier, so another cluster's WAL cannot match).
# R2 PUTs are atomic, so an existing object is complete. The check cannot tell
# a damaged object from a good one: that case is in the runbook.
set -u
. /opt/grenmet/pitr/pitr-env.sh || exit 1
file="$1"
name=$(basename "$file")
if wal-g wal-push "$file"; then
  exit 0
fi
# Exact object name: <segment>.zst (never .partial or .backup variants).
if wal-g st ls wal_005/ 2>/dev/null | awk -v n="$name.zst" -v m="wal_005/$name.zst" '$NF == n || $NF == m {f=1} END {exit !f}'; then
  echo "wal-push failed but wal_005/$name.zst is already archived; treating as done" >&2
  exit 0
fi
exit 1
