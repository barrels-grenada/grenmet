"""Replayable shuffled or reversed test order (#2602), without a new dependency.

Off by default. ``TEST_SHUFFLE_SEED=random`` picks and prints a seed;
``TEST_SHUFFLE_SEED=<int>`` replays one (``--shuffle-seed`` does the same). Test
files are shuffled, then the tests inside each file, so a hidden dependency on
rows an earlier test left behind shows up as a failure. A failing run is
reproduced with the printed seed on the same selection of tests. Under xdist the
controller resolves ``random`` once and hands the number to the workers
(``tests/conftest.py``), so every worker collects the same order.

``TEST_REVERSE_ORDER=1`` (also ``true``, ``yes``, ``on``) runs the whole selection
backwards instead, a fixed second order. A shuffle seed wins when both are set, and
the report header says the reversal was ignored.
"""

import os
import random
from collections.abc import MutableSequence
from typing import Protocol


class _Item(Protocol):
    @property
    def nodeid(self) -> str: ...


def resolve_seed(option: str | None, env: str | None) -> int | None:
    """The seed to use, or None when shuffling is off."""
    raw = option if option else env
    if not raw or raw.lower() in {"0", "off", "false", "no"}:
        return None
    if raw.lower() in {"random", "true", "yes"}:
        return random.SystemRandom().randrange(1, 2**32)
    return int(raw)


def env_seed() -> str | None:
    return os.environ.get("TEST_SHUFFLE_SEED")


def shuffle_items[T: _Item](items: MutableSequence[T], seed: int) -> None:
    """Shuffle files, then the tests inside each file, in place."""
    rng = random.Random(seed)
    files: dict[str, list[T]] = {}
    for item in items:
        files.setdefault(item.nodeid.split("::", 1)[0], []).append(item)
    groups = list(files.values())
    rng.shuffle(groups)
    for group in groups:
        rng.shuffle(group)
    items[:] = [item for group in groups for item in group]


def reverse_requested() -> bool:
    """True when TEST_REVERSE_ORDER asks for the reversed run (off by default)."""
    return os.environ.get("TEST_REVERSE_ORDER", "").lower() in {
        "1",
        "true",
        "yes",
        "on",
    }


def reverse_items[T](items: MutableSequence[T]) -> None:
    """Run the whole selection backwards, in place: a cheap second order signal."""
    items[:] = list(reversed(items))


def order_mode(seed: int | None) -> str | None:
    """``shuffle`` when a seed is set (it wins over a reversal), ``reverse`` when only
    TEST_REVERSE_ORDER is set, else None."""
    if seed is not None:
        return "shuffle"
    return "reverse" if reverse_requested() else None


def reversal_ignored_note(seed: int | None) -> str:
    """Header text for the case where both a seed and a reversal were asked for."""
    if seed is not None and reverse_requested():
        return " (TEST_REVERSE_ORDER ignored: a shuffle seed wins)"
    return ""
