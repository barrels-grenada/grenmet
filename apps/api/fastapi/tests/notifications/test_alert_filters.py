"""Window dedupe and snooze on notify()."""

from datetime import UTC, datetime, timedelta, timezone

import httpx
import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.config import settings
from src.notifications import service as notification_service
from src.notifications.models import (
    DeliveryStatus,
    Notification,
    NotificationDelivery,
    NotificationSetting,
    NotificationSnooze,
)
from src.utils.datetime import utc_now
from tests.factories import make_user

EVENT = "roster.published"
CONTEXT = {"department": "Met", "period": "October"}


async def _notify(
    db: AsyncSession,
    user: User,
    *,
    entity_id: str | None = "a",
    suppress_within: timedelta | None = timedelta(hours=1),
) -> int:
    sent = await notification_service.notify(
        db,
        event_key=EVENT,
        organisation_id="gaa",
        recipients=(user.id,),
        context=CONTEXT,
        entity_type="test" if entity_id else None,
        entity_id=entity_id,
        suppress_within=suppress_within,
    )
    await db.commit()
    return sent


async def _count(db: AsyncSession, user: User) -> int:
    return (
        await db.scalar(
            select(func.count())
            .select_from(Notification)
            .where(Notification.recipient_user_id == user.id)
        )
        or 0
    )


async def test_repeat_inside_window_is_suppressed(db_async: AsyncSession) -> None:
    user = await make_user(db_async)

    assert await _notify(db_async, user) == 1
    assert await _notify(db_async, user) == 0

    assert await _count(db_async, user) == 1


async def test_repeat_after_window_is_sent(db_async: AsyncSession) -> None:
    user = await make_user(db_async)
    assert await _notify(db_async, user) == 1
    old = await db_async.scalar(
        select(Notification).where(Notification.recipient_user_id == user.id)
    )
    assert old is not None
    old.created_at = utc_now() - timedelta(hours=2)
    await db_async.commit()

    assert await _notify(db_async, user) == 1


async def test_different_entity_is_not_suppressed(db_async: AsyncSession) -> None:
    user = await make_user(db_async)
    assert await _notify(db_async, user, entity_id="a") == 1

    assert await _notify(db_async, user, entity_id="b") == 1


async def test_no_window_keeps_old_behaviour(db_async: AsyncSession) -> None:
    user = await make_user(db_async)
    assert await _notify(db_async, user, suppress_within=None) == 1

    assert await _notify(db_async, user, suppress_within=None) == 1


async def _snooze(
    db: AsyncSession,
    *,
    until_delta: timedelta,
    entity_id: str | None = None,
    organisation_id: str | None = "gaa",
) -> None:
    db.add(
        NotificationSnooze(
            organisation_id=organisation_id,
            event_key=EVENT,
            entity_type="test" if entity_id else None,
            entity_id=entity_id,
            until=utc_now() + until_delta,
            reason="planned work",
        )
    )
    await db.commit()


async def test_active_snooze_silences_event(db_async: AsyncSession) -> None:
    user = await make_user(db_async)
    await _snooze(db_async, until_delta=timedelta(hours=1))

    assert await _notify(db_async, user, suppress_within=None) == 0
    assert await _count(db_async, user) == 0


async def test_expired_snooze_does_not_silence(db_async: AsyncSession) -> None:
    user = await make_user(db_async)
    await _snooze(db_async, until_delta=timedelta(hours=-1))

    assert await _notify(db_async, user, suppress_within=None) == 1


async def test_entity_snooze_only_covers_that_entity(db_async: AsyncSession) -> None:
    user = await make_user(db_async)
    await _snooze(db_async, until_delta=timedelta(hours=1), entity_id="a")

    assert await _notify(db_async, user, entity_id="a", suppress_within=None) == 0
    assert await _notify(db_async, user, entity_id="b", suppress_within=None) == 1


