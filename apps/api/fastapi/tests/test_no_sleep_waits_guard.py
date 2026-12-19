"""No unexplained sleep-based waits in the API tests (issue #2601).

A fixed sleep only guesses that a concurrent task has reached its lock. Wait on a real
signal instead: ``tests.utils.lock_waits.wait_until_blocked`` for database locks, an
``asyncio.Event`` or ``lock_waits.wait_until`` for in-process ordering. A sleep that is
the thing under test (a stub that answers slowly, a poll interval) stays when a comment
on its call carries ``# sleep-ok: <reason>``.

Every call named ``sleep`` on asyncio, anyio, trio or time, and every bare ``sleep``
imported from them, counts unless its argument is the constant zero (a bare yield).
That includes named constants, ``delay=`` keywords and calls split over several lines.
"""

import ast
from pathlib import Path

TESTS = Path(__file__).parent
SELF = Path(__file__).name
MODULES = {"asyncio", "anyio", "trio", "time"}
REASON = "# sleep-ok:"


def _bare_sleep_names(tree: ast.Module) -> set[str]:
    names: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.ImportFrom) and node.module in MODULES:
            names.update(
                alias.asname or alias.name
                for alias in node.names
                if alias.name == "sleep"
            )
    return names


def _is_sleep(call: ast.Call, bare: set[str]) -> bool:
    func = call.func
    if isinstance(func, ast.Attribute):
        return (
            func.attr == "sleep"
            and isinstance(func.value, ast.Name)
            and func.value.id in MODULES
        )
    return isinstance(func, ast.Name) and func.id in bare


def _is_zero(call: ast.Call) -> bool:
    values = [*call.args, *(kw.value for kw in call.keywords)]
    return (
        len(values) == 1
        and isinstance(values[0], ast.Constant)
        and values[0].value == 0
    )


def unexplained_sleeps(source: str) -> list[int]:
    """Line numbers of sleeps with no ``# sleep-ok:`` comment on any line of the call."""
    tree = ast.parse(source)
    lines = source.splitlines()
    bare = _bare_sleep_names(tree)
    found: list[int] = []
    for node in ast.walk(tree):
        if not (isinstance(node, ast.Call) and _is_sleep(node, bare)):
            continue
        if _is_zero(node):
            continue
        end = node.end_lineno or node.lineno
        if not any(REASON in line for line in lines[node.lineno - 1 : end]):
            found.append(node.lineno)
    return sorted(found)


def test_no_unexplained_sleep_based_waits() -> None:
    found = {
        path.relative_to(TESTS).as_posix(): hits
        for path in sorted(TESTS.rglob("*.py"))
        if path.name != SELF
        and (hits := unexplained_sleeps(path.read_text(encoding="utf-8")))
    }
    assert not found, (
        "sleep-based waits (use wait_until_blocked, wait_until or an asyncio.Event, "
        f"or add '{REASON} <reason>'): {found}"
    )


def test_the_guard_sees_every_form_of_sleep() -> None:
    caught = unexplained_sleeps(
        "import asyncio, time\n"
        "from asyncio import sleep\n"
        "from time import sleep as nap\n"
        "async def f():\n"
        "    await asyncio.sleep(0.5)\n"  # 5
        "    await sleep(1)\n"  # 6
        "    nap(2)\n"  # 7
        "    await asyncio.sleep(DELAY)\n"  # 8
        "    await asyncio.sleep(delay=0.1)\n"  # 9
        "    await asyncio.sleep(\n"  # 10
        "        0.2\n"
        "    )\n"
        "    await asyncio.sleep(0)\n"
        "    await asyncio.sleep(0.3)  # sleep-ok: stub\n"
        "    await asyncio.sleep(\n"
        "        0.4  # sleep-ok: split call\n"
        "    )\n"
    )
    assert caught == [5, 6, 7, 8, 9, 10]
