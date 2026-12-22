"""Schema health queries over the migrated databases (#2196, part 1).

The idea (not the code) comes from Splinter, the lint set behind Supabase's
database advisor (PostgreSQL licence). Each check below is our own query over
``pg_catalog`` and returns a sorted list of stable identifiers, one per finding.
Objects owned by an extension (PostGIS tables, extension functions) are never
reported: we cannot change them.

Splinter numbers: 0001 unindexed foreign keys, 0004 no primary key, 0009
duplicate index, 0010 security-definer view, 0011 mutable function
``search_path``, 0014 extension in ``public``.
"""

from sqlalchemy import text
from sqlalchemy.engine import Connection

# Relations and routines that are not ours to fix.
_OUR_RELATION = """
    n.nspname NOT IN ('pg_catalog', 'information_schema')
    AND n.nspname NOT LIKE 'pg\\_toast%'
    AND n.nspname NOT LIKE 'pg\\_temp%'
    AND NOT EXISTS (
        SELECT 1 FROM pg_depend d
        WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid
          AND d.deptype = 'e'
    )
"""

UNINDEXED_FOREIGN_KEYS = """
SELECT n.nspname || '.' || c.relname || ':' || con.conname
FROM pg_constraint con
JOIN pg_class c ON c.oid = con.conrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE con.contype = 'f'
  AND con.conparentid = 0
  AND __OUR_RELATION__
  AND NOT EXISTS (
      -- A covering index is valid, not partial, and starts with the FK
      -- columns in the same order.
      SELECT 1 FROM pg_index i
      WHERE i.indrelid = con.conrelid
        AND i.indisvalid
        AND i.indpred IS NULL
        AND i.indnkeyatts >= cardinality(con.conkey)
        AND NOT EXISTS (
            SELECT 1 FROM unnest(con.conkey) WITH ORDINALITY AS k(attnum, pos)
            WHERE (i.indkey::int2[])[k.pos - 1] IS DISTINCT FROM k.attnum
        )
  )
ORDER BY 1
"""

TABLES_WITHOUT_PRIMARY_KEY = """
SELECT n.nspname || '.' || c.relname
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE c.relkind IN ('r', 'p')
  AND NOT c.relispartition
  AND __OUR_RELATION__
  AND NOT EXISTS (
      SELECT 1 FROM pg_constraint con
      WHERE con.conrelid = c.oid AND con.contype = 'p'
  )
ORDER BY 1
"""

DUPLICATE_INDEXES = """
SELECT n.nspname || '.' || c.relname || ':' ||
       string_agg(ic.relname, ',' ORDER BY ic.relname)
FROM pg_index i
JOIN pg_class ic ON ic.oid = i.indexrelid
JOIN pg_class c ON c.oid = i.indrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE i.indisvalid
  AND __OUR_RELATION__
GROUP BY n.nspname, c.relname, c.oid, ic.relam, i.indkey::text,
         i.indclass::text, i.indcollation::text, i.indoption::text,
         i.indnullsnotdistinct, i.indimmediate,
         coalesce(pg_get_expr(i.indexprs, i.indrelid), ''),
         coalesce(pg_get_expr(i.indpred, i.indrelid), '')
HAVING count(*) > 1
ORDER BY 1
"""

FUNCTIONS_WITHOUT_SEARCH_PATH = """
SELECT n.nspname || '.' || p.proname || '(' ||
       pg_get_function_identity_arguments(p.oid) || ')'
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE p.prokind IN ('f', 'p')
  AND n.nspname NOT IN ('pg_catalog', 'information_schema')
  AND n.nspname NOT LIKE 'pg\\_toast%'
  AND NOT EXISTS (
      SELECT 1 FROM pg_depend d
      WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid
        AND d.deptype = 'e'
  )
  AND NOT EXISTS (
      -- Pinned means a search_path that ends with pg_temp (so a temporary
      -- object is looked up last) and does not list public (so nothing a role
      -- can create there stands in for an application or built-in object).
      SELECT 1 FROM unnest(coalesce(p.proconfig, '{}'::text[])) AS setting
      WHERE setting LIKE 'search\\_path=%'
        AND setting ~* '[[:space:]=,"]pg_temp"?$'
        AND setting !~* '[=,[:space:]"]public"?([,[:space:]]|$)'
  )
ORDER BY 1
"""

EXTENSIONS_IN_SCHEMA = """
SELECT e.extname
FROM pg_extension e
JOIN pg_namespace n ON n.oid = e.extnamespace
WHERE n.nspname = :schema
ORDER BY 1
"""

# PostgreSQL 15 added ``security_invoker``; a view without it runs with its
# owner's rights (security definer). On older servers no view can set it, so
# every view is reported.
SECURITY_DEFINER_VIEWS = """
SELECT n.nspname || '.' || c.relname
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE c.relkind = 'v'
  AND __OUR_RELATION__
  AND NOT EXISTS (
      -- PostgreSQL keeps the option text as typed and accepts any unique
      -- prefix of true/yes, plus on and 1, in any letter case.
      SELECT 1 FROM unnest(coalesce(c.reloptions, '{}'::text[])) AS opt
      WHERE split_part(opt, '=', 1) = 'security_invoker'
        AND lower(split_part(opt, '=', 2)) IN
            ('t', 'tr', 'tru', 'true', 'y', 'ye', 'yes', 'on', '1')
  )
ORDER BY 1
"""

# SECURITY DEFINER functions run with their owner's rights, so an unpinned
# search_path lets a caller shadow objects. Never allowlistable.
SECURITY_DEFINER_FUNCTIONS_UNPINNED = """
SELECT n.nspname || '.' || p.proname || '(' ||
       pg_get_function_identity_arguments(p.oid) || ')'
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE p.prosecdef
  AND p.prokind IN ('f', 'p')
  AND n.nspname NOT IN ('pg_catalog', 'information_schema')
  AND n.nspname NOT LIKE 'pg\\_toast%'
  AND NOT EXISTS (
      SELECT 1 FROM pg_depend d
      WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid
        AND d.deptype = 'e'
  )
  AND NOT EXISTS (
      SELECT 1 FROM unnest(coalesce(p.proconfig, '{}'::text[])) AS setting
      WHERE setting LIKE 'search\\_path=%'
  )
ORDER BY 1
"""

#: Checks that fail outright: no allowlist line can excuse a finding.
NON_ALLOWLISTABLE = frozenset({"security_definer_function_unpinned"})

#: Check name -> query. The names are the first column of the allowlist.
CHECKS: dict[str, str] = {
    k: v.replace("__OUR_RELATION__", _OUR_RELATION)
    for k, v in {
        "unindexed_foreign_key": UNINDEXED_FOREIGN_KEYS,
        "no_primary_key": TABLES_WITHOUT_PRIMARY_KEY,
        "duplicate_index": DUPLICATE_INDEXES,
        "mutable_search_path": FUNCTIONS_WITHOUT_SEARCH_PATH,
        "security_definer_function_unpinned": SECURITY_DEFINER_FUNCTIONS_UNPINNED,
        "extension_in_public": EXTENSIONS_IN_SCHEMA,
        "security_definer_view": SECURITY_DEFINER_VIEWS,
    }.items()
}


def run_check(connection: Connection, check: str) -> list[str]:
    """Return the identifiers the named check finds on this connection."""
    query = text(CHECKS[check])
    params = {"schema": "public"} if check == "extension_in_public" else {}
    return [row[0] for row in connection.execute(query, params)]
