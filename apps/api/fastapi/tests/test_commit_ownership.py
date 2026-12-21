"""Commit ownership (ADR-0090): the entry point commits, services only flush.

Reads every file under ``src/`` with ``ast`` (nothing is imported, no database) and
counts the commits made outside an entry-point file: a call to a method named
``commit``, or ``with X.begin()``, which commits when the block ends.

Entry-point files may commit: routers, worker jobs and the outbox runner
(``_is_entry_point``). ``db_io.end_transaction`` is the named way to end a
transaction before an outside call (#2596), so calling it is not counted.

A commit anywhere else says why, on its own line or in the comment directly above::

    # commit: the refusal must survive the rollback that follows
    await session.commit()

That includes the loop of a job that lives outside those files, and a command.

Today's cases are in ``tests/snapshots/commit_ownership_allowlist.json``, per function
(``file::Class.function``) so parallel PRs edit different lines. The list may only
shrink: a new commit fails, and so does a number higher than the real count.

``COMMIT_OWNERSHIP_UPDATE=1`` lowers and removes stale numbers and never raises or adds
one. Only for a renamed or moved function, ``COMMIT_OWNERSHIP_UPDATE=rename`` writes the
current cases as they are; the review must see that the diff only renames entries.

Limits: a helper inside an entry-point file, a handler that commits twice, SQL text
(``COMMIT``) and a commit reached through another name are not seen.
"""

from __future__ import annotations

import ast
import json
import os
import re
from collections import Counter
from collections.abc import Iterator
from pathlib import Path

import pytest

SRC = Path(__file__).resolve().parents[1] / "src"
ALLOWLIST = (
    Path(__file__).resolve().parent / "snapshots" / "commit_ownership_allowlist.json"
)

ENTRY_POINT_NAME = re.compile(r"(?:^|_)(?:router|jobs)\.py$|^worker\.py$")
ENTRY_POINT_DIRS = {"routers", "worker"}
# The outbox runner, and the home of end_transaction.
ENTRY_POINT_FILES = {"outbox.py", "db_io.py"}
REASON = re.compile(r"#\s*commit:\s*\S")
SCOPES = (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)


def _is_entry_point(rel: Path) -> bool:
    return (
        rel.as_posix() in ENTRY_POINT_FILES
        or bool(ENTRY_POINT_DIRS & set(rel.parts[:-1]))
        or bool(ENTRY_POINT_NAME.search(rel.name))
    )


def _calls(node: ast.AST, method: str) -> bool:
    return (
        isinstance(node, ast.Call)
        and isinstance(node.func, ast.Attribute)
        and node.func.attr == method
    )


def _commits(
    node: ast.AST, scope: tuple[str, ...] = ()
) -> Iterator[tuple[str, int, int]]:
    """``(function, first line, last line)`` of every commit below ``node``."""
    for child in ast.iter_child_nodes(node):
        inner = (*scope, child.name) if isinstance(child, SCOPES) else scope
        name = ".".join(inner) or "<module>"
        if isinstance(child, ast.Call) and _calls(child, "commit"):
            yield name, child.lineno, child.end_lineno or child.lineno
        elif isinstance(child, ast.withitem) and _calls(child.context_expr, "begin"):
            yield name, child.context_expr.lineno, child.context_expr.lineno
        yield from _commits(child, inner)


def _gives_reason(lines: list[str], first: int, last: int) -> bool:
    """A reason on the commit's own lines, or in the comment block directly above.

    A comment at the end of the previous statement, or inside a deeper block, belongs
    to that code and not to the commit.
    """
    start = first - 1
    indent = len(lines[start]) - len(lines[start].lstrip())
    while start > 0 and lines[start - 1].startswith(" " * indent + "#"):
        start -= 1
    return any(REASON.search(text) for text in lines[start:last])


