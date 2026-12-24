"""The warning desk's files are written with no transaction open (#2842).

The fake storage looks at the job's session at the moment of each write. Drawing and
storing take seconds when storage is slow, so the transaction that read the warning
ends before the drawing starts; the dispatcher still records the outcome after.
"""

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.cap.models import CapIntegrationStatus, CapJobEvent, CapJobStatus, CapWebhook
from src.cap.publish import publishers
from src.cap.publish.dispatch import dispatch_job
from src.db_io import assert_no_open_transaction
from src.storage.service import StorageNotConfiguredError, storage_service
from tests.cap.test_dispatch import _add_published_alert

KINDS = [
    "publish.pdf",
    "publish.social_image",
    "publish.static_map",
    "publish.last_known_good",
]


@pytest.mark.parametrize("kind", KINDS)
async def test_the_file_is_written_with_no_transaction_open(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch, kind: str
) -> None:
    writes: list[str] = []

    def put_object(key: str, data: bytes, *, content_type: str) -> None:
        _ = (data, content_type)
        assert_no_open_transaction(db_async)
        writes.append(key)

    monkeypatch.setattr(storage_service, "put_object", put_object)
    monkeypatch.setattr(
        storage_service, "public_url", lambda key: f"https://cdn.test/{key}"
    )
    alert = await _add_published_alert(db_async)
    job = CapJobEvent(alert_id=alert.id, kind=kind, payload={"alert_id": str(alert.id)})
    db_async.add(job)
    await db_async.commit()

    async with httpx.AsyncClient() as client:
        await dispatch_job(session=db_async, job=job, http_client=client)

    assert job.status == CapJobStatus.SUCCEEDED, job.result
    assert writes


@pytest.mark.parametrize("kind", KINDS)
async def test_storage_that_is_not_set_up_still_skips_cleanly(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch, kind: str
) -> None:
    def unconfigured(*_args: object, **_kwargs: object) -> None:
        raise StorageNotConfiguredError

    monkeypatch.setattr(storage_service, "put_object", unconfigured)
    alert = await _add_published_alert(db_async)
    job = CapJobEvent(alert_id=alert.id, kind=kind, payload={"alert_id": str(alert.id)})
    db_async.add(job)
    await db_async.commit()

    async with httpx.AsyncClient() as client:
        await dispatch_job(session=db_async, job=job, http_client=client)

    assert job.status == CapJobStatus.SKIPPED, job.result
    assert job.result["reason"] == "storage not configured"


async def test_the_first_webhook_post_is_made_with_no_transaction_open(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    db_async.add(
        CapWebhook(
            name="hook",
            url="https://hooks.example.com/cap",
            status=CapIntegrationStatus.ACTIVE,
        )
    )
    await db_async.commit()
    seen: list[bool] = []

    async def deliver(**_kwargs: object) -> httpx.Response:
        seen.append(db_async.in_transaction())
        return httpx.Response(200)

    monkeypatch.setattr(publishers, "_deliver_to_hook", deliver)
    alert = await _add_published_alert(db_async)
    job = CapJobEvent(
        alert_id=alert.id,
        kind="publish.webhooks",
        payload={"alert_id": str(alert.id)},
    )
    db_async.add(job)
    await db_async.commit()

    async with httpx.AsyncClient() as client:
        await dispatch_job(session=db_async, job=job, http_client=client)

    assert seen == [False]
