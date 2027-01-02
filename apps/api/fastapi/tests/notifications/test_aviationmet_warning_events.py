import asyncio
from datetime import timedelta
from unittest.mock import AsyncMock, Mock

import httpx
import pytest
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src import integration_events, outbox, recipients
from src.auth.models import Role, RoleAssignmentScope, User, UserRoleAssignment
from src.aviationmet import service, warning_notices
from src.aviationmet.models import AviationWarning
from src.database import async_session_factory
from src.db_io import assert_no_open_transaction
from src.email_config import email_settings
from src.notifications import aviationmet_handlers, dispatch, lost_mail, retry
from src.notifications import service as notification_service
from src.notifications.config import notification_settings
from src.notifications.models import (
    DeliveryStatus,
    Notification,
    NotificationDelivery,
    NotificationPreference,
    NotificationSnooze,
)
from src.organisations.models import Membership, MembershipRole, MembershipStatus
from src.staff.models import Organisation
from src.utils.datetime import utc_now
from tests.aviationmet.test_amend import _amend, _check_and_issue, _issued
from tests.aviationmet.test_warning_routes import API, World, _world
from tests.factories import assign_role, make_role_with_permission, make_user
from tests.organisations.support import make_org

EVENT = "aviationmet.warning_changed"
BASE = "/api/v1/notifications"
TOPICS = {
    f"event:notifications:aviationmet.{kind}_warning_{step}"
    for kind in ("aerodrome", "wind_shear")
    for step in ("issued", "amended", "cancelled", "expired")
}
ISSUE = "event:notifications:aviationmet.aerodrome_warning_issued"


@pytest.fixture
async def world(db_async: AsyncSession) -> World:
    office = await _world(db_async)
    db_async.add(Organisation(id=office.org_id, code=office.org_id, name="Test office"))
    await db_async.commit()
    integration_events.install()
    return office


async def _assign(
    db: AsyncSession, user: User, role: Role, organisation_id: str
) -> None:
    await assign_role(
        db,
        user=user,
        role=role,
        scope=RoleAssignmentScope.ALL,
        organisation_id=organisation_id,
    )


@pytest.fixture
async def role(db_async: AsyncSession, world: World) -> Role:
    chosen, _ = await make_role_with_permission(db_async, role_name="terminal-duty")
    await _assign(db_async, world.plain, chosen, world.org_id)
    return chosen


@pytest.fixture
async def chosen(
    async_client: httpx.AsyncClient,
    world: World,
    role: Role,
    db_async: AsyncSession,
) -> None:
    manager, _ = await make_role_with_permission(
        db_async, "notifications.manage", role_name="notification-manager"
    )
    await _assign(db_async, world.owner, manager, world.org_id)
    response = await async_client.put(
        f"{BASE}/settings/{EVENT}",
        params={"organisation_id": world.org_id},
        headers=world.h(world.owner),
        json={"enabled": True, "email_enabled": True, "recipient_roles": [role.name]},
    )
    assert response.status_code == 200, response.text
    assert response.json()["recipient_roles"] == [role.name]
    read_back = await async_client.get(
        f"{BASE}/settings",
        params={"organisation_id": world.org_id},
        headers=world.h(world.owner),
    )
    assert read_back.status_code == 200, read_back.text
    (event,) = [row for row in read_back.json()["events"] if row["event_key"] == EVENT]
    assert event["recipient_roles"] == [role.name]


