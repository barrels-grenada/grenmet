"""Endpoint ledger: which API operations does a test call? (issue #3062)

Three parts, one file so the recorder and the checker cannot drift apart:

* ``EndpointRecorder``, a pytest plugin (registered by ``tests/conftest.py``). While
  ``API_COVERAGE_LEDGER_DIR`` is set, it records the method and matched route template
  of every request a test sends to ``src.main:app``, whichever client sends it
  (httpx ``ASGITransport``, ``TestClient``, Schemathesis). A request counts when a
  route handled it, whatever the status: a 403 test still exercises the route. A
  request that matched no route (an unmatched 404) and a method the route refuses
  (405) do not count. Each process writes one JSON file, so pytest-xdist workers and
  CI shards combine by putting their files in one directory.
* ``compare``, which sets the combined ledger against the operations in
  ``app.openapi()`` and the ratchet allowlist ``endpoint_ledger_allowlist.txt``.
* A command line: ``python -m tests.endpoint_ledger check|report|write-allowlist``;
  ``check --partial --base-openapi <file>`` is the sound form for a subset of tests.

The allowlist may only shrink. A new route that no test calls fails ``check``, and so
does a listed operation that is now called (the entry is stale: delete it).

Whole-app sweeps that call every route with dummy input prove the auth gate, not the
behaviour, so ``SWEEP_FILES`` are not recorded.
"""

import argparse
import json
import os
import sys
import uuid
from collections import defaultdict
from collections.abc import Iterable, Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from unittest.mock import patch

import pytest

LEDGER_ENV = "API_COVERAGE_LEDGER_DIR"
ALLOWLIST_FILE = Path(__file__).with_name("endpoint_ledger_allowlist.txt")
HTTP_METHODS = frozenset({"GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"})

#: Test files that call every route with dummy input to check one cross-cutting rule.
#: Their calls do not show that a route is tested; the recorder's own
#: test file calls two routes only to check the recorder.
SWEEP_FILES = frozenset(
    {
        "tests/test_routes_require_auth.py",
        "tests/test_api_fuzz.py",
        # Its recorder tests send real requests to prove the recorder works.
        "tests/test_endpoint_ledger.py",
    }
)

Operation = tuple[str, str]  # (upper-case method, route template)


def format_operation(operation: Operation) -> str:
    return f"{operation[0]} {operation[1]}"


def parse_operation(line: str) -> Operation:
    method, _, path = line.strip().partition(" ")
    return method.upper(), path.strip()


class EndpointRecorder:
    """Pytest plugin that records the operations of ``src.main:app`` tests call."""

    def __init__(self, directory: Path) -> None:
        self.directory = directory
        self.recorded: set[Operation] = set()
        self._current_file = ""
        self._patch: Any = None

    def install(self) -> None:
        from fastapi.routing import APIRoute, iter_route_contexts

        from src.main import app

        # ``iter_route_contexts`` is an internal FastAPI API, so fastapi is pinned
        # below 0.166 in pyproject.toml; revisit this lookup when that pin moves.
        # An included router keeps its original route, so ``route.path`` lacks the
        # prefix and one route may be mounted under several. The route contexts hold
        # the full template of each mount; pick the one the request path matches.
        contexts: dict[int, list[Any]] = defaultdict(list)
        for context in iter_route_contexts(app.routes):
            if isinstance(context.original_route, APIRoute):
                contexts[id(context.original_route)].append(context)

        def template(route: APIRoute, method: str, path: str) -> str | None:
            for context in contexts.get(id(route), []):
                regex = getattr(context, "path_regex", None)
                if (
                    regex is not None
                    and regex.match(path)
                    and method in (context.methods or ())
                ):
                    return str(context.path_format)
            return None

        recorder = self
        original = APIRoute.handle

        async def handle(route: APIRoute, scope: Any, receive: Any, send: Any) -> None:
            method = scope.get("method", "")
            if scope.get("app") is app and recorder._current_file not in SWEEP_FILES:
                found = template(route, method, scope.get("path", ""))
                if found is not None:
                    recorder.recorded.add((method, found))
            await original(route, scope, receive, send)

        self._patch = patch.object(APIRoute, "handle", handle)
        self._patch.start()

    def uninstall(self) -> None:
        if self._patch is not None:
            self._patch.stop()
            self._patch = None

    @pytest.hookimpl(hookwrapper=True)
    def pytest_runtest_protocol(self, item: pytest.Item) -> Iterator[None]:
        self._current_file = item.nodeid.split("::", 1)[0]
        yield
        self._current_file = ""

    def pytest_sessionfinish(self) -> None:
        self.uninstall()
        if not self.recorded:
            return
        self.directory.mkdir(parents=True, exist_ok=True)
        target = self.directory / f"ledger-{os.getpid()}-{uuid.uuid4().hex[:8]}.json"
        payload = [format_operation(op) for op in sorted(self.recorded)]
        target.write_text(json.dumps(payload, indent=1) + "\n", encoding="utf-8")


