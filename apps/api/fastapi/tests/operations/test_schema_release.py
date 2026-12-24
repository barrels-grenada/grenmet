"""The rule that lets an older image run on a newer release's schema (#2063).

``is_ahead`` is shared by readiness and prestart; ``main`` is the command prestart
runs; ``scripts/prestart.sh`` must skip the main migration (and recording an older
lineage) when the database is ahead, and migrate as before otherwise.
"""

import asyncio
import os
import re
import stat
from collections.abc import Iterator
from pathlib import Path
from unittest.mock import patch

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from src.operations import histories, schema_release

HEADS = frozenset({"ours"})
KNOWN = frozenset({"ours", "older", "expand1"})
PRESTART = Path(__file__).resolve().parents[2] / "scripts" / "prestart.sh"
BASH = "/bin/bash"
SCRIPT = str(PRESTART)


@pytest.fixture
def this_image() -> Iterator[None]:
    """This image ships ``ours`` (head), ``older`` and ``expand1``."""
    with (
        patch.object(schema_release, "_migration_heads", return_value=HEADS),
        patch.object(schema_release, "_known_revisions", return_value=KNOWN),
    ):
        yield


def _ahead(
    *,
    current: frozenset[str] = frozenset({"newer"}),
    recorded_heads: frozenset[str] = frozenset({"newer"}),
    known_heads: int = 1,
    floors: tuple[str, ...] = (),
    recorded_known: bool = True,
) -> bool:
    return schema_release.is_ahead(
        current=current,
        recorded_heads=recorded_heads,
        known_heads=known_heads,
        floors=floors,
        recorded_known=recorded_known,
    )


@pytest.mark.usefixtures("this_image")
def test_a_finished_newer_release_that_descends_from_this_one_is_ahead() -> None:
    assert _ahead() is True
    # A contract floor this image knows does not change that.
    assert _ahead(floors=("expand1",)) is True


@pytest.mark.usefixtures("this_image")
def test_nothing_recorded_is_not_ahead() -> None:
    assert _ahead(recorded_heads=frozenset()) is False


@pytest.mark.usefixtures("this_image")
def test_a_newer_release_that_has_not_finished_migrating_is_not_ahead() -> None:
    assert _ahead(current=frozenset({"half"})) is False


@pytest.mark.usefixtures("this_image")
def test_this_images_own_heads_are_not_ahead() -> None:
    assert _ahead(current=HEADS, recorded_heads=HEADS) is False


@pytest.mark.usefixtures("this_image")
def test_a_database_behind_this_image_is_not_ahead() -> None:
    """Restored to an older revision, which an older release then recorded."""
    older = frozenset({"older"})
    assert _ahead(current=older, recorded_heads=older) is False


@pytest.mark.usefixtures("this_image")
def test_a_release_that_does_not_descend_from_this_image_is_not_ahead() -> None:
    assert _ahead(known_heads=0) is False


@pytest.mark.usefixtures("this_image")
def test_an_incomplete_record_is_not_ahead() -> None:
    """The recorded heads are not known revisions: that release's record did not
    finish (or the tables were edited), so nothing it claims can be trusted."""
    assert _ahead(recorded_known=False) is False


@pytest.mark.usefixtures("this_image")
def test_a_contract_floor_this_image_does_not_know_is_not_ahead() -> None:
    """The image predates an expand whose contract may have dropped what it reads."""
    assert _ahead(floors=("expand2",)) is False


@pytest.mark.parametrize(("is_ahead", "code"), [(True, 0), (False, 1)])
def test_the_ahead_command_exits_0_only_when_ahead(is_ahead: bool, code: int) -> None:
    with (
        patch.object(schema_release, "create_engine"),
        patch.object(schema_release, "ahead", return_value=is_ahead),
    ):
        assert schema_release.main(["schema_release", "ahead"]) == code


def _stub(directory: Path, name: str, body: str) -> None:
    path = directory / name
    path.write_text("#!/bin/bash\n" + body)
    path.chmod(path.stat().st_mode | stat.S_IEXEC)


