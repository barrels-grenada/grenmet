"""Stops a broad API test run on a developer machine; GitHub CI runs it instead.

CI runs the affected tests on every push to a pull request, and the whole suite in
the merge queue. Repeating many domains locally takes 5 to 11 GB of memory for
up to an hour, and everybody else waits. One domain, however slow, and single files stay
local. ``BROAD_API_TESTS="<reason>"`` allows a run CI cannot do, such as work that
must not be pushed yet.
"""

from collections.abc import Mapping, Sequence
from pathlib import Path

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


def refusal(seconds: float, environ: Mapping[str, str]) -> str | None:
    """Why this run may not start here, or None when it may."""
    if environ.get("CI") or environ.get(ALLOW, "").strip():
        return None
    if seconds <= LIMIT_SECONDS:
        return None
    return (
        f"this run covers several large domains ({seconds / 60:.0f} test minutes on top of "
        "the largest one), and GitHub CI runs them on the pull request. Run the "
        "domain you changed here (pytest tests/<domain>), then push the finished "
        f'change. For work that must not be pushed: {ALLOW}="<reason>".'
    )