def _unexplained(source: str) -> Counter[str]:
    """Commits per function in ``source`` that give no reason."""
    lines = source.splitlines()
    return Counter(
        name
        for name, first, last in _commits(ast.parse(source))
        if not _gives_reason(lines, first, last)
    )


def _service_commits() -> dict[str, int]:
    found: dict[str, int] = {}
    for file in sorted(SRC.rglob("*.py")):
        rel = file.relative_to(SRC)
        if "migrations" in rel.parts or _is_entry_point(rel):
            continue
        for name, number in _unexplained(file.read_text(encoding="utf-8")).items():
            found[f"{rel.as_posix()}::{name}"] = number
    return dict(sorted(found.items()))


def test_services_do_not_gain_commits() -> None:
    current = _service_commits()
    allowed: dict[str, int] = json.loads(ALLOWLIST.read_text(encoding="utf-8"))
    mode = os.environ.get("COMMIT_OWNERSHIP_UPDATE")
    if mode in {"1", "rename"}:
        allowed = (
            current
            if mode == "rename"
            else {
                key: min(number, current[key])
                for key, number in allowed.items()
                if key in current
            }
        )
        ALLOWLIST.write_text(json.dumps(allowed, indent=2) + "\n", encoding="utf-8")
    more = {
        key: f"{number} now, {allowed.get(key, 0)} allowed"
        for key, number in current.items()
        if number > allowed.get(key, 0)
    }
    fewer = {
        key: f"{number} allowed, {current.get(key, 0)} now"
        for key, number in allowed.items()
        if number > current.get(key, 0)
    }
    assert not more, (
        "a service commits its own work (docs/adr/0090-commit-ownership.md). Flush here "
        "and commit once in the route or job. If this commit must stay, put "
        "`# commit: <reason>` on its line or in the comment directly above. If a listed "
        "function was only renamed or moved, run this test with "
        f"COMMIT_OWNERSHIP_UPDATE=rename: {json.dumps(more, indent=2)}"
    )
    assert not fewer, (
        "these functions commit less than the list says; run this test with "
        f"COMMIT_OWNERSHIP_UPDATE=1 to lower it: {json.dumps(fewer, indent=2)}"
    )


@pytest.mark.parametrize(
    ("body", "expected"),
    [
        ("    await s.commit()\n", 1),
        ("    await s.flush()\n", 0),
        ("    async with s.begin():\n        pass\n", 1),
        ("    async with s.begin_nested():\n        pass\n", 0),
        ("    await end_transaction(s)\n", 0),
        ("    await s.commit()  # commit: audit row\n", 0),
        ("    # commit: audit row\n    await s.commit()\n", 0),
        ("    await s.commit()  # commit:\n", 1),
        ("    # commit: audit row\n    await s.commit()\n    await s.commit()\n", 1),
        ("    await s.commit()  # commit: audit row\n    await t.commit()\n", 1),
        ("    # commit: a long\n    # reason\n    await s.commit()\n", 0),
        ("    # commit: audit row\n    await s.commit(\n    )\n", 0),
        ("    # commit: audit row\n\n    await s.commit()\n", 1),
        ("    if s:\n        pass\n        # commit: x\n    await s.commit()\n", 1),
    ],
)
def test_what_counts_as_a_commit(body: str, expected: int) -> None:
    source = f"class A:\n  async def f(s):\n{body}"
    assert _unexplained(source) == Counter({"A.f": expected} if expected else {})


@pytest.mark.parametrize(
    ("path", "expected"),
    [
        ("eregister/router.py", True),
        ("billing/invoice_router.py", True),
        ("auth/routers/login.py", True),
        ("events/jobs.py", True),
        ("worker/main.py", True),
        ("outbox.py", True),
        ("events/outbox.py", False),
        ("cap/service.py", False),
        ("eregister/publisher.py", False),
    ],
)
def test_what_counts_as_an_entry_point(path: str, expected: bool) -> None:
    assert _is_entry_point(Path(path)) is expected
