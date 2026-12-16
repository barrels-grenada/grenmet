#!/bin/sh
# Source this (". /opt/grenmet/pitr/pitr-env.sh") before any wal-g command in the
# db container (#2195). It puts the cluster's PostgreSQL system identifier in the
# WAL-G prefix, so every cluster has its own archive: a new cluster (a restore
# promoted to production, a re-initialised volume, a major upgrade) gets a new
# prefix and can never be mistaken for the old one. Reads pg_control, so it also
# works while the server is down.
sysid=$(pg_controldata "${PGDATA:?PGDATA not set}" | awk -F': *' '/^Database system identifier/ {print $2}')
[ -n "$sysid" ] || { echo "pitr-env: cannot read the system identifier" >&2; return 1 2>/dev/null || exit 1; }
WALG_S3_PREFIX="${PITR_WALG_S3_PREFIX:?PITR_WALG_S3_PREFIX not set}/$sysid"
export WALG_S3_PREFIX
