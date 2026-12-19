"""Real publish status per outbound channel (#4447, #4459)."""

from datetime import timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.cap import channel_status
from src.cap.models import CapJobEvent, CapJobStatus
from src.exceptions import AppException
from src.utils.datetime import utc_now
from tests.cap.test_cap_delivery import _alert, _reader
from tests.factories import assign_role, make_role_with_permission, make_user

pytestmark = pytest.mark.asyncio


async def _status(db: AsyncSession, user: Any) -> dict[str, Any]:
    view = await channel_status.get_channel_status(session=db, current_user=user)
    return {c.key: c for c in view.channels}


async def _reader_integrations(db: AsyncSession) -> Any:
    user = await make_user(db)
    role, _ = await make_role_with_permission(db, "cap.integrations.read")
    await assign_role(db, user=user, role=role)
    return user


async def test_unconnected_channels_have_no_time(db_async: AsyncSession) -> None:
    by_key = await _status(db_async, await _reader_integrations(db_async))
    for key in ("wmo_alert_hub", "google_public_alerts", "radio_ack"):
        assert by_key[key].state == "not_connected"
        assert by_key[key].last_success_at is None
        assert by_key[key].last_failure_at is None
    assert by_key["public_feed"].last_success_at is None


async def test_public_feed_time_is_the_published_time(db_async: AsyncSession) -> None:
    alert = await _alert(db_async)
    by_key = await _status(db_async, await _reader_integrations(db_async))
    assert alert.published_at is not None
    assert by_key["public_feed"].last_success_at == alert.published_at


async def test_draft_is_not_on_the_public_feed(db_async: AsyncSession) -> None:
    await _alert(db_async, publish=False)
    by_key = await _status(db_async, await _reader_integrations(db_async))
    assert by_key["public_feed"].last_success_at is None


async def test_only_finished_jobs_count(db_async: AsyncSession) -> None:
    alert = await _alert(db_async, publish=False)
    now = utc_now()
    old, new = now - timedelta(hours=2), now - timedelta(hours=1)
    db_async.add_all(
        [
            CapJobEvent(
                alert_id=alert.id,
                kind="publish.email",
                status=CapJobStatus.SUCCEEDED,
                updated_at=old,
            ),
            CapJobEvent(
                alert_id=alert.id,
                kind="publish.email",
                status=CapJobStatus.SUCCEEDED,
                updated_at=new,
            ),
            CapJobEvent(
                alert_id=alert.id,
                kind="publish.email",
                status=CapJobStatus.FAILED,
                updated_at=old,
                result={"error_class": "SmtpError", "detail": "secret@example.com"},
            ),
            # Queued, running and skipped jobs prove no delivery.
            CapJobEvent(
                alert_id=alert.id, kind="publish.push", status=CapJobStatus.QUEUED
            ),
            CapJobEvent(
                alert_id=alert.id, kind="publish.push", status=CapJobStatus.RUNNING
            ),
            CapJobEvent(
                alert_id=alert.id, kind="publish.push", status=CapJobStatus.SKIPPED
            ),
        ]
    )
    await db_async.commit()
    by_key = await _status(db_async, await _reader_integrations(db_async))
    assert by_key["email"].last_success_at == new
    assert by_key["email"].last_failure_at == old
    assert by_key["email"].last_error_class == "SmtpError"
    assert "secret" not in by_key["email"].model_dump_json()
    assert by_key["push"].last_success_at is None
    assert by_key["push"].last_failure_at is None
    assert by_key["webhooks"].last_success_at is None


async def test_needs_integrations_read(db_async: AsyncSession) -> None:
    with pytest.raises(AppException) as exc:
        await channel_status.get_channel_status(
            session=db_async, current_user=await _reader(db_async)
        )
    assert exc.value.status_code == 403


async def test_channel_status_over_http(
    async_client: httpx.AsyncClient,
    superuser_token_headers_async: dict[str, str],
) -> None:
    url = "/api/v1/cap/channel-status"
    response = await async_client.get(url, headers=superuser_token_headers_async)
    assert response.status_code == 200, response.text
    keys = [c["key"] for c in response.json()["channels"]]
    assert keys == [
        "public_feed",
        "email",
        "push",
        "webhooks",
        "social",
        "wmo_alert_hub",
        "google_public_alerts",
        "radio_ack",
    ]
    assert (await async_client.get(url)).status_code == 401