async def test_other_organisation_snooze_is_ignored(db_async: AsyncSession) -> None:
    user = await make_user(db_async)
    await _snooze(db_async, until_delta=timedelta(hours=1), organisation_id="other")

    assert await _notify(db_async, user, suppress_within=None) == 1


async def test_snooze_endpoints(
    async_client: httpx.AsyncClient,
    superuser_token_headers_async: dict[str, str],
    db_async: AsyncSession,
) -> None:
    superuser = await db_async.scalar(
        select(User).where(User.email == str(settings.FIRST_SUPERUSER))
    )
    assert superuser is not None
    until = (utc_now() + timedelta(hours=2)).isoformat()

    created = await async_client.post(
        "/api/v1/notifications/snoozes?organisation_id=gaa",
        json={"event_key": EVENT, "until": until, "reason": "maintenance"},
        headers=superuser_token_headers_async,
    )
    assert created.status_code == 201, created.text
    snooze_id = created.json()["id"]

    listed = await async_client.get(
        "/api/v1/notifications/snoozes?organisation_id=gaa",
        headers=superuser_token_headers_async,
    )
    assert [s["id"] for s in listed.json()] == [snooze_id]

    assert await _notify(db_async, superuser, suppress_within=None) == 0

    deleted = await async_client.delete(
        f"/api/v1/notifications/snoozes/{snooze_id}?organisation_id=gaa",
        headers=superuser_token_headers_async,
    )
    assert deleted.status_code == 204
    assert await _notify(db_async, superuser, suppress_within=None) == 1


async def test_snooze_rejects_bad_input(
    async_client: httpx.AsyncClient,
    superuser_token_headers_async: dict[str, str],
) -> None:
    past = (utc_now() - timedelta(hours=1)).isoformat()
    future = (utc_now() + timedelta(hours=1)).isoformat()
    url = "/api/v1/notifications/snoozes?organisation_id=gaa"

    ended = await async_client.post(
        url,
        json={"event_key": EVENT, "until": past},
        headers=superuser_token_headers_async,
    )
    unknown = await async_client.post(
        url,
        json={"event_key": "nope.nothing", "until": future},
        headers=superuser_token_headers_async,
    )
    half_entity = await async_client.post(
        url,
        json={"event_key": EVENT, "until": future, "entity_type": "test"},
        headers=superuser_token_headers_async,
    )

    assert (ended.status_code, unknown.status_code, half_entity.status_code) == (
        400,
        404,
        400,
    )


async def test_snooze_requires_manage_permission(
    async_client: httpx.AsyncClient,
    normal_user_token_headers_async: dict[str, str],
) -> None:
    response = await async_client.post(
        "/api/v1/notifications/snoozes?organisation_id=gaa",
        json={
            "event_key": EVENT,
            "until": (utc_now() + timedelta(hours=1)).isoformat(),
        },
        headers=normal_user_token_headers_async,
    )

    assert response.status_code == 403


async def test_stalled_deliveries_are_counted(db_async: AsyncSession) -> None:
    user = await make_user(db_async)
    await notification_service.notify(
        db_async,
        event_key=EVENT,
        organisation_id="gaa",
        recipients=(user.id,),
        context=CONTEXT,
    )
    await db_async.commit()
    window = timedelta(minutes=10)
    baseline = await notification_service.count_stalled_deliveries(
        db_async, older_than=window
    )
    delivery = await db_async.scalar(
        select(NotificationDelivery)
        .join(Notification, Notification.id == NotificationDelivery.notification_id)
        .where(Notification.recipient_user_id == user.id)
    )
    assert delivery is not None
    assert delivery.status == DeliveryStatus.PENDING.value

    delivery.created_at = utc_now() - timedelta(minutes=30)
    await db_async.commit()

    assert (
        await notification_service.count_stalled_deliveries(db_async, older_than=window)
        == baseline + 1
    )


