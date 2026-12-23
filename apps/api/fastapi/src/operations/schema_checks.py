"""Questions about the structure of a database (#2196).

``tests/test_schema_health.py`` asks them of the databases our migrations build,
``database_report.py`` of the ones an installation runs on. What is known and may
stay for now is in ``schema_checks_known.txt``, each line with its reason.

The idea (not the code) comes from Splinter, the lint set behind Supabase's
database advisor (PostgreSQL licence). Each check below is our own query over
``pg_catalog`` and returns a sorted list of stable identifiers, one per finding.
Objects owned by an extension (PostGIS tables, extension functions) are never
reported: we cannot change them.

Splinter numbers: 0001 unindexed foreign keys, 0004 no primary key, 0009
duplicate index, 0010 security-definer view, 0011 mutable function
``search_path``, 0014 extension in ``public``.
"""

from pathlib import Path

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

# A covering index is valid, starts with the columns of the key in the same order, and
# holds every row a lookup by the key asks for: all of them, or all where the first
# column has a value.
_NO_COVERING_INDEX = """
    NOT EXISTS (
        SELECT 1 FROM pg_index i
        WHERE i.indrelid = con.conrelid
          AND i.indisvalid
          AND (
              i.indpred IS NULL
              OR pg_get_expr(i.indpred, i.indrelid) = (
                  SELECT '(' || quote_ident(a.attname) || ' IS NOT NULL)'
                  FROM pg_attribute a
                  WHERE a.attrelid = con.conrelid AND a.attnum = con.conkey[1]
              )
          )
          AND i.indnkeyatts >= cardinality(con.conkey)
          AND NOT EXISTS (
              SELECT 1 FROM unnest(con.conkey) WITH ORDINALITY AS k(attnum, pos)
              WHERE (i.indkey::int2[])[k.pos - 1] IS DISTINCT FROM k.attnum
          )
    )
"""


def with_fragments(query: str) -> str:
    """Put the shared conditions into a query over ``c``, ``n`` and ``con``."""
    return query.replace("__OUR_RELATION__", _OUR_RELATION).replace(
        "__NO_COVERING_INDEX__", _NO_COVERING_INDEX
    )


UNINDEXED_FOREIGN_KEYS = """
SELECT n.nspname || '.' || c.relname || ':' || con.conname
FROM pg_constraint con
JOIN pg_class c ON c.oid = con.conrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE con.contype = 'f'
  AND con.conparentid = 0
  AND __OUR_RELATION__
  AND __NO_COVERING_INDEX__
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

# Weak rules: the database accepts what the rule was meant to keep out.

# Added without a look at the rows that were there (NOT VALID): new rows are checked.
CONSTRAINTS_NOT_VALIDATED = """
SELECT n.nspname || '.' || c.relname || ':' || con.conname
FROM pg_constraint con
JOIN pg_class c ON c.oid = con.conrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE NOT con.convalidated
  AND to_jsonb(con) ->> 'conenforced' IS DISTINCT FROM 'false'
  AND __OUR_RELATION__
ORDER BY 1
"""

# Not applied at all, also not to new rows (NOT ENFORCED, PostgreSQL 18; older servers
# do not have the column). Never what we want, so no line can excuse it.
CONSTRAINTS_NOT_ENFORCED = """
SELECT n.nspname || '.' || c.relname || ':' || con.conname
FROM pg_constraint con
JOIN pg_class c ON c.oid = con.conrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE to_jsonb(con) ->> 'conenforced' = 'false'
  AND __OUR_RELATION__
ORDER BY 1
"""

# Left behind by a build that failed: no query uses it.
INVALID_INDEXES = """
SELECT n.nspname || '.' || c.relname || ':' || ic.relname
FROM pg_index i
JOIN pg_class ic ON ic.oid = i.indexrelid
JOIN pg_class c ON c.oid = i.indrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE NOT i.indisvalid
  AND __OUR_RELATION__
ORDER BY 1
"""

# ``<table>_id`` with the type of that table's key, in the same schema. An id of a
# table in another schema belongs to another module and has no key on purpose
# (ADR-0077).
IDS_WITHOUT_FOREIGN_KEY = """
SELECT DISTINCT n.nspname || '.' || c.relname || '.' || a.attname
FROM pg_attribute a
JOIN pg_class c ON c.oid = a.attrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
JOIN pg_class target ON target.relnamespace = c.relnamespace
  AND target.oid <> c.oid
  AND target.relkind IN ('r', 'p')
  AND target.relname IN (
      left(a.attname, -3), left(a.attname, -3) || 's', left(a.attname, -3) || 'es'
  )
