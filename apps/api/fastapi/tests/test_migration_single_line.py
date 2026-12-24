"""Every migration history is one line: no revision twice and one newest revision.

Two branches can each add the next number. Git joins the files without a conflict and
Alembic only warns, so one of the two would never run.
"""

import warnings
from pathlib import Path

import pytest
from alembic.config import Config
from alembic.script import ScriptDirectory

ROOT = Path(__file__).parents[1]
HISTORIES = sorted(
    str(path.relative_to(ROOT))
    for path in (ROOT / "alembic.ini", *ROOT.glob("src/*/alembic.ini"))
)


def newest_revisions(ini: Path) -> list[str]:
    with warnings.catch_warnings():
        warnings.simplefilter("error")
        return list(ScriptDirectory.from_config(Config(str(ini))).get_heads())


@pytest.mark.parametrize("history", HISTORIES)
def test_the_history_is_one_line(history: str) -> None:
    assert len(newest_revisions(ROOT / history)) == 1


def test_the_same_number_twice_is_found(tmp_path: Path) -> None:
    versions = tmp_path / "versions"
    versions.mkdir()
    for name in ("one", "two"):
        (versions / f"0001_{name}.py").write_text(
            'revision = "x_0001"\ndown_revision = None\n'
        )
    ini = tmp_path / "alembic.ini"
    ini.write_text(f"[alembic]\nscript_location = {tmp_path}\n")
    with pytest.raises(UserWarning, match="present more than once"):
        newest_revisions(ini)
