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
WALG_S3_PREFIX="${PITR_WALG_S3_PREFIX:?PITR_WALG_S3_PREFIX not set}/${PITR_WALG_GENERATION:?PITR_WALG_GENERATION not set (g1, g2, ...)}/$sysid"
export WALG_S3_PREFIX
