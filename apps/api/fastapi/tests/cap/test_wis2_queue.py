"""Queueing and running the wis2box hand-off after a publish (#913, slice 2)."""

import os
from datetime import timedelta
from pathlib import Path

import httpx
import pytest
from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.cap import delivery, tasks
from src.cap import service as cap_service
from src.cap.config import Wis2boxCapConfig
from src.cap.models import (
    CapAlert,
    CapJobEvent,
    CapJobStatus,
    CapMessageType,
    CapScope,
    CapSettings,
    CapSnapshot,
    CapStatus,
)
from src.cap.publish import dispatch, wis2_channel
from src.cap.publish.publishers import PublishError
from src.cap.schemas import CapAlertAction, CapPublishAction
from src.cap.xml import alert_to_cap_xml
from src.db_io import assert_no_open_transaction
from src.exceptions import AppException
from src.storage.wis2box_incoming import Wis2boxIncomingConfig
from tests.cap import test_cap_delivery as delivery_tests
from tests.cap.test_cap_delivery import _alert, _reader
from tests.cap.test_cap_lineage import (
    cancel_message_for,
    publish_new,
    publish_update_of,
)
from tests.cap.test_cap_state_machine import _publish_approved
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
        select(CapJobEvent.kind)
        .where(CapJobEvent.alert_id == alert.id)
        .order_by(CapJobEvent.created_at)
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
    ("status", "scope"),
    [
        (CapStatus.EXERCISE, CapScope.PUBLIC),
        (CapStatus.TEST, CapScope.PUBLIC),
        (CapStatus.DRAFT, CapScope.PUBLIC),
        (CapStatus.SYSTEM, CapScope.PUBLIC),
        (CapStatus.ACTUAL, CapScope.RESTRICTED),
        (CapStatus.ACTUAL, CapScope.PRIVATE),
        (CapStatus.TEST, CapScope.RESTRICTED),
    ],
)
async def test_never_queued_for_practice_or_non_public(
    db_async: AsyncSession, configured: Path, status: CapStatus, scope: CapScope
) -> None:
    _ = configured
    jobs = await tasks.enqueue_publish_side_effects(
        session=db_async, alert_id=None, snapshot_id=None, status=status, scope=scope
    )
    assert jobs == []


@pytest.mark.parametrize("msg_type", [CapMessageType.ACK, CapMessageType.ERROR])
async def test_ack_and_error_are_not_queued_for_wis2(
    db_async: AsyncSession, configured: Path, msg_type: CapMessageType
) -> None:
    _ = configured
    jobs = await tasks.enqueue_publish_side_effects(
        session=db_async,
        alert_id=None,
        snapshot_id=None,
        status=CapStatus.ACTUAL,
        scope=CapScope.PUBLIC,
        msg_type=msg_type,
    )
    assert jobs
    assert KIND not in {job.kind for job in jobs}


@pytest.mark.parametrize(
    "msg_type", [CapMessageType.ALERT, CapMessageType.UPDATE, CapMessageType.CANCEL]
)
async def test_alert_update_and_cancel_are_queued(
    db_async: AsyncSession, configured: Path, msg_type: CapMessageType
) -> None:
    _ = configured
    jobs = await tasks.enqueue_publish_side_effects(
        session=db_async,
        alert_id=None,
        snapshot_id=None,
        status=CapStatus.ACTUAL,
        scope=CapScope.PUBLIC,
        msg_type=msg_type,
    )
    assert KIND in {job.kind for job in jobs}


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


