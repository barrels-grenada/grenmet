#!/bin/sh
# archive_command for PostgreSQL (#2195). PostgreSQL keeps the segment and retries
# while this exits non-zero, so a failed upload never loses a segment; the health
# check alerts on pg_stat_archiver.
set -eu
exec wal-g wal-push "$1"
