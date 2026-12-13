"""Scans exports built in the worker and fetched by a short-lived link (#3061).

The streaming route stays; a large event asks for a job instead. The job's file is
byte for byte the streaming export, the status route hands out a presigned link that
lives five minutes at most, and the file is deleted after an hour.
"""

import uuid
from collections.abc import Iterator
from datetime import timedelta
from typing import Any
from urllib.parse import parse_qs, urlparse

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.storage import service as storage
from src.storage.config import StorageConfig
from src.storage.service import StorageService
from src.ticketing import analytics as analytics_module
from src.ticketing import constants, scan_exports, transitions
from src.ticketing.jobs import build_scan_exports
from src.ticketing.models import TicketingScanExport
from src.utils.datetime import utc_now

from .org_support import ORG, _org_header, _organiser, _sign_in
from .test_scans_export import GOLDEN, _golden_log, _headers, _plain_log

pytestmark = pytest.mark.usefixtures("db_async")


class FakeStore(StorageService):
    """Real signing, in-memory objects."""

    def __init__(self) -> None:
        super().__init__(
            StorageConfig(
                STORAGE_ENDPOINT_URL="https://nyc3.digitaloceanspaces.com",
                STORAGE_REGION="nyc3",
                STORAGE_BUCKET="test-space",
                STORAGE_ACCESS_KEY_ID="AKIATESTKEY",
                STORAGE_SECRET_ACCESS_KEY="secretdummy",
            )
        )
        self.objects: dict[str, bytes] = {}
        self.deleted: list[str] = []
        self.fail_put: Exception | None = None
        self.fail_delete = False

    def put_object(self, key: str, data: bytes, **_kwargs: object) -> None:
        if self.fail_put is not None:
            raise self.fail_put
        self.objects[key] = data

    def delete_object(self, key: str) -> None:
        if self.fail_delete:
            raise RuntimeError("storage down")
        self.deleted.append(key)
        self.objects.pop(key, None)


@pytest.fixture(autouse=True)
def store(monkeypatch: pytest.MonkeyPatch) -> Iterator[FakeStore]:
    fake = FakeStore()
    monkeypatch.setattr(storage, "storage_service", fake)
    return fake


def _collection(event: Any) -> str:
    return f"{ORG}/events/{event.id}/scans/exports"


async def _request(
    client: httpx.AsyncClient, event: Any, headers: dict[str, str]
) -> httpx.Response:
    return await client.post(_collection(event), headers=headers)


async def _read(
    client: httpx.AsyncClient, event: Any, export_id: str, headers: dict[str, str]
) -> httpx.Response:
    return await client.get(f"{_collection(event)}/{export_id}", headers=headers)


async def test_a_request_queues_a_job_and_hands_back_no_link_yet(
    async_client: httpx.AsyncClient, db_async: AsyncSession, world: dict[str, Any]
) -> None:
    await _golden_log(db_async, world["ev_a"])
    headers = await _headers(db_async, world["org_a"])

    response = await _request(async_client, world["ev_a"], headers)

    assert response.status_code == 202
    assert response.headers["cache-control"] == "no-store"
    body = response.json()
    assert body["status"] == "queued"
    assert body["download_url"] is None
    assert body["event_id"] == str(world["ev_a"].id)
    polled = await _read(async_client, world["ev_a"], body["id"], headers)
    assert polled.json()["status"] == "queued"


async def test_the_built_file_is_the_streaming_export_without_its_end_line(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    world: dict[str, Any],
    store: FakeStore,
) -> None:
    await _golden_log(db_async, world["ev_a"])
    headers = await _headers(db_async, world["org_a"])
    streamed = await async_client.get(
        f"{ORG}/events/{world['ev_a'].id}/scans/export", headers=headers
    )
    queued = (await _request(async_client, world["ev_a"], headers)).json()

    assert await build_scan_exports({}) == 1

    ready = (await _read(async_client, world["ev_a"], queued["id"], headers)).json()
    assert ready["status"] == "ready"
    assert ready["row_count"] == 8
    key = scan_exports.object_key(world["org_a"].id, uuid.UUID(queued["id"]))
    trailer = analytics_module.end_marker(8)
    assert streamed.content == GOLDEN.encode()
    assert streamed.text.endswith(trailer)
    assert store.objects[key] == GOLDEN.removesuffix(trailer).encode()
    assert analytics_module.END_MARKER_PREFIX.encode() not in store.objects[key]
    assert key in ready["download_url"]
    assert key.startswith(f"ticketing/scan-exports/{world['org_a'].id}/")
    query = parse_qs(urlparse(ready["download_url"]).query)
    assert "attachment" in query["response-content-disposition"][0]
    assert ".csv" in query["response-content-disposition"][0]


