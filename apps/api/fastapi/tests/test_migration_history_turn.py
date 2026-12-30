"""The suite fits into the lock table of a PostgreSQL with default settings.

Only one test at a time undoes the migration history (tests/migration_rehearsal.py),
and the cleaning before each test commits in small steps (tests/conftest.py).
"""

import threading
from pathlib import Path

from tests import conftest
from tests.migration_rehearsal import history_turn

TESTS = Path(__file__).parent


def test_a_second_worker_waits_for_its_turn():
    started, second_has_turn = threading.Event(), threading.Event()

    def second() -> None:
        started.set()
        with history_turn():
            second_has_turn.set()

    other = threading.Thread(target=second, daemon=True)
    with history_turn():
        other.start()
        assert started.wait(5)
        assert not second_has_turn.wait(0.3)
    # Another run on the same machine may hold the turn for a few seconds.
    assert second_has_turn.wait(60)
    other.join(5)


def test_every_test_that_undoes_the_history_takes_a_turn():
    undoing = {
        path.relative_to(TESTS).as_posix(): source
        for path in TESTS.rglob("test_*.py")
        if "revision.module.downgrade()" in (source := path.read_text())
        and path != Path(__file__)
    }
    assert undoing
    assert [
        name
        for name, source in undoing.items()
        if source.count("with history_turn()")
        < source.count("revision.module.downgrade()")
    ] == []


def test_the_cleaning_commits_in_small_steps():
    steps = conftest._clear_statement().split("COMMIT;")
    assert max(step.count("DELETE FROM") for step in steps) <= 60


def test_each_ledger_is_opened_and_closed_in_one_step():
    steps = conftest._clear_statement().split("COMMIT;")
    for table, trigger in conftest._APPEND_ONLY:
        opening = f"ALTER TABLE {table} DISABLE TRIGGER {trigger};"
        closing = f"ALTER TABLE {table} ENABLE TRIGGER {trigger};"
        [step] = [step for step in steps if opening in step]
        between = step[step.index(opening) + len(opening) : step.index(closing)]
        assert between.split() == ["DELETE", "FROM", f"{table};"]
