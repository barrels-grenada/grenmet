#!/bin/sh
# Source this (". /opt/grenmet/pitr/pitr-env.sh") before any wal-g command in the
# db container (#2195). Sets WALG_S3_PREFIX to
#   <PITR_WALG_S3_PREFIX>/<PITR_WALG_GENERATION>/<system identifier>
# The identifier tells clusters apart, but a restore KEEPS the source identifier
# (backup-fetch copies pg_control), so it cannot separate a restored cluster from
# its source. The generation does: raise it (g1, g2, ...) whenever a restore or a
# volume swap goes into production, and never enable archiving on an older copy
# of a volume. Reads pg_control, so it also works while the server is down.
LC_ALL=C
export LC_ALL
sysid=$(pg_controldata "${PGDATA:?PGDATA not set}" | awk -F': *' '/^Database system identifier/ {print $2}')
case "$sysid" in
  '' | *[!0-9]*)
    echo "pitr-env: cannot read a numeric system identifier" >&2
    return 1 2>/dev/null || exit 1
    ;;
esac
gen="${PITR_WALG_GENERATION:-}"
case "$gen" in
  g[0-9]*)
    case "${gen#g}" in
      *[!0-9]*) gen="" ;;
    esac
    ;;
  *) gen="" ;;
esac
if [ -z "$gen" ]; then
  echo "pitr-env: PITR_WALG_GENERATION must be g followed by digits (g1, g2, ...)" >&2
  return 1 2>/dev/null || exit 1
fi
WALG_S3_PREFIX="${PITR_WALG_S3_PREFIX:?PITR_WALG_S3_PREFIX not set}/$gen/$sysid"
export WALG_S3_PREFIX
# walg-archive.sh writes here and pitr-health.sh reports it until someone deletes it. On
# the data volume, so it outlives the container, and beside PGDATA, so no backup holds it.
PITR_ALREADY_ARCHIVED=/var/lib/postgresql/pitr-already-archived
# The result of the last base backup, for the same reasons in the same place.
PITR_BASE_BACKUP=/var/lib/postgresql/pitr-base-backup
# Reads `wal-g backup-list --json`; prints "<time> <name>" per base backup, oldest first.
pitr_backups() {
  tr '{' '\n' | sed -n 's/.*"backup_name":"\([^"]*\)".*"time":"\([^"]*\)".*/\2 \1/p' | sort
}
