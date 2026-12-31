"""Real publish status per outbound channel (#4447, #4459)."""

from datetime import timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.cap import channel_status
from src.cap.models import (
    CapJobEvent,
    CapJobStatus,
    CapLifecycleState,
    CapMessageType,
    CapScope,
    CapStatus,
)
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
                kind="publish.social_image",
                status=CapJobStatus.SUCCEEDED,
                updated_at=old,
            ),
            CapJobEvent(
                alert_id=alert.id,
                kind="publish.social_image",
                status=CapJobStatus.SUCCEEDED,
                updated_at=new,
            ),
            CapJobEvent(
                alert_id=alert.id,
                kind="publish.social_image",
                status=CapJobStatus.FAILED,
                updated_at=old,
                result={"error_class": "ImageError", "detail": "secret@example.com"},
            ),
            CapJobEvent(
                alert_id=alert.id,
                kind="publish.email",
                status=CapJobStatus.SUCCEEDED,
                result={"queued": 1, "subscribers": 1},
            ),
            # It failed before it queued anything, so no email can tell.
            CapJobEvent(
                alert_id=alert.id,
                kind="publish.email",
                status=CapJobStatus.FAILED,
                updated_at=old,
                result={"error_class": "PublishError"},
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
    assert by_key["social"].last_success_at == new
    assert by_key["social"].last_failure_at == old
    assert by_key["social"].last_error_class == "ImageError"
    assert "secret" not in by_key["social"].model_dump_json()
    assert by_key["email"].last_success_at is None
    assert by_key["email"].last_failure_at == old
    assert by_key["email"].last_error_class == "PublishError"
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
        "map",
        "wmo_alert_hub",
        "google_public_alerts",
        "radio_ack",
    ]
    assert (await async_client.get(url)).status_code == 401


async def test_expired_alert_still_counts_but_restricted_and_test_do_not(
    db_async: AsyncSession,
) -> None:
    alert = await _alert(db_async)
    published_at = alert.published_at
    alert.lifecycle_state = CapLifecycleState.EXPIRED
    other = await _alert(db_async)
    other.scope = CapScope.RESTRICTED
    other.published_at = utc_now() + timedelta(hours=1)
    test = await _alert(db_async)
    test.status = CapStatus.TEST
    test.published_at = utc_now() + timedelta(hours=2)
    await db_async.commit()
    by_key = await _status(db_async, await _reader_integrations(db_async))
    assert by_key["public_feed"].last_success_at == published_at


async def test_cancel_message_counts_for_the_public_feed(
    db_async: AsyncSession,
) -> None:
    alert = await _alert(db_async)
    alert.msg_type = CapMessageType.CANCEL
    alert.lifecycle_state = CapLifecycleState.CANCELLED
    await db_async.commit()
    by_key = await _status(db_async, await _reader_integrations(db_async))
    assert by_key["public_feed"].last_success_at == alert.published_at


async def test_bad_error_class_is_reported_as_unknown(db_async: AsyncSession) -> None:
    alert = await _alert(db_async, publish=False)
    db_async.add(
        CapJobEvent(
            alert_id=alert.id,
            kind="publish.webhooks",
            status=CapJobStatus.FAILED,
            result={"error_class": "https://hook.example.test/x?token=1"},
        )
    )
    await db_async.commit()
    by_key = await _status(db_async, await _reader_integrations(db_async))
    assert by_key["webhooks"].last_error_class == "Unknown"
    assert by_key["webhooks"].last_failure_at is not None


async def test_job_with_nobody_to_send_to_is_not_a_delivery(
    db_async: AsyncSession,
) -> None:
    alert = await _alert(db_async, publish=False)
    db_async.add_all(
        [
            CapJobEvent(
                alert_id=alert.id,
                kind="publish.webhooks",
                status=CapJobStatus.SUCCEEDED,
                result={"delivered": [], "count": 0},
            ),
            CapJobEvent(
                alert_id=alert.id,
                kind="publish.email",
                status=CapJobStatus.SUCCEEDED,
                result={"queued": 0, "already_queued": 0, "subscribers": 0},
            ),
            CapJobEvent(
                alert_id=alert.id,
                kind="publish.push",
                status=CapJobStatus.SUCCEEDED,
                result={"delivered": ["a"], "count": 1, "removed": 0},
            ),
        ]
    )
    await db_async.commit()
    by_key = await _status(db_async, await _reader_integrations(db_async))
    assert by_key["webhooks"].last_success_at is None
    assert by_key["email"].last_success_at is None
    assert by_key["push"].last_success_at is not None


async def test_channel_status_http_403_without_permission(
    async_client: httpx.AsyncClient,
    normal_user_token_headers_async: dict[str, str],
) -> None:
    response = await async_client.get(
        "/api/v1/cap/channel-status", headers=normal_user_token_headers_async
    )
    assert response.status_code == 403
