"""Stops a broad API test run on a developer machine; GitHub CI runs it instead.

CI runs the affected tests on every push to a pull request, and the whole suite in
the merge queue. Repeating many domains locally takes 5 to 11 GB of memory for
up to an hour, and everybody else waits. One domain, however slow, and single files stay
local. ``BROAD_API_TESTS="<reason>"`` allows a run CI cannot do, such as work that
must not be pushed yet.

It is a limit for everyday use, not a proof: a test file without a measurement in
``shard_durations.json`` counts as zero seconds until the measurements are renewed.
"""

from collections.abc import Iterable, Mapping, Sequence
from pathlib import Path

from _pytest.mark.expression import Expression

ALLOW = "BROAD_API_TESTS"
# Measured test seconds (shard_durations.json) allowed on top of the largest domain.
LIMIT_SECONDS = 600


def _domain(file: Path) -> str:
    """``hr/forms/test_a.py`` and ``test_hr_a.py`` both belong to ``hr``."""
    if len(file.parts) > 1:
        return file.parts[0]
    return file.stem.removeprefix("test_").split("_")[0]


def seconds_beyond_one_domain(
    args: Sequence[str],
    invoked_from: Path,
    api_root: Path,
    durations: Mapping[str, float],
) -> float:
    """Measured seconds the arguments select, without the largest single domain."""
    api_root = api_root.resolve()
    tests = api_root / "tests"
    # A node id (file.py::test) is a narrow choice and costs nothing here.
    chosen = [(invoked_from / arg).resolve() for arg in args if "::" not in arg]
    domains: dict[str, float] = {}
    for name, seconds in durations.items():
        file = api_root / name
        if not any(file == path or path in file.parents for path in chosen):
            continue
        domain = _domain(file.relative_to(tests))
        domains[domain] = domains.get(domain, 0.0) + seconds
    return sum(domains.values()) - max(domains.values(), default=0.0)


def names_few_tests(keyword: str, markers: str) -> bool:
    """Whether ``-k`` or ``-m`` picks tests by name, instead of only leaving some out.

    Asked of an ordinary test with no telling name and every marker but ``unit`` and
    ``fuzz``: when that test is left out, the choice is narrow. A wrong expression
    counts as narrow, so that pytest itself explains it.
    """
    try:
        by_name = bool(keyword.strip()) and not Expression.compile(keyword).evaluate(
            lambda name, /, **_: name.casefold() in "tests/test_"
        )
        by_marker = bool(markers.strip()) and not Expression.compile(markers).evaluate(
            lambda name, /, **_: name not in {"unit", "fuzz"}
        )
    except SyntaxError:
        return True
    return by_name or by_marker


def repeats_failures(
    recorded: Iterable[str],
    args: Sequence[str],
    invoked_from: Path,
    api_root: Path,
) -> bool:
    """Whether ``--lf`` finds a recorded failure in the chosen paths.

    Without one, pytest runs everything the paths select.
    """
    chosen = [(invoked_from / arg.split("::")[0]).resolve() for arg in args]
    files = {(api_root / name.split("::")[0]).resolve() for name in recorded}
    return any(
        file.is_file() and (file == path or path in file.parents)
        for file in files
        for path in chosen
    )


def refusal(seconds: float, environ: Mapping[str, str]) -> str | None:
    """Why this run may not start here, or None when it may."""
    if environ.get("CI") or environ.get(ALLOW, "").strip():
        return None
    if seconds <= LIMIT_SECONDS:
        return None
    return (
        f"this run covers several large domains ({seconds / 60:.0f} test minutes on top of "
        "the largest one). GitHub CI runs the affected tests on the pull request and the "
        "whole suite in the merge queue. Run the domain you changed here "
        "(pytest tests/<domain>), then push the finished "
        f'change. For work that must not be pushed: {ALLOW}="<reason>".'
    )
