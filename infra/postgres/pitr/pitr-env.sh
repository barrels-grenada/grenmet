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
# The result of the last base backup, and the list of all that this server made, as
# "<time> <name> made" and, once it is checked, "<time> <name> good". For the
# same reasons in the same place. The times are by this server's clock: they never decide
# what is removed, but a restore compares its base backup with them (pitr-fetch.sh).
PITR_BASE_BACKUP=/var/lib/postgresql/pitr-base-backup
PITR_BASE_BACKUPS=/var/lib/postgresql/pitr-base-backups
# The oldest base backup that has to be in the bucket, as "<name> <generation>/<system
# identifier>". When it is gone a restore cannot go back as far as it should, and nothing
# in the bucket says so. It stays reported until someone names another one here.
PITR_BASE_BACKUP_OLDEST=/var/lib/postgresql/pitr-base-backup-oldest
# Prints that name, or nothing when none is remembered for this generation and cluster.
pitr_oldest() {
  [ ! -f "$PITR_BASE_BACKUP_OLDEST" ] ||
    awk -v here="$gen/$sysid" '$2 == here && $1 ~ /^base_[0-9A-F]+$/ {print $1}' "$PITR_BASE_BACKUP_OLDEST"
}
# Reads `wal-g backup-list --json`; prints "<time> <name>" per base backup, oldest first.
# The time is the bucket's: when it stored the file that finishes the backup.
# It leaves out every name and time that WAL-G would not write itself.
pitr_backups() {
  tr '{' '\n' | sed -n 's/.*"backup_name":"\(base_[0-9A-F]\{24\}\)".*"time":"\([0-9TZ:.+-]*\)".*/\2 \1/p' | sort
}
# Reads the same; prints how many entries are not on this server's list.
pitr_unknown() {
  tr '{' '\n' | grep '"backup_name":' | {
    entries=$(cat)
    known=$({
      sed 's/^/own /' "$PITR_BASE_BACKUPS" 2>/dev/null || true
      printf '%s\n' "$entries" | pitr_backups | sed 's/^/bucket /'
    } | awk '$1 == "own" {own[$3] = 1} $1 == "bucket" && ($3 in own) {n++} END {print n + 0}')
    echo $(($(printf '%s' "$entries" | grep -c '' || true) - known))
  }
}
