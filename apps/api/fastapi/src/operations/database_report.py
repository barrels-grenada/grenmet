"""A check-up of the databases this installation runs on, reading only (#2196, part 2).

    python -m src.operations.database_report [--json] [--min-rows 1000] [--limit 20]

``tests/test_schema_health.py`` checks what our migrations build. This command looks at
the databases themselves, where the tables have their real size and use: which missing
index matters, which rule does not hold, what differs from the migrations, which index
nobody reads, which tables are large or read in full, and which statements take long.

It changes nothing: every connection is read-only, a statement ends after 30 seconds and
waits 2 seconds for a lock. It prints names, counts and sizes, never a row, a value or the
address of a database. The exit code is 1 when a database could not be read; a finding
never changes it. The CMS keeps its own database, which this command does not know.
"""

import argparse
import json
import os
import re
import sys
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from dataclasses import asdict, dataclass, field
from datetime import datetime
from typing import Any

from sqlalchemy import create_engine, text
from sqlalchemy.engine import Connection, make_url
from sqlalchemy.exc import SQLAlchemyError

from src import db_timeouts
from src.config import settings
from src.operations import rollback_preflight, schema_checks
from src.utils.datetime import utc_now

Row = dict[str, Any]

#: What the database image itself brings (infra/docker), not our migrations.
FROM_THE_IMAGE = frozenset({("extension_in_public", "postgis")})

#: Checks for a rule the database does not hold up.
WEAK_RULES = (
    "constraint_not_validated",
    "invalid_index",
    "id_without_foreign_key",
    "status_without_rule",
    "no_primary_key",
)

# The planner's estimate, or the count kept since the last analyse when that is higher.
_ROWS = "greatest(c.reltuples, s.n_live_tup, 0)::bigint"

UNINDEXED_KEYS_BY_SIZE = """
SELECT n.nspname || '.' || c.relname || ':' || con.conname AS name,
       __ROWS__ AS rows,
       parent.relnamespace::regnamespace::text || '.' || parent.relname AS refers_to,
       coalesce(p.n_tup_del, 0) AS rows_deleted_there
FROM pg_constraint con
JOIN pg_class c ON c.oid = con.conrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
JOIN pg_class parent ON parent.oid = con.confrelid
LEFT JOIN pg_stat_user_tables s ON s.relid = c.oid
LEFT JOIN pg_stat_user_tables p ON p.relid = parent.oid
WHERE con.contype = 'f'
  AND con.conparentid = 0
  AND __OUR_RELATION__
  AND __NO_COVERING_INDEX__
ORDER BY rows DESC, name
"""

# Not an index that guards a rule, and not one that serves a foreign key: a delete in the
# other table needs it, and that may not have happened yet.
UNUSED_INDEXES = """
SELECT n.nspname || '.' || x.indexrelname AS name,
       n.nspname || '.' || c.relname AS on_table,
       __ROWS__ AS rows,
       pg_relation_size(x.indexrelid) AS bytes
FROM pg_stat_user_indexes x
JOIN pg_index i ON i.indexrelid = x.indexrelid
JOIN pg_class c ON c.oid = x.relid
JOIN pg_namespace n ON n.oid = c.relnamespace
LEFT JOIN pg_stat_user_tables s ON s.relid = c.oid
WHERE x.idx_scan = 0
  AND i.indisvalid
  AND NOT i.indisunique
  AND __OUR_RELATION__
  AND NOT EXISTS (
      SELECT 1 FROM pg_constraint con
      WHERE con.conindid = x.indexrelid AND con.contype IN ('p', 'u', 'x')
  )
  AND NOT EXISTS (
      SELECT 1 FROM pg_constraint fk
      WHERE fk.conrelid = x.relid
        AND fk.contype = 'f'
        AND NOT EXISTS (
            SELECT 1 FROM unnest(fk.conkey) WITH ORDINALITY AS k(attnum, pos)
            WHERE (i.indkey::int2[])[k.pos - 1] IS DISTINCT FROM k.attnum
        )
  )
ORDER BY bytes DESC, name
"""

LARGEST_TABLES = """
SELECT n.nspname || '.' || c.relname AS name,
       __ROWS__ AS rows,
       pg_total_relation_size(c.oid) AS bytes,
       pg_indexes_size(c.oid) AS index_bytes,
       coalesce(s.n_dead_tup, 0) AS dead_rows,
       greatest(s.last_vacuum, s.last_autovacuum)::date::text AS cleaned_on,
       greatest(s.last_analyze, s.last_autoanalyze)::date::text AS counted_on
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
LEFT JOIN pg_stat_user_tables s ON s.relid = c.oid
WHERE c.relkind = 'r'
  AND __ROWS__ > 0
  AND __OUR_RELATION__
ORDER BY bytes DESC, name
LIMIT :limit
"""