async def _run_prestart(
    tmp_path: Path, *, ahead: bool, skip: str = "", fail: str = "", broken: str = "-"
) -> str:
    """Run prestart.sh with stub ``python`` and ``alembic`` that log their arguments."""
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    log = tmp_path / "calls.log"
    ahead_code = 0 if ahead else 1
    _stub(
        bin_dir,
        "python",
        f'echo "python $*" >> "{log}"\n'
        f'if [ "$*" = "-m src.operations.schema_release ahead" ]; then exit {ahead_code}; fi\n'
        f'if [ "$3" = "{fail}" ] && [ -n "$3" ]; then exit 2; fi\n'
        f'if [ "$3" = "ahead-others" ]; then echo "{skip}"; fi\n'
        "exit 0\n",
    )
    _stub(
        bin_dir,
        "alembic",
        f'echo "alembic $*" >> "{log}"\n'
        f'if [ "$2" = "src/{broken}/alembic.ini" ]; then exit 2; fi\nexit 0\n',
    )
    env = {
        "PATH": f"{bin_dir}:{os.environ['PATH']}",
        "ENVIRONMENT": "local",
        "HOME": str(tmp_path),
        **{h.url_env: "configured" for h in histories.OTHERS if h.url_env},
    }
    process = await asyncio.create_subprocess_exec(
        BASH,
        SCRIPT,
        cwd=PRESTART.parents[1],
        env=env,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.STDOUT,
    )
    output, _ = await process.communicate()
    failed = fail or broken != "-"
    assert process.returncode == (2 if failed else 0), output.decode()
    return log.read_text()


def _steps(name: str) -> list[str]:
    """What prestart runs for one of the other histories."""
    return [
        f"alembic -c src/{name}/alembic.ini upgrade head",
        f"python -m src.operations.schema_release record-other {name}",
    ]


async def test_prestart_skips_the_migration_and_the_record_when_ahead(
    tmp_path: Path,
) -> None:
    calls = await _run_prestart(tmp_path, ahead=True)
    assert "python -m src.operations.schema_release ahead" in calls.splitlines()
    assert "alembic upgrade head" not in calls
    assert "python -m src.operations.schema_release record" not in calls.splitlines()


async def test_prestart_migrates_and_records_when_not_ahead(tmp_path: Path) -> None:
    calls = await _run_prestart(tmp_path, ahead=False)
    lines = calls.splitlines()
    assert "alembic upgrade head" in lines
    assert "python -m src.operations.schema_release record" in lines
    assert lines.index("alembic upgrade head") < lines.index(
        "python -m src.operations.schema_release record"
    )


@pytest.mark.parametrize("skip", ["eregister", ""])
async def test_prestart_records_each_remaining_history_right_after_its_upgrade(
    tmp_path: Path, skip: str
) -> None:
    lines = (await _run_prestart(tmp_path, ahead=False, skip=skip)).splitlines()
    check = "python -m src.operations.schema_release ahead-others"
    assert lines.count(check) == 1
    assert lines.index("alembic upgrade head") < lines.index(check)
    expected = [
        line for h in histories.OTHERS if h.name != skip for line in _steps(h.name)
    ]
    first = lines.index(check) + 1
    assert lines[first : first + len(expected)] == expected
    assert "python scripts/seed_catalogues.py --apply" in lines[first + len(expected) :]
    assert sum("record-other" in line for line in lines) == len(expected) // 2


async def test_a_failed_upgrade_leaves_the_earlier_histories_recorded(
    tmp_path: Path,
) -> None:
    calls = await _run_prestart(tmp_path, ahead=False, broken="eregister")
    lines = calls.splitlines()
    done = [*_steps("wxproducts"), *_steps("wxwatch"), _steps("eregister")[0]]
    assert lines[-len(done) :] == done


@pytest.mark.parametrize("command", ["ahead-others", "record-other"])
async def test_prestart_stops_on_a_history_command_error(
    tmp_path: Path, command: str
) -> None:
    calls = await _run_prestart(tmp_path, ahead=False, fail=command)
    assert "seed_" not in calls
    # The first upgrade runs before the first record, and nothing after an error.
    assert calls.count("alembic -c") == (command == "record-other")


@pytest.mark.parametrize("names", [[], ["wxwatch", "eregister"]])
def test_ahead_others_prints_only_names(
    names: list[str], capsys: pytest.CaptureFixture[str]
) -> None:
    with (
        patch.object(schema_release, "create_engine"),
        patch.object(
            histories,
            "other_revisions",
            return_value=[(h, frozenset({"newer"})) for h in histories.OTHERS],
        ),
        patch.object(
            schema_release,
            "history_ahead",
            side_effect=lambda _, h, _current: h.name in names,
        ),
    ):
        assert schema_release.main(["schema_release", "ahead-others"]) == 0
    assert capsys.readouterr().out == " ".join(names) + "\n"


def test_record_other_leaves_a_newer_history_untouched() -> None:
    with (
        patch.object(schema_release, "create_engine") as engine,
        patch.object(histories, "revisions_of", return_value=frozenset({"newer"})),
    ):
        assert schema_release.main(["schema_release", "record-other", "wxwatch"]) == 0
    connection = engine.return_value.begin.return_value.__enter__.return_value
    connection.execute.assert_not_called()