def _aware(value: str) -> datetime:
    """The response time as naive UTC, like ``utc_now()``."""
    parsed = datetime.fromisoformat(value)
    return parsed.astimezone(UTC).replace(tzinfo=None)


URGENT = "gms.warning_changed"
SNOOZES = "/api/v1/notifications/snoozes?organisation_id=gaa"


async def test_urgent_event_cannot_be_snoozed(
    async_client: httpx.AsyncClient,
    superuser_token_headers_async: dict[str, str],
) -> None:
    response = await async_client.post(
        SNOOZES,
        json={
            "event_key": URGENT,
            "until": (utc_now() + timedelta(hours=1)).isoformat(),
        },
        headers=superuser_token_headers_async,
    )

    assert response.status_code == 409
    assert response.json()["code"] == "urgent_event_not_snoozable"
    assert "urgent" in response.json()["detail"]


async def test_snooze_length_is_capped_at_seven_days(
    async_client: httpx.AsyncClient,
    superuser_token_headers_async: dict[str, str],
) -> None:
    before = utc_now()
    response = await async_client.post(
        SNOOZES,
        json={
            "event_key": EVENT,
            "until": (before + timedelta(days=400)).isoformat(),
        },
        headers=superuser_token_headers_async,
    )

    assert response.status_code == 201, response.text
    until = _aware(response.json()["until"])
    assert until <= utc_now() + timedelta(days=7)
    assert until > before + timedelta(days=6, hours=23)


async def test_snooze_inside_the_cap_is_kept(
    async_client: httpx.AsyncClient,
    superuser_token_headers_async: dict[str, str],
) -> None:
    wanted = utc_now() + timedelta(days=3)
    response = await async_client.post(
        SNOOZES,
        json={"event_key": EVENT, "until": wanted.isoformat()},
        headers=superuser_token_headers_async,
    )

    assert response.status_code == 201, response.text
    assert abs(_aware(response.json()["until"]) - wanted) < timedelta(seconds=1)


async def test_settings_mark_urgent_events_not_snoozable(
    async_client: httpx.AsyncClient,
    superuser_token_headers_async: dict[str, str],
) -> None:
    response = await async_client.get(
        "/api/v1/notifications/settings?organisation_id=gaa",
        headers=superuser_token_headers_async,
    )

    assert response.status_code == 200, response.text
    by_key = {e["event_key"]: e["snoozable"] for e in response.json()["events"]}
    assert by_key[URGENT] is False
    assert by_key[EVENT] is True


async def test_existing_snooze_on_urgent_event_is_ignored(
    db_async: AsyncSession,
) -> None:
    db_async.add_all(
        [
            NotificationSnooze(
                organisation_id="gaa",
                event_key=key,
                until=utc_now() + timedelta(days=365),
                reason="stored before #4207",
            )
            for key in (URGENT, EVENT)
        ]
    )
    await db_async.commit()

    assert not await notification_service.is_snoozed(
        db_async, "gaa", URGENT, None, None
    )
    assert await notification_service.is_snoozed(db_async, "gaa", EVENT, None, None)


SETTING = "/api/v1/notifications/settings/gms.warning_changed?organisation_id=gaa"


def _setting_body(**changes: object) -> dict[str, object]:
    return {
        "enabled": True,
        "email_enabled": True,
        "recipient_roles": ["forecaster"],
        **changes,
    }


async def test_urgent_event_cannot_be_turned_off(
    async_client: httpx.AsyncClient,
    superuser_token_headers_async: dict[str, str],
) -> None:
    response = await async_client.put(
        SETTING,
        json=_setting_body(enabled=False),
        headers=superuser_token_headers_async,
    )

    assert response.status_code == 409
    assert response.json()["code"] == "urgent_event_not_snoozable"