async def test_the_hand_off_is_written_with_no_transaction_open(
    db_async: AsyncSession, configured: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """#2842: the job read the alert and its snapshot; that transaction ends before
    the sink writes, so no connection is held while the target answers."""
    _ = configured
    writes: list[str] = []

    def sink(key: str, body: bytes, content_type: str) -> None:
        _ = (body, content_type)
        assert_no_open_transaction(db_async)
        writes.append(key)

    monkeypatch.setattr(wis2_channel, "default_sink", lambda _config: sink)
    alert = await _alert(db_async)
    job = await _job(db_async, alert)
    await _run(db_async, job)
    assert job.status == CapJobStatus.SUCCEEDED, job.result
    assert len(writes) == 1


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
    reported = await dispatch.exhausted_jobs(
        session=db_async,
        max_attempts=dispatch.DEFAULT_MAX_ATTEMPTS,
        window=timedelta(days=1),
    )
    assert [item.id for item in reported] == [job.id]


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


async def _handler(db: AsyncSession, job: CapJobEvent) -> dict[str, object]:
    async with httpx.AsyncClient() as client:
        return await wis2_channel.publish_wis2box_job(
            session=db, job=job, http_client=client
        )


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("status", CapStatus.EXERCISE),
        ("status", CapStatus.TEST),
        ("scope", CapScope.RESTRICTED),
    ],
)
async def test_job_refuses_a_row_changed_after_queueing(
    db_async: AsyncSession, configured: Path, field: str, value: object
) -> None:
    alert = await _alert(db_async)
    job = await _job(db_async, alert)
    setattr(alert, field, value)
    db_async.add(alert)
    await db_async.commit()
    result = await _handler(db_async, job)
    assert result["skipped"] is True
    assert _files(configured) == []


