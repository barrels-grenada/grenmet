"""A product can be taken out of the modular monolith (#2873, ADR-0077).

For each product module the app and the worker start with the package
``src.<product>`` unimportable (``tests/product_removal_boot.py``). Its routes
are then gone and every other route is still there.

A removal counts only when ``REMOVED_PRODUCTS`` names it: with production settings
and a product folder really absent, the API and the worker refuse to start, and
start once the product is named.
"""

from __future__ import annotations

import fcntl
import json
import os
import re
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest

from src.auth.config import REQUIRED_SSO_CLIENT_SECRETS
from src.module_layers import PRODUCT_MODULES, REMOVED_PRODUCTS

API = Path(__file__).resolve().parents[1]


def test_no_product_is_taken_out_before_its_data_is_settled() -> None:
    """The start is safe without a product; what it leaves in the database is not.

    Its tables, permission rows and uploads stay when its folder goes. Settle each
    point below, with its own test, then delete this test:

    - uploads: ``storage/sweep.py`` no longer sees the product's reference columns
      and deletes the files its rows still name;
    - permissions: its organisation-bound keys leave ``ORGANISATION_BOUND_KEYS``,
      so their stored rows become grantable to a staff role;
    - account deletion: its step no longer runs, so its personal data stays;
    - Alembic: autogenerate proposes dropping its tables, which have no model.
    """
    assert not REMOVED_PRODUCTS, "settle the stored data first (see this docstring)"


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


def _start_in_production(
    folder: Path, *, entry: str, deleted: str, named: str | None
) -> subprocess.CompletedProcess[str]:
    """Import ``entry`` from a copy of ``src`` that has no ``deleted`` folder."""
    src = folder / "src"
    src.mkdir()
    for item in (API / "src").iterdir():
        if item.name not in {deleted, "module_layers.py", "__pycache__"}:
            (src / item.name).symlink_to(item)
    layers = (API / "src" / "module_layers.py").read_text()
    if named:
        layers += f"\nREMOVED_PRODUCTS |= {{{named!r}}}\n"
    (src / "module_layers.py").write_text(layers)
    secrets = {
        field: f"{field.lower()}-test-value-01" for field in REQUIRED_SSO_CLIENT_SECRETS
    }
    env = {
        "PATH": os.environ["PATH"],
        "PYTHONPATH": str(folder),
        "PYTHONDONTWRITEBYTECODE": "1",
        "ENVIRONMENT": "production",
        "PROJECT_NAME": "test",
        "SECRET_KEY": "removal-test-signing-value-0123456789",
        "EMAIL_HASH_PEPPER": "removal-test-email-hash-pepper-01",
        "POSTGRES_SERVER": "unused",
        "POSTGRES_USER": "test",
        "POSTGRES_PASSWORD": "abc123" * 3,
        "POSTGRES_DB": "test",
        "AUTH_PRIVILEGED_MFA_MODE": "disabled",
        "FIRST_SUPERUSER": "admin@example.com",
        "FIRST_SUPERUSER_PASSWORD": "abc123" * 2,
        **secrets,
    }
    return subprocess.run(  # noqa: S603 - fixed script and test inputs
        [sys.executable, "-c", f"import {entry}"],
        cwd=folder,
        env=env,
        capture_output=True,
        text=True,
        check=False,
        timeout=120,
    )


@pytest.mark.parametrize("entry", ["src.main", "src.worker.main"])
def test_production_refuses_a_product_that_is_missing_by_accident(
    entry: str, tmp_path: Path
) -> None:
    result = _start_in_production(tmp_path, entry=entry, deleted="hr", named=None)
    assert result.returncode != 0
    assert "product folders are missing: ['hr']" in result.stderr


@pytest.mark.parametrize("entry", ["src.main", "src.worker.main"])
def test_production_starts_without_a_product_named_as_removed(
    entry: str, tmp_path: Path
) -> None:
    result = _start_in_production(tmp_path, entry=entry, deleted="hr", named="hr")
    assert result.returncode == 0, result.stderr


def test_naming_one_product_does_not_excuse_another(tmp_path: Path) -> None:
    result = _start_in_production(
        tmp_path, entry="src.main", deleted="hr", named="stores"
    )
    assert result.returncode != 0
    assert "product folders are missing: ['hr']" in result.stderr
    assert "still there: ['stores']" in result.stderr


@pytest.mark.parametrize("product", sorted(PRODUCT_MODULES - REMOVED_PRODUCTS))
def test_the_app_starts_without_the_product(
    product: str, boots: dict[str, dict[str, Any]]
) -> None:
    everything, without = boots["all"], boots[product]
    assert "error" not in everything, everything.get("error")

    assert "error" not in without, without.get("error")
    kept = [route for route in everything["routes"] if route[2] != product]
    assert without["routes"] == kept
    # OpenAPI writes a path parameter without its converter ({name:path}).
    gone = {
        (method, re.sub(r":\w+}", "}", path))
        for method, path, owner in everything["routes"]
        if owner == product
    }
    assert without["operations"] == [
        operation
        for operation in everything["operations"]
        if tuple(operation) not in gone
    ]
