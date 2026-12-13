"""Helpers for re-runnable concurrent index builds in Alembic migrations (#3162).

``REINDEX INDEX CONCURRENTLY`` builds a replacement named ``<index>_ccnew``. When the
reindex itself fails (for example on the migration lock timeout) Postgres leaves that
replacement behind, INVALID, and every re-run would add another (``_ccnew1``, ...).
Invalid leftovers still receive writes, so they slow the table until dropped.

Each helper takes an optional ``schema`` (default: ``current_schema()``) for indexes in
another schema such as ``hr`` or ``bookings`` (#3768).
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
    "AND c.relnamespace = to_regnamespace(coalesce(cast(:schema AS text), current_schema()))"
)
_VALID = text(
    "SELECT i.indisvalid FROM pg_index i "
    "JOIN pg_class c ON c.oid = i.indexrelid "
    "WHERE c.relname = :name "
    "AND c.relnamespace = to_regnamespace(coalesce(cast(:schema AS text), current_schema()))"
)


def _qualified(schema: str | None, name: str) -> str:
    # Names come from the catalog or the migration itself, so quoting is enough.
    return f'"{schema}"."{name}"' if schema else f'"{name}"'


def drop_invalid_ccnew_indexes(
    bind: Connection, table: str, name: str, schema: str | None = None
) -> list[str]:
    """Drop invalid ``<name>_ccnew*`` leftovers on ``table``; return what was dropped.

    Call inside an ``autocommit_block`` (DROP INDEX CONCURRENTLY cannot run in a
    transaction). Only invalid indexes with that exact prefix on that table go."""
    leftovers = list(
        bind.scalars(_INVALID_CCNEW, {"table": table, "name": name, "schema": schema})
    )
    for leftover in leftovers:
        bind.exec_driver_sql(
            f"DROP INDEX CONCURRENTLY IF EXISTS {_qualified(schema, leftover)}"
        )
    return leftovers


def repair_invalid_index(
    bind: Connection, table: str, name: str, schema: str | None = None
) -> None:
    """Rebuild ``name`` when it is INVALID, first clearing earlier failed rebuilds.

    Call inside an ``autocommit_block``. Does nothing for a valid or missing index."""
    if bind.scalar(_VALID, {"name": name, "schema": schema}) is False:
        drop_invalid_ccnew_indexes(bind, table, name, schema)
        bind.exec_driver_sql(f"REINDEX INDEX CONCURRENTLY {_qualified(schema, name)}")
