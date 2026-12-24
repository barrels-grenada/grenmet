"""Completion of a presigned upload: the row lock, and the original key deleted only
after the commit (#1679 review). Uses the byte-keeping store from test_booking_logo.
"""

import asyncio
import threading
import uuid
from collections.abc import Iterator

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.database import async_session_factory
from src.organisations.models import MembershipRole
from src.storage import service as storage
from src.storage import uploads
from src.storage.models import OrgUpload
from tests.factories import make_user
from tests.organisations.support import headers_for, make_org
from tests.storage.test_booking_logo import ByteStore, _jpeg_with_location, _upload

UPLOADS = "/api/v1/storage/uploads"


@pytest.fixture
def byte_store(monkeypatch: pytest.MonkeyPatch) -> Iterator[ByteStore]:
    """The byte-keeping store from test_booking_logo, installed for this module."""
    fake = ByteStore()
    monkeypatch.setattr(storage, "storage_service", fake)
    return fake


async def _bookings_owner(db: AsyncSession, name: str):
    owner = await make_user(db)
    org = await make_org(
        db, name, members=((owner, MembershipRole.OWNER),), apps=("bookings",)
    )
    return owner, org


async def test_two_concurrent_completions_write_one_served_copy(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    byte_store: ByteStore,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Two completions at the same moment: one copy is kept and served. The one that
    settles second removes its own copy (#2842); both answer 200 and complete."""
    owner, org = await _bookings_owner(db_async, "Race Co")
    headers = headers_for(owner, org.id)
    upload_id, _ = await _upload(
        async_client, byte_store, headers, _jpeg_with_location()
    )
    served_writes: list[str] = []
    real_put = byte_store.put_object

    def counting_put(key: str, data: bytes, *, content_type: str | None = None) -> None:
        served_writes.append(key)
        real_put(key, data, content_type=content_type)

    monkeypatch.setattr(byte_store, "put_object", counting_put)
    first, second = await asyncio.gather(
        async_client.post(f"{UPLOADS}/{upload_id}/complete", headers=headers),
        async_client.post(f"{UPLOADS}/{upload_id}/complete", headers=headers),
    )

    assert (first.status_code, second.status_code) == (200, 200)
    assert first.json()["status"] == second.json()["status"] == "complete"
    assert 1 <= len(served_writes) <= 2
    async with async_session_factory() as fresh:
        row = await fresh.get(OrgUpload, uuid.UUID(upload_id))
    assert row is not None
    assert row.status == "complete"
    # Exactly one object is left: the row's own copy. The original and any loser's copy
    # are gone.
    assert list(byte_store.blobs) == [row.object_key]


async def test_a_failed_commit_keeps_the_original_so_a_retry_works(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    byte_store: ByteStore,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The original key is deleted only after the commit. If the commit fails, the row
    still points at the original and a retry completes it."""
    owner, org = await _bookings_owner(db_async, "Retry Co")
    headers = headers_for(owner, org.id)
    raw = _jpeg_with_location()
    upload_id, original_key = await _upload(async_client, byte_store, headers, raw)
    armed = {"next": False}
    real_commit = AsyncSession.commit

    async def commit(self: AsyncSession) -> None:
        if armed["next"]:
            armed["next"] = False
            raise RuntimeError("database went away")
        await real_commit(self)

    real_put = byte_store.put_object

    def put_then_arm(key: str, data: bytes, *, content_type: str | None = None) -> None:
        # Armed after the PUT, so the commit that fails is the settling one (not the
        # read phase's end_transaction).
        real_put(key, data, content_type=content_type)
        armed["next"] = not armed.setdefault("fired", False)
        armed["fired"] = True

    monkeypatch.setattr(AsyncSession, "commit", commit)
    monkeypatch.setattr(byte_store, "put_object", put_then_arm)

    with pytest.raises(RuntimeError, match="database went away"):
        await async_client.post(f"{UPLOADS}/{upload_id}/complete", headers=headers)

    async with async_session_factory() as fresh:
        row = await fresh.get(OrgUpload, uuid.UUID(upload_id))
    assert row is not None
    assert (row.status, row.object_key) == ("pending", original_key)
    assert byte_store.blobs[original_key] == raw

    retry = await async_client.post(f"{UPLOADS}/{upload_id}/complete", headers=headers)
    assert retry.status_code == 200, retry.text
    assert original_key not in byte_store.blobs


async def test_the_original_is_discarded_after_the_commit(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    byte_store: ByteStore,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    owner, org = await _bookings_owner(db_async, "Order Co")
    headers = headers_for(owner, org.id)
    upload_id, _ = await _upload(
        async_client, byte_store, headers, _jpeg_with_location()
    )
    events: list[str] = []
    real_commit = AsyncSession.commit
    real_discard = uploads.discard_superseded_object

    async def commit(self: AsyncSession) -> None:
        events.append("commit")
        await real_commit(self)

    async def discard(key: str) -> None:
        events.append("discard")
        await real_discard(key)

    monkeypatch.setattr(AsyncSession, "commit", commit)
    monkeypatch.setattr(uploads, "discard_superseded_object", discard)

    response = await async_client.post(
        f"{UPLOADS}/{upload_id}/complete", headers=headers
    )

    assert response.status_code == 200, response.text
    assert events.count("discard") == 1
    assert events[-1] == "discard"
    assert "commit" in events[:-1]


class _Gate:
    """Stops the first call of a store method until released (the call runs in a
    worker thread, so it waits on a thread event)."""

    def __init__(self, store: ByteStore, name: str, monkeypatch: pytest.MonkeyPatch):
        self.entered = threading.Event()
        self.release = threading.Event()
        real = getattr(store, name)
        first = True

        def gated(*args: object, **kwargs: object) -> object:
            nonlocal first
            if first:
                first = False
                self.entered.set()
                assert self.release.wait(15)
            return real(*args, **kwargs)

        monkeypatch.setattr(store, name, gated)

    async def reached(self) -> None:
        assert await asyncio.to_thread(self.entered.wait, 15)


async def _row(upload_id: str) -> OrgUpload | None:
    async with async_session_factory() as fresh:
        return await fresh.get(OrgUpload, uuid.UUID(upload_id))


async def test_no_row_lock_is_held_while_storage_answers(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    byte_store: ByteStore,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    owner, org = await _bookings_owner(db_async, "Lock Co")
    headers = headers_for(owner, org.id)
    upload_id, _ = await _upload(
        async_client, byte_store, headers, _jpeg_with_location()
    )
    gate = _Gate(byte_store, "head_object", monkeypatch)
    task = asyncio.create_task(
        async_client.post(f"{UPLOADS}/{upload_id}/complete", headers=headers)
    )
    try:
        await gate.reached()
        async with async_session_factory() as other:
            # Fails at once (lock not available) if the completion still holds the row.
            locked = await other.scalar(
                select(OrgUpload.id)
                .where(OrgUpload.id == uuid.UUID(upload_id))
                .with_for_update(nowait=True)
            )
            assert locked == uuid.UUID(upload_id)
    finally:
        gate.release.set()
    assert (await task).status_code == 200


async def test_a_completion_that_finds_the_original_gone_returns_the_finished_row(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    byte_store: ByteStore,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The second request read the row as pending, then the first finished and removed
    the original. The second must answer with the finished row, not 'not uploaded'."""
    owner, org = await _bookings_owner(db_async, "Gone Co")
    headers = headers_for(owner, org.id)
    upload_id, original_key = await _upload(
        async_client, byte_store, headers, _jpeg_with_location()
    )
    gate = _Gate(byte_store, "head_object", monkeypatch)
    second = asyncio.create_task(
        async_client.post(f"{UPLOADS}/{upload_id}/complete", headers=headers)
    )
    try:
        await gate.reached()
        first = await async_client.post(
            f"{UPLOADS}/{upload_id}/complete", headers=headers
        )
        assert first.status_code == 200, first.text
        assert original_key not in byte_store.blobs
    finally:
        gate.release.set()
    answer = await second
    assert answer.status_code == 200, answer.text
    assert answer.json() == first.json()


async def test_the_loser_removes_its_own_copy_and_the_winner_keeps_the_original_rule(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    byte_store: ByteStore,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The slow request has written its copy when the other one settles. It removes
    that copy and answers with the finished row; the original is deleted once."""
    owner, org = await _bookings_owner(db_async, "Loser Co")
    headers = headers_for(owner, org.id)
    upload_id, original_key = await _upload(
        async_client, byte_store, headers, _jpeg_with_location()
    )
    gate = _Gate(byte_store, "put_object", monkeypatch)
    slow = asyncio.create_task(
        async_client.post(f"{UPLOADS}/{upload_id}/complete", headers=headers)
    )
    try:
        await gate.reached()
        fast = await async_client.post(
            f"{UPLOADS}/{upload_id}/complete", headers=headers
        )
        assert fast.status_code == 200, fast.text
    finally:
        gate.release.set()
    answer = await slow
    assert answer.status_code == 200, answer.text
    row = await _row(upload_id)
    assert row is not None
    assert row.object_key != original_key
    assert list(byte_store.blobs) == [row.object_key]


@pytest.mark.parametrize(("change", "status_code"), [("removed", 404), ("moved", 409)])
async def test_a_row_changed_meanwhile_is_refused_and_leaves_no_copy(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    byte_store: ByteStore,
    monkeypatch: pytest.MonkeyPatch,
    change: str,
    status_code: int,
) -> None:
    """Removed by the sweep, or pointed at another key: the copy belongs to nobody."""
    owner, org = await _bookings_owner(db_async, "Swept Co")
    headers = headers_for(owner, org.id)
    upload_id, original_key = await _upload(
        async_client, byte_store, headers, _jpeg_with_location()
    )
    gate = _Gate(byte_store, "put_object", monkeypatch)
    task = asyncio.create_task(
        async_client.post(f"{UPLOADS}/{upload_id}/complete", headers=headers)
    )
    try:
        await gate.reached()
        async with async_session_factory() as other:
            row = await other.get(OrgUpload, uuid.UUID(upload_id))
            assert row is not None
            if change == "removed":
                await other.delete(row)
            else:
                row.object_key = f"{original_key}.moved"
            await other.commit()
    finally:
        gate.release.set()
    answer = await task
    assert answer.status_code == status_code, answer.text
    assert list(byte_store.blobs) == [original_key]


async def test_bytes_put_on_the_original_after_the_check_are_never_served(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    byte_store: ByteStore,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The client overwrites the original between the check and the copy. What is
    served is what was read and checked, never what is on the original address now."""
    owner, org = await _bookings_owner(db_async, "Swap Co")
    headers = headers_for(owner, org.id)
    raw = _jpeg_with_location()
    upload_id, original_key = await _upload(async_client, byte_store, headers, raw)
    other = b"<html>not the checked picture</html>"
    real_put = byte_store.put_object

    def swapping_put(key: str, data: bytes, *, content_type: str | None = None) -> None:
        byte_store.blobs[original_key] = other  # the client's second PUT
        real_put(key, data, content_type=content_type)

    monkeypatch.setattr(byte_store, "put_object", swapping_put)
    response = await async_client.post(
        f"{UPLOADS}/{upload_id}/complete", headers=headers
    )
    assert response.status_code == 200, response.text
    row = await _row(upload_id)
    assert row is not None
    served = byte_store.blobs[row.object_key]
    assert other not in served
    assert served.startswith(b"\xff\xd8")  # the checked JPEG, re-encoded
    assert original_key not in byte_store.blobs


def _remove_original_after_head(
    store: ByteStore,
    monkeypatch: pytest.MonkeyPatch,
    original_key: str,
    *,
    also: object | None = None,
) -> None:
    """The original disappears right after the HEAD answered (another request finished
    and removed it). ``also`` is called at that moment (a sync callable)."""
    real = store.head_object

    def head(key: str) -> object:
        answer = real(key)
        store.blobs.pop(original_key, None)
        store.objects.pop(original_key, None)
        if callable(also):
            also()
        return answer

    monkeypatch.setattr(store, "head_object", head)


async def test_an_original_gone_between_head_and_get_returns_the_finished_row(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    byte_store: ByteStore,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    owner, org = await _bookings_owner(db_async, "Between Co")
    headers = headers_for(owner, org.id)
    upload_id, original_key = await _upload(
        async_client, byte_store, headers, _jpeg_with_location()
    )
    loop = asyncio.get_running_loop()

    def finish_elsewhere() -> None:
        async def finish() -> None:
            async with async_session_factory() as other:
                row = await other.get(OrgUpload, uuid.UUID(upload_id))
                assert row is not None
                row.status = "complete"
                row.object_key = f"{original_key}.served"
                await other.commit()

        asyncio.run_coroutine_threadsafe(finish(), loop).result(15)

    _remove_original_after_head(
        byte_store, monkeypatch, original_key, also=finish_elsewhere
    )
    response = await async_client.post(
        f"{UPLOADS}/{upload_id}/complete", headers=headers
    )
    assert response.status_code == 200, response.text
    assert response.json()["status"] == "complete"


async def test_an_original_gone_between_head_and_get_on_a_pending_row_is_not_uploaded(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    byte_store: ByteStore,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    owner, org = await _bookings_owner(db_async, "Pending Co")
    headers = headers_for(owner, org.id)
    upload_id, original_key = await _upload(
        async_client, byte_store, headers, _jpeg_with_location()
    )
    _remove_original_after_head(byte_store, monkeypatch, original_key)
    response = await async_client.post(
        f"{UPLOADS}/{upload_id}/complete", headers=headers
    )
    assert response.status_code == 409, response.text
    assert "not been uploaded" in response.text
    row = await _row(upload_id)
    assert row is not None
    assert row.status == "pending"
