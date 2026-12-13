"""Helpers for re-runnable concurrent index builds in Alembic migrations (#3162).

``REINDEX INDEX CONCURRENTLY`` builds a replacement named ``<index>_ccnew``. When the
reindex itself fails (for example on the migration lock timeout) Postgres leaves that
replacement behind, INVALID, and every re-run would add another (``_ccnew1``, ...).
Invalid leftovers still receive writes, so they slow the table until dropped.
"""

from sqlalchemy import Connection, text

# ``left(...) = name || '_ccnew'`` rather than LIKE: underscores in an index name are
# LIKE wildcards. Postgres numbers later leftovers ``_ccnew1``, ``_ccnew2``, so match
# the prefix and ignore the suffix.
_INVALID_CCNEW = text(
    "SELECT c.relname FROM pg_index i "
    "JOIN pg_class c ON c.oid = i.indexrelid "
    "JOIN pg_class t ON t.oid = i.indrelid "
    "WHERE NOT i.indisvalid "
    "AND t.relname = :table "
    "AND left(c.relname, length(:name) + 6) = :name || '_ccnew' "
    "AND c.relnamespace = current_schema()::regnamespace"
)
_VALID = text(
    "SELECT i.indisvalid FROM pg_index i "
    "JOIN pg_class c ON c.oid = i.indexrelid "
    "WHERE c.relname = :name AND c.relnamespace = current_schema()::regnamespace"
)


def drop_invalid_ccnew_indexes(bind: Connection, table: str, name: str) -> list[str]:
    """Drop invalid ``<name>_ccnew*`` leftovers on ``table``; return what was dropped.

    Call inside an ``autocommit_block`` (DROP INDEX CONCURRENTLY cannot run in a
    transaction). Only invalid indexes with that exact prefix on that table go."""
    leftovers = list(bind.scalars(_INVALID_CCNEW, {"table": table, "name": name}))
    for leftover in leftovers:
        # Names come from pg_class, so quoting is enough.
        bind.exec_driver_sql(f'DROP INDEX CONCURRENTLY IF EXISTS "{leftover}"')
    return leftovers


def repair_invalid_index(bind: Connection, table: str, name: str) -> None:
    """Rebuild ``name`` when it is INVALID, first clearing earlier failed rebuilds.

    Call inside an ``autocommit_block``. Does nothing for a valid or missing index."""
    if bind.scalar(_VALID, {"name": name}) is False:
        drop_invalid_ccnew_indexes(bind, table, name)
        bind.exec_driver_sql(f'REINDEX INDEX CONCURRENTLY "{name}"')
