"""Queueing and running the wis2box hand-off after a publish (#913, slice 2)."""

import os
from pathlib import Path

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.cap import delivery, tasks
from src.cap import service as cap_service
from src.cap.config import Wis2boxCapConfig
from src.cap.models import (
    CapAlert,
    CapJobEvent,
    CapJobStatus,
    CapScope,
    CapSnapshot,
    CapStatus,
)
from src.cap.publish import dispatch, wis2_channel
from src.storage.wis2box_incoming import Wis2boxIncomingConfig
from tests.cap import test_cap_delivery as delivery_tests
from tests.cap.test_cap_delivery import _alert, _reader
from tests.factories import make_user

PREFIX = "origin/a/wis2/gd-metservice/data/core/weather/advisories-warnings"
KIND = "publish.wis2box"


@pytest.fixture(autouse=True)
def _no_real_target(monkeypatch: pytest.MonkeyPatch) -> None:
    """No test can reach a real wis2box target, whatever the machine's settings hold."""
    for name in list(os.environ):
        if name.upper().startswith("WIS2BOX_"):
            monkeypatch.delenv(name, raising=False)
    _set(
        monkeypatch,
        Wis2boxCapConfig(_env_file=None),
        Wis2boxIncomingConfig(_env_file=None),
    )

    async def _skip(*_keys: str) -> None:
        return None

    monkeypatch.setattr(cap_service, "invalidate", _skip)


def _set(
    monkeypatch: pytest.MonkeyPatch,
    cap: Wis2boxCapConfig,
    storage: Wis2boxIncomingConfig,
) -> None:
    for module in (tasks, wis2_channel):
        monkeypatch.setattr(module, "wis2box_cap_config", cap, raising=False)
        monkeypatch.setattr(module, "wis2box_incoming_config", storage, raising=False)


