"""Refuse up front when a newer release migrated a database this image does not know (#2073).

``src.operations.rollback_preflight`` runs at the top of ``scripts/prestart.sh``. A known
revision passes, an unknown one needs a compatible record, and a database with
no version table (new or empty) passes. The prestart test checks that a refusal stops
prestart before any migration runs.
"""

import asyncio
import os
import re
import stat
from collections.abc import Iterator
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import MagicMock, patch

import pytest
from sqlalchemy import Connection

from src import db_timeouts
from src.operations import histories, schema_release
from src.operations import rollback_preflight as preflight

PRESTART = Path(__file__).resolve().parents[2] / "scripts" / "prestart.sh"
WXWATCH = next(h for h in histories.OTHERS if h.name == "wxwatch")
MAIN_KNOWN = frozenset({"ours", "older"})


class _Result:
    def __init__(self, *, scalar: Any = None, rows: list[str] | None = None) -> None:
        self._scalar = scalar
        self._rows = rows or []

    def scalar(self) -> Any:
        return self._scalar

    def scalar_one(self) -> Any:
        return self._scalar

    def scalars(self) -> list[str]:
        return list(self._rows)


class _FakeConnection:
    """Answers the queries the preflight makes, from an in-memory schema."""

    def __init__(self, tables: dict[str, list[str]], name: str = "") -> None:
        self.tables = tables
        self.name = name

    def execute(self, statement: Any, params: dict[str, str] | None = None) -> _Result:
        sql = str(statement)
        if "current_database" in sql:
            return _Result(scalar=self.name)
        if "to_regclass" in sql:
            assert params is not None
            name = params["name"].removeprefix("public.")
            return _Result(scalar=name in self.tables)
        table = re.search(r"FROM public\.(\w+)", sql)
        assert table is not None
        return _Result(rows=self.tables[table.group(1)])


@pytest.fixture
def known_wxwatch_head() -> str:
    return next(iter(WXWATCH.heads()))


@pytest.fixture
def main_image() -> Iterator[None]:
    with (
        patch.object(schema_release, "_known_revisions", return_value=MAIN_KNOWN),
        patch.object(schema_release, "ahead", return_value=False),
    ):
        yield


def _observe(
    history: histories.History,
    current: frozenset[str],
    known: frozenset[str],
    *,
    accepted_ahead: bool = False,
) -> preflight.Observed:
    return preflight.Observed(
        history=history,
        current=current,
        known=known,
        accepted_ahead=accepted_ahead,
    )


def test_known_revisions_pass(known_wxwatch_head: str) -> None:
    observed = _observe(
        WXWATCH,
        current=frozenset({known_wxwatch_head}),
        known=WXWATCH.known(),
    )
    assert preflight.refusals([observed]) == []


def test_the_main_database_at_a_known_revision_passes() -> None:
    observed = _observe(histories.MAIN, frozenset({"older"}), MAIN_KNOWN)
    assert preflight.refusals([observed]) == []


def test_an_unknown_revision_in_a_non_main_history_refuses_and_names_it() -> None:
    observed = _observe(
        WXWATCH,
        current=frozenset({"20991231_newer"}),
        known=WXWATCH.known(),
    )
    refused = preflight.refusals([observed])
    assert [o.history.name for o in refused] == ["wxwatch"]
    message = preflight.refusal_message(refused)
    assert "wxwatch" in message
    assert "20991231_newer" in message
    assert "older than their schema" in message
    assert "Nothing was migrated" in message
    assert "release-runbook.md" in message


def test_refusal_message_lists_every_database_that_is_ahead() -> None:
    wxwatch = _observe(
        WXWATCH,
        current=frozenset({"20991231_newer"}),
        known=WXWATCH.known(),
    )
    main = _observe(histories.MAIN, frozenset({"nope"}), MAIN_KNOWN)
    message = preflight.refusal_message(preflight.refusals([wxwatch, main]))
    assert "- wxwatch:" in message
    assert "- main:" in message


def test_an_unknown_main_revision_the_lineage_accepts_passes() -> None:
    """A newer compatible release migrated main: prestart skips it (#2063)."""
    observed = _observe(
        histories.MAIN,
        frozenset({"newer"}),
        MAIN_KNOWN,
        accepted_ahead=True,
    )
    assert preflight.refusals([observed]) == []


