from pathlib import Path

import pytest

from tests.broad_run import ALLOW, LIMIT_SECONDS, refusal, seconds_beyond_one_domain
from tests.sharding import load_durations

pytestmark = pytest.mark.unit

API = Path("/work/apps/api/fastapi")
DURATIONS = {
    "tests/bookings/test_a.py": 2000.0,
    "tests/hr/test_b.py": 500.0,
    "tests/hr/forms/test_c.py": 400.0,
    "tests/test_drift.py": 20.0,
}


def beyond(*args: str, start: Path = API) -> float:
    return seconds_beyond_one_domain(args, start, API, DURATIONS)


@pytest.mark.parametrize(
    ("args", "seconds"),
    [
        (["tests"], 920.0),
        (["."], 920.0),
        (["tests/bookings", "tests/hr/"], 900.0),
        (["tests/bookings"], 0.0),
        (["tests/hr", "tests/hr/forms/test_c.py"], 0.0),
        (["tests/bookings", "tests/test_drift.py"], 20.0),
        (["tests/bookings/test_a.py::test_one", "tests/hr"], 0.0),
        (["tests/unknown"], 0.0),
        (["tests/book"], 0.0),
    ],
)
def test_only_work_beyond_the_largest_domain_counts(
    args: list[str], seconds: float
) -> None:
    assert beyond(*args) == seconds


def test_paths_are_read_from_where_pytest_was_started() -> None:
    assert beyond("apps/api/fastapi/tests", start=Path("/work")) == 920.0
    assert beyond(str(API / "tests"), start=Path("/elsewhere")) == 920.0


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
    domains = {name.split("/")[1] for name in durations if name.count("/") > 1}
    assert domains
    assert all(measured(f"tests/{domain}") == 0 for domain in domains)
