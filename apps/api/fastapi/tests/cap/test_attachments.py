from urllib.parse import quote

import pytest

from src.cap import attachments
from src.cap.models import (
    CapJobEvent,
    CapJobStatus,
    CapLifecycleState,
    CapScope,
    CapStatus,
)
from src.config import settings
from src.storage.service import storage_service
from tests.cap.test_dispatch import _add_published_alert


def _assert_attachment_refused(response):
    assert response.status_code == 404
    assert response.headers["cache-control"] == "no-store"
    assert response.json() == {"detail": "Resource not found"}


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("kind", "suffix"),
    [("pdf", ".pdf"), ("social", "-social.png"), ("map", "-map.png")],
)
async def test_public_attachment_signed_after_scope_check(
    async_client, db_async, monkeypatch, kind, suffix
):
    alert = await _add_published_alert(db_async)
    signed = []

    def sign(key, *, expires_in):
        signed.append((key, expires_in))
        return "https://storage.example.test/signed"

    monkeypatch.setattr(storage_service, "presigned_download_url", sign)
    url = f"/api/cap/alerts/{quote(alert.identifier, safe='')}/attachments/{kind}"
    response = await async_client.get(url, follow_redirects=False)
    assert response.status_code == 307
    assert response.headers["location"] == "https://storage.example.test/signed"
    assert response.headers["cache-control"] == "no-store"
    assert signed == [(f"cap/{alert.identifier}{suffix}", 60)]

    alert.scope = CapScope.PRIVATE
    await db_async.commit()
    response = await async_client.get(url, follow_redirects=False)
    _assert_attachment_refused(response)
    assert len(signed) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("scope", CapScope.RESTRICTED),
        ("lifecycle_state", CapLifecycleState.DRAFT),
        ("lifecycle_state", CapLifecycleState.SUBMITTED),
        ("lifecycle_state", CapLifecycleState.APPROVED),
        ("status", CapStatus.EXERCISE),
        ("status", CapStatus.TEST),
    ],
)
async def test_nonpublic_attachment_never_signed(
    async_client, db_async, monkeypatch, field, value
):
    alert = await _add_published_alert(db_async)
    setattr(alert, field, value)
    await db_async.commit()

    def forbidden(*_args, **_kwargs):
        pytest.fail("Storage signing must not occur")

    monkeypatch.setattr(storage_service, "presigned_download_url", forbidden)
    response = await async_client.get(
        f"/api/cap/alerts/{quote(alert.identifier, safe='')}/attachments/pdf",
        follow_redirects=False,
    )
    _assert_attachment_refused(response)


def test_worker_url_uses_api_origin(monkeypatch):
    monkeypatch.setattr(settings, "API_BASE_URL", "https://api.staging.example.test")
    assert (
        attachments.public_url("urn:test:123", "pdf")
        == "https://api.staging.example.test/api/cap/alerts/urn%3Atest%3A123/attachments/pdf"
    )


def _signed(*_args, **_kwargs):
    return "https://storage.example.test/signed"


async def _stored_picture(db, alert, kind, result):
    """A picture job that succeeded with ``result``, the way the worker leaves it."""
    job = CapJobEvent(
        alert_id=alert.id,
        kind=kind,
        payload={},
        status=CapJobStatus.SUCCEEDED,
        result=result,
    )
    db.add(job)
    await db.commit()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("kind", "job_kind"),
    [("social", "publish.social_image"), ("map", "publish.static_map")],
)
@pytest.mark.parametrize(
    ("result", "state", "served"),
    [
        ({"standing": "current"}, CapLifecycleState.PUBLISHED, True),
        ({"standing": "current"}, CapLifecycleState.CANCELLED, False),
        ({"standing": "cancelled"}, CapLifecycleState.CANCELLED, True),
        ({"standing": "current"}, CapLifecycleState.EXPIRED, False),
        ({"standing": "ended"}, CapLifecycleState.EXPIRED, True),
        # Drawn before the key was kept: unknown, so served unless the warning is over.
        ({}, CapLifecycleState.PUBLISHED, True),
        ({}, CapLifecycleState.CANCELLED, False),
        # Storage may have accepted the picture before the worker recorded success.
        (None, CapLifecycleState.PUBLISHED, True),
        (None, CapLifecycleState.CANCELLED, False),
        (None, CapLifecycleState.EXPIRED, False),
    ],
)
async def test_public_picture_known_to_be_old_is_not_served(
    async_client, db_async, monkeypatch, kind, job_kind, result, state, served
):
    alert = await _add_published_alert(db_async)
    alert.lifecycle_state = state
    if result is None:
        await db_async.commit()
    else:
        await _stored_picture(db_async, alert, job_kind, result)
    monkeypatch.setattr(
        storage_service,
        "presigned_download_url",
        _signed,
    )
    response = await async_client.get(
        f"/api/cap/alerts/{quote(alert.identifier, safe='')}/attachments/{kind}",
        follow_redirects=False,
    )
    if served:
        assert response.status_code == 307
    else:
        _assert_attachment_refused(response)


@pytest.mark.asyncio
async def test_pdf_is_served_whatever_the_picture_says(
    async_client, db_async, monkeypatch
):
    alert = await _add_published_alert(db_async)
    alert.lifecycle_state = CapLifecycleState.CANCELLED
    await _stored_picture(
        db_async, alert, "publish.social_image", {"standing": "current"}
    )
    monkeypatch.setattr(
        storage_service,
        "presigned_download_url",
        _signed,
    )
    response = await async_client.get(
        f"/api/cap/alerts/{quote(alert.identifier, safe='')}/attachments/pdf",
        follow_redirects=False,
    )
    assert response.status_code == 307