READ_IN_FULL = """
SELECT n.nspname || '.' || c.relname AS name,
       __ROWS__ AS rows,
       s.seq_scan AS full_reads,
       coalesce(s.idx_scan, 0) AS index_reads
FROM pg_stat_user_tables s
JOIN pg_class c ON c.oid = s.relid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE s.seq_scan > 0
  AND __ROWS__ >= :min_rows
  AND __OUR_RELATION__
ORDER BY s.seq_tup_read DESC, name
LIMIT :limit
"""

SLOW_STATEMENTS = """
SELECT query, calls,
       round(mean_exec_time::numeric, 1)::float AS mean_ms,
       round((total_exec_time / 1000)::numeric, 1)::float AS total_seconds
FROM "{schema}".pg_stat_statements
WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
ORDER BY total_exec_time DESC
"""

_DATA_STATEMENT = re.compile(r"\s*(SELECT|INSERT|UPDATE|DELETE|MERGE|WITH)\b", re.I)
# In one pass, because a comment mark can stand inside a text and a quote inside a comment.
_COMMENT_OR_VALUE = re.compile(
    r"(?P<comment>/\*.*?\*/|--[^\n]*)"
    r"|'(?:[^'\\]|\\.|'')*(?:'|$)"
    r"|(?P<tag>\$(?:[A-Za-z_]\w*)?\$).*?(?:(?P=tag)|$)"
    r"|\$\d+"
    r"|\b\d+(?:\.\d+)?\b",
    re.S,
)


@dataclass(frozen=True)
class Part:
    """One question, what to do with its answer, and the answer."""

    title: str
    advice: str
    rows: list[Row] = field(default_factory=list)
    #: How many more there are, and why they are not listed.
    more: int = 0
    more_are: str = "not listed"


@dataclass(frozen=True)
class Database:
    name: str
    bytes: int
    use_counted_since: str | None
    parts: list[Part]


def statement_shape(query: str) -> str | None:
    """The form of a statement without its values, or None for one that is not about data.

    PostgreSQL already stores ``$1`` for the values of these statements. The mask is for
    the constants it keeps, and a statement that sets a password is never shown."""
    masked = _COMMENT_OR_VALUE.sub(lambda m: " " if m["comment"] else "?", query)
    if not _DATA_STATEMENT.match(masked):
        return None
    shape = " ".join(masked.split())
    return shape if len(shape) <= 160 else f"{shape[:159]}…"


def _rows(connection: Connection, query: str, **values: object) -> list[Row]:
    statement = text(schema_checks.with_fragments(query).replace("__ROWS__", _ROWS))
    return [dict(row) for row in connection.execute(statement, values).mappings()]


def _differences(connection: Connection, database: str) -> list[Row]:
    """What the migrations of this release do not build, or what a line no longer covers."""
    known, _ = schema_checks.load_known()
    return [
        {"name": item, "check": check}
        for check in schema_checks.CHECKS
        for item in schema_checks.run_check(connection, check)
        if (check, database, item) not in known and (check, item) not in FROM_THE_IMAGE
    ]


def _weak_rules(connection: Connection, database: str) -> Part:
    known, _ = schema_checks.load_known()
    found = [
        {"name": item, "check": check, "reason": known.get((check, database, item))}
        for check in WEAK_RULES
        for item in schema_checks.run_check(connection, check)
    ]
    open_ones = [
        row
        for row in found
        if row["reason"] is None or schema_checks.TO_REPAIR in row["reason"]
    ]
    return Part(
        "Rules the database does not hold up",
        "The database takes what these should keep out. Check the rows, then repair the "
        "rule in a migration.",
        open_ones,
        len(found) - len(open_ones),
        "meant to be so",
    )


def _slow_statements(connection: Connection, limit: int) -> Part:
    title = "Statements that took the most time"
    schema = connection.execute(
        text(
            "SELECT extnamespace::regnamespace::text FROM pg_extension "
            "WHERE extname = 'pg_stat_statements'"
        )
    ).scalar()
    if schema is None:
        return Part(title, "Not counted here: pg_stat_statements is not installed.")
    found = [
        {"name": shape, **{key: value for key, value in row.items() if key != "query"}}
        for row in _rows(connection, SLOW_STATEMENTS.format(schema=schema.strip('"')))
        if (shape := statement_shape(row["query"] or "")) is not None
    ]
    return Part(
        title,
        "Look at the plan of the first ones. Values are left out.",
        found[:limit],
        max(len(found) - limit, 0),
    )


