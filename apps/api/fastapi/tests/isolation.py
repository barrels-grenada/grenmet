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
* transaction control (``BEGIN``, ``COMMIT``, ``ROLLBACK``, ``SAVEPOINT``,
  ``RELEASE SAVEPOINT``, ``ROLLBACK TO SAVEPOINT``) and the statements named in
  ``HARMLESS_DRIVER_STATEMENTS`` (exact text, one reason each; ``is_ignored_sql``).
  Every other statement counts, including ``SELECT 1``, catalog queries, ``REINDEX``
  and ``nextval``: a test that needs the database takes ``db_async``;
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
    "tests/test_api_fuzz.py": (
        "module-scoped seed for schemathesis; asserts only no 5xx; never depends on "
        "rows from other tests"
    ),
    "tests/test_migration_rehearsal_deadlock.py": (
        "creates, locks and drops its own zz_rehearsal_* scratch tables on the app "
        "database to provoke a real deadlock; it reads no application rows"
    ),
}

_TRANSACTION_CONTROL = re.compile(
    r"(?:BEGIN|COMMIT|ROLLBACK|SAVEPOINT \w+|RELEASE SAVEPOINT \w+"
    r"|ROLLBACK TO SAVEPOINT \w+)"
)

# Per-connection setup the drivers send themselves, matched whole. Each entry reads
# no table. Empty until a driver is seen sending one during a test call.
HARMLESS_DRIVER_STATEMENTS: dict[str, str] = {}


def is_ignored_sql(statement: str) -> bool:
    """True only for transaction control or a named driver statement; else it counts.

    The whole statement is matched (stripped, upper-cased for transaction control),
    so ``COMMIT; DELETE ...`` counts. There is no pattern for "catalog" or "constant"
    SQL: ``SELECT 1``, ``pg_class`` queries and ``nextval`` all count.
    """
    text = statement.strip()
    if ";" in text:
        return False
    return (
        _TRANSACTION_CONTROL.fullmatch(text.upper()) is not None
        or text in HARMLESS_DRIVER_STATEMENTS
    )


def sql_without_reset(
    fixture_names: Collection[str], node: str, statement: str
) -> str | None:
    """The offending statement, or None when the test reset the database or is exempt."""
    if "db_async" in fixture_names or node.split("::")[0] in SQL_EXEMPT_FILES:
        return None
    return statement
