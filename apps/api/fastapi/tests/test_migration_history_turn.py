"""Only one test at a time undoes the migration history (tests/migration_rehearsal.py)."""

import threading
from pathlib import Path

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
        name for name, source in undoing.items() if "history_turn()" not in source
    ] == []
