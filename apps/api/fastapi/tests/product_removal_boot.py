"""Start the API and load the worker without one product, once per product.

Run by ``tests/test_product_removal.py`` in a fresh interpreter:

    python -m tests.product_removal_boot

It forks one child with every product present (``all``), loads the third-party
libraries that child used, then forks one child per product from that, and
writes one JSON object to standard output. A child names the product in
``REMOVED_PRODUCTS`` and sets ``sys.modules["src.<product>"]`` to None before any
other ``src`` import, so every import of that package fails as it does when the
folder is deleted. Only ``src.module_layers``, which imports nothing, is read
before the fork.
"""

from __future__ import annotations

import asyncio
import contextlib
import gc
import json
import os
import sys
import tempfile
import traceback
from importlib import import_module
from pathlib import Path
from typing import Any

from src import module_layers

EVERY_PRODUCT = "all"
# Never loaded before a fork: a child must import these itself.
OURS = frozenset({"src", "tests", "__main__"})


async def _start_and_stop() -> None:
    from src.main import app

    async with app.router.lifespan_context(app):
        pass


def _report(product: str) -> dict[str, object]:
    if product != EVERY_PRODUCT:
        module_layers.REMOVED_PRODUCTS |= {product}
        absent: dict[str, Any] = {f"src.{product}": None}
        sys.modules.update(absent)

    from fastapi.routing import iter_route_contexts

    from src.main import app

    asyncio.run(_start_and_stop())
    # The worker's own start-up callback; the NHC worker runs the same one.
    from src.worker.main import startup

    asyncio.run(startup({}))

    from src.domain_manifest import resolve_router
    from src.domains import DOMAINS

    # A route belongs to the manifest that mounts it, wherever its code is: cap
    # mounts the impact routes of hazard_library (ADR-0077).
    owners = {
        context.endpoint: domain.name
        for domain in DOMAINS
        for mount in domain.mounts
        for context in iter_route_contexts(resolve_router(mount.router).routes)
    }
    routes = [
        [method, context.path, owners.get(context.endpoint, "")]
        for context in iter_route_contexts(app.routes)
        for method in sorted(context.methods or ())
        if context.path and context.endpoint
    ]
    operations = [
        [method.upper(), path]
        for path, item in app.openapi()["paths"].items()
        for method in item
    ]
    result: dict[str, object] = {"routes": routes, "operations": operations}
    if product == EVERY_PRODUCT:
        result["libraries"] = [
            name for name in sys.modules if name.partition(".")[0] not in OURS
        ]
    return result


def _child(product: str, out: Path) -> None:
    try:
        result = _report(product)
    except BaseException as error:
        frames = traceback.extract_tb(error.__traceback__)
        result = {
            "error": f"{type(error).__name__}: {error}",
            "files": [frame.filename for frame in frames],
        }
    (out / f"{product}.json").write_text(json.dumps(result))


def _fork(product: str, out: Path) -> None:
    if os.fork() == 0:
        # Start-up logs would fill the pipe the test reads.
        quiet = os.open(os.devnull, os.O_WRONLY)
        os.dup2(quiet, 1)
        os.dup2(quiet, 2)
        _child(product, out)
        os._exit(0)


def _preload(out: Path) -> None:
    """Load once what every child needs, so each child only imports our code."""
    _fork(EVERY_PRODUCT, out)
    os.wait()
    everything = json.loads((out / f"{EVERY_PRODUCT}.json").read_text())
    for library in everything.get("libraries", ()):
        # Some names in sys.modules cannot be imported by name; a child then
        # loads them itself.
        with contextlib.suppress(Exception):
            import_module(library)


def _boot_each(out: Path, products: list[str]) -> None:
    # A start builds many objects and frees few of them, so collecting costs about a
    # third of its time. Every child ends right after its report.
    gc.disable()
    _preload(out)
    waiting = list(products)
    running = 0
    while waiting or running:
        if waiting and running < min(4, os.cpu_count() or 1):
            _fork(waiting.pop(0), out)
            running += 1
        else:
            os.wait()
            running -= 1


def main() -> None:
    with tempfile.TemporaryDirectory() as folder:
        out = Path(folder)
        _boot_each(
            out, sorted(module_layers.PRODUCT_MODULES - module_layers.REMOVED_PRODUCTS)
        )
        results = {p.stem: json.loads(p.read_text()) for p in out.glob("*.json")}
    sys.stdout.write(json.dumps(results))


if __name__ == "__main__":
    main()
