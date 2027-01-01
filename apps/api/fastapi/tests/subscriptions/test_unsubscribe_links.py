"""Emailed unsubscribe links across sign-ups, and the note sent when warnings stop."""

import uuid
from collections.abc import Generator
from datetime import UTC, datetime
from urllib.parse import parse_qs, urlparse

import httpx
import jwt
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src import email as email_module
from src import outbox
from src.auth.config import auth_settings
from src.email_config import email_settings
from src.notifications import service as notification_service
from src.notifications.models import (
    EmailSuppression,
    OutboundEmail,
    OutboundEmailStatus,
    SuppressionReason,
)
from src.rate_limit import limiter
from src.subscriptions import service
from src.subscriptions.constants import UNSUBSCRIBE_PURPOSE
from src.subscriptions.models import ListSubscription, SubscriptionStatus
from src.utils.email_hash import hash_email

_URL = "/api/v1/subscriptions"
_ALERTS = "gms-alerts"
_STOPPED = "You no longer get GMS weather alerts"


def _address() -> str:
    return f"reader-{uuid.uuid4().hex[:10]}@example.com"


def _token(link: str) -> str:
    return parse_qs(urlparse(link).query)["token"][0]


def _earlier_format(row_id: uuid.UUID) -> str:
    """A link as mailed before links recorded when they were made."""
    return jwt.encode(
        {"sub": str(row_id), "purpose": UNSUBSCRIBE_PURPOSE},
        auth_settings.SECRET_KEY.get_secret_value(),
        algorithm="HS256",
    )


async def _row(db: AsyncSession, address: str, list_key: str) -> ListSubscription:
    db.expire_all()
    row = await db.scalar(
        select(ListSubscription).where(
            ListSubscription.list_key == list_key,
            ListSubscription.email_hash == hash_email(address),
        )
    )
    assert row is not None
    return row


async def _mails(db: AsyncSession, address: str, subject: str) -> list[OutboundEmail]:
    db.expire_all()
    rows = await db.scalars(
        select(OutboundEmail).where(
            OutboundEmail.to_email == address, OutboundEmail.subject == subject
        )
    )
    return list(rows.all())


async def _join(
    client: httpx.AsyncClient, db: AsyncSession, address: str, list_key: str
) -> dict[str, str]:
    """Sign up and confirm. Returns the confirmation mail's links of this sign-up."""
    resp = await client.post(_URL, json={"list_key": list_key, "email": address})
    assert resp.status_code == 202
    row_id = str((await _row(db, address, list_key)).id)
    mails = await db.scalars(
        select(OutboundEmail)
        .where(OutboundEmail.to_email == address)
        .order_by(OutboundEmail.created_at.desc())
    )
    props = next(
        mail.props
        for mail in mails.all()
        if "confirmLink" in mail.props
        and jwt.decode(
            _token(mail.props["confirmLink"]), options={"verify_signature": False}
        )["sub"]
        == row_id
    )
    await client.get(
        f"{_URL}/confirm",
        params={"token": _token(props["confirmLink"])},
        follow_redirects=False,
    )
    return props


async def _first_signed_up_before_links_were_dated(
    db: AsyncSession, address: str
) -> uuid.UUID:
    row = await _row(db, address, _ALERTS)
    row.requested_at = datetime(2026, 12, 1, tzinfo=UTC).replace(tzinfo=None)
    await db.commit()
    return row.id


async def _stop(client: httpx.AsyncClient, token: str) -> int:
    resp = await client.post(f"{_URL}/unsubscribe", params={"token": token})
    return resp.status_code


