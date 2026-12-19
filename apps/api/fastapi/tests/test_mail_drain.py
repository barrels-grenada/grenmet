"""Shutdown waits, briefly, for fire-and-forget mail (audit 28 Nov 2026).

Sign-in codes, password-setup links and security alerts are sent from tasks the
request does not wait for; a redeploy used to drop the ones still sending.
"""

import asyncio
import re
import time
from collections.abc import Awaitable
from pathlib import Path
from types import SimpleNamespace

import pytest

from src import main
from src.auth import app_service, devices, modern_service
from tests.dependency_policy import missing_dependency


def _track(
    pending: set[asyncio.Task[None]], work: Awaitable[None]
) -> asyncio.Task[None]:
    async def run() -> None:
        await work

    task = asyncio.get_running_loop().create_task(run())
    pending.add(task)
    task.add_done_callback(pending.discard)
    return task


async def test_shutdown_waits_for_every_kind_of_scheduled_mail() -> None:
    finished: list[str] = []

    async def mail(name: str) -> None:
        await asyncio.sleep(0.05)  # sleep-ok: stub mail that takes a moment
        finished.append(name)

    _track(app_service._pending_code_emails, mail("code"))
    _track(modern_service._pending_setup_emails, mail("setup"))
    _track(devices._pending_alerts, mail("alert"))
    assert await main.drain_background_mail(wait_seconds=2) == 0
    assert sorted(finished) == ["alert", "code", "setup"]


async def test_the_shutdown_wait_is_bounded_and_cancels_nothing() -> None:
    """A hung send must not use up the container's stop grace period."""
    release = asyncio.Event()
    task = _track(app_service._pending_code_emails, release.wait())
    started = time.monotonic()
    assert await main.drain_background_mail(wait_seconds=0.1) == 1
    assert time.monotonic() - started < 1
    assert not task.done()
    release.set()
    await task


async def test_lifespan_drains_mail_before_closing_the_databases(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    order: list[str] = []

    async def drain() -> int:
        order.append("drain")
        return 0

    async def close() -> None:
        order.append("close")

    monkeypatch.setattr(main, "drain_background_mail", drain)
    monkeypatch.setattr(main, "preload_schema_in_background", lambda: None)
    for module in (
        main.wxproducts_database,
        main.eregister_database,
        main.wxwatch_database,
        main.janitorial_database,
        main.transport_database,
    ):
        monkeypatch.setattr(module, "close_engine", close)
    monkeypatch.setattr(
        main.main_database, "async_engine", SimpleNamespace(dispose=close)
    )
    async with main.lifespan(main.app):
        assert order == []
    assert order == ["drain", *["close"] * 6]


def test_the_drain_fits_the_container_stop_budget() -> None:
    """uvicorn's graceful shutdown, then the drain, then closing the engines must end
    before the deploy stop_grace_period, or Docker kills the engine close."""
    root = Path(__file__).resolve().parents[4]
    dockerfile = root / "apps/api/fastapi/Dockerfile.prod"
    compose = root / "infra/docker/docker-compose.deploy.yml"
    if not (dockerfile.exists() and compose.exists()):
        missing_dependency("deploy files are not in this checkout (#4341)")
    graceful = re.search(
        r'"--timeout-graceful-shutdown",\s*"(\d+)"', dockerfile.read_text()
    )
    api_service = compose.read_text().split("\n  api:", 1)[1]
    grace = re.search(r"stop_grace_period:\s*(\d+)s", api_service)
    assert graceful
    assert grace
    engine_close_margin = 2
    assert int(
        graceful.group(1)
    ) + main.MAIL_DRAIN_SECONDS + engine_close_margin <= int(grace.group(1))
