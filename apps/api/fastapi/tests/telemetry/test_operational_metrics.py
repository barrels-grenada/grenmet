import ast
import asyncio
import os
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest
from redis.asyncio import Redis
from redis.exceptions import ConnectionError, RedisError

from src import operational_metrics as metrics
from tests.dependency_policy import missing_dependency


def test_duration_buckets_are_coarse():
    assert [metrics.duration_bucket(s) for s in [0.01, 0.2, 1, 5]] == [
        "under-100ms",
        "under-500ms",
        "under-2s",
        "over-2s",
    ]


@pytest.mark.asyncio
async def test_job_counters_are_disabled_by_default(monkeypatch):
    monkeypatch.setattr(metrics.settings, "ENABLED", False)
    client = AsyncMock()
    await metrics.record_job(client, "process_cap_jobs", "job-1", True)
    client.eval.assert_not_called()


@pytest.mark.asyncio
async def test_counter_failure_does_not_fail_a_job(monkeypatch):
    monkeypatch.setattr(metrics.settings, "ENABLED", True)
    client = AsyncMock()
    client.eval.side_effect = ConnectionError("sensitive connection details")
    await metrics.record_job(client, "process_cap_jobs", "job-1", True)
    assert client.eval.call_count == 1


@pytest.mark.asyncio
async def test_job_keys_are_deterministic_and_environment_scoped(monkeypatch):
    monkeypatch.setattr(metrics.settings, "ENABLED", True)
    monkeypatch.setattr(metrics.settings, "ENVIRONMENT", "staging")
    client = AsyncMock()
    await metrics.record_job(client, "process_cap_jobs", "job-1", True)
    await metrics.record_job(client, "process_cap_jobs", "job-1", True)
    first, second = client.eval.call_args_list
    assert first.args[2] == second.args[2]
    assert "job-1" not in first.args[2]
    assert first.args[2].startswith("telemetry:v1:staging:seen:")
    assert first.args[-2:] == (14 * 86400, 3600)
    assert "SET" in first.args[0]
    assert "NX" in first.args[0]
    await metrics.record_job(client, "unreviewed-private-job", "job-1", True)
    assert client.eval.call_count == 2


@pytest.mark.asyncio
@pytest.mark.parametrize("success", [False, True])
@pytest.mark.parametrize(
    "name",
    [
        "build_scan_exports",
        "drain_outbox",
        "maintain_opspicture",
        "send_wis2_publications",
    ],
)
async def test_other_worker_outcomes_are_counted(monkeypatch, name, success):
    monkeypatch.setattr(metrics.settings, "ENABLED", True)
    monkeypatch.setattr(metrics.settings, "ENVIRONMENT", "staging")
    client = AsyncMock()
    await metrics.record_job(client, name, "job-1", success)
    client.eval.assert_awaited_once()
    outcome = "completed" if success else "failed"
    assert client.eval.call_args.args[-3] == f"{name}|{outcome}"
    client.hset.assert_not_called()


@pytest.mark.asyncio
async def test_job_markers_expire_before_the_daily_totals(monkeypatch):
    url = os.environ.get("REDIS_URL")
    if not url:
        missing_dependency("needs a reachable Redis server (REDIS_URL)")

    monkeypatch.setattr(metrics.settings, "ENABLED", True)
    monkeypatch.setattr(metrics.settings, "ENVIRONMENT", "development")
    recorder = AsyncMock()
    await metrics.record_job(recorder, "drain_outbox", "job-1", True)
    script, numkeys, _, _, *args = recorder.eval.call_args.args

    # Run the actual script with isolated keys, even on a shared test server.
    prefix = f"test:telemetry:{uuid4().hex}"
    marker, totals = f"{prefix}:seen", f"{prefix}:jobs"
    async with Redis.from_url(
        url, socket_connect_timeout=5, socket_timeout=5
    ) as client:
        try:
            await client.ping()
        except RedisError:
            missing_dependency("needs a reachable Redis server (REDIS_URL)")
        try:
            assert await client.eval(script, numkeys, marker, totals, *args) == 1
            assert await client.eval(script, numkeys, marker, totals, *args) == 0
            assert await client.hget(totals, "drain_outbox|completed") == b"1"
            assert 3500 < await client.ttl(marker) <= 3600
            assert 13 * 86400 < await client.ttl(totals) <= 14 * 86400
        finally:
            await client.delete(marker, totals)