@pytest.fixture
def mail_enabled(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(email_settings, "EMAILS_FROM_EMAIL", "desk@example.com")
    monkeypatch.setattr(email_settings, "RESEND_API_KEY", "re_test")
    monkeypatch.setattr(email_settings, "EMAIL_RENDER_URL", None)
    monkeypatch.setattr(
        notification_settings, "NOTIFICATIONS_EMAIL_ALLOWED_DOMAINS", ""
    )


async def _notices(db: AsyncSession) -> list[Notification]:
    return list(
        await db.scalars(select(Notification).where(Notification.event_key == EVENT))
    )


async def _emails(db: AsyncSession) -> list[NotificationDelivery]:
    return list(
        await db.scalars(
            select(NotificationDelivery)
            .join(Notification, Notification.id == NotificationDelivery.notification_id)
            .where(Notification.event_key == EVENT)
        )
    )


@pytest.mark.usefixtures("chosen", "mail_enabled")
@pytest.mark.parametrize(
    ("kind", "phenomenon", "label", "runway"),
    [
        ("aerodrome", "thunderstorm", "Aerodrome warning", None),
        ("wind_shear", "wind_shear", "Wind-shear warning", "28L"),
    ],
)
async def test_chosen_roles_are_told_when_a_warning_is_issued(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    world: World,
    kind: str,
    phenomenon: str,
    label: str,
    runway: str | None,
) -> None:
    warning_id = await _issued(
        async_client,
        world,
        kind=kind,
        phenomenon=phenomenon,
        runway=runway,
        aerodrome="ZZZX",
        observed=False,
    )
    assert await outbox.drain(db_async, only_topics=TOPICS) == 1
    (notice,) = await _notices(db_async)
    assert notice.recipient_user_id == world.plain.id
    assert notice.in_bell
    assert notice.entity_id == warning_id
    assert notice.title.startswith(f"ZZZX {label} No. 1")
    assert f"Forecast {phenomenon.replace('_', ' ')}" in notice.body
    if runway:
        assert f"runway {runway}" in notice.body
    warning = await db_async.get(AviationWarning, warning_id)
    assert warning is not None
    for moment in (warning.valid_from, warning.valid_to):
        assert f"{moment:%d %b %Y %H:%M} UTC" in notice.body
        local = moment - timedelta(hours=4)
        assert f"{local:%d %b %Y %H:%M} Grenada" in notice.body
    assert notice.link_path == "/wxproducts/warnings"
    sender = Mock(side_effect=lambda **_: assert_no_open_transaction(db_async))
    assert await dispatch.process_due_deliveries(session=db_async, sender=sender) == 1
    sender.assert_called_once()
    assert sender.call_args.kwargs["email_to"] == world.plain.email
    assert notice.body in sender.call_args.kwargs["html_content"]
    assert notice.link_path in sender.call_args.kwargs["html_content"]
    (delivery,) = await _emails(db_async)
    assert delivery.status == DeliveryStatus.SENT.value


@pytest.mark.usefixtures("role")
async def test_nobody_is_told_until_roles_are_chosen(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    world: World,
    superuser_token_headers_async: dict[str, str],
) -> None:
    response = await async_client.get(
        f"{BASE}/settings",
        params={"organisation_id": world.org_id},
        headers=superuser_token_headers_async,
    )
    assert response.status_code == 200, response.text
    (setting,) = [row for row in response.json()["events"] if row["event_key"] == EVENT]
    assert setting["default_roles"] == setting["recipient_roles"] == []
    assert (
        setting["audience"]
        == "People with the chosen roles get new warnings. Active members who got a warning still hear when it changes or ends, even without the role."
    )
    assert setting["label"] == "Aerodrome and wind-shear warnings"
    assert setting["snoozable"] is setting["email_mutable"] is False
    await _issued(async_client, world)
    assert await outbox.drain(db_async, only_topics=TOPICS) == 1
    assert await _notices(db_async) == await _emails(db_async) == []


@pytest.mark.usefixtures("chosen")
async def test_the_warning_reaches_the_bell_and_cannot_be_snoozed(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    world: World,
    superuser_token_headers_async: dict[str, str],
) -> None:
    until = utc_now() + timedelta(hours=1)
    response = await async_client.post(
        f"{BASE}/snoozes",
        params={"organisation_id": world.org_id},
        headers=superuser_token_headers_async,
        json={"event_key": EVENT, "until": f"{until.isoformat()}Z"},
    )
    assert response.status_code == 409, response.text
    assert response.json()["code"] == "urgent_event_not_snoozable"
    db_async.add_all(
        [
            NotificationPreference(
                user_id=world.plain.id,
                event_key=EVENT,
                bell_enabled=False,
                email_enabled=False,
            ),
            NotificationSnooze(
                organisation_id=world.org_id, event_key=EVENT, until=until
            ),
        ]
    )
    await db_async.commit()
    await _issued(async_client, world)
    assert await outbox.drain(db_async, only_topics=TOPICS) == 1
    (notice,) = await _notices(db_async)
    assert notice.in_bell
    assert len(await _emails(db_async)) == 1


@pytest.mark.usefixtures("chosen")
async def test_a_repeated_event_tells_nobody_twice(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    world: World,
) -> None:
    await _issued(async_client, world)
    row = await db_async.scalar(
        select(outbox.Outbox).where(outbox.Outbox.topic == ISSUE)
    )
    assert row is not None
    await outbox.enqueue(
        db_async,
        topic=ISSUE,
        organisation_id=world.org_id,
        payload=dict(row.payload),
        dedupe_key="warning-replay",
    )
    await db_async.commit()
    assert await outbox.drain(db_async, only_topics=TOPICS) == 2
    assert len(await _notices(db_async)) == len(await _emails(db_async)) == 1


@pytest.mark.usefixtures("chosen")
async def test_an_amendment_names_the_warning_it_replaces(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    world: World,
) -> None:
    old_id = await _issued(
        async_client,
        world,
        kind="wind_shear",
        phenomenon="wind_shear",
        remarks="A" * 300,
    )
    made = await _amend(async_client, world, old_id)
    assert made.status_code == 201, made.text
    new_id = made.json()["id"]
    issued = await _check_and_issue(async_client, world, new_id)
    assert issued.status_code == 200, issued.text
    assert await outbox.drain(db_async, only_topics=TOPICS) == 2
    (notice,) = await _notices(db_async)
    assert notice.entity_id == new_id
    assert notice.title.startswith(
        f"Amended: TGPY Wind-shear warning No. {issued.json()['sequence']}"
    )
    warning = await db_async.get(AviationWarning, new_id)
    assert warning is not None
    assert notice.body.startswith(f"Valid {warning.valid_from:%d %b %Y %H:%M} UTC")
    assert f"{warning.valid_to:%d %b %Y %H:%M} UTC" in notice.body
    assert notice.body.index("A" * 300) < notice.body.index("Replaces warning No. 1")
    assert len(await _emails(db_async)) == 1


async def _cancel(client: httpx.AsyncClient, world: World, warning_id: str) -> None:
    response = await client.post(
        f"{API}/warnings/{warning_id}/cancel",
        headers=world.h(world.forecaster),
        json={"reason": "Conditions changed"},
    )
    assert response.status_code == 200, response.text


@pytest.mark.usefixtures("chosen")
async def test_a_cancellation_names_the_warning_that_ended(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    world: World,
) -> None:
    warning_id = await _issued(async_client, world)
    await _cancel(async_client, world, warning_id)
    assert await outbox.drain(db_async, only_topics=TOPICS) == 2
    (notice,) = await _notices(db_async)
    assert notice.entity_id == warning_id
    assert notice.title.startswith("Cancelled: TGPY Aerodrome warning No. 1")
    warning = await db_async.get(AviationWarning, warning_id)
    assert warning is not None
    assert warning.cancelled_at is not None
    cancelled = warning.cancelled_at
    local = cancelled - timedelta(hours=4)
    assert notice.body.startswith(
        f"This warning was cancelled at {cancelled:%d %b %Y %H:%M} UTC "
        f"({local:%d %b %Y %H:%M} Grenada)."
    )
    assert "Original validity" in notice.body
    assert "Observed" not in notice.body
    assert "all clear" not in f"{notice.title} {notice.body}".lower()
    assert len(await _emails(db_async)) == 1


@pytest.mark.usefixtures("chosen")
async def test_an_expired_warning_is_not_announced(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    world: World,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    await _issued(async_client, world)
    later = utc_now() + timedelta(days=1)
    monkeypatch.setattr(warning_notices, "utc_now", lambda: later)
    assert await outbox.drain(db_async, only_topics=TOPICS) == 1
    assert await _notices(db_async) == await _emails(db_async) == []


@pytest.mark.usefixtures("chosen", "mail_enabled")
async def test_a_queued_issue_email_is_skipped_after_cancellation(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    world: World,
) -> None:
    warning_id = await _issued(async_client, world)
    assert await outbox.drain(db_async, only_topics=TOPICS) == 1
    await _cancel(async_client, world, warning_id)
    sender = Mock()
    assert await dispatch.process_due_deliveries(session=db_async, sender=sender) == 1
    sender.assert_not_called()
    (delivery,) = await _emails(db_async)
    assert delivery.status == DeliveryStatus.SKIPPED.value
    assert await lost_mail.count_warnings(db_async, since=delivery.created_at) == 1


@pytest.mark.usefixtures("chosen", "mail_enabled")
@pytest.mark.parametrize("loss", ["membership", "role", "account"])
@pytest.mark.parametrize("failed", [False, True])
async def test_lost_eligibility_stops_a_queued_warning_email(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    world: World,
    role: Role,
    loss: str,
    failed: bool,
) -> None:
    await _issued(async_client, world)
    assert await outbox.drain(db_async, only_topics=TOPICS) == 1
    if failed:
        await dispatch.process_due_deliveries(
            session=db_async, sender=Mock(side_effect=TimeoutError)
        )
        (delivery,) = await _emails(db_async)
        delivery.next_retry_at = utc_now()
    if loss == "role":
        await db_async.execute(
            update(UserRoleAssignment)
            .where(
                UserRoleAssignment.user_id == world.plain.id,
                UserRoleAssignment.role_id == role.id,
                UserRoleAssignment.organisation_id == world.org_id,
            )
            .values(effective_to=utc_now())
        )
    elif loss == "account":
        world.plain.is_active = False
    else:
        await db_async.execute(
            update(Membership)
            .where(
                Membership.organisation_id == world.org_id,
                Membership.user_id == world.plain.id,
            )
            .values(status=MembershipStatus.REMOVED.value)
        )
    await db_async.commit()
    sender = Mock()
    assert await dispatch.process_due_deliveries(session=db_async, sender=sender) == 1
    sender.assert_not_called()
    (delivery,) = await _emails(db_async)
    assert delivery.status == DeliveryStatus.SKIPPED
    assert await lost_mail.count_warnings(db_async, since=delivery.created_at) == 0


@pytest.mark.usefixtures("chosen")
async def test_another_organisations_members_are_not_told(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    world: World,
    role: Role,
) -> None:
    elsewhere = await make_user(db_async)
    other = await make_org(
        db_async, "Other office", members=((elsewhere, MembershipRole.MEMBER),)
    )
    db_async.add(Organisation(id=other.id, code=other.id, name=other.name))
    await db_async.commit()
    await _assign(db_async, elsewhere, role, other.id)
    await _assign(db_async, world.checker, role, other.id)
    await _assign(db_async, elsewhere, role, world.org_id)
    await _assign(db_async, world.other_forecaster, role, world.org_id)
    world.other_forecaster.is_active = False
    await db_async.commit()
    await _issued(async_client, world)
    assert await outbox.drain(db_async, only_topics=TOPICS) == 1
    assert [row.recipient_user_id for row in await _notices(db_async)] == [
        world.plain.id
    ]
    assert len(await _emails(db_async)) == 1


@pytest.mark.usefixtures("chosen")
async def test_notification_failure_leaves_the_warning_issued(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    world: World,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def unavailable(*_args: object, **_kwargs: object) -> int:
        raise RuntimeError("Notification queue unavailable")

    with monkeypatch.context() as patch:
        patch.setattr(notification_service, "notify", unavailable)
        warning_id = await _issued(async_client, world)
        assert await outbox.drain(db_async, only_topics=TOPICS) == 0
    warning = await db_async.get(AviationWarning, warning_id)
    row = await db_async.scalar(
        select(outbox.Outbox).where(outbox.Outbox.topic == ISSUE)
    )
    assert warning is not None
    assert warning.status == "issued"
    assert row is not None
    assert row.attempts == 1
    assert row.last_error == "RuntimeError"
    assert (
        await outbox.drain(db_async, only_topics=TOPICS, now=row.next_attempt_at) == 1
    )
    assert len(await _notices(db_async)) == len(await _emails(db_async)) == 1


@pytest.mark.usefixtures("chosen", "mail_enabled")
@pytest.mark.parametrize("listed", [False, True])
async def test_staging_warning_email_uses_the_test_address_list(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    world: World,
    monkeypatch: pytest.MonkeyPatch,
    listed: bool,
) -> None:
    monkeypatch.setattr(recipients.settings, "ENVIRONMENT", "staging")
    monkeypatch.setattr(
        email_settings,
        "NON_PRODUCTION_RECIPIENTS",
        world.plain.email if listed else world.plain.email.split("@")[1],
    )
    await _issued(async_client, world)
    assert await outbox.drain(db_async, only_topics=TOPICS) == 1
    assert len(await _notices(db_async)) == 1
    sender = Mock()
    assert await dispatch.process_due_deliveries(
        session=db_async, sender=sender
    ) == int(listed)
    assert sender.call_count == int(listed)
    (delivery,) = await _emails(db_async)
    assert delivery.status == (
        DeliveryStatus.SENT if listed else DeliveryStatus.SKIPPED
    )
    assert delivery.last_error == (None if listed else recipients.HELD)


@pytest.mark.usefixtures("chosen", "mail_enabled")
async def test_warning_email_retry_reuses_provider_key(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    world: World,
) -> None:
    await _issued(async_client, world)
    assert await outbox.drain(db_async, only_topics=TOPICS) == 1
    sender = Mock(side_effect=TimeoutError("private provider response"))
    assert await dispatch.process_due_deliveries(session=db_async, sender=sender) == 1
    (delivery,) = await _emails(db_async)
    assert delivery.last_error == "Delivery failed: TimeoutError"
    assert delivery.next_retry_at is not None
    delivery.next_retry_at = utc_now()
    await db_async.commit()
    sender.side_effect = lambda **_: assert_no_open_transaction(db_async)
    assert await dispatch.process_due_deliveries(session=db_async, sender=sender) == 1
    assert sender.call_count == 2
    assert sender.call_args_list[0].kwargs == sender.call_args_list[1].kwargs
    assert delivery.status == DeliveryStatus.SENT


@pytest.mark.usefixtures("chosen", "mail_enabled")
@pytest.mark.parametrize("cancel", [True, False])
@pytest.mark.parametrize("middle_sent", [True, False])
async def test_unannounced_amendments_close_the_announced_warning(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    world: World,
    monkeypatch: pytest.MonkeyPatch,
    cancel: bool,
    middle_sent: bool,
) -> None:
    current = await _issued(async_client, world)
    assert await outbox.drain(db_async, only_topics=TOPICS) == 1
    assert await dispatch.process_due_deliveries(session=db_async, sender=Mock()) == 1
    for index in range(2):
        current = (await _amend(async_client, world, current)).json()["id"]
        assert (await _check_and_issue(async_client, world, current)).status_code == 200
        if index == 0 and middle_sent:
            await outbox.drain(db_async, only_topics=TOPICS)
            await dispatch.process_due_deliveries(session=db_async, sender=Mock())
    if cancel:
        await _cancel(async_client, world, current)
    else:
        later = utc_now() + timedelta(hours=5)
        monkeypatch.setattr(warning_notices, "utc_now", lambda: later)
        await service.expire_overdue(db_async, now=later)
        await db_async.commit()
    await outbox.drain(db_async, only_topics=TOPICS)
    (end,) = [n for n in await _notices(db_async) if n.entity_id == current]
    assert "No. 1 (" in end.body
    assert ("No. 2 (" in end.body) is middle_sent
    assert ("cancelled" if cancel else "ended") in end.body
    sender = Mock()
    await dispatch.process_due_deliveries(session=db_async, sender=sender)
    sender.assert_called_once()
    assert "No. 1 (" in sender.call_args.kwargs["html_content"]


@pytest.mark.usefixtures("chosen", "mail_enabled")
@pytest.mark.parametrize("sent", [True, False])
async def test_expiry_repairs_only_a_missed_amendment_email(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    world: World,
    monkeypatch: pytest.MonkeyPatch,
    sent: bool,
) -> None:
    first = await _issued(async_client, world)
    await outbox.drain(db_async, only_topics=TOPICS)
    await dispatch.process_due_deliveries(session=db_async, sender=Mock())
    replacement = (await _amend(async_client, world, first)).json()["id"]
    assert (await _check_and_issue(async_client, world, replacement)).status_code == 200
    await outbox.drain(db_async, only_topics=TOPICS)
    if sent:
        assert (
            await dispatch.process_due_deliveries(session=db_async, sender=Mock()) == 1
        )
    later = utc_now() + timedelta(hours=5)
    monkeypatch.setattr(warning_notices, "utc_now", lambda: later)
    await service.expire_overdue(db_async, now=later)
    await db_async.commit()
    await outbox.drain(db_async, only_topics=TOPICS)
    sender = Mock()
    await dispatch.process_due_deliveries(session=db_async, sender=sender)
    if sent:
        sender.assert_not_called()
    else:
        sender.assert_called_once()
        assert "ended" in sender.call_args.kwargs["html_content"]


@pytest.mark.usefixtures("chosen", "mail_enabled")
async def test_trend_and_plain_remarks(
    async_client: httpx.AsyncClient, db_async: AsyncSession, world: World
) -> None:
    await _issued(async_client, world, remarks="pilot's report")
    await outbox.drain(db_async, only_topics=TOPICS)
    (notice,) = await _notices(db_async)
    assert "Intensifying" in notice.body
    assert "Remarks: pilot's report" in notice.body
    sender = Mock()
    await dispatch.process_due_deliveries(session=db_async, sender=sender)
    assert "pilot&#39;s report" in sender.call_args.kwargs["html_content"]


@pytest.mark.usefixtures("chosen", "mail_enabled")
async def test_clear_roles_stops_queued_and_future_notices(
    async_client: httpx.AsyncClient, db_async: AsyncSession, world: World
) -> None:
    await _issued(async_client, world)
    await outbox.drain(db_async, only_topics=TOPICS)
    response = await async_client.put(
        f"{BASE}/settings/{EVENT}",
        params={"organisation_id": world.org_id},
        headers=world.h(world.owner),
        json={"enabled": True, "email_enabled": True, "recipient_roles": []},
    )
    assert response.status_code == 200
    await _issued(async_client, world)
    await outbox.drain(db_async, only_topics=TOPICS)
    sender = Mock()
    await dispatch.process_due_deliveries(session=db_async, sender=sender)
    sender.assert_not_called()
    (delivery,) = await _emails(db_async)
    assert delivery.status == DeliveryStatus.SKIPPED


@pytest.mark.usefixtures("chosen", "mail_enabled")
@pytest.mark.parametrize(
    ("change", "ordinary"),
    [
        ("address", False),
        ("closed", False),
        ("expired", False),
        ("concurrent", False),
        ("address", True),
        ("closed", True),
    ],
)
async def test_delivery_lease(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    world: World,
    monkeypatch: pytest.MonkeyPatch,
    change: str,
    ordinary: bool,
) -> None:
    await _issued(async_client, world)
    await outbox.drain(db_async, only_topics=TOPICS)
    (delivery,) = await _emails(db_async)
    if ordinary:
        (notice,) = await _notices(db_async)
        notice.event_key = "hr.test"
        await db_async.commit()
    sender = Mock()
    render = dispatch.render_email
    other_counts = []
    later = utc_now() + timedelta(minutes=6)

    async def during_render(notice: Notification) -> tuple[str, str]:
        assert_no_open_transaction(db_async)
        async with async_session_factory() as other:
            if change in ("address", "closed"):
                await other.execute(
                    update(User)
                    .where(User.id == world.plain.id)
                    .values(email="new@example.com", is_active=change != "closed")
                )
                await other.commit()
            elif change == "expired":
                monkeypatch.setattr(dispatch, "utc_now", lambda: later)
            else:
                other_counts.append(
                    await dispatch.process_due_deliveries(session=other, sender=sender)
                )
        return await render(notice)

    monkeypatch.setattr(dispatch, "render_email", during_render)
    assert await dispatch.process_due_deliveries(session=db_async, sender=sender) == 1
    if change == "closed":
        sender.assert_not_called()
        assert delivery.status == DeliveryStatus.SKIPPED
        return
    if change == "concurrent":
        assert other_counts == [0]
    else:
        sender.assert_not_called()
        monkeypatch.setattr(dispatch, "render_email", render)
        assert (
            await dispatch.process_due_deliveries(session=db_async, sender=sender) == 1
        )
    sender.assert_called_once()
    assert sender.call_args.kwargs["email_to"] == (
        "new@example.com" if change == "address" else world.plain.email
    )


@pytest.mark.usefixtures("chosen", "mail_enabled")
async def test_urgent_warning_retries_past_the_ordinary_limit(
    async_client: httpx.AsyncClient, db_async: AsyncSession, world: World
) -> None:
    await _issued(async_client, world)
    await outbox.drain(db_async, only_topics=TOPICS)
    (delivery,) = await _emails(db_async)
    delivery.attempts = 10
    await db_async.commit()
    sender = Mock(side_effect=TimeoutError)
    await dispatch.process_due_deliveries(session=db_async, sender=sender)
    assert delivery.next_retry_at is not None
    assert delivery.next_retry_at <= utc_now() + timedelta(minutes=15)
    delivery.next_retry_at = utc_now()
    await db_async.commit()
    await dispatch.process_due_deliveries(session=db_async, sender=sender)
    assert delivery.next_retry_at is not None
    assert delivery.attempts == 12


@pytest.mark.usefixtures("chosen", "mail_enabled")
@pytest.mark.parametrize("late", [False, True])
async def test_recovery_after_provider_acceptance(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    world: World,
    monkeypatch: pytest.MonkeyPatch,
    late: bool,
) -> None:
    await _issued(async_client, world)
    await outbox.drain(db_async, only_topics=TOPICS)
    sender = Mock()
    run_send = dispatch.email_module.run_send

    async def interrupted_send(*args: object, **kwargs: object) -> None:
        await run_send(*args, **kwargs)
        if not late:
            raise asyncio.CancelledError
        monkeypatch.setattr(dispatch.email_module, "run_send", run_send)
        await recover()
        raise TimeoutError

    async def recover() -> None:
        async with async_session_factory() as other:
            (delivery,) = await _emails(other)
            assert delivery.next_retry_at is not None
            later = delivery.next_retry_at + timedelta(seconds=1)
            monkeypatch.setattr(dispatch, "utc_now", lambda: later)
            assert (
                await dispatch.process_due_deliveries(session=other, sender=sender) == 1
            )

    monkeypatch.setattr(dispatch.email_module, "run_send", interrupted_send)
    if late:
        await dispatch.process_due_deliveries(session=db_async, sender=sender)
    else:
        with pytest.raises(asyncio.CancelledError):
            await dispatch.process_due_deliveries(session=db_async, sender=sender)
        monkeypatch.setattr(dispatch.email_module, "run_send", run_send)
        await recover()
    assert sender.call_count == 2
    assert sender.call_args_list[0].kwargs == sender.call_args_list[1].kwargs
    (recorded,) = await _emails(db_async)
    await db_async.refresh(recorded)
    assert recorded.status == DeliveryStatus.SENT
    assert recorded.attempts == 1


@pytest.mark.usefixtures("chosen", "mail_enabled")
async def test_crashed_worker_leaves_a_recoverable_claim(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    world: World,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    await _issued(async_client, world)
    await outbox.drain(db_async, only_topics=TOPICS)
    sender = Mock()

    async def crash(_notice: Notification) -> tuple[str, str]:
        raise asyncio.CancelledError

    with monkeypatch.context() as patch:
        patch.setattr(dispatch, "render_email", crash)
        with pytest.raises(asyncio.CancelledError):
            await dispatch.process_due_deliveries(session=db_async, sender=sender)
    async with async_session_factory() as other:
        (delivery,) = await _emails(other)
        assert delivery.next_retry_at is not None
        assert await dispatch.process_due_deliveries(session=other, sender=sender) == 0
        later = delivery.next_retry_at + timedelta(seconds=1)
        monkeypatch.setattr(dispatch, "utc_now", lambda: later)
        assert await dispatch.process_due_deliveries(session=other, sender=sender) == 1
        sender.assert_called_once()
        assert (
            sender.call_args.kwargs["idempotency_key"]
            == f"notification-delivery/{delivery.id}"
        )


@pytest.mark.usefixtures("chosen", "mail_enabled")
@pytest.mark.parametrize("too_late", [True, False])
async def test_lost_warning_delivery(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    world: World,
    too_late: bool,
) -> None:
    since = utc_now()
    await _issued(async_client, world)
    await outbox.drain(db_async, only_topics=TOPICS)
    (delivery,) = await _emails(db_async)
    if too_late:
        delivery.created_at = since - timedelta(days=1)
    else:
        delivery.attempts = retry.URGENT.max_attempts - 1
    await db_async.commit()
    await dispatch.process_due_deliveries(
        session=db_async, sender=Mock(side_effect=TimeoutError)
    )
    assert await lost_mail.count(db_async, since=since) == 1
    assert await lost_mail.count_warnings(db_async, since=since) == 1
    assert await lost_mail.count_warnings(db_async, since=utc_now()) == 0


@pytest.mark.usefixtures("chosen")
async def test_warning_event_precedes_older_work(
    async_client: httpx.AsyncClient, db_async: AsyncSession, world: World
) -> None:
    await _issued(async_client, world)
    other = ISSUE.replace(":notifications:", ":opspicture:")
    result = await db_async.execute(
        update(outbox.Outbox)
        .where(outbox.Outbox.topic == other)
        .values(next_attempt_at=utc_now() - timedelta(minutes=1))
        .returning(outbox.Outbox.id)
    )
    assert result.scalar_one()
    await db_async.commit()
    await outbox.drain(db_async, only_topics={ISSUE, other}, limit=1)
    assert len(await _notices(db_async)) == 1


@pytest.mark.usefixtures("chosen", "mail_enabled")
async def test_warning_precedes_failing_backlog(
    async_client: httpx.AsyncClient, db_async: AsyncSession, world: World
) -> None:
    for _ in range(5):
        notice = Notification(
            recipient_user_id=world.plain.id, event_key="ordinary", title="Ordinary"
        )
        db_async.add(notice)
        await db_async.flush()
        db_async.add(NotificationDelivery(notification_id=notice.id))
    await db_async.commit()
    await _issued(async_client, world)
    await outbox.drain(db_async, only_topics=TOPICS)
    sender = Mock(side_effect=TimeoutError)
    await dispatch.process_due_deliveries(session=db_async, sender=sender)
    assert "Aerodrome warning" in sender.call_args_list[0].kwargs["subject"]
    assert sender.call_count == 4


@pytest.mark.usefixtures("chosen", "mail_enabled")
@pytest.mark.parametrize("step", ["amended", "cancelled", "ended"])
@pytest.mark.parametrize("loss", ["role", "account", "membership"])
async def test_followup_requires_active_membership_but_not_the_original_role(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    world: World,
    monkeypatch: pytest.MonkeyPatch,
    step: str,
    loss: str,
) -> None:
    first = await _issued(async_client, world)
    await outbox.drain(db_async, only_topics=TOPICS)
    await dispatch.process_due_deliveries(session=db_async, sender=Mock())
    await db_async.execute(
        update(UserRoleAssignment)
        .where(UserRoleAssignment.user_id == world.plain.id)
        .values(effective_to=utc_now())
    )
    if loss == "account":
        world.plain.is_active = False
    elif loss == "membership":
        await db_async.execute(
            update(Membership)
            .where(
                Membership.organisation_id == world.org_id,
                Membership.user_id == world.plain.id,
            )
            .values(status=MembershipStatus.REMOVED.value)
        )
    await db_async.commit()
    if step == "cancelled":
        await _cancel(async_client, world, first)
    else:
        replacement = (await _amend(async_client, world, first)).json()["id"]
        assert (
            await _check_and_issue(async_client, world, replacement)
        ).status_code == 200
        if step == "ended":
            later = utc_now() + timedelta(hours=5)
            monkeypatch.setattr(warning_notices, "utc_now", lambda: later)
    await outbox.drain(db_async, only_topics=TOPICS)
    assert len(await _notices(db_async)) == (2 if loss == "role" else 1)
    sender = Mock()
    await dispatch.process_due_deliveries(session=db_async, sender=sender)
    assert sender.call_count == int(loss == "role")


@pytest.mark.usefixtures("chosen")
async def test_dead_warning_event_counts_once(
    async_client: httpx.AsyncClient, db_async: AsyncSession, world: World
) -> None:
    since = utc_now()
    await _issued(async_client, world)
    await db_async.execute(
        update(outbox.Outbox)
        .where(outbox.Outbox.topic.like("event:%:aviationmet.%"))
        .values(status=outbox.OutboxStatus.DEAD.value)
    )
    assert await lost_mail.count_warnings(db_async, since=since) == 1
    assert await lost_mail.count(db_async, since=since) == 1
    assert await lost_mail.count_warnings(db_async, since=utc_now()) == 0


@pytest.mark.usefixtures("chosen", "mail_enabled")
@pytest.mark.parametrize("kind", ["cancel", "closed", "ordinary"])
async def test_skip_after_failure_is_lost(
    async_client: httpx.AsyncClient, db_async: AsyncSession, world: World, kind: str
) -> None:
    since = utc_now()
    warning = await _issued(async_client, world)
    await outbox.drain(db_async, only_topics=TOPICS)
    (delivery,) = await _emails(db_async)
    if kind == "ordinary":
        (notice,) = await _notices(db_async)
        notice.event_key = "hr.test"
        await db_async.commit()
    await dispatch.process_due_deliveries(
        session=db_async, sender=Mock(side_effect=TimeoutError)
    )
    assert delivery.next_retry_at is not None
    if kind == "cancel":
        await _cancel(async_client, world, warning)
    else:
        world.plain.is_active = False
    delivery.next_retry_at = utc_now()
    await db_async.commit()
    await dispatch.process_due_deliveries(session=db_async, sender=Mock())
    assert delivery.status == DeliveryStatus.SKIPPED
    assert await lost_mail.count(db_async, since=since) == int(kind != "closed")
    assert await lost_mail.count_warnings(db_async, since=since) == int(
        kind == "cancel"
    )


@pytest.mark.usefixtures("chosen")
async def test_warning_event_precedes_older_cap_mail(
    async_client: httpx.AsyncClient, db_async: AsyncSession, world: World
) -> None:
    await outbox.enqueue(
        db_async,
        topic="email.send",
        payload={"template": "cap-alert"},
        dedupe_key="older-cap",
    )
    await db_async.commit()
    await _issued(async_client, world)
    await outbox.drain(db_async, only_topics={ISSUE, "email.send"}, limit=1)
    assert len(await _notices(db_async)) == 1


@pytest.mark.usefixtures("chosen", "mail_enabled")
async def test_warning_retry_due_during_ordinary_failures(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    world: World,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    await _issued(async_client, world)
    await outbox.drain(db_async, only_topics=TOPICS)
    (warning,) = await _emails(db_async)
    await dispatch.process_due_deliveries(
        session=db_async, sender=Mock(side_effect=TimeoutError)
    )
    assert warning.next_retry_at is not None
    due = warning.next_retry_at
    for _ in range(4):
        notice = Notification(
            recipient_user_id=world.plain.id, event_key="hr.test", title="Ordinary"
        )
        db_async.add(notice)
        await db_async.flush()
        db_async.add(NotificationDelivery(notification_id=notice.id))
    await db_async.commit()

    def fail(**kwargs: object) -> None:
        if kwargs["subject"] == "Ordinary":
            if sender.call_count == 3:
                monkeypatch.setattr(dispatch, "utc_now", lambda: due)
            raise TimeoutError

    sender = Mock(side_effect=fail)
    await dispatch.process_due_deliveries(session=db_async, sender=sender)
    assert warning.status == DeliveryStatus.SENT
    assert sender.call_count == 4


@pytest.mark.usefixtures("chosen", "mail_enabled")
async def test_send_checks_only_its_recipient(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    world: World,
    role: Role,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    await _issued(async_client, world)
    await outbox.drain(db_async, only_topics=TOPICS)
    await _assign(db_async, world.checker, role, world.org_id)
    policy = notification_service.auth_policy
    checks = AsyncMock(wraps=policy.active_assignments_of)
    monkeypatch.setattr(policy, "active_assignments_of", checks)
    sender = Mock()
    await dispatch.process_due_deliveries(session=db_async, sender=sender)
    sender.assert_called_once()
    assert checks.await_args.kwargs["user_ids"] == [world.plain.id]


@pytest.mark.usefixtures("chosen", "mail_enabled")
@pytest.mark.parametrize("failed", [False, True])
@pytest.mark.parametrize("step", ["amended", "amended twice", "cancelled", "expired"])
async def test_missed_warning(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    world: World,
    monkeypatch: pytest.MonkeyPatch,
    step: str,
    failed: bool,
) -> None:
    since = utc_now()
    original = await _issued(async_client, world)
    await outbox.drain(db_async, only_topics=TOPICS)
    (delivery,) = await _emails(db_async)
    if failed:
        await dispatch.process_due_deliveries(
            session=db_async, sender=Mock(side_effect=TimeoutError)
        )
        delivery.next_retry_at = utc_now()
        await db_async.commit()
    if step.startswith("amended"):
        latest = original
        for _ in range(2 if step == "amended twice" else 1):
            amendment = await _amend(async_client, world, latest)
            response = await _check_and_issue(
                async_client, world, amendment.json()["id"]
            )
            assert response.status_code == 200
            latest = amendment.json()["id"]
    elif step == "cancelled":
        await _cancel(async_client, world, original)
    else:
        monkeypatch.setattr(
            warning_notices, "utc_now", lambda: utc_now() + timedelta(days=1)
        )
    await dispatch.process_due_deliveries(session=db_async, sender=Mock())
    assert delivery.status == DeliveryStatus.SKIPPED
    assert await lost_mail.count(db_async, since=since) == 1
    assert await lost_mail.count_warnings(db_async, since=since) == 1
    if step != "expired":
        await outbox.drain(db_async, only_topics=TOPICS)
        await dispatch.process_due_deliveries(session=db_async, sender=Mock())
        assert await lost_mail.count(db_async, since=since) == 0
        assert await lost_mail.count_warnings(db_async, since=since) == 0
        notices = await _notices(db_async)
        first = next(n for n in notices if n.id == delivery.notification_id)
        followup = next(n for n in notices if n.id != delivery.notification_id)
        told = next(
            d for d in await _emails(db_async) if d.notification_id == followup.id
        )
        # In time at the limit; a second later the warning was missed. The time runs
        # from the issue, not from our notice, which a slow queue makes later.
        warning = await db_async.get(AviationWarning, original)
        assert warning is not None
        assert warning.issued_at is not None
        limit = warning.issued_at + aviationmet_handlers.TOLD_WITHIN
        first.created_at += timedelta(minutes=5)
        for sent_at, lost in (
            (limit, 0),
            (limit + timedelta(seconds=1), 1),
            (None, 1),
            (limit, 0),
        ):
            told.sent_at = sent_at
            await db_async.flush()
            assert await lost_mail.count_warnings(db_async, since=since) == lost
            assert await lost_mail.count(db_async, since=since) == lost
        # Neither a follow-up in another organisation nor one for someone else covers it.
        organisation_id = followup.organisation_id
        followup.organisation_id = None
        await db_async.flush()
        assert await lost_mail.count_warnings(db_async, since=since) == 1
        followup.organisation_id = organisation_id
        followup.recipient_user_id = world.checker.id
        await db_async.flush()
        assert await lost_mail.count_warnings(db_async, since=since) == 1
        assert await lost_mail.count(db_async, since=since) == 1


@pytest.mark.usefixtures("chosen", "mail_enabled")
async def test_each_missed_warning_is_judged_from_its_own_issue(
    async_client: httpx.AsyncClient, db_async: AsyncSession, world: World
) -> None:
    since = utc_now()
    original = latest = await _issued(async_client, world)
    for _ in range(2):
        await outbox.drain(db_async, only_topics=TOPICS)
        latest = (await _amend(async_client, world, latest)).json()["id"]
        response = await _check_and_issue(async_client, world, latest)
        assert response.status_code == 200
    await dispatch.process_due_deliveries(session=db_async, sender=Mock())
    await outbox.drain(db_async, only_topics=TOPICS)
    await dispatch.process_due_deliveries(session=db_async, sender=Mock())
    assert await lost_mail.count_warnings(db_async, since=since) == 0
    # The last amendment came in time for the second warning, not for the first.
    first = await db_async.get(AviationWarning, original)
    assert first is not None
    assert first.issued_at is not None
    first.issued_at -= timedelta(minutes=20)
    await db_async.flush()
    assert await lost_mail.count_warnings(db_async, since=since) == 1


@pytest.mark.usefixtures("chosen", "mail_enabled")
@pytest.mark.parametrize("eligible", [True, False])
async def test_a_cancellation_past_its_day_is_lost_unless_the_person_left(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    world: World,
    monkeypatch: pytest.MonkeyPatch,
    eligible: bool,
) -> None:
    since = utc_now()
    original = await _issued(async_client, world)
    await outbox.drain(db_async, only_topics=TOPICS)
    await dispatch.process_due_deliveries(session=db_async, sender=Mock())
    await _cancel(async_client, world, original)
    await outbox.drain(db_async, only_topics=TOPICS)
    await dispatch.process_due_deliveries(
        session=db_async, sender=Mock(side_effect=TimeoutError)
    )
    delivery = next(d for d in await _emails(db_async) if d.sent_at is None)
    assert delivery.attempts == 1
    delivery.next_retry_at = utc_now()
    if not eligible:
        await db_async.execute(
            update(Membership)
            .where(Membership.user_id == world.plain.id)
            .values(status=MembershipStatus.REMOVED.value)
        )
    await db_async.commit()
    monkeypatch.setattr(
        warning_notices, "utc_now", lambda: utc_now() + timedelta(days=1)
    )
    sender = Mock()
    await dispatch.process_due_deliveries(session=db_async, sender=sender)
    sender.assert_not_called()
    assert delivery.status == DeliveryStatus.SKIPPED
    assert delivery.last_error == (
        aviationmet_handlers.TOO_OLD if eligible else aviationmet_handlers.INELIGIBLE
    )
    assert await lost_mail.count_warnings(db_async, since=since) == int(eligible)
    assert await lost_mail.count(db_async, since=since) == int(eligible)


@pytest.mark.usefixtures("chosen", "mail_enabled")
async def test_the_cancellation_of_an_amendment_covers_the_first_warning(
    async_client: httpx.AsyncClient, db_async: AsyncSession, world: World
) -> None:
    since = utc_now()
    original = await _issued(async_client, world)
    await outbox.drain(db_async, only_topics=TOPICS)
    amendment = (await _amend(async_client, world, original)).json()["id"]
    response = await _check_and_issue(async_client, world, amendment)
    assert response.status_code == 200
    await outbox.drain(db_async, only_topics=TOPICS)
    await _cancel(async_client, world, amendment)
    await dispatch.process_due_deliveries(session=db_async, sender=Mock())
    assert await lost_mail.count_warnings(db_async, since=since) == 2
    await outbox.drain(db_async, only_topics=TOPICS)
    await dispatch.process_due_deliveries(session=db_async, sender=Mock())
    assert await lost_mail.count_warnings(db_async, since=since) == 0


@pytest.mark.usefixtures("chosen", "mail_enabled")
async def test_ordinary_mail_continues_after_urgent_failures(
    async_client: httpx.AsyncClient, db_async: AsyncSession, world: World
) -> None:
    await _issued(async_client, world)
    await outbox.drain(db_async, only_topics=TOPICS)
    (warning,) = await _notices(db_async)
    for _ in range(3):
        db_async.add(NotificationDelivery(notification_id=warning.id))
    notice = Notification(
        recipient_user_id=world.plain.id, event_key="hr.test", title="Ordinary"
    )
    db_async.add(notice)
    await db_async.flush()
    ordinary = NotificationDelivery(notification_id=notice.id)
    db_async.add(ordinary)
    await db_async.commit()
    sender = Mock(side_effect=[TimeoutError, TimeoutError, TimeoutError, None])
    await dispatch.process_due_deliveries(session=db_async, sender=sender)
    assert ordinary.status == DeliveryStatus.SENT
    assert sender.call_count == 4