def register_if_requested(config: pytest.Config) -> None:
    """Called from ``pytest_configure``: records only when the env var names a directory."""
    directory = os.environ.get(LEDGER_ENV)
    if not directory:
        return
    recorder = EndpointRecorder(Path(directory))
    recorder.install()
    config.pluginmanager.register(recorder, "endpoint-ledger")


def openapi_operations(schema: dict[str, Any]) -> set[Operation]:
    return {
        (method.upper(), path)
        for path, item in schema.get("paths", {}).items()
        for method in item
        if method.upper() in HTTP_METHODS
    }


def load_ledgers(directory: Path) -> set[Operation]:
    covered: set[Operation] = set()
    for file in sorted(directory.glob("ledger-*.json")):
        covered.update(parse_operation(line) for line in json.loads(file.read_text()))
    return covered


def load_allowlist(path: Path = ALLOWLIST_FILE) -> set[Operation]:
    if not path.exists():
        return set()
    return {
        parse_operation(line)
        for line in path.read_text(encoding="utf-8").splitlines()
        if line.strip() and not line.startswith("#")
    }


def module_of(path: str) -> str:
    """The domain a path belongs to: its first segment after the ``/api`` prefix."""
    segments = [segment for segment in path.split("/") if segment]
    if segments and segments[0] == "api":
        segments = segments[1:]
    if segments and segments[0] == "v1":
        segments = segments[1:]
    return segments[0] if segments else "(root)"


@dataclass(frozen=True)
class Comparison:
    covered: frozenset[Operation]
    uncovered: frozenset[Operation]  # in the schema, no test calls it
    new_uncovered: frozenset[Operation]  # uncovered and not on the allowlist
    stale: frozenset[Operation]  # on the allowlist but now covered
    unknown: frozenset[Operation]  # on the allowlist but not in the schema

    @property
    def ok(self) -> bool:
        return not (self.new_uncovered or self.stale or self.unknown)


def compare(
    operations: Iterable[Operation],
    covered: Iterable[Operation],
    allowlist: Iterable[Operation],
) -> Comparison:
    ops, called, listed = set(operations), set(covered), set(allowlist)
    hit = ops & called
    uncovered = ops - called
    return Comparison(
        covered=frozenset(hit),
        uncovered=frozenset(uncovered),
        new_uncovered=frozenset(uncovered - listed),
        stale=frozenset(listed & hit),
        unknown=frozenset(listed - ops),
    )


@dataclass(frozen=True)
class PartialComparison:
    """Verdict on a run of a subset of the tests: only claims a subset can prove."""

    stale: frozenset[Operation]  # allowlisted, and a test that ran called it
    new_unlisted: frozenset[Operation]  # new since the base, neither called nor listed

    @property
    def ok(self) -> bool:
        return not (self.stale or self.new_unlisted)


def compare_partial(
    operations: Iterable[Operation],
    base_operations: Iterable[Operation],
    covered: Iterable[Operation],
    allowlist: Iterable[Operation],
) -> PartialComparison:
    """Compare a partial run. An operation merely unhit is not a failure here.

    Stale entries are sound on a subset (a hit is a hit). A new operation (absent
    from the base schema) must be hit by the tests that ran or be allowlisted; an old
    operation that was not hit proves nothing, so it is ignored.
    """
    ops, base, called, listed = (
        set(operations),
        set(base_operations),
        set(covered),
        set(allowlist),
    )
    new = ops - base
    return PartialComparison(
        stale=frozenset(listed & ops & called),
        new_unlisted=frozenset(new - called - listed),
    )


def render_partial_failures(result: PartialComparison) -> str:
    lines: list[str] = []
    sections = (
        (
            "Covered now, so delete them from tests/endpoint_ledger_allowlist.txt:",
            result.stale,
        ),
        (
            "New operations that no test in this run calls. Add a test that calls "
            "each (any status), do not add them to the allowlist:",
            result.new_unlisted,
        ),
    )
    for heading, operations in sections:
        if operations:
            lines.append(heading)
            lines.extend(
                f"  {format_operation(op)}"
                for op in sorted(operations, key=lambda op: (op[1], op[0]))
            )
    return "\n".join(lines)


