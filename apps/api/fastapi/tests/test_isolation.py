"""Rules for the row-isolation guard and the shuffle option (#2602)."""

from itertools import pairwise
from pathlib import Path
from types import SimpleNamespace
from typing import cast

import pytest

from tests.isolation import (
    HARMLESS_DRIVER_STATEMENTS,
    SQL_EXEMPT_FILES,
    is_ignored_sql,
    load_allowlist,
    offends,
    sql_without_reset,
)
from tests.shuffle import (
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
def test_the_allowlist_is_closed() -> None:
    assert load_allowlist() == frozenset(), (
        "the db-reset allowlist is closed (#2602): give the test db_async or, "
        "if it reads no shared app-database rows, @pytest.mark.no_db_reset"
    )


@pytest.mark.no_db_reset
def test_the_sql_exemptions_are_closed() -> None:
    assert frozenset(SQL_EXEMPT_FILES) == frozenset(
        {"tests/test_api_fuzz.py", "tests/test_migration_rehearsal_deadlock.py"}
    ), "the app-database SQL exemptions are closed (#2602): give the test db_async"
    assert all(SQL_EXEMPT_FILES.values())


@pytest.mark.no_db_reset
@pytest.mark.parametrize(
    "statement",
    [
        "BEGIN",
        " begin ",
        "COMMIT",
        "ROLLBACK",
        "SAVEPOINT sa_savepoint_1",
        "RELEASE SAVEPOINT sa_savepoint_1",
        "ROLLBACK TO SAVEPOINT sa_savepoint_1",
    ],
)
def test_transaction_control_is_ignored(statement: str) -> None:
    assert is_ignored_sql(statement)


@pytest.mark.no_db_reset
@pytest.mark.parametrize(
    "statement",
    [
        "SELECT 1",
        "SELECT conname FROM pg_constraint",
        "SELECT 'bookings.ix_booking_org_reference'::regclass::oid",
        "SELECT nextval('x')",
        "SELECT version()",
        "REINDEX INDEX CONCURRENTLY bookings.ix_booking_org_reference",
        "SET LOCAL statement_timeout = 5000",
        "COMMIT; DELETE FROM bookings.booking",
        "BEGIN; SELECT 1",
        "COMMIT;",
        "ROLLBACK TO",
        'SELECT "user".id FROM "user" WHERE "user".id = $1',
    ],
)
def test_every_other_statement_counts(statement: str) -> None:
    assert not is_ignored_sql(statement)


@pytest.mark.no_db_reset
def test_the_driver_statement_set_names_a_reason_for_each_entry() -> None:
    assert all(HARMLESS_DRIVER_STATEMENTS.values())


@pytest.mark.no_db_reset
def test_sql_without_a_reset_is_reported_unless_db_async_is_present() -> None:
    sql = 'SELECT "user".id FROM "user"'
    assert sql_without_reset({"async_client"}, "tests/a.py::t", sql) == sql
    assert sql_without_reset({"no_db_reset"}, "tests/a.py::t", sql) == sql
    assert sql_without_reset({"db_async"}, "tests/a.py::t", sql) is None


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
    assert "ignored" in reversal_ignored_note(5)
    assert reversal_ignored_note(None) == ""
    monkeypatch.delenv("TEST_REVERSE_ORDER")
    assert reversal_ignored_note(5) == ""


def test_the_reverse_plugin_reverses_the_collected_items() -> None:
    from typing import Any

    from tests.conftest import _Reverser

    items: list[Any] = ["a", "b", "c"]
    _Reverser().pytest_collection_modifyitems(items)
    assert items == ["c", "b", "a"]


class _FakeConfig:
    def __init__(self) -> None:
        self.pluginmanager = pytest.PytestPluginManager()
        self.option = SimpleNamespace(shuffle_seed=None)

    def getoption(self, _name: str) -> None:
        return None


@pytest.mark.parametrize(
    ("reverse", "seed", "expected"),
    [("1", None, "reverser"), ("1", "7", "shuffler"), (None, None, None)],
)
def test_pytest_configure_registers_the_matching_order_plugin(
    monkeypatch: pytest.MonkeyPatch,
    reverse: str | None,
    seed: str | None,
    expected: str | None,
) -> None:
    from tests import conftest

    monkeypatch.setattr(conftest, "register_endpoint_ledger", lambda _config: None)
    monkeypatch.setattr(conftest, "_stop_broad_run", lambda _config: None)
    for name, value in (("TEST_REVERSE_ORDER", reverse), ("TEST_SHUFFLE_SEED", seed)):
        if value is None:
            monkeypatch.delenv(name, raising=False)
        else:
            monkeypatch.setenv(name, value)
    config = _FakeConfig()

    conftest.pytest_configure(cast(pytest.Config, config))

    found = {n for n in ("reverser", "shuffler") if config.pluginmanager.has_plugin(n)}
    assert found == ({expected} if expected else set())