@pytest.mark.parametrize(
    ("case", "accepted"),
    [
        ("finished", True),
        ("wrong heads", False),
        ("missing head", False),
        ("unknown floor", False),
        ("missing table", False),
    ],
)
def test_only_a_finished_compatible_wxwatch_release_passes(
    case: str, accepted: bool
) -> None:
    main = MagicMock()
    rows = [("newer", True, False)]
    if case != "missing head":
        rows.extend((head, False, False) for head in WXWATCH.heads())
    if case == "unknown floor":
        rows.append(("unknown", False, True))
    present = MagicMock()
    present.scalar.return_value = case != "missing table"
    main.execute.side_effect = [present, rows]
    current = "half" if case == "wrong heads" else "newer"
    observed = preflight.observe(main, WXWATCH, frozenset({current}))
    assert observed.accepted_ahead is accepted
    assert bool(preflight.refusals([observed])) is not accepted


def _observe_database(
    connection: Connection, history: histories.History
) -> preflight.Observed:
    current = histories.current_revisions(connection, history.version_table)
    return preflight.observe(connection, history, current)


def test_an_empty_database_with_no_version_table_passes() -> None:
    connection = _FakeConnection({})
    observed = _observe_database(cast(Connection, connection), WXWATCH)
    assert observed.current == frozenset()
    assert preflight.refusals([observed]) == []


def test_a_version_table_with_no_rows_passes() -> None:
    connection = _FakeConnection({"wxwatch_alembic_version": []})
    observed = _observe_database(cast(Connection, connection), WXWATCH)
    assert preflight.refusals([observed]) == []


def test_observe_reads_the_history_version_table_and_refuses_unknown() -> None:
    connection = _FakeConnection({"wxwatch_alembic_version": ["20991231_newer"]})
    observed = _observe_database(cast(Connection, connection), WXWATCH)
    assert observed.current == frozenset({"20991231_newer"})
    assert [o.history.name for o in preflight.refusals([observed])] == ["wxwatch"]


@pytest.mark.usefixtures("main_image")
def test_main_asks_the_lineage_only_when_a_revision_is_unknown() -> None:
    connection = _FakeConnection({"alembic_version": ["ours"]})
    with patch.object(schema_release, "ahead") as ahead:
        observed = _observe_database(cast(Connection, connection), histories.MAIN)
    ahead.assert_not_called()
    assert observed.accepted_ahead is False


@pytest.mark.usefixtures("main_image")
def test_observe_accepts_an_unknown_main_revision_the_lineage_says_is_ahead() -> None:
    connection = _FakeConnection({"alembic_version": ["newer"]})
    with patch.object(schema_release, "ahead", return_value=True) as ahead:
        observed = _observe_database(cast(Connection, connection), histories.MAIN)
    ahead.assert_called_once_with(connection)
    assert observed.unknown == frozenset({"newer"})
    assert observed.accepted_ahead is True
    assert preflight.refusals([observed]) == []


@pytest.mark.usefixtures("main_image")
def test_observe_refuses_an_unknown_main_revision_the_lineage_does_not_accept() -> None:
    connection = _FakeConnection({"alembic_version": ["newer"]})
    with patch.object(schema_release, "ahead", return_value=False) as ahead:
        observed = _observe_database(cast(Connection, connection), histories.MAIN)
    ahead.assert_called_once_with(connection)
    assert observed.accepted_ahead is False
    assert [o.history.name for o in preflight.refusals([observed])] == ["main"]


MAIN_URL = "postgresql://app:pw@db.test:5432/app"
WXWATCH_URL = "postgresql://app:pw@db.test:5432/wxwatch"


class _FakeEngine:
    """Hands out one fake connection and records that it was disposed."""

    def __init__(self, connection: _FakeConnection) -> None:
        self.connection = connection
        self.disposed = False

    def connect(self) -> _FakeEngine:
        return self

    def __enter__(self) -> _FakeConnection:
        return self.connection

    def __exit__(self, *_exc: object) -> None:
        return None

    def dispose(self) -> None:
        self.disposed = True


def _run_main(
    databases: dict[str, dict[str, list[str]]], wxwatch_url: str = WXWATCH_URL
) -> tuple[int, list[str], list[_FakeEngine]]:
    """Run ``main()`` against fake databases keyed by database name."""
    urls: list[str] = []
    engines: list[_FakeEngine] = []
    connect_args_seen: list[dict[str, Any]] = []

    def create_engine(url: Any, *, connect_args: dict[str, Any]) -> _FakeEngine:
        urls.append(url.render_as_string(hide_password=False))
        connect_args_seen.append(connect_args)
        engine = _FakeEngine(_FakeConnection(databases[url.database], url.database))
        engines.append(engine)
        return engine

    env = {"WXWATCH_DATABASE_URL": wxwatch_url, "EREGISTER_DATABASE_URL": ""}
    with (
        patch.dict(os.environ, env, clear=True),
        patch.object(
            preflight, "settings", SimpleNamespace(SQLALCHEMY_DATABASE_URI=MAIN_URL)
        ),
        patch.object(histories, "create_engine", create_engine),
    ):
        code = preflight.main()
    # Every probe connection is named and bounded as a "script" role connection.
    expected = db_timeouts.sync_connect_args("script")
    assert connect_args_seen == [expected] * len(urls)
    return code, urls, engines


