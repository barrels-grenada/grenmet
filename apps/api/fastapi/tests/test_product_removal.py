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
import signal
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest

from src.auth.config import REQUIRED_SSO_CLIENT_SECRETS
from src.domains import DOMAINS
from src.module_layers import PRODUCT_MODULES, REMOVED_PRODUCTS

API = Path(__file__).resolve().parents[1]
# About 2 minutes on a laptop; a start that hangs must not hold the run.
BOOT_LIMIT_SECONDS = 900
PRODUCTS_ON_24_DEC_2026 = frozenset(
    {
        "almanac",
        "app_waitlists",
        "aviation_reports",
        "aviationmet",
        "bookings",
        "cap",
        "climate_bulletins",
        "eregister",
        "events",
        "forecast_verification",
        "forecasts",
        "hr",
        "incidents",
        "janitorial",
        "models_guidance",
        "nhc",
        "opslog",
        "salesbus",
        "stores",
        "ticketing",
        "transport",
        "tropical_systems",
        "wxproducts",
        "wxwatch",
    }
)


def test_no_product_is_taken_out_before_its_data_is_settled() -> None:
    """These tests cover the start of the API and the workers, and nothing else.

    Settle each point below, with its own test, then delete this test (#2873):

    - deployed start: ``scripts/prestart.sh`` migrates the wxproducts, wxwatch,
      eregister, janitorial and transport databases, ``scripts/check_onboarding.py``
      imports hr, and the compose files start the NHC worker;
    - uploads: ``storage/sweep.py`` no longer sees the product's reference columns
      and deletes the files its rows still name;
    - permissions: its organisation-bound keys leave ``ORGANISATION_BOUND_KEYS``,
      so their stored rows become grantable to a staff role;
    - account deletion: its step no longer runs, so its personal data stays;
    - Alembic: autogenerate proposes dropping its tables, which have no model;
    - outbox: a queued event it published has no route left, so it is never
      delivered and never purged;
    - warning emails: ``cap/mail_check.py`` stops a queued email about a warning
      that is over; without cap it is sent;
    - audit: hr registers the change history of the platform's own records
      (``hr/audit.py``): the contact phone on ``User``, and ``EmploymentRecord``,
      ``Department``, ``Grade`` and ``Organisation``; without hr those changes leave
      no field history;
    - scheduled jobs: its jobs stop. hr ends employment and its roles after the last
      day and clears former staff's personal details; bookings ends old manage
      links; events and ticketing purge scan data;
    - everything else its manifest declares (``registrations``, ``jobs``,
      ``consumes``, ``notification_sweeps``, ``account_deletion``): go through each
      entry and decide what replaces it.
    """
    assert not REMOVED_PRODUCTS, "settle the open points first (see this docstring)"


def test_a_product_does_not_leave_by_another_way() -> None:
    """Dropping a product from the lists has the same open points as naming it.

    A new product need not be added here; a renamed one must be.
    """
    assert PRODUCTS_ON_24_DEC_2026 <= PRODUCT_MODULES
    assert {domain.name for domain in DOMAINS} >= PRODUCTS_ON_24_DEC_2026


def _boot_every_product() -> str:
    # Its own session, so the time limit also stops the starts it forked.
    with subprocess.Popen(
        [sys.executable, "-m", "tests.product_removal_boot"],
        cwd=API,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        start_new_session=True,
    ) as boot:
        try:
            out, errors = boot.communicate(timeout=BOOT_LIMIT_SECONDS)
        except BaseException:
            os.killpg(boot.pid, signal.SIGKILL)
            raise
    assert boot.returncode == 0, errors
    return out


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