def examine(
    connection: Connection, database: str, *, min_rows: int = 1000, limit: int = 20
) -> Database:
    """Ask one database everything."""
    size, since = connection.execute(
        text(
            "SELECT pg_database_size(datname), stats_reset::date::text "
            "FROM pg_stat_database WHERE datname = current_database()"
        )
    ).one()
    unindexed = _rows(connection, UNINDEXED_KEYS_BY_SIZE)
    large = [row for row in unindexed if row["rows"] >= min_rows]
    unused = _rows(connection, UNUSED_INDEXES)
    idle = [row for row in unused if row["rows"] >= min_rows]
    return Database(
        name=database,
        bytes=size,
        use_counted_since=since,
        parts=[
            Part(
                "Different from what our migrations build",
                "Changed by hand, a migration that did not finish, or an older name for "
                "the same thing. A later migration that uses the name fails here.",
                _differences(connection, database),
            ),
            Part(
                f"Foreign keys without an index, on tables of {min_rows:,} rows or more",
                "A delete in the other table reads this one from end to end. Add the "
                "index where rows are deleted there.",
                large,
                len(unindexed) - len(large),
                "on smaller tables",
            ),
            _weak_rules(connection, database),
            Part(
                f"Indexes nobody has read, on tables of {min_rows:,} rows or more",
                "Each one slows every write. Drop it when the counting covers a whole "
                "month. Indexes that guard a rule or serve a foreign key are left out.",
                idle,
                len(unused) - len(idle),
                "on smaller tables",
            ),
            Part(
                "Largest tables",
                "Many dead rows and no recent clean-up: look at the vacuum settings.",
                _rows(connection, LARGEST_TABLES, limit=limit),
            ),
            Part(
                f"Tables of {min_rows:,} rows or more that are read in full",
                "Often, and with few index reads: a filter has no index.",
                _rows(connection, READ_IN_FULL, limit=limit, min_rows=min_rows),
            ),
            _slow_statements(connection, limit),
        ],
    )


def configured() -> list[tuple[str, str]]:
    """The databases of this installation, by name, with their addresses."""
    others = (
        (history.name, os.environ.get(history.url_env or "", ""))
        for history in rollback_preflight.OTHERS
    )
    return [
        ("main", str(settings.SQLALCHEMY_DATABASE_URI)),
        *((name, address) for name, address in others if address),
    ]


@contextmanager
def read_only(address: str) -> Iterator[Connection]:
    url = make_url(address)
    if url.get_backend_name() == "postgresql":
        url = url.set(drivername="postgresql+psycopg")
    engine = create_engine(
        url,
        hide_parameters=True,
        connect_args=db_timeouts.sync_connect_args("script"),
        execution_options={"postgresql_readonly": True},
    )
    try:
        with engine.connect() as connection:
            connection.execute(
                text(
                    "SELECT set_config('statement_timeout', '30s', true), "
                    "set_config('lock_timeout', '2s', true)"
                )
            )
            yield connection
    finally:
        engine.dispose()


def _size(value: int) -> str:
    for unit in ("bytes", "KB", "MB"):
        if abs(value) < 1024:
            return f"{value:,.0f} {unit}"
        value = round(value / 1024)
    return f"{value:,.0f} GB"


def _cell(key: str, value: object) -> str:
    label = key.replace("_", " ")
    if key.endswith("bytes") and isinstance(value, int):
        return f"{label.replace('bytes', 'size').strip()} {_size(value)}"
    if isinstance(value, int | float):
        return f"{label} {value:,}"
    return f"{label}: {value if value is not None else 'not known'}"


def render(databases: Sequence[Database], failed: dict[str, str], now: datetime) -> str:
    lines = [
        f"Database check-up, {now:%d %B %Y %H:%M} UTC. Names, counts and sizes only; "
        "nothing was changed."
    ]
    for database in databases:
        since = database.use_counted_since or "the server's first start"
        lines += [
            "",
            f"== {database.name}: {_size(database.bytes)}, use counted since {since}",
        ]
        for part in database.parts:
            more = f"; {part.more} more {part.more_are}" if part.more else ""
            lines += ["", f"{part.title} ({len(part.rows)}{more})"]
            if part.rows or part.advice.startswith("Not "):
                lines.append(f"  {part.advice}")
            for row in part.rows:
                facts = "; ".join(_cell(k, v) for k, v in row.items() if k != "name")
                lines.append(f"  - {row['name']} ({facts})")
    lines += [""] if failed else []
    lines += [f"{name}: could not be read ({error})" for name, error in failed.items()]
    return "\n".join(lines)


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="database_report", description=__doc__)
    parser.add_argument("--json", action="store_true", help="for a program to read")
    parser.add_argument("--min-rows", type=int, default=1000)
    parser.add_argument("--limit", type=int, default=20)
    options = parser.parse_args(argv)
    now = utc_now()
    databases: list[Database] = []
    failed: dict[str, str] = {}
    for name, address in configured():
        try:
            with read_only(address) as connection:
                databases.append(
                    examine(
                        connection, name, min_rows=options.min_rows, limit=options.limit
                    )
                )
        except (SQLAlchemyError, OSError) as error:
            # Only its kind: the text of a connection error names the server and the user.
            failed[name] = type(error).__name__
    if options.json:
        report = {
            "at": now.isoformat(),
            "databases": [asdict(database) for database in databases],
            "not_read": failed,
        }
        sys.stdout.write(json.dumps(report, indent=2) + "\n")
    else:
        sys.stdout.write(render(databases, failed, now) + "\n")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