async def test_link_from_an_earlier_sign_up_no_longer_unsubscribes(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    address = _address()
    await _join(async_client, db_async, address, _ALERTS)
    row_id = await _first_signed_up_before_links_were_dated(db_async, address)
    old = _token(service.unsubscribe_link(row_id))  # as carried by a warning email
    assert await _stop(async_client, old) == 200
    await _join(async_client, db_async, address, _ALERTS)

    for token in (old, _earlier_format(row_id)):
        page = await async_client.get(
            f"{_URL}/unsubscribe/confirm", params={"token": token}
        )
        assert page.status_code == 400
        assert await _stop(async_client, token) == 400
        one_list = await async_client.post(
            f"{_URL}/preferences/unsubscribe",
            json={"token": token, "list_key": _ALERTS},
        )
        assert one_list.status_code == 400
    row = await _row(db_async, address, _ALERTS)
    assert row.status == SubscriptionStatus.CONFIRMED.value

    assert await _stop(async_client, _token(service.unsubscribe_link(row_id))) == 200


async def test_confirmation_mail_link_still_works_after_confirming(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    address = _address()
    props = await _join(async_client, db_async, address, _ALERTS)

    assert await _stop(async_client, _token(props["unsubscribeLink"])) == 200


async def test_link_mailed_before_this_change_still_works_for_a_first_sign_up(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    address = _address()
    await _join(async_client, db_async, address, _ALERTS)
    row_id = await _first_signed_up_before_links_were_dated(db_async, address)

    assert await _stop(async_client, _earlier_format(row_id)) == 200
    assert await _stop(async_client, _earlier_format(row_id)) == 200  # repeat


async def test_undated_link_is_refused_for_a_sign_up_too_late_to_have_one(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    address = _address()
    await _join(async_client, db_async, address, _ALERTS)
    row = await _row(db_async, address, _ALERTS)
    row.requested_at = datetime(2027, 3, 1, tzinfo=UTC).replace(tzinfo=None)
    await db_async.commit()

    assert await _stop(async_client, _earlier_format(row.id)) == 400


async def test_stopping_warnings_by_link_sends_one_note_with_a_sign_up_link(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    address = _address()
    await _join(async_client, db_async, address, _ALERTS)
    token = _token(
        service.unsubscribe_link((await _row(db_async, address, _ALERTS)).id)
    )

    await _stop(async_client, token)
    await _stop(async_client, token)

    (note,) = await _mails(db_async, address, _STOPPED)
    assert not note.transactional  # dropped for a suppressed address
    assert note.props["primary"]["url"].endswith("/alerts/get-alerts")
    assert "unsubscribeLink" not in note.props


async def test_stopping_warnings_from_preferences_sends_the_note(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    address = _address()
    await _join(async_client, db_async, address, _ALERTS)
    token = _token(
        service.unsubscribe_link((await _row(db_async, address, _ALERTS)).id)
    )

    resp = await async_client.post(
        f"{_URL}/preferences/unsubscribe",
        json={"token": token, "list_key": _ALERTS},
    )

    assert resp.status_code == 200
    assert len(await _mails(db_async, address, _STOPPED)) == 1


async def test_no_note_for_other_lists_unconfirmed_or_suppressed_addresses(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    other, waiting, blocked = _address(), _address(), _address()
    props = await _join(async_client, db_async, other, "signal")
    await _stop(async_client, _token(props["unsubscribeLink"]))

    await async_client.post(_URL, json={"list_key": _ALERTS, "email": waiting})
    await _stop(
        async_client,
        _token(service.unsubscribe_link((await _row(db_async, waiting, _ALERTS)).id)),
    )

    await _join(async_client, db_async, blocked, _ALERTS)
    token = _token(
        service.unsubscribe_link((await _row(db_async, blocked, _ALERTS)).id)
    )
    db_async.add(
        EmailSuppression(
            email_hash=hash_email(blocked), reason=SuppressionReason.COMPLAINT.value
        )
    )
    await db_async.commit()
    await _stop(async_client, token)

    for address in (other, waiting, blocked):
        assert await _mails(db_async, address, _STOPPED) == []


async def test_old_link_of_another_list_does_not_reach_a_later_sign_up(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    address = _address()
    brief = await _join(async_client, db_async, address, "gms-newsletter")
    old = _token(brief["unsubscribeLink"])
    await _join(async_client, db_async, address, _ALERTS)

    listed = await async_client.get(f"{_URL}/preferences", params={"token": old})
    stopped = await async_client.post(
        f"{_URL}/preferences/unsubscribe", json={"token": old, "list_key": _ALERTS}
    )

    for resp in (listed, stopped):
        assert [item["list_key"] for item in resp.json()["lists"]] == ["gms-newsletter"]
    row = await _row(db_async, address, _ALERTS)
    assert row.status == SubscriptionStatus.CONFIRMED.value


async def test_warnings_stop_even_when_the_note_cannot_be_queued(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    address = _address()
    props = await _join(async_client, db_async, address, _ALERTS)

    async def broken(**_: object) -> bool:
        raise RuntimeError("queue down")

    monkeypatch.setattr(notification_service, "enqueue_email_once", broken)

    assert await _stop(async_client, _token(props["unsubscribeLink"])) == 200
    row = await _row(db_async, address, _ALERTS)
    assert row.status == SubscriptionStatus.UNSUBSCRIBED.value


async def test_each_sign_up_that_is_stopped_gets_its_own_note(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    address = _address()
    for _ in range(2):
        await _join(async_client, db_async, address, _ALERTS)
        row_id = (await _row(db_async, address, _ALERTS)).id
        await _stop(async_client, _token(service.unsubscribe_link(row_id)))

    assert len(await _mails(db_async, address, _STOPPED)) == 2


@pytest.mark.parametrize("rejoined", [True, False])
async def test_note_is_dropped_only_for_a_reader_confirmed_again(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    rejoined: bool,
) -> None:
    # Without this a test environment holds the note before it is ever queued.
    monkeypatch.setattr(email_settings, "NON_PRODUCTION_RECIPIENTS", "")
    monkeypatch.setattr(email_settings, "EMAILS_FROM_EMAIL", "sender@example.test")
    monkeypatch.setattr(email_settings, "RESEND_API_KEY", "re_test")
    monkeypatch.setattr(email_settings, "EMAIL_RENDER_URL", None)
    monkeypatch.setattr(email_module, "send_email", lambda **_: None)
    address = _address()
    props = await _join(async_client, db_async, address, _ALERTS)
    await _stop(async_client, _token(props["unsubscribeLink"]))
    if rejoined:
        await _join(async_client, db_async, address, _ALERTS)
    else:
        await async_client.post(_URL, json={"list_key": _ALERTS, "email": address})

    await outbox.drain(
        db_async, limit=10_000, only_topics=[notification_service.EMAIL_DELIVER]
    )

    (note,) = await _mails(db_async, address, _STOPPED)
    assert (note.status == OutboundEmailStatus.SKIPPED.value) is rejoined


@pytest.fixture
def limited() -> Generator[None]:
    limiter.reset()
    limiter.enabled = True
    yield
    limiter.enabled = False
    limiter.reset()


@pytest.mark.usefixtures("db_async", "limited")
async def test_one_click_route_allows_sixty_a_minute_across_tokens(
    async_client: httpx.AsyncClient,
) -> None:
    codes = [await _stop(async_client, f"not-a-link-{n}") for n in range(61)]

    assert codes == [400] * 60 + [429]