async def test_a_second_request_for_a_waiting_event_returns_the_same_export(
    async_client: httpx.AsyncClient, db_async: AsyncSession, world: dict[str, Any]
) -> None:
    headers = await _headers(db_async, world["org_a"])

    first = (await _request(async_client, world["ev_a"], headers)).json()
    second = (await _request(async_client, world["ev_a"], headers)).json()

    assert first["id"] == second["id"]


async def test_a_third_waiting_export_of_one_organiser_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession, world: dict[str, Any]
) -> None:
    from .org_support import _event

    headers = await _headers(db_async, world["org_a"])
    events = [world["ev_a"]] + [
        await _event(db_async, f"Extra {n}", world["org_a"]) for n in range(2)
    ]

    codes = [
        (await _request(async_client, event, headers)).status_code for event in events
    ]

    assert codes == [202, 202, 429]


async def test_an_event_over_the_row_cap_is_refused_before_any_job(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    world: dict[str, Any],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    await _plain_log(db_async, world["ev_a"], 3)
    monkeypatch.setattr(analytics_module, "EXPORT_MAX_ROWS", 2)
    headers = await _headers(db_async, world["org_a"])

    response = await _request(async_client, world["ev_a"], headers)

    assert response.status_code == 413


async def test_without_storage_a_request_is_503_and_queues_nothing(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    world: dict[str, Any],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(storage, "storage_service", StorageService(StorageConfig()))
    headers = await _headers(db_async, world["org_a"])

    response = await _request(async_client, world["ev_a"], headers)

    assert response.status_code == 503
    assert await build_scan_exports({}) == 0


async def test_only_the_owning_organisation_reaches_an_export(
    async_client: httpx.AsyncClient, db_async: AsyncSession, world: dict[str, Any]
) -> None:
    await _golden_log(db_async, world["ev_a"])
    mine = await _headers(db_async, world["org_a"])
    theirs = await _headers(db_async, world["org_b"])
    queued = (await _request(async_client, world["ev_a"], mine)).json()
    await build_scan_exports({})

    foreign_event = await _request(async_client, world["ev_a"], theirs)
    foreign_read = await _read(async_client, world["ev_a"], queued["id"], theirs)
    # Their own event, my export id.
    crossed = await _read(async_client, world["ev_b"], queued["id"], theirs)
    # My organisation's header on their event.
    wrong_event = await _read(async_client, world["ev_b"], queued["id"], mine)

    assert foreign_event.status_code == 404
    assert foreign_read.status_code == 404
    assert crossed.status_code == 404
    assert wrong_event.status_code == 404
    assert "download_url" not in foreign_read.text


async def test_the_same_key_as_the_streaming_export_is_needed(
    async_client: httpx.AsyncClient, db_async: AsyncSession, world: dict[str, Any]
) -> None:
    member = await _organiser(db_async, world["org_a"], None)
    no_key = {**await _sign_in(db_async, member), **_org_header(world["org_a"])}

    signed_out = await _request(async_client, world["ev_a"], {})
    without_key = await _request(async_client, world["ev_a"], no_key)
    read_without_key = await _read(
        async_client, world["ev_a"], str(uuid.uuid4()), no_key
    )

    assert signed_out.status_code == 401
    assert without_key.status_code == 403
    assert read_without_key.status_code == 403


async def test_the_link_lives_five_minutes_and_the_file_an_hour(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    world: dict[str, Any],
) -> None:
    await _golden_log(db_async, world["ev_a"])
    headers = await _headers(db_async, world["org_a"])
    queued = (await _request(async_client, world["ev_a"], headers)).json()
    await build_scan_exports({})

    ready = (await _read(async_client, world["ev_a"], queued["id"], headers)).json()

    assert ready["download_url_expires_in"] == constants.SCAN_EXPORT_LINK_SECONDS
    query = parse_qs(urlparse(ready["download_url"]).query)
    assert query["X-Amz-Expires"] == [str(constants.SCAN_EXPORT_LINK_SECONDS)]
    row = await db_async.get(TicketingScanExport, uuid.UUID(queued["id"]))
    await db_async.refresh(row)
    assert row is not None
    assert row.expires_at is not None
    assert row.expires_at - utc_now() <= constants.SCAN_EXPORT_FILE_TTL + timedelta(
        seconds=5
    )


async def test_a_link_is_never_longer_than_the_file_that_remains(
    world: dict[str, Any],
) -> None:
    now = utc_now()
    export = TicketingScanExport(
        id=uuid.uuid4(),
        created_at=now,
        event_id=world["ev_a"].id,
        organisation_id=world["org_a"].id,
        requested_by=uuid.uuid4(),
        status="ready",
        object_key="ticketing/scan-exports/x/y.csv",
        row_count=1,
        expires_at=now + timedelta(seconds=40),
    )

    soon = scan_exports.export_view(export, world["ev_a"], now=now)
    past = scan_exports.export_view(
        export, world["ev_a"], now=now + timedelta(seconds=41)
    )

    assert soon.download_url_expires_in == 40
    assert past.status == constants.TicketingScanExportStatus.EXPIRED
    assert past.download_url is None
    assert past.row_count is None


async def test_the_sweep_deletes_an_expired_file_and_marks_the_export(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    world: dict[str, Any],
    store: FakeStore,
) -> None:
    await _golden_log(db_async, world["ev_a"])
    headers = await _headers(db_async, world["org_a"])
    queued = (await _request(async_client, world["ev_a"], headers)).json()
    await build_scan_exports({})
    key = scan_exports.object_key(world["org_a"].id, uuid.UUID(queued["id"]))
    assert key in store.objects

    assert await scan_exports.expire_files() == 0
    assert key in store.objects
    later = utc_now() + constants.SCAN_EXPORT_FILE_TTL + timedelta(minutes=1)
    assert await scan_exports.expire_files(now=later) == 1

    assert key not in store.objects
    gone = (await _read(async_client, world["ev_a"], queued["id"], headers)).json()
    assert gone["status"] == "expired"
    assert gone["download_url"] is None


async def test_a_file_that_cannot_be_deleted_is_tried_again_and_offers_no_link(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    world: dict[str, Any],
    store: FakeStore,
) -> None:
    headers = await _headers(db_async, world["org_a"])
    queued = (await _request(async_client, world["ev_a"], headers)).json()
    await build_scan_exports({})
    later = utc_now() + constants.SCAN_EXPORT_FILE_TTL + timedelta(minutes=1)
    store.fail_delete = True

    assert await scan_exports.expire_files(now=later) == 0

    store.fail_delete = False
    assert await scan_exports.expire_files(now=later) == 1
    assert (await _read(async_client, world["ev_a"], queued["id"], headers)).json()[
        "status"
    ] == "expired"


async def test_a_file_cut_short_fails_the_export_and_stores_nothing(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    world: dict[str, Any],
    store: FakeStore,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    await _plain_log(db_async, world["ev_a"], 3)
    headers = await _headers(db_async, world["org_a"])
    queued = (await _request(async_client, world["ev_a"], headers)).json()
    # The log outgrows the cap between the request and the build.
    monkeypatch.setattr(analytics_module, "EXPORT_MAX_ROWS", 2)

    await build_scan_exports({})

    body = (await _read(async_client, world["ev_a"], queued["id"], headers)).json()
    assert body["status"] == "failed"
    assert body["failure"] == "incomplete"
    assert body["download_url"] is None
    assert store.objects == {}


async def test_a_storage_failure_fails_the_export_without_leaking_the_error(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    world: dict[str, Any],
    store: FakeStore,
    caplog: pytest.LogCaptureFixture,
) -> None:
    await _golden_log(db_async, world["ev_a"])
    headers = await _headers(db_async, world["org_a"])
    queued = (await _request(async_client, world["ev_a"], headers)).json()
    store.fail_put = RuntimeError("secret-detail 001 printed number")

    await build_scan_exports({})

    body = (await _read(async_client, world["ev_a"], queued["id"], headers)).json()
    assert body["status"] == "failed"
    assert body["failure"] == "storage"
    assert "secret-detail" not in caplog.text
    assert "RuntimeError" in caplog.text


async def test_an_unexpected_error_in_the_build_fails_the_export(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    world: dict[str, Any],
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    headers = await _headers(db_async, world["org_a"])
    queued = (await _request(async_client, world["ev_a"], headers)).json()

    async def broken(_event_id: uuid.UUID) -> Any:
        raise ValueError("secret-detail")
        yield ""

    monkeypatch.setattr(analytics_module, "stream_scans_csv", broken)

    await build_scan_exports({})

    body = (await _read(async_client, world["ev_a"], queued["id"], headers)).json()
    assert (body["status"], body["failure"]) == ("failed", "unexpected")
    assert "secret-detail" not in caplog.text


async def test_a_build_lost_with_its_worker_is_failed_not_retried(
    async_client: httpx.AsyncClient, db_async: AsyncSession, world: dict[str, Any]
) -> None:
    headers = await _headers(db_async, world["org_a"])
    queued = (await _request(async_client, world["ev_a"], headers)).json()
    row = await db_async.get(TicketingScanExport, uuid.UUID(queued["id"]))
    assert row is not None
    transitions.move_export(row, constants.TicketingScanExportStatus.BUILDING)
    await db_async.commit()

    assert await scan_exports.fail_stale() == 0
    later = utc_now() + constants.SCAN_EXPORT_STALE_AFTER + timedelta(minutes=1)
    assert await scan_exports.fail_stale(now=later) == 1

    body = (await _read(async_client, world["ev_a"], queued["id"], headers)).json()
    assert (body["status"], body["failure"]) == ("failed", "interrupted")


async def test_the_worker_builds_one_export_a_run_oldest_first(
    async_client: httpx.AsyncClient, db_async: AsyncSession, world: dict[str, Any]
) -> None:
    from .org_support import _event

    headers = await _headers(db_async, world["org_a"])
    second_event = await _event(db_async, "Second", world["org_a"])
    first = (await _request(async_client, world["ev_a"], headers)).json()
    second = (await _request(async_client, second_event, headers)).json()

    assert await build_scan_exports({}) == 1
    after_one = [
        (await _read(async_client, event, body["id"], headers)).json()["status"]
        for event, body in ((world["ev_a"], first), (second_event, second))
    ]
    assert await build_scan_exports({}) == 1
    assert await build_scan_exports({}) == 0

    assert after_one == ["ready", "queued"]


def test_a_ready_export_can_only_expire_and_a_failed_one_is_final() -> None:
    export = TicketingScanExport(status="ready")
    transitions.move_export(export, constants.TicketingScanExportStatus.EXPIRED)
    for target in constants.TicketingScanExportStatus:
        with pytest.raises(Exception, match="cannot move"):
            transitions.move_export(export, target)
    failed = TicketingScanExport(status="failed")
    with pytest.raises(Exception, match="cannot move"):
        transitions.move_export(failed, constants.TicketingScanExportStatus.READY)


async def test_a_run_while_a_build_is_running_does_nothing(
    async_client: httpx.AsyncClient, db_async: AsyncSession, world: dict[str, Any]
) -> None:
    from .org_support import _event

    headers = await _headers(db_async, world["org_a"])
    second_event = await _event(db_async, "Second", world["org_a"])
    running = (await _request(async_client, world["ev_a"], headers)).json()
    waiting = (await _request(async_client, second_event, headers)).json()
    row = await db_async.get(TicketingScanExport, uuid.UUID(running["id"]))
    assert row is not None
    transitions.move_export(row, constants.TicketingScanExportStatus.BUILDING)
    await db_async.commit()

    assert await build_scan_exports({}) == 0
    still = (await _read(async_client, second_event, waiting["id"], headers)).json()
    assert still["status"] == "queued"

    # A build that is stuck no longer blocks the queue.
    later = utc_now() + constants.SCAN_EXPORT_STALE_AFTER + timedelta(minutes=1)
    claim = await scan_exports._claim_next(now=later)
    assert claim is not None
    assert str(claim.export_id) == waiting["id"]


async def test_one_organisation_may_have_three_exports_waiting(
    async_client: httpx.AsyncClient, db_async: AsyncSession, world: dict[str, Any]
) -> None:
    from .org_support import _event

    first = await _headers(db_async, world["org_a"])
    second = await _headers(db_async, world["org_a"])
    events = [world["ev_a"]] + [
        await _event(db_async, f"Extra {n}", world["org_a"]) for n in range(3)
    ]

    codes = [
        (await _request(async_client, events[0], first)).status_code,
        (await _request(async_client, events[1], first)).status_code,
        (await _request(async_client, events[2], second)).status_code,
        (await _request(async_client, events[3], second)).status_code,
    ]

    assert codes == [202, 202, 202, 429]


async def test_a_file_left_by_a_dead_build_is_swept(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    world: dict[str, Any],
    store: FakeStore,
) -> None:
    headers = await _headers(db_async, world["org_a"])
    queued = (await _request(async_client, world["ev_a"], headers)).json()
    claim = await scan_exports._claim_next()
    assert claim is not None
    # The job uploads, then dies before the row reaches ready.
    key = scan_exports.object_key(world["org_a"].id, uuid.UUID(queued["id"]))
    store.objects[key] = b"half a story"
    later = utc_now() + constants.SCAN_EXPORT_STALE_AFTER + timedelta(minutes=1)

    assert await scan_exports.fail_stale(now=later) == 1
    await scan_exports.expire_files(now=later)

    assert key not in store.objects
    body = (await _read(async_client, world["ev_a"], queued["id"], headers)).json()
    assert body["status"] == "failed"