def test_literal_job_calls_use_registered_counters():
    source_root = Path(__file__).resolve().parents[2] / "src"
    uncatalogued = set()
    for path in source_root.rglob("*.py"):
        source = path.read_text(encoding="utf-8")
        if "record_job(" not in source:
            continue
        for node in ast.walk(ast.parse(source)):
            if (
                isinstance(node, ast.Call)
                and isinstance(node.func, ast.Attribute)
                and node.func.attr == "record_job"
                and len(node.args) > 1
                and isinstance(node.args[1], ast.Constant)
                and node.args[1].value not in metrics.COUNTED_JOBS
            ):
                uncatalogued.add(node.args[1].value)
    assert not uncatalogued


@pytest.mark.asyncio
async def test_timeout_is_bounded(monkeypatch):
    monkeypatch.setattr(metrics.settings, "ENABLED", True)
    client = AsyncMock()

    async def hang(*_args):
        await asyncio.sleep(10)  # sleep-ok: stub that hangs

    client.eval.side_effect = hang
    await asyncio.wait_for(
        metrics.record_job(client, "process_cap_jobs", "job-1", True), timeout=0.2
    )


@pytest.mark.asyncio
async def test_outbox_dead_counter_is_disabled_by_default(monkeypatch):
    monkeypatch.setattr(metrics.settings, "ENABLED", False)
    client = MagicMock()
    monkeypatch.setattr(metrics, "_client", client)
    await metrics.record_outbox_dead("platform", "email.send")
    client.pipeline.assert_not_called()


@pytest.mark.asyncio
async def test_outbox_dead_counter_is_daily_per_outbox_and_topic(monkeypatch):
    monkeypatch.setattr(metrics.settings, "ENABLED", True)
    monkeypatch.setattr(metrics.settings, "ENVIRONMENT", "production")
    pipe = MagicMock()
    pipe.execute = AsyncMock()
    context = MagicMock()
    context.__aenter__ = AsyncMock(return_value=pipe)
    context.__aexit__ = AsyncMock(return_value=False)
    client = MagicMock()
    client.pipeline.return_value = context
    monkeypatch.setattr(metrics, "_client", client)
    await metrics.record_outbox_dead("platform", "email.send")
    key, field, amount = pipe.hincrby.call_args.args
    assert key.startswith("telemetry:v1:production:outbox:")
    assert (field, amount) == ("platform|email.send|dead", 1)
    pipe.expire.assert_called_once_with(key, 14 * 86400)
    # Unknown outboxes are ignored rather than creating new keys.
    await metrics.record_outbox_dead("someone-else", "x")
    assert pipe.hincrby.call_count == 1


@pytest.mark.asyncio
async def test_outbox_dead_counter_failure_is_swallowed(monkeypatch):
    monkeypatch.setattr(metrics.settings, "ENABLED", True)
    client = MagicMock()
    client.pipeline.side_effect = ConnectionError("down")
    monkeypatch.setattr(metrics, "_client", client)
    await metrics.record_outbox_dead("events", "listing.published")


@pytest.mark.asyncio
async def test_backlog_gauges_overwrite_one_hash(monkeypatch):
    monkeypatch.setattr(metrics.settings, "ENABLED", True)
    monkeypatch.setattr(metrics.settings, "ENVIRONMENT", "staging")
    client = AsyncMock()
    await metrics.record_outbox_backlog(client, "events", dead=2, stale_pending=3)
    key = client.hset.call_args.args[0]
    mapping = client.hset.call_args.kwargs["mapping"]
    assert key == "telemetry:v1:staging:outbox-backlog"
    assert (mapping["events|dead"], mapping["events|stale_pending"]) == (2, 3)
    client.hset.side_effect = ConnectionError("down")
    await metrics.record_outbox_backlog(client, "events", dead=0, stale_pending=0)
    await metrics.record_outbox_backlog(None, "events", dead=0, stale_pending=0)


