"""Uptime history: probes, availability over a range and retention."""

from datetime import UTC, datetime, timedelta

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.monitoring import uptime
from src.monitoring.config import monitoring_settings
from src.monitoring.models import UptimeCheck

pytestmark = pytest.mark.asyncio

T0 = datetime(2026, 12, 1, tzinfo=UTC).replace(tzinfo=None)


def _client(handler: httpx.MockTransport) -> httpx.AsyncClient:
    return httpx.AsyncClient(transport=handler)


async def test_probe_ok_and_server_error() -> None:
    def handle(request: httpx.Request) -> httpx.Response:
        return httpx.Response(503 if request.url.path == "/down" else 200)

    async with _client(httpx.MockTransport(handle)) as client:
        good = await uptime.probe(client, "https://w.example/up")
        bad = await uptime.probe(client, "https://w.example/down")
    assert (good.ok, good.status) == (True, 200)
    assert good.latency_ms is not None
    assert (bad.ok, bad.status) == (False, 503)


async def test_probe_timeout_is_a_failure_without_status() -> None:
    def handle(_: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("slow")

    async with _client(httpx.MockTransport(handle)) as client:
        result = await uptime.probe(client, "https://w.example/")
    assert result == uptime.ProbeResult(False, None, None)


async def test_probe_follows_same_host_redirect_only() -> None:
    seen: list[str] = []

    def handle(request: httpx.Request) -> httpx.Response:
        seen.append(str(request.url))
        if request.url.path == "/same":
            return httpx.Response(301, headers={"location": "/final"})
        if request.url.path == "/other":
            return httpx.Response(302, headers={"location": "https://evil.example/x"})
        return httpx.Response(200)

    async with _client(httpx.MockTransport(handle)) as client:
        same = await uptime.probe(client, "https://w.example/same")
        other = await uptime.probe(client, "https://w.example/other")
    assert same.ok is True
    assert other.ok is False
    assert other.status == 302
    assert "https://evil.example/x" not in seen


async def test_run_checks_records_each_target(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(monitoring_settings, "UPTIME_WEBSITE_URL", "https://w.example/")
    monkeypatch.setattr(
        monitoring_settings, "UPTIME_CAP_FEED_URL", "https://a.example/cap"
    )

    def handle(request: httpx.Request) -> httpx.Response:
        return httpx.Response(500 if request.url.host == "a.example" else 200)

    async with _client(httpx.MockTransport(handle)) as client:
        count = await uptime.run_checks(db_async, client=client)
    await db_async.flush()
    rows = {r.target: r for r in (await db_async.scalars(select(UptimeCheck))).all()}
    assert count == 2
    assert rows[uptime.WEBSITE].ok is True
    assert rows[uptime.CAP_FEED].ok is False
    assert rows[uptime.CAP_FEED].status == 500


async def test_run_checks_without_urls_does_nothing(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(monitoring_settings, "UPTIME_WEBSITE_URL", None)
    monkeypatch.setattr(monitoring_settings, "UPTIME_CAP_FEED_URL", None)
    assert await uptime.run_checks(db_async) == 0


async def test_availability_over_a_range(db_async: AsyncSession) -> None:
    for i in range(10):
        db_async.add(
            UptimeCheck(
                target=uptime.WEBSITE,
                checked_at=T0 + timedelta(minutes=5 * i),
                ok=i != 3,
                status=200 if i != 3 else 500,
                latency_ms=10,
            )
        )
    db_async.add(
        UptimeCheck(
            target=uptime.CAP_FEED,
            checked_at=T0,
            ok=False,
            status=None,
            latency_ms=None,
        )
    )
    await db_async.flush()
    result = await uptime.availability(
        db_async, target=uptime.WEBSITE, start=T0, end=T0 + timedelta(hours=1)
    )
    assert (result.checks, result.ok_checks, result.percent) == (10, 9, 90.0)
    # End is exclusive: the last two checks fall outside.
    narrow = await uptime.availability(
        db_async, target=uptime.WEBSITE, start=T0, end=T0 + timedelta(minutes=40)
    )
    assert narrow.checks == 8
    empty = await uptime.availability(
        db_async,
        target=uptime.WEBSITE,
        start=T0 + timedelta(days=1),
        end=T0 + timedelta(days=2),
    )
    assert empty.percent is None


async def test_purge_old_keeps_recent_rows(db_async: AsyncSession) -> None:
    now = datetime(2027, 1, 1, tzinfo=UTC).replace(tzinfo=None)
    old = now - timedelta(days=monitoring_settings.UPTIME_RETENTION_DAYS + 1)
    for when in (old, now - timedelta(days=1)):
        db_async.add(
            UptimeCheck(
                target=uptime.WEBSITE,
                checked_at=when,
                ok=True,
                status=200,
                latency_ms=5,
            )
        )
    await db_async.flush()
    assert await uptime.purge_old(db_async, now=now) == 1
    left = (await db_async.scalars(select(UptimeCheck))).all()
    assert len(left) == 1
    assert left[0].checked_at > old


async def test_bad_location_header_fails_that_target_only() -> None:
    def handle(request: httpx.Request) -> httpx.Response:
        if request.url.host == "bad.example":
            return httpx.Response(302, headers={"location": "http://[bad"})
        return httpx.Response(200)

    async with _client(httpx.MockTransport(handle)) as client:
        bad = await uptime.probe(client, "https://bad.example/")
        good = await uptime.probe(client, "https://w.example/")
    assert bad.ok is False
    assert good.ok is True


async def test_retention_days_below_thirty_is_rejected() -> None:
    from pydantic import ValidationError

    from src.monitoring.config import MonitoringConfig

    for value in (0, -5, 29):
        with pytest.raises(ValidationError):
            MonitoringConfig(UPTIME_RETENTION_DAYS=value)
    assert MonitoringConfig(UPTIME_RETENTION_DAYS=30).UPTIME_RETENTION_DAYS == 30
