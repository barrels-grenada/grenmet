from datetime import timedelta
from unittest.mock import AsyncMock, Mock

import pytest
from sqlalchemy import select

from src.auth import closures, sessions
from src.auth.service import delete_user
from src.auth.session_policy import session_policy
from src.db_io import assert_no_open_transaction
from src.notifications import dispatch, service
from src.notifications.models import NotificationDelivery
from src.push import service as push
from src.push import staff
from src.push.models import StaffDevice
from src.utils.datetime import utc_now
from tests.factories import make_user
from tests.notifications.test_bell_and_groups import CALM, URGENT, _prefer
from tests.push.test_push import _body
from tests.push.test_push import push_on as enable_keys

push_on = enable_keys
pytestmark = pytest.mark.usefixtures("production_delivery", "push_on")
URL = "/api/v1/push/me/subscriptions"


async def login(db, user):
    row, _ = await sessions.create_session(session=db, user=user)
    token, _ = sessions.issue_access_token_for_user(user=user, db_session=row)
    return row, {"Authorization": f"Bearer {token}"}


async def subscribe(client, headers, body):
    response = await client.post(URL, headers=headers, json=body)
    assert response.status_code == 201, response.text


async def test_ownership(async_client, db_async):
    _, first = await login(db_async, await make_user(db_async))
    _, second = await login(db_async, await make_user(db_async))
    body = _body()
    endpoint = {"endpoint": body["endpoint"]}

    async def active(headers):
        result = await async_client.post(
            URL + "/status", headers=headers, json=endpoint
        )
        return result.json()["enabled"]

    await subscribe(async_client, first, body)
    assert not await active(second)
    await subscribe(async_client, second, body)
    await async_client.request("DELETE", URL, headers=first, json=endpoint)
    assert not await active(first)
    assert await active(second)


async def notify(db, user, key=URGENT):
    await service.notify(
        db,
        event_key=key,
        organisation_id=None,
        recipients=(user.id,),
        context={"n": "private"},
        link_path="https://example.org/private",
    )
    await db.commit()


@pytest.mark.parametrize(
    "stop", ["browser", "all", "disabled", "closed", "deleted", "no device", "off"]
)
async def test_no_send(stop, async_client, db_async, monkeypatch):
    user = await make_user(db_async)
    row, headers = await login(db_async, user)
    if stop != "no device":
        await subscribe(async_client, headers, _body())
    await notify(db_async, user, CALM if stop == "off" else URGENT)
    if stop == "browser":
        await sessions.end_sign_in(session=db_async, db_session=row, this_device=True)
    elif stop == "all":
        await sessions.revoke_user_sessions(session=db_async, user_id=user.id)
    elif stop == "disabled":
        user.is_active = False
    elif stop == "closed":
        await closures.close(db_async, user_id=user.id, erase_business_contacts=False)
    elif stop == "deleted":
        await delete_user(session=db_async, user=user)
    await db_async.commit()
    send = AsyncMock()
    monkeypatch.setattr(push, "send", send)
    await dispatch.process_due_deliveries(session=db_async, sender=Mock())
    send.assert_not_awaited()


@pytest.mark.parametrize("address", ["not allowed", "changed in the send"])
async def test_email_rules_do_not_silence_a_browser(
    address, async_client, db_async, monkeypatch
):
    user = await make_user(db_async)
    _, headers = await login(db_async, user)
    await subscribe(async_client, headers, _body())
    await _prefer(
        db_async, user, CALM, bell_enabled=True, email_enabled=False, push_enabled=True
    )
    await notify(db_async, user, CALM)
    if address == "not allowed":
        monkeypatch.setattr(
            type(dispatch.notification_settings), "email_allowed", lambda *_: False
        )
    else:
        find = dispatch._browser_target

        async def changed(session, notice, delivery):
            user.email = f"new-{user.email}"
            await session.commit()
            return await find(session, notice, delivery)

        monkeypatch.setattr(dispatch, "_browser_target", changed)
    send = AsyncMock(return_value=push.SendOutcome(ok=True))
    monkeypatch.setattr(push, "send", send)
    await dispatch.process_due_deliveries(session=db_async, sender=Mock())
    send.assert_awaited_once()


async def test_retry_only_failed_device(async_client, db_async, monkeypatch):
    user = await make_user(db_async)
    for _ in range(2):
        _, headers = await login(db_async, user)
        await subscribe(async_client, headers, _body())
    await _prefer(
        db_async, user, CALM, bell_enabled=False, email_enabled=False, push_enabled=True
    )
    await notify(db_async, user, CALM)
    seen = []

    async def send(device, payload):
        assert_no_open_transaction(db_async)
        assert set(payload) == {"title", "url"}
        assert payload["url"].endswith("/notifications")
        assert "private" not in str(payload)
        seen.append(device.id)
        return push.SendOutcome(ok=len(seen) == 1, gone=len(seen) == 3)

    monkeypatch.setattr(push, "send", send)
    await dispatch.process_due_deliveries(session=db_async, sender=Mock())
    retry = (
        await db_async.scalars(
            select(NotificationDelivery).where(
                NotificationDelivery.next_retry_at.is_not(None)
            )
        )
    ).one()
    retry.next_retry_at = retry.created_at
    await db_async.commit()
    await dispatch.process_due_deliveries(session=db_async, sender=Mock())
    assert len(seen) == 3
    assert seen[0] != seen[1] == seen[2]
    await notify(db_async, user)
    await dispatch.process_due_deliveries(session=db_async, sender=Mock())
    assert len(seen) == 4
    assert seen[-1] == seen[0]


