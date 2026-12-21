"""Notify-me sign-up for coming-soon Barrels apps (#2475).

The app-id parity with the shared catalogue is checked by a repository guardrail
test (app-waitlist-parity), not here.
"""

import re
import uuid
from urllib.parse import parse_qs, urlparse

import httpx
import pytest
from fakeredis import FakeAsyncRedis
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.app_waitlists import app_waitlist
from src.app_waitlists import service as app_waitlists_service
from src.auth.lockout import LoginLockout
from src.notifications.models import OutboundEmail
from src.subscriptions.models import ListSubscription, SubscriptionStatus
from src.utils.datetime import utc_now
from src.utils.email_hash import hash_email

_URL = "/api/v1/subscriptions/public/apps"
# The sign-up cap per address, across apps, per hour (app_waitlists service APP_NOTICE_EMAIL_LIMIT).
_CAP = 3


@pytest.fixture(autouse=True)
def _fresh_sign_up_cap(monkeypatch: pytest.MonkeyPatch) -> None:
    """A per-test, in-memory cap, so counts never leak between tests."""
    monkeypatch.setattr(
        app_waitlists_service,
        "APP_NOTICE_EMAIL_LIMIT",
        LoginLockout(
            redis_url=None,
            max_attempts=_CAP,
            lockout_seconds=3600,
            window_seconds=3600,
            client=FakeAsyncRedis(decode_responses=True),
            prefix="appnoticeemail",
        ),
    )


def _address() -> str:
    return f"reader-{uuid.uuid4().hex[:10]}@example.com"


def test_list_key_is_prefixed_and_fits_the_list_key_pattern() -> None:
    for app_id in app_waitlist.COMING_SOON_APP_NAMES:
        key = app_waitlist.list_key(app_id)
        assert key.startswith(app_waitlist.LIST_KEY_PREFIX)
        assert re.fullmatch(r"^[a-z0-9-]+$", key)
        assert len(key) <= 40


async def test_sign_up_for_coming_soon_app_is_pending_and_mailed(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    address = _address()
    resp = await async_client.post(f"{_URL}/automotive/notify", json={"email": address})
    assert resp.status_code == 202

    row = await _row(db_async, address, "automotive")
    assert row is not None
    assert row.status == SubscriptionStatus.PENDING.value
    assert await _outbox(db_async, address)


@pytest.mark.usefixtures("db_async")
async def test_reply_is_the_same_for_new_and_repeat_addresses(
    async_client: httpx.AsyncClient,
) -> None:
    address = _address()
    first = await async_client.post(f"{_URL}/hr/notify", json={"email": address})
    again = await async_client.post(f"{_URL}/hr/notify", json={"email": address})
    other = await async_client.post(f"{_URL}/hr/notify", json={"email": _address()})
    assert first.status_code == again.status_code == other.status_code == 202
    assert first.json() == again.json() == other.json()


@pytest.mark.parametrize(
    "app_id",
    [
        "events",  # live, so not coming soon
        "mbia",  # hidden
        "gaa-admin",  # hidden
        "not-an-app",  # unknown
    ],
)
async def test_refuses_live_hidden_and_unknown_app_ids(
    async_client: httpx.AsyncClient, db_async: AsyncSession, app_id: str
) -> None:
    address = _address()
    resp = await async_client.post(f"{_URL}/{app_id}/notify", json={"email": address})
    assert resp.status_code == 404
    assert await _row(db_async, address, app_id) is None
    assert await _outbox(db_async, address) == []


@pytest.mark.no_db_reset
async def test_rejects_a_malformed_address(async_client: httpx.AsyncClient) -> None:
    resp = await async_client.post(
        f"{_URL}/automotive/notify", json={"email": "not-an-email"}
    )
    assert resp.status_code == 422


async def test_confirm_link_marks_the_app_row_confirmed(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    address = _address()
    await async_client.post(f"{_URL}/salesbus/notify", json={"email": address})
    mail = (await _outbox(db_async, address))[0]
    token = parse_qs(urlparse(mail.props["confirmLink"]).query)["token"][0]

    resp = await async_client.get(
        "/api/v1/subscriptions/confirm", params={"token": token}, follow_redirects=False
    )
    assert resp.status_code == 303
    row = await _row(db_async, address, "salesbus")
    assert row is not None
    assert row.status == SubscriptionStatus.CONFIRMED.value
    # The status page names the app (#2645): list kind and app id ride along.
    location = urlparse(resp.headers["location"])
    assert location.path.endswith("/subscribe/status")
    assert parse_qs(location.query) == {
        "result": ["confirmed"],
        "list": ["app-open"],
        "app": ["salesbus"],
    }


def test_app_id_for_reads_only_notify_lists() -> None:
    assert app_waitlist.app_id_for("app-open-automotive") == "automotive"
    assert app_waitlist.app_id_for("barrels") is None
    assert app_waitlist.app_id_for("app-open-") is None


async def test_one_address_is_limited_across_apps_without_revealing_it(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    address = _address()
    app_ids = sorted(app_waitlist.COMING_SOON_APP_NAMES)[:12]
    replies = []
    for app_id in app_ids:
        replies.append(
            await async_client.post(f"{_URL}/{app_id}/notify", json={"email": address})
        )
    # Every reply is identical, so the limit cannot be seen from outside.
    assert {r.status_code for r in replies} == {202}
    assert len({r.text for r in replies}) == 1
    # Past the cap, later apps get no row.
    signed = [
        app_id
        for app_id in app_ids
        if await _row(db_async, address, app_id) is not None
    ]
    assert len(signed) == _CAP


async def test_app_open_recipients_are_confirmed_rows_for_that_app_only(
    db_async: AsyncSession,
) -> None:
    confirmed = _address()
    pending = _address()
    other_app = _address()
    unsubscribed = _address()
    now = utc_now()
    for address, app_id, status in [
        (confirmed, "barrels-shop", SubscriptionStatus.CONFIRMED),
        (pending, "barrels-shop", SubscriptionStatus.PENDING),
        (other_app, "homegrown", SubscriptionStatus.CONFIRMED),
        (unsubscribed, "barrels-shop", SubscriptionStatus.UNSUBSCRIBED),
    ]:
        db_async.add(
            ListSubscription(
                id=uuid.uuid4(),
                list_key=app_waitlist.list_key(app_id),
                email=address if status != SubscriptionStatus.UNSUBSCRIBED else None,
                email_hash=hash_email(address),
                status=status.value,
                requested_at=now,
                confirmed_at=now if status == SubscriptionStatus.CONFIRMED else None,
                created_at=now,
                updated_at=now,
            )
        )
    await db_async.flush()

    recipients = await app_waitlists_service.app_open_recipients(
        db_async, "barrels-shop"
    )
    assert [r.email for r in recipients] == [confirmed]


async def _row(db: AsyncSession, address: str, app_id: str) -> ListSubscription | None:
    db.expire_all()
    return await db.scalar(
        select(ListSubscription).where(
            ListSubscription.list_key == app_waitlist.list_key(app_id),
            ListSubscription.email_hash == hash_email(address),
        )
    )


async def _outbox(db: AsyncSession, address: str) -> list[OutboundEmail]:
    db.expire_all()
    return list(
        (
            await db.scalars(
                select(OutboundEmail).where(OutboundEmail.to_email == address)
            )
        ).all()
    )
