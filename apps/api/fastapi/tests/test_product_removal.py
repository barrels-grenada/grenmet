"""A product can be taken out of the modular monolith (#2873, ADR-0077).

For each product module the app starts, and the worker loads, with the package
``src.<product>`` unimportable (``tests/product_removal_boot.py``). Its routes
are then gone and every other route is still there.

``tests/snapshots/product_removal_blocked.json`` lists the products that cannot
be removed yet, each with the file that still needs them and why. The list may
only shrink: a product that can now be removed fails until its entry is deleted.
"""

from __future__ import annotations

import fcntl
import json
import os
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest

from src.module_layers import PRODUCT_MODULES

API = Path(__file__).resolve().parents[1]
BLOCKED: dict[str, dict[str, str]] = json.loads(
    (API / "tests" / "snapshots" / "product_removal_blocked.json").read_text()
)


def _boot_every_product() -> str:
    result = subprocess.run(
        [sys.executable, "-m", "tests.product_removal_boot"],
        cwd=API,
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 0, result.stderr
    return result.stdout


@pytest.fixture(scope="module")
def boots(tmp_path_factory: pytest.TempPathFactory) -> dict[str, dict[str, Any]]:
    """The starts are made once, also when xdist spreads these tests over workers."""
    folder = tmp_path_factory.getbasetemp()
    if os.environ.get("PYTEST_XDIST_WORKER"):
        folder = folder.parent  # shared by the workers of one run
    report = folder / "product_removal.json"
    with (folder / "product_removal.lock").open("w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if not report.exists():
            report.write_text(_boot_every_product())
    return json.loads(report.read_text())


def test_the_blocked_list_names_only_products() -> None:
    assert set(BLOCKED) <= PRODUCT_MODULES


@pytest.mark.parametrize("product", sorted(PRODUCT_MODULES))
def test_the_app_starts_without_the_product(
    product: str, boots: dict[str, dict[str, Any]]
) -> None:
    everything, without = boots["all"], boots[product]
    assert "error" not in everything, everything.get("error")

    blocked = BLOCKED.get(product)
    if blocked:
        assert "error" in without, (
            f"{product} can be removed now: delete it from product_removal_blocked.json"
        )
        # Only the recorded reason counts; any other failure is a new one.
        assert str(API / blocked["fails_in"]) in without["files"], without["error"]
        return

    assert "error" not in without, without.get("error")
    kept = [route for route in everything["routes"] if route[2] != product]
    assert without["routes"] == kept
    gone = {
        (method, path)
        for method, path, owner in everything["routes"]
        if owner == product
    }
    assert without["operations"] == [
        operation
        for operation in everything["operations"]
        if tuple(operation) not in gone
    ]