def _counting_client(monkeypatch):
    pipe = MagicMock()
    pipe.execute = AsyncMock()
    context = MagicMock()
    context.__aenter__ = AsyncMock(return_value=pipe)
    context.__aexit__ = AsyncMock(return_value=False)
    client = MagicMock()
    client.pipeline.return_value = context
    monkeypatch.setattr(metrics, "_client", client)
    return client, pipe


@pytest.mark.asyncio
async def test_refused_email_counter_is_disabled_by_default(monkeypatch):
    monkeypatch.setattr(metrics.settings, "ENABLED", False)
    client, _pipe = _counting_client(monkeypatch)
    await metrics.record_email_refused("email.send", "ValidationError")
    client.pipeline.assert_not_called()


@pytest.mark.asyncio
async def test_refused_email_counter_is_daily_per_source_and_error_class(monkeypatch):
    monkeypatch.setattr(metrics.settings, "ENABLED", True)
    monkeypatch.setattr(metrics.settings, "ENVIRONMENT", "production")
    _client, pipe = _counting_client(monkeypatch)
    await metrics.record_email_refused("email.send", "ValidationError")
    key, field, amount = pipe.hincrby.call_args.args
    assert key.startswith("telemetry:v1:production:email-refused:")
    assert (field, amount) == ("email.send|ValidationError", 1)
    pipe.expire.assert_called_once_with(key, 14 * 86400)
    # Only known sources and class-shaped names make a field: never an address.
    await metrics.record_email_refused("someone-else", "ValidationError")
    await metrics.record_email_refused("email.send", "reader@example.com")
    assert pipe.hincrby.call_count == 1


@pytest.mark.asyncio
async def test_refused_email_counter_failure_is_swallowed(monkeypatch):
    monkeypatch.setattr(metrics.settings, "ENABLED", True)
    monkeypatch.setattr(metrics.settings, "ENVIRONMENT", "production")
    client = MagicMock()
    client.pipeline.side_effect = OSError("redis down")
    monkeypatch.setattr(metrics, "_client", client)
    await metrics.record_email_refused("email.deliver", "ValidationError")


@pytest.mark.asyncio
async def test_bulk_refusals_log_one_error_per_window(monkeypatch, caplog):
    import logging

    metrics.reset_email_refusals()
    monkeypatch.setattr(metrics.settings, "ENABLED", False)
    clock = [1000.0]
    monkeypatch.setattr(metrics.time, "monotonic", lambda: clock[0])
    burst = metrics.EMAIL_REFUSED_BURST

    async def refuse(row: str) -> None:
        await metrics.email_refused("email.deliver", "ValidationError", row_id=row)

    def errors() -> int:
        return len([r for r in caplog.records if r.levelno >= logging.ERROR])

    with caplog.at_level(logging.INFO, logger="src.operational_metrics"):
        # The same mail reported again is one mail, not a burst.
        for _ in range(burst + 3):
            await refuse("row-0")
        assert errors() == 0
        for index in range(1, burst):
            await refuse(f"row-{index}")
        assert errors() == 1
        # More refusals inside the window stay quiet: one error says it.
        for index in range(burst, burst * 3):
            await refuse(f"row-{index}")
        assert errors() == 1
        # Slow refusals never add up: each has left the window before the next.
        metrics.reset_email_refusals()
        for index in range(burst * 2):
            clock[0] += metrics.EMAIL_REFUSED_WINDOW_SECONDS + 1
            await refuse(f"slow-{index}")
        assert errors() == 1
    assert "row-" not in caplog.text
    metrics.reset_email_refusals()
