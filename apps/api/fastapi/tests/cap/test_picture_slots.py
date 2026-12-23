"""One picture at a time: a storage outage must not hold the worker's places (#4738)."""

from datetime import timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.cap.models import CapJobEvent, CapJobStatus
from src.cap.publish import dispatch
from src.cap.publish.dispatch import process_due_jobs
from src.utils.datetime import utc_now

pytestmark = pytest.mark.asyncio


@pytest.fixture
def handled(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """The kinds the handlers were called for, in order. Nothing is sent or drawn."""
    seen: list[str] = []

    async def handler(*, job: CapJobEvent, **_: Any) -> dict[str, Any]:
        seen.append(job.kind)
        return {"ok": True}

    for kind in ("publish.email", "publish.social_image", "publish.static_map"):
        monkeypatch.setitem(dispatch.KIND_HANDLERS, kind, handler)
    return seen


async def _run(db: AsyncSession, *, limit: int = 20) -> int:
    transport = httpx.MockTransport(lambda _request: httpx.Response(200))
    async with httpx.AsyncClient(transport=transport) as client:
        return await process_due_jobs(session=db, http_client=client, limit=limit)


async def _queue(
    db: AsyncSession,
    kind: str,
    *,
    status: CapJobStatus = CapJobStatus.QUEUED,
    age: timedelta = timedelta(0),
    attempts: int = 0,
) -> CapJobEvent:
    when = utc_now() - age
    job = CapJobEvent(
        kind=kind,
        payload={},
        status=status,
        attempts=attempts,
        created_at=when,
        updated_at=when,
    )
    db.add(job)
    await db.commit()
    return job


async def _waiting(db: AsyncSession) -> int:
    rows = await db.scalars(
        select(CapJobEvent.id).where(
            CapJobEvent.kind == "publish.social_image",
            CapJobEvent.status == CapJobStatus.QUEUED,
        )
    )
    return len(rows.all())


async def test_a_message_is_claimed_while_a_picture_is_drawing(
    db_async: AsyncSession, handled: list[str]
) -> None:
    drawing = await _queue(
        db_async,
        "publish.social_image",
        status=CapJobStatus.RUNNING,
        age=timedelta(minutes=1),
        attempts=1,
    )
    for _ in range(20):
        await _queue(db_async, "publish.social_image", age=timedelta(minutes=1))
    await _queue(db_async, "publish.email")

    assert await _run(db_async) == 1
    assert handled == ["publish.email"]
    # A second run, while the first picture is still drawing, takes no picture.
    assert await _run(db_async) == 0
    assert await _waiting(db_async) == 20

    # When the first picture is finished the others go on, one run after another.
    drawing.status = CapJobStatus.SUCCEEDED
    await db_async.commit()
    assert await _run(db_async) == 20
    assert await _waiting(db_async) == 0


async def test_pictures_go_on_when_the_drawing_worker_has_died(
    db_async: AsyncSession, handled: list[str]
) -> None:
    await _queue(
        db_async,
        "publish.social_image",
        status=CapJobStatus.RUNNING,
        age=timedelta(minutes=16),
        attempts=1,
    )
    await _queue(db_async, "publish.static_map", age=timedelta(minutes=1))

    assert await _run(db_async) == 2
    assert sorted(handled) == ["publish.social_image", "publish.static_map"]


async def test_a_picture_that_keeps_failing_frees_the_place(
    db_async: AsyncSession, handled: list[str]
) -> None:
    failing = await _queue(
        db_async,
        "publish.social_image",
        status=CapJobStatus.FAILED,
        age=timedelta(minutes=2),
        attempts=2,
    )
    failing.next_retry_at = utc_now() + timedelta(minutes=5)
    await db_async.commit()
    await _queue(db_async, "publish.static_map", age=timedelta(minutes=1))

    assert await _run(db_async) == 1
    assert handled == ["publish.static_map"]
