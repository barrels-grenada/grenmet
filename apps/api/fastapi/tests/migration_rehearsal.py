"""Help for tests that undo the migration history inside one transaction.

``history_turn`` lets only one of them run at a time. ``run_with_deadlock_retry``
tolerates a deadlock (#3849): the rehearsal takes ACCESS EXCLUSIVE locks (DROP TABLE)
in one long transaction on the worker's database. Any other connection of the same
worker that is mid-transaction (a leftover background task of an earlier test) can
close a lock cycle with it, and PostgreSQL then aborts one side with DeadlockDetected.
The documented remedy is to retry: the victim rolls back, the other side finishes and
releases its locks, and the next attempt runs clear. The first deadlock logs the other
backends' queries so the leaking test can be named.
"""

import fcntl
import logging
import os
import tempfile
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from pathlib import Path

from sqlalchemy import text
from sqlalchemy.engine import Connection, Engine
from sqlalchemy.exc import OperationalError

from src.config import settings

logger = logging.getLogger(__name__)

MAX_ATTEMPTS = 4


@contextmanager
def history_turn() -> Iterator[None]:
    """Wait until no other test worker is undoing the migration history.

    Undoing it in one transaction locks every table and index it drops: up to 6,500
    locks on 28 Dec 2026. PostgreSQL's lock table is shared by all databases of the
    server and holds about 12,900 on default settings, so two at once make every test
    fail with "out of shared memory". A file lock, because an advisory lock counts per
    database and each worker has its own. It ends with the process, and it counts for
    the workers of one machine and user only.
    """
    name = f"grenmet-migration-history-{os.getuid()}-{settings.POSTGRES_PORT}.lock"
    # The name is predictable, so never follow a link that somebody put there.
    path = Path(tempfile.gettempdir()) / name
    flags = os.O_WRONLY | os.O_CREAT | os.O_NOFOLLOW
    with os.fdopen(os.open(path, flags, 0o600), "w") as turn:
        fcntl.flock(turn, fcntl.LOCK_EX)
        yield


def _is_deadlock(error: OperationalError) -> bool:
    return getattr(error.orig, "sqlstate", None) == "40P01"


def _report_other_backends(connection: Connection) -> None:
    rows = connection.execute(
        text(
            "SELECT pid, state, wait_event_type, left(query, 200) "
            "FROM pg_stat_activity "
            "WHERE datname = current_database() AND pid <> pg_backend_pid()"
        )
    ).all()
    for row in rows:
        logger.warning("deadlock rehearsal: other backend %s", tuple(row))


def run_with_deadlock_retry(
    engine: Engine, setup: Callable[[Connection], None], attempts: int = MAX_ATTEMPTS
):
    """Open a connection and transaction, run ``setup`` and return both.

    Retries the whole attempt on a deadlock. The caller commits nothing and must roll
    the returned transaction back and close the connection.
    """
    for attempt in range(1, attempts + 1):
        connection = engine.connect()
        transaction = connection.begin()
        try:
            setup(connection)
        except OperationalError as error:
            retry = attempt < attempts and _is_deadlock(error)
            try:
                transaction.rollback()
                if retry:
                    _report_other_backends(connection)
            finally:
                connection.close()
            if not retry:
                raise
            continue
        except BaseException:
            try:
                transaction.rollback()
            finally:
                connection.close()
            raise
        return connection, transaction
    raise AssertionError("unreachable")