JOIN pg_constraint pk ON pk.conrelid = target.oid AND pk.contype = 'p'
  AND cardinality(pk.conkey) = 1
JOIN pg_attribute key ON key.attrelid = target.oid AND key.attnum = pk.conkey[1]
  AND key.atttypid = a.atttypid
WHERE c.relkind IN ('r', 'p')
  AND NOT c.relispartition
  AND a.attnum > 0
  AND NOT a.attisdropped
  AND a.attname LIKE '%\\_id'
  AND __OUR_RELATION__
  AND NOT EXISTS (
      SELECT 1 FROM pg_constraint con
      WHERE con.conrelid = c.oid AND con.contype = 'f'
        AND a.attnum = ANY (con.conkey)
  )
ORDER BY 1
"""

# A short text named ``status`` or ``state`` with no CHECK of its own: one that ties it to
# another column does not say which words there are. Longer ones are remarks.
STATUS_WITHOUT_RULE = """
SELECT n.nspname || '.' || c.relname || '.' || a.attname
FROM pg_attribute a
JOIN pg_class c ON c.oid = a.attrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
JOIN pg_type t ON t.oid = a.atttypid
WHERE c.relkind IN ('r', 'p')
  AND NOT c.relispartition
  AND a.attnum > 0
  AND NOT a.attisdropped
  AND a.attname ~ '(^|_)(status|state)$'
  AND t.typcategory = 'S'
  AND (a.atttypmod = -1 OR a.atttypmod - 4 <= 80)
  AND __OUR_RELATION__
  AND NOT EXISTS (
      SELECT 1 FROM pg_constraint con
      WHERE con.conrelid = c.oid AND con.contype = 'c'
        AND con.conkey = ARRAY[a.attnum]
  )
ORDER BY 1
"""

#: Checks that fail outright: no allowlist line can excuse a finding.
NON_ALLOWLISTABLE = frozenset(
    {"security_definer_function_unpinned", "constraint_not_enforced"}
)

#: Check name -> query. The names are the first column of the allowlist.
CHECKS: dict[str, str] = {
    k: with_fragments(v)
    for k, v in {
        "unindexed_foreign_key": UNINDEXED_FOREIGN_KEYS,
        "no_primary_key": TABLES_WITHOUT_PRIMARY_KEY,
        "duplicate_index": DUPLICATE_INDEXES,
        "mutable_search_path": FUNCTIONS_WITHOUT_SEARCH_PATH,
        "security_definer_function_unpinned": SECURITY_DEFINER_FUNCTIONS_UNPINNED,
        "extension_in_public": EXTENSIONS_IN_SCHEMA,
        "security_definer_view": SECURITY_DEFINER_VIEWS,
        "constraint_not_validated": CONSTRAINTS_NOT_VALIDATED,
        "constraint_not_enforced": CONSTRAINTS_NOT_ENFORCED,
        "invalid_index": INVALID_INDEXES,
        "id_without_foreign_key": IDS_WITHOUT_FOREIGN_KEY,
        "status_without_rule": STATUS_WITHOUT_RULE,
    }.items()
}

KNOWN = Path(__file__).with_name("schema_checks_known.txt")

#: A reason with these words is a debt. Any other reason is a decision.
TO_REPAIR = "follow-up migration"

#: check, database, identifier
Finding = tuple[str, str, str]


def run_check(connection: Connection, check: str) -> list[str]:
    """Return the identifiers the named check finds on this connection."""
    query = text(CHECKS[check])
    params = {"schema": "public"} if check == "extension_in_public" else {}
    return [row[0] for row in connection.execute(query, params)]


def load_known(path: Path = KNOWN) -> tuple[dict[Finding, str], list[str]]:
    """The findings that may stay, with their reasons, and the lines that say none."""
    entries: dict[Finding, str] = {}
    problems: list[str] = []
    for number, raw in enumerate(path.read_text().splitlines(), start=1):
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        parts = [part.strip() for part in line.split(" | ", 3)]
        if len(parts) != 4 or not parts[3]:
            problems.append(
                f"line {number}: needs 'check | database | identifier | reason'"
            )
            continue
        check, database, identifier, reason = parts
        if check not in CHECKS or check in NON_ALLOWLISTABLE:
            problems.append(
                f"line {number}: unknown or non-allowlistable check {check!r}"
            )
            continue
        if (check, database, identifier) in entries:
            problems.append(f"line {number}: listed twice")
        entries[(check, database, identifier)] = reason
    return entries, problems