async def test_staging_holds_push(async_client, db_async, monkeypatch):
    from src import recipients

    user = await make_user(db_async)
    _, headers = await login(db_async, user)
    await subscribe(async_client, headers, _body())
    monkeypatch.setattr(recipients.settings, "ENVIRONMENT", "staging")
    await notify(db_async, user)
    push_row = await db_async.scalar(
        select(NotificationDelivery).where(NotificationDelivery.channel == "push")
    )
    assert push_row.last_error == recipients.HELD
    send = AsyncMock()
    monkeypatch.setattr(push, "send", send)
    await dispatch.process_due_deliveries(session=db_async, sender=Mock())
    send.assert_not_awaited()


async def test_limit_validation_and_renewal(async_client, db_async, monkeypatch):

    monkeypatch.setattr(staff, "MAX_DEVICES", 1)
    _, headers = await login(db_async, await make_user(db_async))
    invalid = await async_client.post(
        URL, headers=headers, json=_body("https://example.org/not-push")
    )
    assert invalid.status_code == 422
    body = _body()
    await subscribe(async_client, headers, body)
    await subscribe(async_client, headers, body)
    denied = await async_client.post(URL, headers=headers, json=_body())
    assert denied.status_code == 409


@pytest.mark.parametrize(
    ("app", "hours", "expected"),
    [("gaa-admin", 2, True), ("gaa-admin", 13, False), (None, None, False)],
)
async def test_idle_browser(async_client, db_async, monkeypatch, app, hours, expected):
    user = await make_user(db_async)
    login_row, headers = await login(db_async, user)
    await subscribe(async_client, headers, _body())
    login_row.app_name = app
    age = (
        timedelta(hours=hours)
        if hours
        else session_policy(None).idle + timedelta(minutes=1)
    )
    login_row.signed_in_at = login_row.last_used_at = utc_now() - age
    await db_async.commit()
    await notify(db_async, user)
    devices = await staff.devices(db_async, [user.id])
    assert bool(devices) == expected
    device_id = await db_async.scalar(
        select(StaffDevice.id).where(StaffDevice.user_id == user.id)
    )
    assert bool(await staff.target(db_async, user.id, device_id)) == expected
    send = AsyncMock(return_value=push.SendOutcome(ok=True))
    monkeypatch.setattr(push, "send", send)
    await dispatch.process_due_deliveries(session=db_async, sender=Mock())
    assert send.await_count == int(expected)


async def test_restore_only_own_browser(async_client, db_async, monkeypatch):
    owner = await make_user(db_async)
    other = await make_user(db_async)
    first, headers = await login(db_async, owner)
    body = _body()
    await subscribe(async_client, headers, body)
    await sessions.end_sign_in(session=db_async, db_session=first, this_device=True)
    await db_async.commit()
    send = AsyncMock(return_value=push.SendOutcome(ok=True))
    monkeypatch.setattr(push, "send", send)

    async def load(user):
        _, headers = await login(db_async, user)
        response = await async_client.post(
            URL + "/status", headers=headers, json={"endpoint": body["endpoint"]}
        )
        return response.json()["enabled"]

    assert not await load(other)
    await notify(db_async, owner)
    await notify(db_async, other)
    await dispatch.process_due_deliveries(session=db_async, sender=Mock())
    send.assert_not_awaited()
    assert await load(owner)
    await notify(db_async, owner)
    await dispatch.process_due_deliveries(session=db_async, sender=Mock())
    send.assert_awaited_once()


async def test_replace_only_oldest_ended_at_capacity(
    async_client, db_async, monkeypatch
):
    monkeypatch.setattr(staff, "MAX_DEVICES", 3)
    user = await make_user(db_async)
    bodies = [_body() for _ in range(4)]

    async def endpoints():
        return set(
            await db_async.scalars(
                select(StaffDevice.endpoint).where(StaffDevice.user_id == user.id)
            )
        )

    for i, body in enumerate(bodies):
        row, headers = await login(db_async, user)
        await subscribe(async_client, headers, body)
        if i in (1, 2):
            await sessions.end_sign_in(
                session=db_async, db_session=row, this_device=True
            )
            await db_async.commit()
        if i == 2:
            assert await endpoints() == {b["endpoint"] for b in bodies[:3]}
    assert await endpoints() == {bodies[i]["endpoint"] for i in (0, 2, 3)}


@pytest.mark.parametrize("broken", ["email", "push"])
async def test_channel_outage(async_client, db_async, monkeypatch, broken):
    user = await make_user(db_async)
    _, headers = await login(db_async, user)
    await subscribe(async_client, headers, _body())
    await _prefer(db_async, user, CALM, email_enabled=True, push_enabled=True)
    for _ in range(4):
        await notify(db_async, user, CALM)
    rows = list(
        await db_async.scalars(
            select(NotificationDelivery).order_by(NotificationDelivery.created_at)
        )
    )
    failing = [r for r in rows if r.channel == broken]
    healthy = [r for r in rows if r.channel != broken]
    assert len(failing) == len(healthy) == 4
    now = utc_now() - timedelta(minutes=1)
    for i, row in enumerate(failing + healthy):
        row.created_at = now + timedelta(seconds=i)
    await db_async.commit()
    seen = []

    async def deliver(_session, row, _sender, *, max_attempts):
        assert max_attempts > 0
        seen.append(row.id)
        row.next_retry_at = utc_now() + timedelta(minutes=1)
        return row.channel == broken

    monkeypatch.setattr(dispatch, "_deliver", deliver)
    await dispatch.process_due_deliveries(session=db_async)
    assert seen == [row.id for row in failing[:3] + healthy]