@pytest.fixture
def configured(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Path:
    _set(
        monkeypatch,
        Wis2boxCapConfig(_env_file=None, WIS2BOX_CAP_TOPIC_HIERARCHY=PREFIX),
        Wis2boxIncomingConfig(_env_file=None, WIS2BOX_INCOMING_DIR=str(tmp_path)),
    )
    return tmp_path


async def _kinds(db: AsyncSession, alert: CapAlert) -> list[str]:
    rows = await db.scalars(
        select(CapJobEvent.kind).where(CapJobEvent.alert_id == alert.id)
    )
    return list(rows)


async def _job(db: AsyncSession, alert: CapAlert) -> CapJobEvent:
    job = await db.scalar(
        select(CapJobEvent).where(
            CapJobEvent.alert_id == alert.id, CapJobEvent.kind == KIND
        )
    )
    assert job is not None
    return job


async def _run(db: AsyncSession, job: CapJobEvent) -> CapJobEvent:
    async with httpx.AsyncClient() as client:
        return await dispatch.dispatch_job(session=db, job=job, http_client=client)


def _files(root: Path) -> list[Path]:
    return sorted(p for p in root.rglob("*") if p.is_file())


async def test_unconfigured_queues_nothing(db_async: AsyncSession) -> None:
    alert = await _alert(db_async)
    assert KIND not in await _kinds(db_async, alert)
    assert "publish.email" in await _kinds(db_async, alert)


@pytest.mark.parametrize("missing", ["prefix", "storage"])
async def test_half_configured_queues_nothing(
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    missing: str,
) -> None:
    cap = Wis2boxCapConfig(
        _env_file=None,
        WIS2BOX_CAP_TOPIC_HIERARCHY=None if missing == "prefix" else PREFIX,
    )
    storage = Wis2boxIncomingConfig(
        _env_file=None,
        WIS2BOX_INCOMING_DIR=None if missing == "storage" else str(tmp_path),
    )
    _set(monkeypatch, cap, storage)
    alert = await _alert(db_async)
    assert KIND not in await _kinds(db_async, alert)


async def test_configured_publish_queues_it_before_the_map(
    db_async: AsyncSession, configured: Path
) -> None:
    _ = configured
    alert = await _alert(db_async)
    kinds = await _kinds(db_async, alert)
    assert kinds.count(KIND) == 1
    assert kinds[-1] == "publish.static_map"


@pytest.mark.parametrize(
    "status", [CapStatus.EXERCISE, CapStatus.TEST, CapStatus.DRAFT]
)
@pytest.mark.parametrize("scope", [CapScope.PUBLIC, CapScope.RESTRICTED])
async def test_never_queued_for_practice_or_non_public(
    db_async: AsyncSession, configured: Path, status: CapStatus, scope: CapScope
) -> None:
    _ = configured
    jobs = await tasks.enqueue_publish_side_effects(
        session=db_async, alert_id=None, snapshot_id=None, status=status, scope=scope
    )
    assert jobs == []


async def test_imported_message_is_not_queued(
    db_async: AsyncSession, configured: Path
) -> None:
    _ = configured
    jobs = await tasks.enqueue_publish_side_effects(
        session=db_async,
        alert_id=None,
        snapshot_id=None,
        status=CapStatus.ACTUAL,
        scope=CapScope.PUBLIC,
        imported=True,
    )
    assert jobs
    assert KIND not in {job.kind for job in jobs}


async def test_job_writes_the_stored_snapshot(
    db_async: AsyncSession, configured: Path
) -> None:
    alert = await _alert(db_async)
    job = await _job(db_async, alert)
    # Nothing in the payload can change what is sent.
    job.payload = {"status": "Test", "scope": "Private", "alert_id": "x"}
    snapshot = await db_async.get(CapSnapshot, job.snapshot_id)
    assert snapshot is not None
    await _run(db_async, job)
    assert job.status == CapJobStatus.SUCCEEDED
    files = _files(configured)
    assert len(files) == 1
    assert files[0].read_bytes() == snapshot.xml.encode("utf-8")
    assert files[0].name.startswith("alert_")


async def test_job_skips_an_imported_alert(
    db_async: AsyncSession, configured: Path
) -> None:
    alert = await _alert(db_async)
    job = await _job(db_async, alert)
    alert.import_source = "feed"
    db_async.add(alert)
    await db_async.commit()
    await _run(db_async, job)
    assert job.status == CapJobStatus.SKIPPED
    assert _files(configured) == []


async def test_job_skips_an_unpublished_alert(
    db_async: AsyncSession, configured: Path
) -> None:
    alert = await _alert(db_async)
    job = await _job(db_async, alert)
    alert.lifecycle_state = alert.lifecycle_state.__class__.APPROVED
    db_async.add(alert)
    await db_async.commit()
    await _run(db_async, job)
    assert job.status == CapJobStatus.SKIPPED
    assert _files(configured) == []


async def test_a_bad_document_fails_for_good_without_a_retry(
    db_async: AsyncSession, configured: Path
) -> None:
    alert = await _alert(db_async)
    job = await _job(db_async, alert)
    snapshot = await db_async.get(CapSnapshot, job.snapshot_id)
    assert snapshot is not None
    snapshot.xml = snapshot.xml.replace(alert.identifier, "someone-else")
    db_async.add(snapshot)
    await db_async.commit()
    await _run(db_async, job)
    assert job.status == CapJobStatus.FAILED
    assert job.result is not None
    assert job.result["field"] == "identifier"
    assert job.next_retry_at is None
    assert job.attempts >= dispatch.DEFAULT_MAX_ATTEMPTS
    assert "someone-else" not in str(job.result)
    assert _files(configured) == []
    # Not picked up again, and the exhausted-job check reports it.
    due = await db_async.scalars(
        select(CapJobEvent.id).where(
            dispatch._due_clause(
                now=dispatch.utc_now(), max_attempts=dispatch.DEFAULT_MAX_ATTEMPTS
            ),
            CapJobEvent.id == job.id,
        )
    )
    assert list(due) == []


async def test_an_ordinary_failure_still_retries(
    db_async: AsyncSession, configured: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    alert = await _alert(db_async)
    job = await _job(db_async, alert)

    def broken(_key: str, _content: bytes, _type: str) -> None:
        raise OSError("storage down")

    monkeypatch.setattr(wis2_channel, "default_sink", lambda _config: broken)
    await _run(db_async, job)
    assert job.status == CapJobStatus.FAILED
    assert job.attempts == 1
    assert job.next_retry_at is not None
    assert _files(configured) == []


async def test_delivery_view_reports_the_channel(
    db_async: AsyncSession, configured: Path
) -> None:
    _ = configured
    alert = await _alert(db_async)
    view = await delivery.get_delivery(
        session=db_async, current_user=await _reader(db_async), alert_id=alert.id
    )
    channels = delivery_tests._by_key(view)
    assert channels["wis2box"].status == "queued"
    assert list(channels)[-1] == "wis2box"


async def test_delivery_view_without_a_job_says_not_queued(
    db_async: AsyncSession, configured: Path
) -> None:
    _ = configured
    alert = await _alert(db_async)
    job = await _job(db_async, alert)
    await db_async.delete(job)
    await db_async.commit()
    view = await delivery.get_delivery(
        session=db_async, current_user=await _reader(db_async), alert_id=alert.id
    )
    assert delivery_tests._by_key(view)["wis2box"].status == "not_queued"


def test_channel_report_drops_wis2_once_configured(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    assert {c["kind"] for c in tasks.not_configured_channels()} == {
        "publish.wis2box",
        "publish.mqtt",
    }
    _set(
        monkeypatch,
        Wis2boxCapConfig(_env_file=None, WIS2BOX_CAP_TOPIC_HIERARCHY=PREFIX),
        Wis2boxIncomingConfig(_env_file=None, WIS2BOX_INCOMING_DIR=str(tmp_path)),
    )
    assert {c["kind"] for c in tasks.not_configured_channels()} == {"publish.mqtt"}


async def test_retry_by_hand_covers_a_failed_wis2_job(
    db_async: AsyncSession, configured: Path
) -> None:
    _ = configured
    alert = await _alert(db_async)
    job = await _job(db_async, alert)
    job.status = CapJobStatus.FAILED
    job.attempts = 5
    db_async.add(job)
    await db_async.commit()
    admin = await make_user(db_async, superuser=True)
    view = await delivery.retry_channel(
        session=db_async, current_user=admin, alert_id=alert.id, channel="wis2box"
    )
    assert view.key == "wis2box"
    await db_async.refresh(job)
    assert job.attempts == 0