def test_record_other_needs_the_name_of_a_history() -> None:
    with patch.object(schema_release, "create_engine"), pytest.raises(KeyError):
        schema_release.main(["schema_release", "record-other", "main"])


def test_every_domain_with_migrations_is_listed() -> None:
    folders = (PRESTART.parents[1] / "src").glob("*/migrations/versions")
    assert {f.parents[1].name for f in folders} == {h.name for h in histories.OTHERS}


@pytest.mark.parametrize("history", histories.OTHERS, ids=lambda h: h.name)
def test_the_expected_database_is_the_one_that_its_migrations_demand(
    history: histories.History, monkeypatch: pytest.MonkeyPatch
) -> None:
    env = PRESTART.parents[1] / history.script_location / "env.py"
    found = re.search(
        r'os\.environ\.get\( "(\w+)", '
        r'(?:"(\w+)" if os\.environ\.get\("ENVIRONMENT"\) == "staging" else )?'
        r'"(\w+)",? \)',
        " ".join(env.read_text().split()),
    )
    assert found is not None
    variable, staging, default = found.groups()
    monkeypatch.delenv(variable, raising=False)
    monkeypatch.setenv("ENVIRONMENT", "staging")
    assert history.expected_database() == (staging or default)
    monkeypatch.setenv("ENVIRONMENT", "production")
    assert history.expected_database() == default
    monkeypatch.setenv(variable, "named_by_hand")
    assert history.expected_database() == "named_by_hand"


async def test_a_history_restored_to_before_a_migration_is_migrated_again(
    db_async: AsyncSession,
) -> None:
    """A release adds a migration, the database goes back, the older release starts
    and records that, and a release with the same migration comes again."""
    history = next(h for h in histories.OTHERS if h.name == "wxwatch")
    new = history.heads()
    before = history.directory.get_revision(next(iter(new))).down_revision
    assert isinstance(before, str)
    old = frozenset({before})

    async def record(current: frozenset[str]) -> None:
        with patch.object(histories, "revisions_of", return_value=current):
            await db_async.run_sync(
                lambda s: schema_release.record_other(s.connection(), history.name)
            )

    async def ahead(current: frozenset[str]) -> bool:
        return await db_async.run_sync(
            lambda s: schema_release.history_ahead(s.connection(), history, current)
        )

    older_release = (
        patch.object(histories.History, "heads", return_value=old),
        patch.object(histories.History, "known", return_value=history.known() - new),
    )
    try:
        await record(new)
        with older_release[0], older_release[1]:
            assert await ahead(old) is False
            await record(old)
        rows = await db_async.execute(
            text(
                "SELECT revision, is_head FROM public.schema_history_release "
                "WHERE history = 'wxwatch' AND (is_head OR revision = ANY(:new))"
            ),
            {"new": sorted(new)},
        )
        assert set(rows) == {(*old, True), (*new, False)}
        assert await ahead(old) is False
        await record(new)
        with older_release[0], older_release[1]:
            assert await ahead(new) is True
    finally:
        await db_async.rollback()


async def test_an_older_image_accepts_a_finished_release_and_preserves_its_heads_and_floor(
    db_async: AsyncSession,
) -> None:
    history = next(h for h in histories.OTHERS if h.name == "wxwatch")
    newer = frozenset({"future_revision"})
    floor = next(iter(history.heads()))
    shipped = history.known() | newer
    try:
        with (
            patch.object(histories, "revisions_of", return_value=newer),
            patch.object(histories.History, "heads", return_value=newer),
            patch.object(histories.History, "known", return_value=shipped),
            patch.object(
                schema_release, "contract_floor", return_value={floor}
            ) as floors,
        ):
            await db_async.run_sync(
                lambda s: schema_release.record_other(s.connection(), "wxwatch")
            )
            floors.return_value = set()
            await db_async.run_sync(
                lambda s: schema_release.record_other(s.connection(), "wxwatch")
            )
        with patch.object(histories, "revisions_of", return_value=newer):
            await db_async.run_sync(
                lambda s: schema_release.record_other(s.connection(), "wxwatch")
            )
        assert await db_async.run_sync(
            lambda s: schema_release.history_ahead(s.connection(), history, newer)
        )
        assert await db_async.scalar(
            text(
                "SELECT is_floor FROM public.schema_history_release "
                "WHERE history = 'wxwatch' AND revision = :floor"
            ),
            {"floor": floor},
        )
    finally:
        await db_async.rollback()
