"""Rules for the row-isolation guard and the shuffle option (#2602)."""

from itertools import pairwise
from pathlib import Path

import pytest

from tests.isolation import ALLOWLIST_FILE, load_allowlist, offends
from tests.shuffle import (
    order_mode,
    resolve_seed,
    reversal_ignored_note,
    reverse_items,
    reverse_requested,
    shuffle_items,
)


class _Item:
    def __init__(self, nodeid: str) -> None:
        self.nodeid = nodeid

    def __repr__(self) -> str:
        return self.nodeid


@pytest.mark.no_db_reset
def test_client_without_reset_offends() -> None:
    assert offends({"async_client"}, has_marker=False)


@pytest.mark.no_db_reset
def test_reset_or_marker_or_no_client_is_fine() -> None:
    assert not offends({"async_client", "db_async"}, has_marker=False)
    assert not offends({"async_client"}, has_marker=True)
    assert not offends({"db_async"}, has_marker=False)
    assert not offends(set(), has_marker=False)


@pytest.mark.no_db_reset
def test_allowlist_lines_are_test_node_ids_without_parameters() -> None:
    entries = load_allowlist()
    assert entries
    for node in entries:
        assert node.startswith("tests/")
        assert ".py::" in node
        assert "[" not in node
    lines = [
        line.strip()
        for line in ALLOWLIST_FILE.read_text().splitlines()
        if line.strip() and not line.startswith("#")
    ]
    assert len(lines) == len(set(lines))


@pytest.mark.no_db_reset
def test_allowlist_names_existing_files() -> None:
    root = Path(__file__).resolve().parents[1]
    missing = [n for n in load_allowlist() if not (root / n.split("::")[0]).is_file()]
    assert missing == []


@pytest.mark.no_db_reset
def test_shuffle_is_off_by_default_and_parses_seeds() -> None:
    assert resolve_seed(None, None) is None
    assert resolve_seed(None, "0") is None
    assert resolve_seed(None, "off") is None
    assert resolve_seed("42", None) == 42
    assert resolve_seed(None, "7") == 7
    assert resolve_seed("5", "9") == 5
    picked = resolve_seed("random", None)
    assert picked is not None
    assert picked > 0


@pytest.mark.no_db_reset
def test_same_seed_gives_the_same_order_and_keeps_files_together() -> None:
    def make() -> list[_Item]:
        return [_Item(f"tests/f{f}.py::t{t}") for f in range(5) for t in range(5)]

    one, two, other = make(), make(), make()
    shuffle_items(one, 11)
    shuffle_items(two, 11)
    shuffle_items(other, 12)
    assert [i.nodeid for i in one] == [i.nodeid for i in two]
    assert [i.nodeid for i in one] != [i.nodeid for i in other]
    assert sorted(i.nodeid for i in one) == sorted(i.nodeid for i in make())
    files = [i.nodeid.split("::")[0] for i in one]
    changes = sum(1 for a, b in pairwise(files) if a != b)
    assert changes == 4  # five files, each in one run


def test_reverse_order_is_off_by_default_and_reverses(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("TEST_REVERSE_ORDER", raising=False)
    assert not reverse_requested()
    monkeypatch.setenv("TEST_REVERSE_ORDER", "1")
    assert reverse_requested()
    items = [1, 2, 3]
    reverse_items(items)
    assert items == [3, 2, 1]


@pytest.mark.parametrize("value", ["1", "true", "TRUE", "Yes", "on"])
def test_reverse_order_accepts_the_usual_truthy_values(
    monkeypatch: pytest.MonkeyPatch, value: str
) -> None:
    monkeypatch.setenv("TEST_REVERSE_ORDER", value)
    assert reverse_requested()


@pytest.mark.parametrize("value", ["", "0", "off", "no"])
def test_reverse_order_stays_off_for_falsy_values(
    monkeypatch: pytest.MonkeyPatch, value: str
) -> None:
    monkeypatch.setenv("TEST_REVERSE_ORDER", value)
    assert not reverse_requested()


def test_a_seed_wins_over_reverse_and_the_header_says_so(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("TEST_REVERSE_ORDER", "1")
    assert order_mode(5) == "shuffle"
    assert "ignored" in reversal_ignored_note(5)
    assert order_mode(None) == "reverse"
    assert reversal_ignored_note(None) == ""
    monkeypatch.delenv("TEST_REVERSE_ORDER")
    assert order_mode(None) is None
    assert reversal_ignored_note(5) == ""


def test_the_reverse_plugin_reverses_the_collected_items() -> None:
    from typing import Any

    from tests.conftest import _Reverser

    items: list[Any] = ["a", "b", "c"]
    _Reverser().pytest_collection_modifyitems(items)
    assert items == ["c", "b", "a"]
