"""A stalled GeoNetCast receiver notifies the configured roles (#4105)."""

import pytest
from pydantic import SecretStr
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import RoleAssignmentScope
from src.notifications.models import Notification, NotificationSetting
from src.wxwatch import alerts
from src.wxwatch.config import wxwatch_settings
from tests.factories import assign_role, make_role_with_permission, make_user

TOKEN = "receiver-test-token-" + "x" * 40
HEADERS = {"Authorization": "Bearer " + TOKEN}
INGEST = "ingest-test-token-" + "z" * 40
INGEST_HEADERS = {"Authorization": "Bearer " + INGEST}
URL = "/api/v1/wxwatch/receiver-alerts"
BODY = {"source": "gnca", "detail": "band 13: STALE - newest file arrived 90 min ago"}


async def _recipient(db: AsyncSession):
    role, _ = await make_role_with_permission(db, "notifications.manage")
    user = await make_user(db)
    await assign_role(db, user=user, role=role, scope=RoleAssignmentScope.ALL)
    db.add(
        NotificationSetting(
            organisation_id="gaa",
            event_key=alerts.RECEIVER_STALLED,
            enabled=True,
            email_enabled=False,
            recipient_roles=[role.name],
        )
    )
    await db.commit()
    return user


async def _inbox(db: AsyncSession, user) -> list[Notification]:
    return list(
        await db.scalars(
            select(Notification).where(Notification.recipient_user_id == user.id)
        )
    )


async def test_stall_notifies_once_per_window(
    async_client, db_async: AsyncSession, monkeypatch
) -> None:
    monkeypatch.setattr(wxwatch_settings, "INGEST_TOKEN", SecretStr(TOKEN))
    user = await _recipient(db_async)

    first = await async_client.post(URL, json=BODY, headers=HEADERS)
    assert first.status_code == 200, first.text
    assert first.json() == {"notified": 1}
    again = await async_client.post(URL, json=BODY, headers=HEADERS)
    assert again.json() == {"notified": 0}

    (notification,) = await _inbox(db_async, user)
    assert "gnca" in notification.title
    assert "band 13: STALE" in notification.body


async def test_requires_the_worker_token(
    async_client, db_async: AsyncSession, monkeypatch
) -> None:
    monkeypatch.setattr(wxwatch_settings, "INGEST_TOKEN", SecretStr(TOKEN))
    user = await _recipient(db_async)

    assert (await async_client.post(URL, json=BODY)).status_code == 401
    wrong = {"Authorization": "Bearer wrong-token-" + "y" * 40}
    assert (await async_client.post(URL, json=BODY, headers=wrong)).status_code == 401
    assert await _inbox(db_async, user) == []


@pytest.mark.no_db_reset
async def test_not_configured_fails_closed(async_client, monkeypatch) -> None:
    monkeypatch.setattr(wxwatch_settings, "INGEST_TOKEN", None)
    assert (await async_client.post(URL, json=BODY, headers=HEADERS)).status_code == 503


@pytest.mark.no_db_reset
async def test_rejects_unknown_source_and_empty_detail(
    async_client, monkeypatch
) -> None:
    monkeypatch.setattr(wxwatch_settings, "INGEST_TOKEN", SecretStr(TOKEN))
    for bad in (
        BODY | {"source": "goes19"},
        BODY | {"detail": ""},
        BODY | {"detail": "x" * 501},
    ):
        assert (
            await async_client.post(URL, json=bad, headers=HEADERS)
        ).status_code == 422


async def test_nobody_configured_notifies_nobody(
    async_client, db_async: AsyncSession, monkeypatch
) -> None:
    monkeypatch.setattr(wxwatch_settings, "INGEST_TOKEN", SecretStr(TOKEN))
    response = await async_client.post(URL, json=BODY, headers=HEADERS)
    assert response.status_code == 200
    assert response.json() == {"notified": 0}
    assert list(await db_async.scalars(select(Notification))) == []


async def test_receiver_token_is_scoped_to_receiver_alerts(
    async_client, db_async: AsyncSession, monkeypatch
) -> None:
    monkeypatch.setattr(wxwatch_settings, "INGEST_TOKEN", SecretStr(INGEST))
    monkeypatch.setattr(wxwatch_settings, "RECEIVER_TOKEN", SecretStr(TOKEN))
    user = await _recipient(db_async)

    # The collector token can no longer raise alerts once a receiver token is set.
    leaked = await async_client.post(URL, json=BODY, headers=INGEST_HEADERS)
    assert leaked.status_code == 401
    assert await _inbox(db_async, user) == []
    assert (await async_client.post(URL, json=BODY, headers=HEADERS)).status_code == 200

    # The receiver token opens nothing else.
    runs = await async_client.post(
        "/api/v1/wxwatch/runs", json={"source": "gnca"}, headers=HEADERS
    )
    assert runs.status_code == 401


@pytest.mark.no_db_reset
async def test_receiver_token_too_short_fails_closed(async_client, monkeypatch) -> None:
    monkeypatch.setattr(wxwatch_settings, "INGEST_TOKEN", SecretStr(INGEST))
    monkeypatch.setattr(wxwatch_settings, "RECEIVER_TOKEN", SecretStr("short"))
    response = await async_client.post(URL, json=BODY, headers=INGEST_HEADERS)
    assert response.status_code == 503


@pytest.mark.usefixtures("db_async")
async def test_falls_back_to_ingest_token_until_receiver_token_is_set(
    async_client, monkeypatch
) -> None:
    monkeypatch.setattr(wxwatch_settings, "INGEST_TOKEN", SecretStr(INGEST))
    monkeypatch.setattr(wxwatch_settings, "RECEIVER_TOKEN", None)
    ok = await async_client.post(URL, json=BODY, headers=INGEST_HEADERS)
    assert ok.status_code == 200
    assert (await async_client.post(URL, json=BODY, headers=HEADERS)).status_code == 401


@pytest.mark.usefixtures("db_async")
async def test_fallback_logs_one_warning_without_the_token(
    async_client, monkeypatch, caplog
) -> None:
    from src.wxwatch import ingestion

    monkeypatch.setattr(ingestion, "_fallback_warned", False)
    monkeypatch.setattr(wxwatch_settings, "INGEST_TOKEN", SecretStr(INGEST))
    monkeypatch.setattr(wxwatch_settings, "RECEIVER_TOKEN", None)
    with caplog.at_level("WARNING", logger=ingestion.__name__):
        for _ in range(2):
            await async_client.post(URL, json=BODY, headers=INGEST_HEADERS)
    warnings = [r for r in caplog.records if "RECEIVER_TOKEN" in r.getMessage()]
    assert len(warnings) == 1
    assert INGEST not in caplog.text
