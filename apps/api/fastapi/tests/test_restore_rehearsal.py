"""The two scripts that ``scripts/production/restore-drill.py --rehearse-image`` runs in
the release image, with the Alembic that the image has."""

import importlib.util
import json
import os
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest

REPO = Path(__file__).resolve().parents[4]

ENV = """
from alembic import context
from sqlalchemy import create_engine

with create_engine("sqlite:///copy.db").connect() as connection:
    context.configure(connection=connection, transaction_per_migration=True)
    with context.begin_transaction():
        context.run_migrations()
"""
REVISION = """
from alembic import op

revision = {revision!r}
down_revision = {down!r}


def upgrade():
    op.execute({sql!r})
"""
#: Two branches that meet again. The restored copy is at ``start``.
HISTORY: list[tuple[str, Any, str]] = [
    ("start", None, "CREATE TABLE staff (id INTEGER PRIMARY KEY)"),
    ("left", "start", "ALTER TABLE staff ADD COLUMN grade TEXT"),
    ("right", "start", "CREATE TABLE extra (id INTEGER)"),
    ("both", ("left", "right"), "INSERT INTO staff (id) VALUES (1)"),
]


@pytest.fixture(scope="module")
def drill() -> Any:
    path = REPO / "scripts" / "production" / "restore-drill.py"
    spec = importlib.util.spec_from_file_location("restore_drill_rehearsal", path)
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _python(folder: Path, *args: str, **settings: str) -> str:
    return subprocess.run(  # noqa: S603 - fixed script, no outside input
        [sys.executable, *args],
        cwd=folder,
        env={**os.environ, **settings},
        check=True,
        capture_output=True,
        text=True,
    ).stdout


def _release(folder: Path, last: str = HISTORY[-1][2]) -> None:
    """A release image's files, beside a copy that is at ``start``."""
    versions = folder / "migrations" / "versions"
    versions.mkdir(parents=True)
    (folder / "test.ini").write_text("[alembic]\nscript_location = migrations\n")
    (folder / "migrations" / "env.py").write_text(ENV)
    for revision, down, sql in [*HISTORY[:-1], (*HISTORY[-1][:2], last)]:
        (versions / f"{revision}.py").write_text(
            REVISION.format(revision=revision, down=down, sql=sql)
        )
    _python(folder, "-m", "alembic", "-c", "test.ini", "upgrade", "start")


def _plan(drill: Any, folder: Path, start: str = "start") -> Any:
    said = _python(
        folder,
        "-c",
        drill.REHEARSAL_PLAN_SCRIPT,
        DRILL_HISTORIES=json.dumps({"main": ["test.ini", start]}),
    )
    return json.loads(said.splitlines()[-1])["main"]


def _run(drill: Any, folder: Path) -> Any:
    said = _python(folder, "-c", drill.REHEARSAL_RUN_SCRIPT, "test.ini")
    return json.loads(said.splitlines()[-1])


def test_the_plan_is_what_alembic_then_runs(drill: Any, tmp_path: Path) -> None:
    _release(tmp_path)

    plan = _plan(drill, tmp_path)
    applied, error = drill.check_run(_run(drill, tmp_path), plan["pending"])

    assert plan["known"] is True
    assert plan["heads"] == ["both"]
    assert sorted(plan["pending"][:2]) == ["left", "right"]
    assert error is None
    assert [revision for revision, _ in applied] == plan["pending"]
    current = _python(tmp_path, "-m", "alembic", "-c", "test.ini", "current")
    assert current.split() == ["both", "(head)", "(mergepoint)"]


def test_a_failed_revision_is_named_without_its_text(
    drill: Any, tmp_path: Path
) -> None:
    _release(tmp_path, last="INSERT INTO nowhere VALUES ('private')")

    plan = _plan(drill, tmp_path)
    result = _run(drill, tmp_path)
    applied, error = drill.check_run(result, plan["pending"])

    # The updates before it, with their times: attempted, maybe rolled back.
    assert [revision for revision, _ in applied] == plan["pending"][:-1]
    assert error == "both failed: OperationalError"
    assert "private" not in json.dumps(result)


def test_an_unknown_start_is_not_planned(drill: Any, tmp_path: Path) -> None:
    _release(tmp_path)

    assert _plan(drill, tmp_path, start="another") == {
        "known": False,
        "heads": ["both"],
        "pending": [],
    }