@pytest.mark.usefixtures("main_image")
def test_main_passes_when_every_database_is_known(known_wxwatch_head: str) -> None:
    code, urls, engines = _run_main(
        {
            "app": {"alembic_version": ["ours"]},
            "wxwatch": {"wxwatch_alembic_version": [known_wxwatch_head]},
        }
    )
    assert code == 0
    # Plain postgresql URLs are pinned to the psycopg driver.
    assert urls == [
        "postgresql+psycopg://app:pw@db.test:5432/app",
        "postgresql+psycopg://app:pw@db.test:5432/wxwatch",
    ]
    assert all(engine.disposed for engine in engines)


@pytest.mark.usefixtures("main_image")
def test_main_refuses_a_database_with_another_name(known_wxwatch_head: str) -> None:
    """Prestart may skip the migration, and with it the migration's own name check."""
    databases = {
        "app": {"alembic_version": ["ours"]},
        "copy": {"wxwatch_alembic_version": [known_wxwatch_head]},
    }
    with pytest.raises(RuntimeError, match=r"WXWATCH_DATABASE_URL.*'copy'.*'wxwatch'"):
        _run_main(databases, "postgresql://app:pw@db.test:5432/copy")


@pytest.mark.usefixtures("main_image")
def test_main_refuses_and_names_the_database_that_is_ahead(
    capsys: pytest.CaptureFixture[str],
) -> None:
    code, _urls, engines = _run_main(
        {
            "app": {"alembic_version": ["ours"]},
            "wxwatch": {"wxwatch_alembic_version": ["20991231_newer"]},
        }
    )
    assert code == 1
    stderr = capsys.readouterr().err
    assert "- wxwatch:" in stderr
    assert "20991231_newer" in stderr
    assert "- main:" not in stderr
    assert all(engine.disposed for engine in engines)


def _stub(directory: Path, name: str, body: str) -> None:
    path = directory / name
    path.write_text("#!/bin/bash\n" + body)
    path.chmod(path.stat().st_mode | stat.S_IEXEC)


async def _run_prestart(tmp_path: Path, *, refused: bool) -> tuple[int, str]:
    """Run prestart.sh with stubs; the preflight exits 1 when ``refused``."""
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    log = tmp_path / "calls.log"
    preflight_code = 1 if refused else 0
    _stub(
        bin_dir,
        "python",
        f'echo "python $*" >> "{log}"\n'
        'if [ "$*" = "-m src.operations.rollback_preflight" ]; then '
        f"echo 'refused' >&2; exit {preflight_code}; fi\n"
        'if [ "$*" = "-m src.operations.schema_release ahead" ]; then exit 1; fi\n'
        "exit 0\n",
    )
    _stub(bin_dir, "alembic", f'echo "alembic $*" >> "{log}"\nexit 0\n')
    env = {
        "PATH": f"{bin_dir}:{os.environ['PATH']}",
        "ENVIRONMENT": "local",
        "HOME": str(tmp_path),
    }
    process = await asyncio.create_subprocess_exec(
        "/bin/bash",
        str(PRESTART),
        cwd=PRESTART.parents[1],
        env=env,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.STDOUT,
    )
    output, _ = await process.communicate()
    calls = log.read_text() if log.exists() else ""
    return process.returncode or 0, output.decode() + calls


async def test_prestart_stops_before_any_migration_when_refused(tmp_path: Path) -> None:
    code, output = await _run_prestart(tmp_path, refused=True)
    assert code != 0
    assert "refused" in output
    assert "alembic upgrade" not in output
    assert "schema_release record" not in output


async def test_prestart_runs_the_preflight_before_the_migrations(
    tmp_path: Path,
) -> None:
    code, output = await _run_prestart(tmp_path, refused=False)
    assert code == 0, output
    lines = output.splitlines()
    preflight_at = lines.index("python -m src.operations.rollback_preflight")
    assert preflight_at < lines.index("alembic upgrade head")
    assert preflight_at < lines.index("python -m src.operations.schema_release ahead")
