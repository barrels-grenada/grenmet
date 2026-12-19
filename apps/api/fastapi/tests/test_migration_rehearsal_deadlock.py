"""A rehearsal that deadlocks with another connection is retried, not failed (#3849)."""

import threading
import time

import pytest
from sqlalchemy import text

from src.database import engine
from tests.migration_rehearsal import run_with_deadlock_retry


@pytest.fixture
def two_tables(test_database: None):
    assert test_database is None
    with engine.begin() as connection:
        connection.execute(text("DROP TABLE IF EXISTS zz_rehearsal_a, zz_rehearsal_b"))
        connection.execute(text("CREATE TABLE zz_rehearsal_a (id int PRIMARY KEY)"))
        connection.execute(
            text("CREATE TABLE zz_rehearsal_b (id int PRIMARY KEY, n int)")
        )
        connection.execute(text("INSERT INTO zz_rehearsal_b VALUES (1, 0)"))
    yield
    with engine.begin() as connection:
        connection.execute(text("DROP TABLE IF EXISTS zz_rehearsal_a, zz_rehearsal_b"))


@pytest.mark.usefixtures("two_tables")
def test_a_deadlock_with_another_connection_is_retried(caplog):
    other_holds_lock = threading.Event()
    go = threading.Event()
    errors: list[BaseException] = []

    def other_connection() -> None:
        try:
            with engine.connect() as connection:
                connection.execute(
                    text("LOCK TABLE zz_rehearsal_a IN ACCESS SHARE MODE")
                )
                other_holds_lock.set()
                assert go.wait(10)
                # Blocks on the rehearsal's row lock, then completes once the
                # rehearsal's deadlock victim has rolled back.
                connection.execute(text("UPDATE zz_rehearsal_b SET n = n + 10"))
                connection.commit()
        except BaseException as error:
            errors.append(error)

    attempts: list[int] = []

    def release_when_drop_waits() -> None:
        deadline = time.monotonic() + 10
        with engine.connect() as probe:
            while time.monotonic() < deadline:
                waiting = probe.execute(
                    text(
                        "SELECT 1 FROM pg_stat_activity "
                        "WHERE datname = current_database() "
                        "AND wait_event_type = 'Lock' AND query LIKE 'DROP TABLE%'"
                    )
                ).first()
                probe.rollback()
                if waiting:
                    break
                time.sleep(0.05)  # sleep-ok: poll interval
        go.set()

    def setup(connection) -> None:
        attempts.append(1)
        connection.execute(text("UPDATE zz_rehearsal_b SET n = n + 1"))
        if len(attempts) == 1:
            thread.start()
            assert other_holds_lock.wait(10)
            # The DROP below blocks on the other connection's lock first; the other
            # connection's UPDATE is released only once the database shows the DROP
            # waiting, so it closes the cycle and the rehearsal is the victim.
            threading.Thread(target=release_when_drop_waits, daemon=True).start()
        connection.execute(text("DROP TABLE zz_rehearsal_a"))

    thread = threading.Thread(target=other_connection)
    try:
        connection, transaction = run_with_deadlock_retry(engine, setup)
    finally:
        go.set()
        if thread.is_alive() or thread.ident is not None:
            thread.join(10)
    try:
        assert not errors
        # Normally exactly one retry; a loaded runner may need a second.
        assert 2 <= len(attempts) <= 3
        assert "other backend" in caplog.text
    finally:
        transaction.rollback()
        connection.close()