async def test_urgent_event_cannot_lose_every_recipient_role(
    async_client: httpx.AsyncClient,
    superuser_token_headers_async: dict[str, str],
    db_async: AsyncSession,
) -> None:
    db_async.add(
        NotificationSetting(
            organisation_id="gaa",
            event_key=URGENT,
            enabled=True,
            email_enabled=True,
            recipient_roles=["forecaster"],
        )
    )
    await db_async.commit()
    response = await async_client.put(
        SETTING,
        json=_setting_body(recipient_roles=[]),
        headers=superuser_token_headers_async,
    )

    assert response.status_code == 409
    assert response.json()["code"] == "urgent_event_not_snoozable"


async def test_non_urgent_event_can_still_be_turned_off(
    async_client: httpx.AsyncClient,
    superuser_token_headers_async: dict[str, str],
) -> None:
    response = await async_client.put(
        "/api/v1/notifications/settings/roster.published?organisation_id=gaa",
        json=_setting_body(enabled=False, recipient_roles=[]),
        headers=superuser_token_headers_async,
    )

    assert response.status_code == 200, response.text


async def test_snooze_older_than_the_cap_stops_applying(
    db_async: AsyncSession,
) -> None:
    db_async.add(
        NotificationSnooze(
            organisation_id="gaa",
            event_key=EVENT,
            until=utc_now() + timedelta(days=365),
            reason="stored with a far-off end",
            created_at=utc_now() - timedelta(days=8),
        )
    )
    await db_async.commit()

    assert not await notification_service.is_snoozed(db_async, "gaa", EVENT, None, None)


async def test_list_leaves_out_snoozes_on_urgent_events(
    async_client: httpx.AsyncClient,
    superuser_token_headers_async: dict[str, str],
    db_async: AsyncSession,
) -> None:
    db_async.add_all(
        [
            NotificationSnooze(
                organisation_id="gaa",
                event_key=key,
                until=utc_now() + timedelta(days=3),
                reason="stored",
            )
            for key in (URGENT, EVENT)
        ]
    )
    await db_async.commit()

    listed = await async_client.get(SNOOZES, headers=superuser_token_headers_async)

    assert [s["event_key"] for s in listed.json()] == [EVENT]


async def test_urgent_event_ignores_saved_off_and_keeps_default_roles(
    db_async: AsyncSession,
) -> None:
    db_async.add(
        NotificationSetting(
            organisation_id="gaa",
            event_key="wxwatch.receiver_stalled",
            enabled=False,
            email_enabled=True,
            recipient_roles=["role-nobody-holds"],
        )
    )
    await db_async.commit()

    setting = await notification_service.effective_setting(
        db_async, "gaa", "wxwatch.receiver_stalled"
    )

    assert setting.enabled
    assert {"cap-admin", "management", "role-nobody-holds"} <= set(setting.roles)


@pytest.mark.parametrize("offset_hours", [0, -4])
async def test_snooze_end_may_carry_an_offset(
    async_client: httpx.AsyncClient,
    superuser_token_headers_async: dict[str, str],
    offset_hours: int,
) -> None:
    """The snooze form sends its time with a zone, as every browser writes it."""
    end = datetime.now(timezone(timedelta(hours=offset_hours))) + timedelta(hours=2)

    response = await async_client.post(
        SNOOZES,
        json={"event_key": EVENT, "until": end.isoformat()},
        headers=superuser_token_headers_async,
    )

    assert response.status_code == 201, response.text
    assert _aware(response.json()["until"]) == _aware(end.isoformat()).replace(
        microsecond=0
    )


async def test_snooze_end_far_away_with_an_offset_is_capped(
    async_client: httpx.AsyncClient,
    superuser_token_headers_async: dict[str, str],
) -> None:
    response = await async_client.post(
        SNOOZES,
        json={"event_key": EVENT, "until": "9999-12-31T23:00:00-04:00"},
        headers=superuser_token_headers_async,
    )

    assert response.status_code == 201, response.text
    assert _aware(response.json()["until"]).year < 9999
