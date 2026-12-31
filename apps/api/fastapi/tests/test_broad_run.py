import os
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

from tests.broad_run import ALLOW, LIMIT_SECONDS, refusal, seconds_beyond_one_domain
from tests.conftest import _stop_broad_run
from tests.sharding import load_durations

pytestmark = pytest.mark.unit

API = Path("/work/apps/api/fastapi")
DURATIONS = {
    "tests/bookings/test_a.py": 2000.0,
    "tests/hr/test_b.py": 500.0,
    "tests/hr/forms/test_c.py": 400.0,
    "tests/test_drift.py": 20.0,
    "tests/test_synop_codes.py": 700.0,
    "tests/test_synop_forms.py": 300.0,
}


HERE = "tests/test_broad_run.py::test_a_symlinked_checkout_is_measured_too"
BROAD = ["tests/auth", "tests/bookings", "tests/events", "tests/cap"]


def beyond(*args: str, start: Path = API) -> float:
    return seconds_beyond_one_domain(args, start, API, DURATIONS)


@pytest.mark.parametrize(
    ("args", "seconds"),
    [
        (["tests"], 1920.0),
        (["."], 1920.0),
        (["tests/bookings", "tests/hr/"], 900.0),
        (["tests/bookings"], 0.0),
        (["tests/hr", "tests/hr/forms/test_c.py"], 0.0),
        (["tests/bookings", "tests/test_drift.py"], 20.0),
        (["tests/bookings/test_a.py::test_one", "tests/hr"], 0.0),
        (["tests/test_synop_codes.py", "tests/test_synop_forms.py"], 0.0),
        (["tests/unknown"], 0.0),
        (["tests/book"], 0.0),
    ],
)
def test_only_work_beyond_the_largest_domain_counts(
    args: list[str], seconds: float
) -> None:
    assert beyond(*args) == seconds


def test_paths_are_read_from_where_pytest_was_started() -> None:
    assert beyond("apps/api/fastapi/tests", start=Path("/work")) == 1920.0
    assert beyond(str(API / "tests"), start=Path("/elsewhere")) == 1920.0


def test_a_broad_run_is_refused_only_on_a_developer_machine() -> None:
    message = refusal(LIMIT_SECONDS + 1, {})
    assert message is not None
    assert ALLOW in message
    assert refusal(LIMIT_SECONDS + 1, {ALLOW: "  "}) is not None
    assert refusal(LIMIT_SECONDS + 1, {ALLOW: "not pushed yet"}) is None
    assert refusal(LIMIT_SECONDS + 1, {"CI": "true"}) is None
    assert refusal(LIMIT_SECONDS, {}) is None


def test_the_real_suite_is_broad_and_every_single_domain_is_not() -> None:
    root = Path(__file__).parents[1]
    durations = load_durations()

    def measured(arg: str) -> float:
        return seconds_beyond_one_domain([arg], root, root, durations)

    assert refusal(measured("tests"), {}) is not None
    folders = {name.split("/")[1] for name in durations if name.count("/") > 1}
    assert folders
    assert all(measured(f"tests/{folder}") == 0 for folder in folders)
    # eRegister keeps its tests directly in tests/, not in a folder of its own.
    eregister = [name for name in durations if name.startswith("tests/test_eregister_")]
    assert len(eregister) > 1
    assert seconds_beyond_one_domain(eregister, root, root, durations) == 0


def test_a_symlinked_checkout_is_measured_too(tmp_path: Path) -> None:
    (tmp_path / "real" / "tests").mkdir(parents=True)
    link = tmp_path / "link"
    link.symlink_to(tmp_path / "real")
    assert seconds_beyond_one_domain([str(link / "tests")], link, link, DURATIONS) > 0


def test_pytest_itself_stops_the_whole_suite() -> None:
    environ = {k: v for k, v in os.environ.items() if k not in {"CI", ALLOW}}
    run = subprocess.run(
        [sys.executable, "-m", "pytest", "-p", "no:cacheprovider", "tests"],
        cwd=Path(__file__).parents[1],
        env=environ,
        capture_output=True,
        text=True,
        timeout=120,
        check=False,
    )
    assert run.returncode == pytest.ExitCode.USAGE_ERROR
    assert ALLOW in run.stderr


@pytest.mark.parametrize(
    ("option", "starts"),
    [
        ({}, False),
        ({"collectonly": True}, True),
        ({"show_fixtures_per_test": True}, True),
        ({"keyword": "rain"}, True),
        ({"keyword": "rain and not slow"}, True),
        ({"keyword": "not slow"}, False),
        ({"keyword": "(not slow)"}, False),
        ({"keyword": "rain or not slow"}, False),
        ({"keyword": "test"}, False),
        ({"keyword": "rain and"}, True),
        ({"setupplan": True}, True),
        ({"cacheshow": ["*"]}, True),
        ({"markexpr": "fuzz"}, True),
        ({"markexpr": "unit"}, True),
        ({"markexpr": "unit and not fuzz"}, True),
        ({"markexpr": "not fuzz"}, False),
        ({"markexpr": "integration"}, False),
        ({"lf": True, "recorded": {HERE: True}}, True),
        ({"lf": True, "recorded": {HERE: True}, "args": ["tests/hr"]}, True),
        ({"lf": True, "recorded": {HERE: True}, "args": BROAD}, False),
        ({"lf": True, "recorded": {"tests/test_gone.py::test_one": True}}, False),
        ({"lf": True, "recorded": {}}, False),
        ({"lf": True, "last_failed_no_failures": "none"}, True),
    ],
)
def test_narrow_runs_of_the_whole_folder_start(
    option: dict[str, object], starts: bool, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("CI", raising=False)
    monkeypatch.delenv(ALLOW, raising=False)
    recorded = option.get("recorded", {})
    plain: dict[str, object] = dict.fromkeys(
        (
            "help",
            "collectonly",
            "markers",
            "showfixtures",
            "show_fixtures_per_test",
            "setupplan",
            "cacheshow",
            "lf",
        ),
        False,
    )
    plain |= {"keyword": "", "markexpr": "not fuzz", "last_failed_no_failures": "all"}
    config: Any = SimpleNamespace(
        option=SimpleNamespace(**(plain | option)),
        cache=SimpleNamespace(get=lambda _key, _default: recorded),
        args=option.get("args", ["tests"]),
        invocation_params=SimpleNamespace(dir=Path(__file__).parents[1]),
    )
    if starts:
        _stop_broad_run(config)
    else:
        with pytest.raises(pytest.UsageError, match=ALLOW):
            _stop_broad_run(config)
