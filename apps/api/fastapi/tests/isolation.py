"""Row isolation rules for API tests (#2602).

Only ``db_async`` clears and seeds the database. A test that requests
``async_client`` without it sees whatever the previous test on the worker left
behind, so it passes today and breaks the day the order changes (a new test, a
shard rebalance, ``TEST_SHUFFLE_SEED``, or ``TEST_REVERSE_ORDER=1`` for the reversed run). The guard in ``tests/conftest.py``
fails such a test unless it:

* requests ``db_async`` (directly, through a fixture, or ``usefixtures``), or
* carries ``@pytest.mark.no_db_reset`` to say it reads no shared rows, or
* is listed in ``tests/db_reset_allowlist.txt`` (known offenders, one node id per
  line, parametrisation suffix dropped).

The allowlist only shrinks: a new offender fails, and so does an allowlisted
test that no longer offends (delete its line). Fix an offender by adding
``db_async`` (and creating the rows the test needs) or, if it reads no shared
rows, ``@pytest.mark.no_db_reset``.
"""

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
