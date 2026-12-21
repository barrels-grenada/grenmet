"""Row isolation rules for API tests (#2602).

Only ``db_async`` clears and seeds the database. A test that requests
``async_client`` without it sees whatever the previous test on the worker left
behind, so it passes today and breaks the day the order changes (a new test, a
shard rebalance, ``TEST_SHUFFLE_SEED``, or ``TEST_REVERSE_ORDER=1`` for the reversed run). The guard in ``tests/conftest.py``
fails such a test unless it:

* requests ``db_async`` (directly, through a fixture, or ``usefixtures``), or
* carries ``@pytest.mark.no_db_reset`` to say it reads no shared rows, or
* is listed in ``tests/db_reset_allowlist.txt``, which is empty and closed
  (``test_the_allowlist_is_closed`` fails if a line is added).

Fix an offender by adding ``db_async`` (and creating the rows the test needs)
or, if it reads no shared app-database rows, ``@pytest.mark.no_db_reset``.

The ``async_client`` check cannot see a test that builds its own client or calls a
service directly. A second guard (``pytest_runtest_call`` in ``tests/conftest.py``)
listens to the application engines and fails any test whose body ran SQL on the
app database without ``db_async`` in its fixture closure, including a
``no_db_reset`` test, because that marker promises no shared reads. It ignores:

* SQL run by fixtures (seed and reset fixtures run before the test call);
* catalog and constant SQL (``is_catalog_sql``): ``pg_*`` objects,
  ``information_schema``, ``regclass`` casts, ``REINDEX`` and ``SELECT <constant>``;
* the files in ``SQL_EXEMPT_FILES``, each with a reason. That set is closed
  (``test_the_sql_exemptions_are_closed`` fails if one is added).
"""

import re
from collections.abc import Collection
from pathlib import Path

ALLOWLIST_FILE = Path(__file__).with_name("db_reset_allowlist.txt")


def load_allowlist(path: Path = ALLOWLIST_FILE) -> frozenset[str]:
    """Allowlisted node ids; empty when there is no file."""
    try:
        text = path.read_text()
    except OSError:
        return frozenset()
    return frozenset(
        line.strip()
        for line in text.splitlines()
        if line.strip() and not line.lstrip().startswith("#")
    )


def offends(fixture_names: Collection[str], *, has_marker: bool) -> bool:
    """True when a test uses the client without a reset and did not opt out."""
    return (
        "async_client" in fixture_names
        and "db_async" not in fixture_names
        and not has_marker
    )


# Test files that run SQL on the app database on purpose, without db_async. Closed:
# do not add to it, give the test db_async.
SQL_EXEMPT_FILES: dict[str, str] = {
    "tests/test_migration_rehearsal_deadlock.py": (
        "creates, locks and drops its own zz_rehearsal_* scratch tables on the app "
        "database to provoke a real deadlock; it reads no application rows"
    ),
}

_SESSION_CONTROL = frozenset(
    {"begin", "commit", "rollback", "set", "reset", "show", "savepoint", "release"}
)
# Every relation a statement reads or writes: the name after FROM, JOIN, UPDATE or INTO.
_RELATION = re.compile(
    r"\b(?:from|join|update|into)\s+(?:only\s+)?([^\s,()]+)", re.IGNORECASE
)
# A FROM list with a comma ("FROM a, b") hides later relations from the pattern above.
_RELATION_LIST = re.compile(
    r"\b(?:from|join)\s+[^\s,()]+(?:\s+(?:as\s+)?\w+)?\s*,", re.IGNORECASE
)
_CATALOG_PREFIXES = ("pg_", "pg_catalog.", "information_schema.")

_LITERAL = (
    r"(?:\d+(?:\.\d+)?|[eE]?'(?:[^']|'')*'|true|false|null"
    r"|\$\d+|%\(\w+\)s|%s|:\w+|\?)"
)
_CAST = r"(?:\s*::\s*\w+(?:\[\])?(?:\s+with(?:out)?\s+time\s+zone)?)*"
_ARGUMENTS = rf"(?:\s*{_LITERAL}{_CAST}(?:\s*,\s*{_LITERAL}{_CAST})*)?\s*"
# Functions that read no application rows. Anything else (nextval, a function that
# reads a table) counts as app-database SQL.
_HARMLESS_FUNCTION = (
    r"(?:version|current_setting|current_database|now|pg_backend_pid"
    r"|pg_(?:try_)?advisory_\w+)"
)
_SELECT_ITEM = (
    rf"(?:{_LITERAL}{_CAST}|{_HARMLESS_FUNCTION}\({_ARGUMENTS}\){_CAST})"
    r"(?:\s+(?:as\s+)?\w+)?"
)
_CONSTANT_SELECT = re.compile(
    rf"\s*select\s+{_SELECT_ITEM}(?:\s*,\s*{_SELECT_ITEM})*\s*;?\s*", re.IGNORECASE
)


def _is_catalog_relation(name: str) -> bool:
    return name.replace('"', "").lower().startswith(_CATALOG_PREFIXES)


def is_catalog_sql(statement: str) -> bool:
    """True for SQL that reads no application rows (when in doubt, False).

    Session control; ``REINDEX``; a statement whose every relation (after FROM,
    JOIN, UPDATE or INTO, at any depth) is ``pg_*``, ``pg_catalog.*`` or
    ``information_schema.*``; or a ``SELECT`` of only literals, bound parameters and
    a few harmless functions (``version()``, ``now()``, advisory locks, ...).
    """
    words = statement.split(None, 1)
    head = words[0].lower() if words else ""
    if head in _SESSION_CONTROL or head == "reindex":
        return True
    if _RELATION_LIST.search(statement):
        return False
    relations = _RELATION.findall(statement)
    if relations:
        return all(_is_catalog_relation(name) for name in relations)
    return bool(_CONSTANT_SELECT.fullmatch(statement))


def sql_without_reset(
    fixture_names: Collection[str], node: str, statement: str
) -> str | None:
    """The offending statement, or None when the test reset the database or is exempt."""
    if "db_async" in fixture_names or node.split("::")[0] in SQL_EXEMPT_FILES:
        return None
    return statement
