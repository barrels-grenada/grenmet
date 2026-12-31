"""Raw device uploads (#1314), with separate sessions for concurrent requests."""

import asyncio
import json
from collections.abc import AsyncIterator, Callable
from datetime import UTC, datetime, timedelta, timezone
from typing import Any

import httpx
import pytest
from alembic.config import Config
from fastapi import Request
from sqlalchemy import Engine, event, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from alembic import command
from src.eregister import database, station_readings
from src.eregister.exceptions import UploadCutOffError
from src.main import app
from src.organisations import push_agents
from src.organisations.config import organisations_settings
from src.organisations.models import (
    OrganisationStatus,
    PlatformOrganisation,
    PushAgentDevice,
)
from src.rate_limit import limiter
from src.utils.datetime import utc_now
from tests import test_eregister_public as public_tests
from tests.fuzz_deny import is_denied, operation_domains
from tests.organisations import test_push_agents as agents
from tests.utils.lock_waits import wait_until_blocked

register_db = public_tests.register_db
push_agents_on = agents.push_agents_on
BASE = "/api/v1/eregister/public/station-readings"
URL = f"{BASE}/AWS-1"
ROWS = text("SELECT * FROM station_readings ORDER BY tag")
type Reading = dict[str, Any]


@pytest.fixture
async def device(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    register_db: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> dict[str, Any]:
    monkeypatch.setattr(database, "get_engine", lambda: register_db.bind)
    headers, org = await agents._setup(db_async)
    issued = await agents._code(
        async_client, headers, org, purpose="station_readings", binding_id="AWS-1"
    )
    paired = await agents._pair(async_client, issued["code"])
    assert paired.status_code == 201
    return paired.json()


def _reading(**changes: object) -> Reading:
    return {
        "observed_at": datetime.now(UTC).isoformat(),
        "tag": "TEMP_1",
        "value": "007.50",
        "status": ["OK", "AUTO"],
        "raw": " TEMP_1 007.50 ",
        **changes,
    }


@pytest.fixture
def upload(async_client: httpx.AsyncClient, device: dict[str, Any]):
    async def send(*rows: Reading, url: str = URL) -> httpx.Response:
        return await async_client.post(
            url, headers=agents._bearer(device["device_token"]), json={"readings": rows}
        )

    return send


def _receipt(
    response: httpx.Response, stored: int, duplicates: int, conflicts: int
) -> datetime:
    assert response.status_code == 200, response.text
    body = response.json()
    received = datetime.fromisoformat(body.pop("received_at"))
    assert received.tzinfo is not None
    assert all(type(count) is int for count in body.values())
    assert body == {"stored": stored, "duplicates": duplicates, "conflicts": conflicts}
    return received


async def test_repeat_stores_once_preserves_text_and_counts_every_reading(
    upload,
    device,
    register_db: AsyncSession,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    arrivals = [
        datetime(2026, 12, 27, 12, 0, tzinfo=UTC),
        datetime(2026, 12, 27, 12, 5, tzinfo=UTC),
    ]
    clock = iter(arrivals)

    class Clock(datetime):
        @classmethod
        def now(cls, tz=UTC):
            return next(clock).astimezone(tz)

    monkeypatch.setattr(station_readings, "datetime", Clock)
    row = _reading()
    first = _receipt(await upload(row), 1, 0, 0)
    same = datetime.fromisoformat(row["observed_at"]).astimezone(
        timezone(timedelta(hours=-4))
    )
    again = _receipt(await upload({**row, "observed_at": same.isoformat()}), 0, 1, 0)
    [stored] = (await register_db.execute(ROWS)).mappings().all()
    assert [first, again] == arrivals
    assert stored["organisation_id"] == device["organisation_id"]
    assert stored["binding_id"] == "AWS-1"
    assert stored["device_id"] == device["device_id"]
    assert stored["received_at"] == first
    assert stored["observed_at"] == same
    assert stored["value"].encode() == b"007.50"
    assert stored["status"] == row["status"]
    assert stored["raw"] == row["raw"]
    count = await register_db.scalar(text("SELECT count(*) FROM register_observations"))
    assert count == 0
    stamp = await db_async.scalar(
        select(PushAgentDevice.last_upload_at).where(
            PushAgentDevice.id == device["device_id"]
        )
    )
    assert stamp == again.astimezone(UTC).replace(tzinfo=None)


async def test_conflicts_preserve_first_content_and_log_only_key_and_device(
    upload, device, register_db: AsyncSession, caplog: pytest.LogCaptureFixture
) -> None:
    row = _reading()
    _receipt(await upload(row), 1, 0, 0)
    caplog.clear()
    changed = await upload(
        {**row, "value": "008.50"}, {**row, "status": []}, {**row, "raw": "different"}
    )
    _receipt(changed, 0, 0, 3)
    [stored] = (await register_db.execute(ROWS)).mappings().all()
    for field in ("value", "status", "raw"):
        assert stored[field] == row[field]
    [line] = [r.getMessage() for r in caplog.records if "conflict" in r.getMessage()]
    for part in ("count=3", row["tag"], row["observed_at"], device["device_id"]):
        assert part in line
    for secret in ("007.50", "008.50", "different", device["device_token"]):
        assert secret not in caplog.text


async def test_two_organisations_may_use_the_same_station_id(
    upload, device, async_client, register_db, db_async
) -> None:
    headers, other = await agents._setup(db_async)
    issued = await agents._code(
        async_client, headers, other, purpose="station_readings", binding_id="AWS-1"
    )
    paired = (await agents._pair(async_client, issued["code"])).json()
    ours = _reading()
    theirs = {**ours, "value": "31.0", "raw": "TEMP_1 31.0"}

    async def upload_theirs() -> httpx.Response:
        return await async_client.post(
            URL,
            headers=agents._bearer(paired["device_token"]),
            json={"readings": [theirs]},
        )

    _receipt(await upload(ours), 1, 0, 0)
    _receipt(await upload_theirs(), 1, 0, 0)
    _receipt(await upload(ours), 0, 1, 0)
    _receipt(await upload_theirs(), 0, 1, 0)
    stored = (await register_db.execute(ROWS)).mappings().all()
    assert {row["organisation_id"]: row["value"] for row in stored} == {
        device["organisation_id"]: ours["value"],
        other.id: theirs["value"],
    }


async def test_a_replacement_device_recognises_what_the_old_one_sent(
    upload, device, async_client, register_db, db_async
) -> None:
    row = _reading()
    _receipt(await upload(row), 1, 0, 0)
    headers, _ = await agents._setup(db_async)
    org = await db_async.get(PlatformOrganisation, device["organisation_id"])
    issued = await agents._code(
        async_client, headers, org, purpose="station_readings", binding_id="AWS-1"
    )
    paired = (await agents._pair(async_client, issued["code"])).json()
    repeated = await async_client.post(
        URL, headers=agents._bearer(paired["device_token"]), json={"readings": [row]}
    )
    _receipt(repeated, 0, 1, 0)
    [stored] = (await register_db.execute(ROWS)).mappings().all()
    assert stored["device_id"] == device["device_id"]


async def test_first_occurrence_wins_within_one_call(upload, register_db) -> None:
    row = _reading()
    changed = {**row, "value": "0"}
    _receipt(await upload(row, changed, changed, row), 1, 1, 2)
    assert (await register_db.execute(ROWS)).one().value == "007.50"


async def test_concurrent_calls_in_reverse_order_store_each_row_once(
    upload, register_db: AsyncSession
) -> None:
    rows = [_reading(tag=f"T{i}") for i in range(12)]
    await register_db.execute(text("LOCK TABLE station_readings IN SHARE MODE"))
    async with asyncio.TaskGroup() as tasks:
        first = tasks.create_task(upload(*rows))
        second = tasks.create_task(upload(*reversed(rows)))
        await wait_until_blocked(
            count=2, session_factory=lambda: AsyncSession(register_db.bind)
        )
        await register_db.commit()
    responses = [first.result(), second.result()]
    for response in responses:
        stored = response.json()["stored"]
        _receipt(response, stored, len(rows) - stored, 0)
    assert sum(r.json()["stored"] for r in responses) == len(rows)
    assert len((await register_db.execute(ROWS)).all()) == len(rows)


async def _another_device(
    async_client: httpx.AsyncClient, db_async: AsyncSession, device: dict[str, Any]
) -> dict[str, Any]:
    """A second device of the same station."""
    headers, _ = await agents._setup(db_async)
    org = await db_async.get(PlatformOrganisation, device["organisation_id"])
    issued = await agents._code(
        async_client, headers, org, purpose="station_readings", binding_id="AWS-1"
    )
    return (await agents._pair(async_client, issued["code"])).json()


async def test_two_devices_that_send_in_reverse_order_do_not_block_each_other(
    upload, async_client, register_db: AsyncSession, db_async, device
) -> None:
    other = await _another_device(async_client, db_async, device)
    rows = [_reading(tag=f"T{i}") for i in range(9)]
    # Hold the middle key: whoever took the keys as they were sent would now have one
    # half each, and each would wait for the other's.
    held = {**rows[4], "observed_at": datetime.fromisoformat(rows[4]["observed_at"])}
    await register_db.execute(
        text(
            "INSERT INTO station_readings VALUES (:organisation, 'AWS-1', :observed_at,"
            " :tag, :value, :status, :raw, 'x', now())"
        ),
        {**held, "organisation": device["organisation_id"]},
    )
    async with asyncio.TaskGroup() as tasks:
        first = tasks.create_task(upload(*rows))
        second = tasks.create_task(
            async_client.post(
                URL,
                headers=agents._bearer(other["device_token"]),
                json={"readings": rows[::-1]},
            )
        )
        await wait_until_blocked(
            count=2, session_factory=lambda: AsyncSession(register_db.bind)
        )
        await register_db.rollback()
    answers = [first.result(), second.result()]
    assert [a.status_code for a in answers] == [200, 200]
    assert sorted(a.json()["stored"] for a in answers) == [0, len(rows)]


ALLOWANCE = text("SELECT day, stored_bytes FROM station_upload_allowance")


async def test_a_device_stores_no_more_than_its_daily_allowance(
    upload,
    async_client,
    register_db: AsyncSession,
    db_async,
    device,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    first, second, third = (_reading(tag=tag) for tag in ("A", "B", "C"))
    _receipt(await upload(first), 1, 0, 0)
    [(day, size)] = (await register_db.execute(ALLOWANCE)).all()
    assert day == datetime.now(UTC).date()
    assert 0 < size < 300
    # Repeats and conflicts store nothing, so they use nothing.
    _receipt(await upload(first, {**first, "value": "1"}), 0, 1, 1)
    await register_db.rollback()
    assert (await register_db.execute(ALLOWANCE)).one().stored_bytes == size

    monkeypatch.setattr(station_readings, "DAILY_BYTES", size + 1)
    assert "allowance" not in caplog.text
    _receipt(await upload(second), 1, 0, 0)
    assert caplog.text.count("Station upload allowance used") == 1
    refused = await upload(third)
    assert refused.status_code == 429
    assert refused.json() == {"detail": "This device has stored all it may today"}
    assert 0 < int(refused.headers["Retry-After"]) <= 24 * 60 * 60
    assert (await upload(first)).status_code == 429
    assert caplog.text.count("Station upload allowance used") == 1
    await register_db.rollback()
    assert [r.tag for r in (await register_db.execute(ROWS)).all()] == ["A", "B"]

    # Another device of the station has its own.
    other = await _another_device(async_client, db_async, device)
    answer = await async_client.post(
        URL, headers=agents._bearer(other["device_token"]), json={"readings": [third]}
    )
    _receipt(answer, 1, 0, 0)
    # A new day starts at nothing.
    await register_db.execute(text("UPDATE station_upload_allowance SET day = day - 1"))
    await register_db.commit()
    _receipt(await upload(_reading(tag="D")), 1, 0, 0)
    sizes = [r.stored_bytes for r in (await register_db.execute(ALLOWANCE)).all()]
    assert max(sizes) <= size


async def test_overlapping_uploads_of_a_device_are_all_counted(
    upload, register_db: AsyncSession
) -> None:
    _receipt(await upload(_reading(tag="T0")), 1, 0, 0)
    one = (await register_db.execute(ALLOWANCE)).one().stored_bytes
    await register_db.rollback()
    await register_db.execute(text("LOCK TABLE station_readings IN SHARE MODE"))
    async with asyncio.TaskGroup() as tasks:
        for tag in ("T1", "T2"):
            tasks.create_task(upload(_reading(tag=tag)))
        await wait_until_blocked(
            count=2, session_factory=lambda: AsyncSession(register_db.bind)
        )
        await register_db.commit()
    assert (await register_db.execute(ALLOWANCE)).one().stored_bytes == 3 * one


async def test_an_upload_that_waited_past_midnight_keeps_the_newer_day(
    upload, register_db: AsyncSession
) -> None:
    _receipt(await upload(_reading(tag="T0")), 1, 0, 0)
    (day, one) = (await register_db.execute(ALLOWANCE)).one()
    # Another upload of the device has already counted on the next day.
    await register_db.execute(text("UPDATE station_upload_allowance SET day = day + 1"))
    await register_db.commit()
    _receipt(await upload(_reading(tag="T1")), 1, 0, 0)
    kept = (await register_db.execute(ALLOWANCE)).one()
    assert kept.day == day + timedelta(days=1)
    assert kept.stored_bytes == 2 * one


async def test_an_upload_that_is_cut_off_is_no_server_error() -> None:
    """A real client is gone by then, so the request is played to the app itself."""
    messages = iter(
        [
            {"type": "http.request", "body": b'{"rea', "more_body": True},
            {"type": "http.disconnect"},
        ]
    )

    async def receive() -> dict[str, Any]:
        return next(messages)

    request = Request({"type": "http", "method": "POST", "headers": []}, receive)
    with pytest.raises(UploadCutOffError) as refused:
        await station_readings.read_batch(request)
    assert refused.value.status_code == 408


async def test_an_older_receipt_does_not_replace_a_newer_one(
    device, db_async: AsyncSession
) -> None:
    newer = datetime(2026, 12, 27, 12, 5, tzinfo=UTC)
    for received_at in (newer, newer - timedelta(minutes=5)):
        await push_agents.record_upload(db_async, device["device_id"], received_at)
    stamp = await db_async.scalar(
        select(PushAgentDevice.last_upload_at).where(
            PushAgentDevice.id == device["device_id"]
        )
    )
    assert stamp == newer.replace(tzinfo=None)


async def test_other_station_and_disabled_feature_give_the_same_404(
    upload, register_db, monkeypatch: pytest.MonkeyPatch
) -> None:
    known = await upload(_reading(), url=f"{BASE}/78958")
    unknown = await upload(_reading(), url=f"{BASE}/missing")
    monkeypatch.setattr(organisations_settings, "ORG_PUSH_AGENTS_ENABLED", False)
    disabled = await upload(_reading())
    assert known.status_code == unknown.status_code == disabled.status_code == 404
    assert known.json() == unknown.json() == disabled.json()
    assert not (await register_db.execute(ROWS)).all()


async def test_unbound_device_and_suspended_organisation_are_forbidden(
    upload, device, async_client, register_db, db_async
) -> None:
    headers, org = await agents._setup(db_async)
    unbound = await agents._paired(async_client, headers, org)
    response = await async_client.post(
        URL,
        headers=agents._bearer(unbound["device_token"]),
        json={"readings": [_reading()]},
    )
    assert response.status_code == 403
    await db_async.execute(
        update(PlatformOrganisation)
        .where(PlatformOrganisation.id == device["organisation_id"])
        .values(status=OrganisationStatus.SUSPENDED.value)
    )
    await db_async.commit()
    assert (await upload(_reading())).status_code == 403
    assert not (await register_db.execute(ROWS)).all()


@pytest.mark.parametrize("field", ["revoked_at", "expires_at"])
async def test_revoked_or_expired_device_cannot_store_even_on_retry(
    upload, device, register_db, db_async, field: str
) -> None:
    row = _reading()
    _receipt(await upload(row), 1, 0, 0)
    await db_async.execute(
        update(PushAgentDevice)
        .where(PushAgentDevice.id == device["device_id"])
        .values({field: utc_now() - timedelta(seconds=1)})
    )
    await db_async.commit()
    assert (await upload(row)).status_code == 401
    assert (await upload(_reading(tag="NEW"))).status_code == 401
    assert (await register_db.execute(ROWS)).one().tag == row["tag"]


@pytest.mark.parametrize(
    ("change", "status"), [("revoked_at", 401), ("expires_at", 401), ("suspended", 403)]
)
async def test_a_device_removed_while_its_body_is_sent_stores_nothing(
    async_client, device, register_db, db_async, change: str, status: int
) -> None:
    payload = json.dumps({"readings": [_reading()]}).encode()
    changed = []

    async def body() -> AsyncIterator[bytes]:
        # The token has been accepted by the time the first byte is asked for.
        yield payload[:10]
        if change == "suspended":
            statement = (
                update(PlatformOrganisation)
                .where(PlatformOrganisation.id == device["organisation_id"])
                .values(status=OrganisationStatus.SUSPENDED.value)
            )
        else:
            statement = (
                update(PushAgentDevice)
                .where(PushAgentDevice.id == device["device_id"])
                .values({change: utc_now() - timedelta(seconds=1)})
            )
        await db_async.execute(statement)
        await db_async.commit()
        changed.append(change)
        yield payload[10:]

    response = await async_client.post(
        URL, content=body(), headers=agents._bearer(device["device_token"])
    )
    assert changed == [change]
    assert response.status_code == status, response.text
    assert not (await register_db.execute(ROWS)).all()


async def test_a_device_removed_while_its_batch_waits_stores_nothing(
    upload, device, register_db, db_async, monkeypatch: pytest.MonkeyPatch
) -> None:
    store = station_readings.store

    async def slow(*args: Any) -> Any:
        receipt = await store(*args)
        await db_async.execute(
            update(PushAgentDevice)
            .where(PushAgentDevice.id == device["device_id"])
            .values(revoked_at=utc_now())
        )
        await db_async.commit()
        return receipt

    monkeypatch.setattr(station_readings, "store", slow)
    assert (await upload(_reading())).status_code == 401
    assert not (await register_db.execute(ROWS)).all()


async def test_a_station_out_of_use_stores_nothing_until_it_is_back(
    upload, register_db
) -> None:
    await register_db.execute(
        text(
            "INSERT INTO observations.stations"
            " (station_id, name, source_kind, schedule, manual_hours_utc, active)"
            " VALUES ('AWS-1', 'Test', 'automatic', 'automatic', '{}', false)"
        )
    )
    await register_db.commit()
    refused = await upload(_reading())
    assert refused.status_code == 403, refused.text
    assert "out of use" in refused.json()["detail"]
    assert not (await register_db.execute(ROWS)).all()
    await register_db.execute(text("UPDATE observations.stations SET active = true"))
    await register_db.commit()
    _receipt(await upload(_reading()), 1, 0, 0)


async def test_only_device_tokens_work_and_they_cannot_access_staff_or_me_routes(
    async_client, register_db, device, normal_user_token_headers_async
) -> None:
    token = device["device_token"]
    for headers in (
        {},
        normal_user_token_headers_async,
        agents._bearer("bk_00000000_unknown"),
        agents._bearer("bdt_00000000_unknown"),
        {"Authorization": f"Basic {token}"},
    ):
        response = await async_client.post(
            URL, headers=headers, json={"readings": [_reading()]}
        )
        assert response.status_code == 401
    assert not (await register_db.execute(ROWS)).all()
    for path in ("/api/v1/eregister/stations", agents.DEVICES, "/api/v1/auth/users/me"):
        response = await async_client.get(path, headers=agents._bearer(token))
        assert response.status_code == 401, path


async def test_one_bad_reading_refuses_the_whole_batch_and_can_be_isolated(
    upload, register_db
) -> None:
    now = datetime.now(UTC)
    good = _reading()
    assert (await upload()).status_code == 422
    for bad in (
        _reading(observed_at=now.replace(tzinfo=None).isoformat()),
        _reading(observed_at=int(now.timestamp())),
        _reading(observed_at=f"{now:%Y-%m-%dT%H:%M:%S}.1234567Z"),
        _reading(observed_at=f"{now - timedelta(hours=4):%Y-%m-%dT%H:%M:%S}-03:60"),
        _reading(observed_at=f"{now:%Y-%m-%dT%H%M%S}1234567Z"),
        _reading(observed_at=f"{now:%Y-%m-%dT%H%M%S}1234568Z"),
        _reading(observed_at=f"{now:%G-W%V-%uT%H:%M:%S}Z"),
        _reading(observed_at=f"{now:%Y-%m-%dT%H:%M:%S}+00:00:30"),
        _reading(tag=""),
        _reading(tag="A" * 17),
        _reading(tag="a-b"),
        _reading(value=7.5),
        _reading(value="x" * 257),
        _reading(raw="x" * 2049),
        _reading(status=["bad\x00"]),
        _reading(value="\x00"),
        _reading(extra=True),
    ):
        assert (await upload(good, bad)).status_code == 422
        assert (await upload(bad)).status_code == 422
    assert not (await register_db.execute(ROWS)).all()
    _receipt(await upload(good), 1, 0, 0)


@pytest.mark.parametrize(
    ("offset", "error_type"),
    [
        (timedelta(days=-91), "reading_too_old"),
        (timedelta(minutes=11), "reading_too_early"),
    ],
)
async def test_upload_time_errors_identify_the_reading(
    upload, offset: timedelta, error_type: str
) -> None:
    observed_at = (datetime.now(UTC) + offset).isoformat()
    response = await upload(_reading(), _reading(observed_at=observed_at))
    assert response.status_code == 422
    [error] = response.json()["errors"]
    assert error["type"] == error_type
    assert error["loc"] == ["body", "readings", 1, "observed_at"]


async def test_count_and_stream_size_are_bounded_before_row_validation(
    upload, register_db, async_client, device
) -> None:
    rows = [_reading(tag=f"T{i}") for i in range(500)]
    assert (await upload(*rows, rows[0])).status_code == 413
    assert (await upload(*rows, {})).status_code == 413
    headers = agents._bearer(device["device_token"])
    payload = json.dumps({"readings": rows}).encode().ljust(256 * 1024)

    async def chunks() -> AsyncIterator[bytes]:
        yield payload
        yield b"!"

    for content in (payload + b"!", chunks()):
        response = await async_client.post(URL, content=content, headers=headers)
        assert response.status_code == 413
    assert not (await register_db.execute(ROWS)).all()
    _receipt(await async_client.post(URL, headers=headers, content=payload), 500, 0, 0)
    _receipt(await upload(*rows), 0, 500, 0)


async def test_register_commit_failure_neither_acknowledges_nor_stamps_the_batch(
    upload, register_db, db_async, device
) -> None:
    @event.listens_for(register_db.bind.sync_engine, "commit", once=True)
    def fail_commit(_connection: object) -> None:
        raise ConnectionError

    rows = [_reading(tag="A"), _reading(tag="B")]
    assert (await upload(*rows)).status_code == 503
    assert not (await register_db.execute(ROWS)).all()
    stamp = await db_async.scalar(
        select(PushAgentDevice.last_upload_at).where(
            PushAgentDevice.id == device["device_id"]
        )
    )
    assert stamp is None
    _receipt(await upload(*rows), 2, 0, 0)


async def test_failed_upload_stamp_still_acknowledges_committed_readings(
    upload, register_db, monkeypatch: pytest.MonkeyPatch
) -> None:
    visible = []

    async def fail(*_args: object, **_kwargs: object) -> None:
        visible.extend((await register_db.execute(ROWS)).all())
        raise OSError("unavailable")

    monkeypatch.setattr(push_agents, "record_upload", fail)
    _receipt(await upload(_reading()), 1, 0, 0)
    [stored] = visible
    assert stored.value == "007.50"


async def test_unavailable_databases_are_retryable(
    upload, register_db, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def unavailable(*_args: object, **_kwargs: object) -> None:
        raise TimeoutError

    def cannot_open() -> None:
        raise ConnectionError

    with monkeypatch.context() as patch:
        patch.setattr(push_agents, "authenticate", unavailable)
        assert (await upload(_reading())).status_code == 503
    with monkeypatch.context() as patch:
        patch.setattr(push_agents, "require_still_active", unavailable)
        assert (await upload(_reading())).status_code == 503
    monkeypatch.setattr(database, "create_session", cannot_open)
    assert (await upload(_reading())).status_code == 503
    monkeypatch.setattr(database, "create_session", lambda: None)
    assert (await upload(_reading())).status_code == 503
    assert not (await register_db.execute(ROWS)).all()


async def test_device_can_split_a_backlog_before_rate_limit_with_retry_after(
    upload, monkeypatch: pytest.MonkeyPatch, patch_limiter_hit: Callable[..., None]
) -> None:
    monkeypatch.setattr(limiter, "enabled", True)
    patch_limiter_hit(agents._counting_hit())
    row = _reading()
    for _ in range(30):
        assert (await upload(row)).status_code == 200
    limited = await upload(row)
    assert limited.status_code == 429
    assert int(limited.headers["Retry-After"]) > 0


async def test_each_normal_form_of_a_time_is_stored_as_its_instant(
    upload, register_db: AsyncSession
) -> None:
    now = datetime.now(UTC).replace(microsecond=123456)
    here = now.astimezone(timezone(timedelta(hours=-4)))
    forms = {
        "T1": (f"{now:%Y-%m-%dT%H:%M:%S}Z", now.replace(microsecond=0)),
        "T2": (f"{now:%Y-%m-%dT%H:%M:%S}.5Z", now.replace(microsecond=500000)),
        "T3": (f"{now:%Y-%m-%dT%H:%M:%S.%f}Z", now),
        # What the station program sends.
        "T4": (now.isoformat(), now),
        "T5": (here.isoformat(), now),
        "T6": (here.replace(microsecond=0).isoformat(), now.replace(microsecond=0)),
    }
    rows = [_reading(tag=tag, observed_at=text) for tag, (text, _) in forms.items()]
    _receipt(await upload(*rows), len(forms), 0, 0)
    stored = (await register_db.execute(ROWS)).mappings().all()
    assert {row["tag"]: row["observed_at"] for row in stored} == {
        tag: instant for tag, (_, instant) in forms.items()
    }


async def test_uploads_and_heartbeats_go_on_when_the_counter_is_unreachable(
    upload,
    device,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
    patch_limiter_hit: Callable[..., None],
) -> None:
    def unreachable(*_args: object, **_kwargs: object) -> bool:
        raise ConnectionError("counter is down")

    monkeypatch.setattr(limiter, "enabled", True)
    patch_limiter_hit(unreachable)
    _receipt(await upload(_reading()), 1, 0, 0)
    beat = await async_client.post(
        agents.HEARTBEAT, headers=agents._bearer(device["device_token"]), json={}
    )
    assert beat.status_code == 200


def test_schema_documents_the_device_and_batch_and_allows_write_fuzz() -> None:
    path = f"{BASE}/{{binding_id}}"
    spec = app.openapi()
    post = spec["paths"][path]["post"]
    assert post["security"] == [{"PushAgentDevice": []}]
    schema = post["requestBody"]["content"]["application/json"]["schema"]
    batch = spec["components"]["schemas"][schema["$ref"].split("/")[-1]]
    assert batch["properties"]["readings"]["maxItems"] == 500
    assert not is_denied("POST", path, operation_domains(app))


def test_station_readings_migration_up_down_up(fresh_weather_engine: Engine) -> None:
    config = Config(str(public_tests.ROOT / "src/eregister/alembic.ini"))
    config.attributes["expected_database"] = fresh_weather_engine.url.database
    exists = text("SELECT to_regclass('station_readings') IS NOT NULL")
    allowance = text("SELECT to_regclass('station_upload_allowance') IS NOT NULL")
    with fresh_weather_engine.begin() as connection:
        config.attributes["connection"] = connection
        command.upgrade(config, "eregister_0017")
        assert connection.scalar(exists)
        with connection.begin_nested() as kept:
            connection.execute(
                text(
                    "INSERT INTO station_readings VALUES"
                    " ('org', 'AWS-1', now(), 'T', '1', '{}', 'T 1', 'device', now())"
                )
            )
            with pytest.raises(RuntimeError, match="would be lost"):
                command.downgrade(config, "eregister_0016")
            kept.rollback()
        command.downgrade(config, "eregister_0016")
        assert not connection.scalar(exists)
        command.upgrade(config, "eregister_0017")
        assert connection.scalar(exists)
        assert not connection.scalar(allowance)
        command.upgrade(config, "eregister_0018")
        assert connection.scalar(allowance)
        command.downgrade(config, "eregister_0017")
        assert not connection.scalar(allowance)
        assert connection.scalar(exists)