def by_module(operations: Iterable[Operation]) -> dict[str, list[Operation]]:
    grouped: dict[str, list[Operation]] = defaultdict(list)
    for operation in sorted(operations, key=lambda op: (op[1], op[0])):
        grouped[module_of(operation[1])].append(operation)
    return dict(sorted(grouped.items()))


def render_report(result: Comparison, module: str | None = None) -> str:
    covered, uncovered = by_module(result.covered), by_module(result.uncovered)
    modules = sorted(set(covered) | set(uncovered))
    if module:
        modules = [name for name in modules if name == module]
    lines = [f"{'module':<28}{'covered':>9}{'uncovered':>11}"]
    for name in modules:
        lines.append(
            f"{name:<28}{len(covered.get(name, [])):>9}{len(uncovered.get(name, [])):>11}"
        )
    if module:
        for operation in uncovered.get(module, []):
            lines.append(f"  uncovered: {format_operation(operation)}")
        for operation in covered.get(module, []):
            lines.append(f"  covered:   {format_operation(operation)}")
    total_covered = sum(len(covered.get(name, [])) for name in modules)
    total_uncovered = sum(len(uncovered.get(name, [])) for name in modules)
    lines.append(f"{'total':<28}{total_covered:>9}{total_uncovered:>11}")
    return "\n".join(lines)


def render_failures(result: Comparison) -> str:
    lines: list[str] = []
    sections = (
        (
            "No test calls these operations. Add a test that calls each (any status), "
            "do not add them to the allowlist:",
            result.new_uncovered,
        ),
        (
            "Covered now, so delete them from tests/endpoint_ledger_allowlist.txt:",
            result.stale,
        ),
        (
            "On the allowlist but not in the API any more, delete them:",
            result.unknown,
        ),
    )
    for heading, operations in sections:
        if operations:
            lines.append(heading)
            lines.extend(
                f"  {format_operation(op)}"
                for op in sorted(operations, key=lambda op: (op[1], op[0]))
            )
    return "\n".join(lines)


def render_allowlist(uncovered: Iterable[Operation]) -> str:
    header = (
        "# Operations no test calls yet (issue #3062). This list may only shrink:\n"
        "# add a test and delete the line. Check with `python -m tests.endpoint_ledger check <dir>`.\n"
    )
    body = "\n".join(
        format_operation(op) for op in sorted(uncovered, key=lambda op: (op[1], op[0]))
    )
    return header + body + "\n"


def _say(text: str = "") -> None:
    sys.stdout.write(text + "\n")


def _schema() -> dict[str, Any]:
    from src.main import app

    return app.openapi()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m tests.endpoint_ledger")
    parser.add_argument("command", choices=("check", "report", "write-allowlist"))
    parser.add_argument(
        "ledger_dir", type=Path, help="directory of ledger-*.json files"
    )
    parser.add_argument("--module", help="report: list one module's operations")
    parser.add_argument(
        "--partial",
        action="store_true",
        help="check: the ledger comes from a subset of the tests (needs --base-openapi)",
    )
    parser.add_argument(
        "--base-openapi",
        type=Path,
        help="check --partial: openapi.json of the base branch (git show origin/dev:...)",
    )
    args = parser.parse_args(argv)

    if args.partial:
        if args.command != "check" or args.base_openapi is None:
            parser.error("--partial applies to check and needs --base-openapi")
        partial = compare_partial(
            openapi_operations(_schema()),
            openapi_operations(json.loads(args.base_openapi.read_text("utf-8"))),
            load_ledgers(args.ledger_dir),
            load_allowlist(),
        )
        if not partial.ok:
            _say(render_partial_failures(partial))
            return 1
        _say(
            "endpoint ledger (partial): no stale allowlist entry, no new unlisted route"
        )
        return 0

    result = compare(
        openapi_operations(_schema()),
        load_ledgers(args.ledger_dir),
        load_allowlist(),
    )
    if args.command == "write-allowlist":
        ALLOWLIST_FILE.write_text(render_allowlist(result.uncovered), encoding="utf-8")
        _say(f"wrote {len(result.uncovered)} operations to {ALLOWLIST_FILE}")
        return 0
    _say(render_report(result, args.module))
    if args.command == "check" and not result.ok:
        _say("")
        _say(render_failures(result))
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