async def test_job_writes_nothing_once_the_settings_are_removed(
    db_async: AsyncSession, configured: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    alert = await _alert(db_async)
    job = await _job(db_async, alert)
    _set(
        monkeypatch,
        Wis2boxCapConfig(_env_file=None),
        Wis2boxIncomingConfig(_env_file=None),
    )
    result = await _handler(db_async, job)
    assert result["reason"] == "not configured"
    assert _files(configured) == []


async def test_job_fails_for_good_on_a_foreign_sender(
    db_async: AsyncSession, configured: Path
) -> None:
    alert = await _alert(db_async)
    job = await _job(db_async, alert)
    alert.sender = "someone@other.example"
    db_async.add(alert)
    await db_async.commit()
    with pytest.raises(PublishError) as raised:
        await _handler(db_async, job)
    assert raised.value.details == {
        "error": "SenderMismatch",
        "identifier": alert.identifier,
        "permanent": True,
    }
    assert _files(configured) == []


async def test_imported_row_is_still_a_skip_before_the_sender_check(
    db_async: AsyncSession, configured: Path
) -> None:
    alert = await _alert(db_async)
    job = await _job(db_async, alert)
    alert.import_source = "feed"
    alert.sender = "someone@other.example"
    db_async.add(alert)
    await db_async.commit()
    result = await _handler(db_async, job)
    assert result["skipped"] is True
    assert _files(configured) == []


async def test_a_cancel_fails_for_good_once_the_sender_setting_changed(
    db_async: AsyncSession, configured: Path
) -> None:
    user = await make_user(db_async, superuser=True)
    original, _snapshot = await publish_new(db_async, user)
    await cap_service.cancel_alert(
        session=db_async,
        current_user=user,
        alert_id=original.id,
        payload=CapAlertAction(note="Hazard has ended"),
    )
    cancel = await cancel_message_for(db_async, original.identifier)
    job = await db_async.scalar(
        select(CapJobEvent).where(
            CapJobEvent.alert_id == cancel.id, CapJobEvent.kind == KIND
        )
    )
    assert job is not None
    settings = await db_async.scalar(select(CapSettings))
    assert settings is not None
    settings.sender = "changed@example.org"
    db_async.add(settings)
    await db_async.commit()
    await _run(db_async, job)
    assert job.status == CapJobStatus.FAILED
    assert job.result is not None
    assert job.result["error"] == "SenderMismatch"
    assert job.next_retry_at is None
    assert job.attempts >= dispatch.DEFAULT_MAX_ATTEMPTS
    due = await db_async.scalars(
        select(CapJobEvent.id).where(
            dispatch._due_clause(
                now=dispatch.utc_now(), max_attempts=dispatch.DEFAULT_MAX_ATTEMPTS
            ),
            CapJobEvent.id == job.id,
        )
    )
    assert list(due) == []
    reported = await dispatch.exhausted_jobs(
        session=db_async,
        max_attempts=dispatch.DEFAULT_MAX_ATTEMPTS,
        window=timedelta(days=1),
    )
    assert job.id in [item.id for item in reported]
    assert _files(configured) == []


async def test_update_replacing_an_imported_alert_is_not_queued(
    db_async: AsyncSession, configured: Path
) -> None:
    _ = configured
    user = await make_user(db_async, superuser=True)
    original, _snapshot = await publish_new(db_async, user)
    draft, _created = await cap_service.issue_update(
        session=db_async, current_user=user, alert_id=original.id
    )
    row = await db_async.get(CapAlert, original.id)
    assert row is not None
    row.import_source = "feed"
    await db_async.commit()
    update, _snapshot = await _publish_approved(
        session=db_async,
        current_user=user,
        alert_id=draft.id,
        payload=CapPublishAction(),
    )
    kinds = list(
        await db_async.scalars(
            select(CapJobEvent.kind).where(CapJobEvent.alert_id == update.id)
        )
    )
    assert "publish.email" in kinds
    assert KIND not in kinds


async def test_cancel_of_an_imported_alert_is_not_queued(
    db_async: AsyncSession, configured: Path
) -> None:
    _ = configured
    user = await make_user(db_async, superuser=True)
    original, _snapshot = await publish_new(db_async, user)
    row = await db_async.get(CapAlert, original.id)
    assert row is not None
    row.import_source = "feed"
    await db_async.commit()
    await cap_service.cancel_alert(
        session=db_async,
        current_user=user,
        alert_id=original.id,
        payload=CapAlertAction(note="Hazard has ended"),
    )
    cancel = await cancel_message_for(db_async, original.identifier)
    kinds = list(
        await db_async.scalars(
            select(CapJobEvent.kind).where(CapJobEvent.alert_id == cancel.id)
        )
    )
    assert "publish.email" in kinds
    assert KIND not in kinds


async def test_a_warning_from_the_real_builder_is_written_unchanged(
    db_async: AsyncSession, configured: Path
) -> None:
    alert = await _alert(db_async)
    public = await cap_service._to_public(session=db_async, alert=alert)
    document = alert_to_cap_xml(public)
    result = await wis2_channel.publish_wis2box(
        xml=document,
        identifier=alert.identifier,
        msg_type=alert.msg_type,
        status=alert.status,
        scope=alert.scope,
        sent=alert.sent,
    )
    assert (configured / result["key"]).read_bytes() == document.encode("utf-8")


async def test_a_configured_cancel_is_written_end_to_end(
    db_async: AsyncSession, configured: Path
) -> None:
    user = await make_user(db_async, superuser=True)
    original, _snapshot = await publish_new(db_async, user)
    await cap_service.cancel_alert(
        session=db_async,
        current_user=user,
        alert_id=original.id,
        payload=CapAlertAction(note="Hazard has ended"),
    )
    cancel = await cancel_message_for(db_async, original.identifier)
    job = await db_async.scalar(
        select(CapJobEvent).where(
            CapJobEvent.alert_id == cancel.id, CapJobEvent.kind == KIND
        )
    )
    assert job is not None
    stored = await db_async.get(CapSnapshot, job.snapshot_id)
    assert stored is not None
    await _run(db_async, job)
    assert job.status == CapJobStatus.SUCCEEDED
    files = _files(configured)
    assert len(files) == 1
    assert files[0].name.startswith("cancel_")
    assert files[0].read_bytes() == stored.xml.encode("utf-8")


@pytest.mark.parametrize("field", ["msg_type", "sent"])
async def test_job_fails_for_good_when_msgtype_or_sent_changed_after_queueing(
    db_async: AsyncSession, configured: Path, field: str
) -> None:
    alert = await _alert(db_async)
    job = await _job(db_async, alert)
    if field == "msg_type":
        alert.msg_type = CapMessageType.UPDATE
    else:
        alert.sent = alert.sent + timedelta(minutes=1)
    db_async.add(alert)
    await db_async.commit()
    with pytest.raises(PublishError) as raised:
        await _handler(db_async, job)
    assert raised.value.details["error"] == "XmlMismatch"
    assert raised.value.details["field"] == (
        "msgType" if field == "msg_type" else "sent"
    )
    assert raised.value.details["permanent"] is True
    assert _files(configured) == []


async def test_a_permanent_failure_uses_the_configured_attempt_limit(
    db_async: AsyncSession, configured: Path
) -> None:
    alert = await _alert(db_async)
    job = await _job(db_async, alert)
    snapshot = await db_async.get(CapSnapshot, job.snapshot_id)
    assert snapshot is not None
    snapshot.xml = snapshot.xml.replace(alert.identifier, "someone-else")
    db_async.add(snapshot)
    await db_async.commit()
    async with httpx.AsyncClient() as client:
        await dispatch.process_due_jobs(
            session=db_async, limit=50, max_attempts=3, http_client=client
        )
    await db_async.refresh(job)
    assert job.status == CapJobStatus.FAILED
    assert job.attempts == 3
    assert _files(configured) == []


async def test_a_wis2box_retry_is_refused_while_unconfigured(
    db_async: AsyncSession,
) -> None:
    alert = await _alert(db_async)
    db_async.add(
        CapJobEvent(
            alert_id=alert.id,
            kind=KIND,
            status=CapJobStatus.FAILED,
            attempts=5,
        )
    )
    await db_async.commit()
    admin = await make_user(db_async, superuser=True)
    with pytest.raises(AppException) as refused:
        await delivery.retry_channel(
            session=db_async, current_user=admin, alert_id=alert.id, channel="wis2box"
        )
    assert refused.value.status_code == 404


async def test_a_job_without_a_snapshot_id_uses_the_latest_snapshot(
    db_async: AsyncSession, configured: Path
) -> None:
    alert = await _alert(db_async)
    job = await _job(db_async, alert)
    snapshot = await db_async.get(CapSnapshot, job.snapshot_id)
    assert snapshot is not None
    # A newer snapshot of the same alert, with other bytes: only the newest may be
    # sent. (The older one used to be the added row, which a wrong pick passed too.)
    newer_xml = snapshot.xml + "\n<!-- newer -->"
    db_async.add(
        CapSnapshot(
            alert_id=alert.id,
            identifier=alert.identifier,
            xml=newer_xml,
            content_hash="1" * 64,
            generated_at=snapshot.generated_at + timedelta(hours=1),
        )
    )
    job.snapshot_id = None
    db_async.add(job)
    await db_async.commit()
    result = await _handler(db_async, job)
    assert (configured / str(result["key"])).read_bytes() == newer_xml.encode("utf-8")


async def test_a_job_naming_another_alerts_snapshot_fails(
    db_async: AsyncSession, configured: Path
) -> None:
    alert = await _alert(db_async)
    other = await _alert(db_async)
    job = await _job(db_async, alert)
    other_job = await _job(db_async, other)
    job.snapshot_id = other_job.snapshot_id
    db_async.add(job)
    await db_async.commit()
    with pytest.raises(PublishError) as raised:
        await _handler(db_async, job)
    assert raised.value.details["error"] == "snapshot not found"
    assert _files(configured) == []


async def test_a_job_with_no_snapshot_at_all_fails(
    db_async: AsyncSession, configured: Path
) -> None:
    alert = await _alert(db_async)
    job = await _job(db_async, alert)
    await db_async.execute(
        update(CapJobEvent)
        .where(CapJobEvent.alert_id == alert.id)
        .values(snapshot_id=None)
    )
    await db_async.execute(delete(CapSnapshot).where(CapSnapshot.alert_id == alert.id))
    await db_async.commit()
    await db_async.refresh(job)
    with pytest.raises(PublishError) as raised:
        await _handler(db_async, job)
    assert raised.value.details["error"] == "snapshot not found"
    assert _files(configured) == []


async def test_a_late_update_is_dropped_once_its_cancel_was_handed_over(
    db_async: AsyncSession,
    configured: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Alert and Cancel are written; the Update, failed once, is never written."""
    _ = configured
    seen: list[str] = []
    failing = {"on": False}
    real = wis2_channel.default_sink

    def sink_factory(config: Wis2boxIncomingConfig) -> object:
        inner = real(config)
        assert inner is not None

        def sink(key: str, body: bytes, content_type: str) -> None:
            if failing["on"]:
                raise OSError("storage unavailable")
            seen.append(key.rsplit("/", 1)[1].split("_", 1)[0])
            inner(key, body, content_type)

        return sink

    monkeypatch.setattr(wis2_channel, "default_sink", sink_factory)
    user = await make_user(db_async, superuser=True)
    original, _ = await publish_new(db_async, user)
    await _run(db_async, await _job(db_async, await _row(db_async, original.id)))
    newer, _ = await publish_update_of(db_async, user, original.id)
    update_job = await _job(db_async, await _row(db_async, newer.id))
    failing["on"] = True
    await _run(db_async, update_job)
    assert update_job.status == CapJobStatus.FAILED
    failing["on"] = False
    await cap_service.cancel_alert(
        session=db_async,
        current_user=user,
        alert_id=newer.id,
        payload=CapAlertAction(note="Hazard has ended"),
    )
    cancel = await cancel_message_for(db_async, newer.identifier)
    assert [r.identifier for r in cancel.references] == [
        newer.identifier,
        original.identifier,
    ]
    cancel_job = await _job(db_async, await _row(db_async, cancel.id))
    # While the Cancel is being handed over, the Update waits: it is tried again later.
    cancel_job.status = CapJobStatus.RUNNING
    await db_async.commit()
    await _run(db_async, update_job)
    assert update_job.status == CapJobStatus.FAILED
    assert update_job.result is not None
    assert update_job.result["error"] == "LaterMessageRunning"
    assert seen == ["alert"]
    cancel_job.status = CapJobStatus.QUEUED
    await db_async.commit()
    await _run(db_async, cancel_job)
    assert cancel_job.status == CapJobStatus.SUCCEEDED
    assert seen == ["alert", "cancel"]

    # The retry the dispatcher makes, and a retry by hand: nothing is written.
    await _run(db_async, update_job)
    assert update_job.status == CapJobStatus.SKIPPED
    assert update_job.result is not None
    assert "later message" in str(update_job.result["reason"])
    by_hand = await _handler(db_async, update_job)
    assert by_hand["skipped"] is True
    # The first Alert's own job, run again, is dropped too.
    again = await _handler(
        db_async, await _job(db_async, await _row(db_async, original.id))
    )
    assert again["skipped"] is True
    assert seen == ["alert", "cancel"]


async def test_waiting_for_a_later_message_uses_up_no_attempt(
    db_async: AsyncSession, configured: Path
) -> None:
    """On its last attempt an Update waits for its Cancel. When that hand-off then fails
    for good, the Update is still tried."""
    user = await make_user(db_async, superuser=True)
    original, _ = await publish_new(db_async, user)
    newer, _ = await publish_update_of(db_async, user, original.id)
    update_job = await _job(db_async, await _row(db_async, newer.id))
    await cap_service.cancel_alert(
        session=db_async,
        current_user=user,
        alert_id=newer.id,
        payload=CapAlertAction(note="Hazard has ended"),
    )
    cancel = await cancel_message_for(db_async, newer.identifier)
    cancel_job = await _job(db_async, await _row(db_async, cancel.id))
    last = dispatch.DEFAULT_MAX_ATTEMPTS - 1
    update_job.attempts = last
    cancel_job.status = CapJobStatus.RUNNING
    await db_async.commit()
    for _ in range(3):
        await _run(db_async, update_job)
        assert update_job.attempts == last
        assert update_job.next_retry_at is not None
        assert update_job.result is not None
        assert update_job.result["error"] == "LaterMessageRunning"
    cancel_job.status = CapJobStatus.FAILED
    cancel_job.attempts = dispatch.DEFAULT_MAX_ATTEMPTS
    await db_async.commit()
    await _run(db_async, update_job)
    assert update_job.status == CapJobStatus.SUCCEEDED
    assert len(_files(configured)) == 1


async def _row(db: AsyncSession, alert_id: object) -> CapAlert:
    row = await db.get(CapAlert, alert_id)
    assert row is not None
    await db.refresh(row)
    return row


async def test_the_delivery_view_says_whether_the_sender_or_the_document_was_wrong(
    db_async: AsyncSession, configured: Path
) -> None:
    _ = configured
    alert = await _alert(db_async)
    job = await _job(db_async, alert)
    settings = await db_async.scalar(select(CapSettings))
    assert settings is not None
    settings.sender = "changed@example.org"
    db_async.add(settings)
    await db_async.commit()
    await _run(db_async, job)
    assert delivery.error_class(job) == "SenderMismatch"
    settings.sender = alert.sender
    db_async.add(settings)
    await db_async.commit()
    snapshot = await db_async.get(CapSnapshot, job.snapshot_id)
    assert snapshot is not None
    snapshot.xml = snapshot.xml.replace(alert.identifier, "urn:other:message")
    db_async.add(snapshot)
    job.attempts = 0
    job.status = CapJobStatus.QUEUED
    db_async.add(job)
    await db_async.commit()
    await _run(db_async, job)
    assert delivery.error_class(job) == "XmlMismatch"
