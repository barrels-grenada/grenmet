"""How the public form holds up: sizes, limits, lost answers, floods and mail (#1892)."""

import asyncio
import itertools
import json
import logging
import uuid
from collections.abc import AsyncIterator, Iterator
from datetime import timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import String, cast, func, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from src import turnstile
from src.audit.models import AuditEntry
from src.contact_forms import service as contact_service
from src.db_io import assert_no_open_transaction
from src.email_config import email_settings
from src.notifications import dispatch
from src.notifications.models import (
    EmailSuppression,
    Notification,
    NotificationPreference,
    NotificationSetting,
    OutboundEmail,
)
from src.organisations import sites
from src.organisations.models import PublicSite
from src.outbox import Outbox
from src.rate_limit import limiter
from src.requests import public
from src.requests.models import (
    RequestAction,
    RequestEvent,
    RequestSettings,
    SenderRequest,
)
from src.requests.schemas import SenderRequestCreate
from src.staff.models import Organisation
from src.utils.datetime import utc_now
from src.utils.email_hash import hash_email
from src.utils.timezones import local_today
from tests.factories import make_user
from tests.requests.support import API, Desk, form, open_desk, site_of


async def _count(db: AsyncSession, desk: Desk) -> int:
    count = await db.scalar(
        select(func.count())
        .select_from(SenderRequest)
        .where(SenderRequest.organisation_id == desk.org_id)
    )
    return count or 0


async def _mails_to(db: AsyncSession, desk: Desk, *addresses: str) -> int:
    count = await db.scalar(
        select(func.count())
        .select_from(OutboundEmail)
        .where(
            OutboundEmail.organisation_id == desk.org_id,
            OutboundEmail.to_email.in_(addresses),
        )
    )
    return count or 0


async def _received_notes(db: AsyncSession, desk: Desk) -> list[str | None]:
    """What the staff history says at "Received", the oldest request first."""
    rows = await db.scalars(
        select(RequestEvent.text)
        .where(
            RequestEvent.organisation_id == desk.org_id,
            RequestEvent.action == RequestAction.RECEIVED.value,
        )
        .order_by(RequestEvent.id)
    )
    return list(rows)


def _bot_check(monkeypatch: pytest.MonkeyPatch, handler: Any) -> None:
    settings = turnstile.turnstile_settings
    monkeypatch.setattr(settings, "TURNSTILE_ENABLED", True)
    monkeypatch.setattr(settings, "TURNSTILE_SECRET_KEY", "turnstile-test-secret-01")
    monkeypatch.setattr(turnstile, "_transport", httpx.MockTransport(handler))


@pytest.fixture
def counting(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    monkeypatch.setattr(limiter, "enabled", True)
    limiter.reset()
    yield
    limiter.reset()


async def test_a_body_of_unknown_or_too_large_size_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client)
    base = f"{API}/public/{desk.site_key}"
    large = {**form(), "name": "x" * 40_000}

    async def pieces() -> AsyncIterator[bytes]:
        yield json.dumps(form()).encode()

    for path in ("requests", "status"):
        assert (
            await async_client.post(f"{base}/{path}", json=large)
        ).status_code == 413
        unknown = await async_client.post(
            f"{base}/{path}",
            content=pieces(),
            headers={"Content-Type": "application/json"},
        )
        assert unknown.status_code == 411
    assert await _count(db_async, desk) == 0


@pytest.mark.usefixtures("counting")
async def test_only_tries_that_passed_the_bot_check_use_the_hourly_limit(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src.requests import public_router

    monkeypatch.setattr(public_router, "PASSED_PER_HOUR", "2/hour")
    desk = await open_desk(db_async, async_client)
    _bot_check(
        monkeypatch,
        lambda asked: httpx.Response(200, json={"success": b"good" in asked.content}),
    )
    for _ in range(4):
        failed = await desk.send("feedback", turnstile_token="bad")
        assert failed.status_code == 400
    answers = [
        (await desk.send("feedback", turnstile_token="good")).status_code
        for _ in range(3)
    ]
    assert answers == [201, 201, 429]


@pytest.mark.usefixtures("counting")
async def test_a_shared_address_may_send_ten_a_minute(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client)
    answers = [(await desk.send("feedback")).status_code for _ in range(11)]
    assert answers == [201] * 10 + [429]


@pytest.mark.parametrize("closed", ["site", "form"])
async def test_a_form_closed_during_the_bot_check_takes_nothing(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    closed: str,
) -> None:
    desk = await open_desk(db_async, async_client)

    async def close(_: httpx.Request) -> httpx.Response:
        assert_no_open_transaction(db_async)
        change = (
            update(PublicSite)
            .where(PublicSite.key == desk.site_key)
            .values(accepts_contact=False)
            if closed == "site"
            else update(RequestSettings)
            .where(RequestSettings.organisation_id == desk.org_id)
            .values(open_kinds=[])
        )
        # As another session would do it: this one is not told.
        await db_async.execute(change.execution_options(synchronize_session=False))
        await db_async.commit()
        return httpx.Response(200, json={"success": True})

    _bot_check(monkeypatch, close)
    answer = await desk.send("feedback", turnstile_token="good")
    assert answer.status_code == 404, answer.text
    assert await _count(db_async, desk) == 0


async def test_a_closed_form_does_not_ask_the_bot_check(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    desk = await open_desk(db_async, async_client, open_kinds=("feedback",))
    asked: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        asked.append(request)
        return httpx.Response(200, json={"success": True})

    _bot_check(monkeypatch, handler)
    answer = await desk.send("filming", turnstile_token="good")
    assert answer.status_code == 404
    assert asked == []


async def test_a_second_try_after_a_lost_answer_is_the_same_request(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client)
    other = await open_desk(db_async, async_client)
    payload = form("feedback")
    url = f"{API}/public/{desk.site_key}/requests"
    first = await async_client.post(url, json=payload)
    second = await async_client.post(url, json=payload)
    assert second.status_code == 201, second.text
    assert second.json() == first.json()
    assert await _count(db_async, desk) == 1
    assert await _mails_to(db_async, desk, payload["email"]) == 1
    # Other answers under the same id are not taken for the first ones.
    for change in (
        {"email": "other@example.com"},
        {"details": form()["details"]},
        {"name": "Joan Reader"},
        {"phone": "+1 473 555 0199"},
        {"phone": None},
    ):
        changed = await async_client.post(url, json={**payload, **change})
        assert changed.status_code == 409
    # The id is unique for one site only.
    elsewhere = await async_client.post(
        f"{API}/public/{other.site_key}/requests", json=payload
    )
    assert elsewhere.status_code == 201
    assert elsewhere.json()["reference"] != first.json()["reference"]


async def test_a_second_try_gets_its_reference_after_the_form_closed(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client, airports=("North",))
    payload = form("feedback", airport="North")
    url = f"{API}/public/{desk.site_key}/requests"
    first = await async_client.post(url, json=payload)
    assert first.status_code == 201
    changes: tuple[dict[str, list[str]], ...] = (
        {"airports": ["South"]},
        {"open_kinds": []},
    )
    for closed in changes:
        await db_async.execute(
            update(RequestSettings)
            .where(RequestSettings.organisation_id == desk.org_id)
            .values(**closed)
        )
        await db_async.commit()
        again = await async_client.post(url, json=payload)
        assert (again.status_code, again.json()) == (201, first.json())
    assert await _count(db_async, desk) == 1
    fresh = await async_client.post(url, json=form("feedback", airport="North"))
    assert fresh.status_code == 404


async def test_a_second_try_after_midnight_gets_its_reference(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The day in the answers has passed since the first try; the request is stored."""
    desk = await open_desk(db_async, async_client)
    payload = form("assistance")
    url = f"{API}/public/{desk.site_key}/requests"
    first = await async_client.post(url, json=payload)
    assert first.status_code == 201
    monkeypatch.setattr(
        "src.requests.kinds.local_today", lambda: local_today() + timedelta(days=30)
    )
    again = await async_client.post(url, json=payload)
    assert (again.status_code, again.json()) == (201, first.json())
    fresh = await async_client.post(url, json=form("assistance"))
    assert fresh.status_code == 422
    assert await _count(db_async, desk) == 1


async def test_another_airport_under_the_same_id_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client, airports=("North", "South"))
    payload = form("feedback", airport="North")
    url = f"{API}/public/{desk.site_key}/requests"
    assert (await async_client.post(url, json=payload)).status_code == 201
    changed = await async_client.post(url, json={**payload, "airport": "South"})
    assert changed.status_code == 409


async def test_a_long_flood_still_mails_one_request_a_minute(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The count looks at one hour only, so it stops growing; the queue goes on."""
    monkeypatch.setattr(public, "BUSY_AN_HOUR", 0)
    desk = await open_desk(db_async, async_client)
    assert (await desk.send("feedback")).status_code == 201
    waiting = utc_now() + timedelta(minutes=90)
    await db_async.execute(
        update(SenderRequest)
        .where(SenderRequest.organisation_id == desk.org_id)
        .values(created_at=utc_now() - timedelta(minutes=61), mails_at=waiting)
    )
    await db_async.commit()
    assert (await desk.send("feedback")).status_code == 201
    last = await db_async.scalar(
        select(func.max(SenderRequest.mails_at)).where(
            SenderRequest.organisation_id == desk.org_id
        )
    )
    assert last == waiting + timedelta(minutes=1)


async def test_a_full_mail_queue_stores_the_request_without_mails(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A flood of days must not leave days of mail behind it."""
    monkeypatch.setattr(public, "BUSY_AN_HOUR", 0)
    desk = await open_desk(db_async, async_client)
    inbox = (await site_of(db_async, desk.site_key)).contact_recipient
    assert inbox is not None
    assert (await desk.send("feedback")).status_code == 201
    last = utc_now() + public.MAX_MAIL_WAIT
    await db_async.execute(
        update(SenderRequest)
        .where(SenderRequest.organisation_id == desk.org_id)
        .values(mails_at=last)
    )
    await db_async.commit()
    address = form()["email"]
    assert (await desk.send("feedback", email=address)).status_code == 201
    assert await _count(db_async, desk) == 2
    assert await _mails_to(db_async, desk, address) == 0
    assert await _mails_to(db_async, desk, inbox) == 1
    assert await _received_notes(db_async, desk) == [None, public.FLOOD_FULL]
    # It took no minute, so the queue opens again as it empties.
    newest = await db_async.scalar(
        select(func.max(SenderRequest.mails_at)).where(
            SenderRequest.organisation_id == desk.org_id
        )
    )
    assert newest == last


async def test_a_lock_that_is_not_free_in_time_is_a_503(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A sender must not hold a database connection for as long as a flood lasts."""
    monkeypatch.setattr(public, "LOCK_WAIT", "100ms")
    desk = await open_desk(db_async, async_client)
    payload = form("feedback")
    url = f"{API}/public/{desk.site_key}/requests"
    await db_async.execute(
        text("SELECT pg_advisory_xact_lock(hashtextextended(:name, 0))"),
        {"name": f"requests-pace:{desk.org_id}"},
    )
    refused = await async_client.post(url, json=payload)
    await db_async.rollback()
    assert refused.status_code == 503
    assert refused.headers["retry-after"] == "60"
    assert await _count(db_async, desk) == 0
    assert (await async_client.post(url, json=payload)).status_code == 201


async def test_an_answer_drops_a_confirmation_that_still_waits(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(public, "BUSY_AN_HOUR", 0)
    desk = await open_desk(db_async, async_client)
    address = form()["email"]
    assert (await desk.send("feedback", email=address)).status_code == 201
    request_id = await db_async.scalar(
        select(SenderRequest.id).where(SenderRequest.organisation_id == desk.org_id)
    )
    done = await desk.post(
        f"/requests/{request_id}/complete", desk.owner_headers, {"answer": "Thank you."}
    )
    assert done.status_code == 200, done.text
    mails = await db_async.execute(
        select(OutboundEmail.dedupe_key, OutboundEmail.status).where(
            OutboundEmail.organisation_id == desk.org_id,
            OutboundEmail.dedupe_key.contains(str(request_id)),
        )
    )
    states = {key: state for key, state in mails.all() if key}
    assert states.pop(f"request:{request_id}:received") == "skipped"
    # The staff mail and the answer still go out.
    assert list(states.values()) == ["pending", "pending"]


async def test_spellings_of_one_mailbox_share_the_confirmation_limit(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client)
    name = f"jane{uuid.uuid4().hex[:8]}"
    spellings = [f"{name}+{n}@gmail.com" for n in range(4)]
    spellings += [f"{name[:2]}.{name[2:]}@gmail.com", f"{name}@googlemail.com"]
    spellings.append(f"{name}@gmail.com")
    for address in spellings:
        assert (await desk.send("feedback", email=address)).status_code == 201
    assert await _mails_to(db_async, desk, *spellings) == public.MAX_CONFIRMATIONS_A_DAY
    assert await _received_notes(db_async, desk) == [
        *[None] * public.MAX_CONFIRMATIONS_A_DAY,
        *[public.OVER_DAILY_LIMIT] * 2,
    ]


@pytest.mark.parametrize(
    ("first", "second"), [("feedback", "footage"), ("footage", "noise")]
)
async def test_daily_confirmation_limit_per_queue(
    async_client: httpx.AsyncClient, db_async: AsyncSession, first: str, second: str
) -> None:
    desk = await open_desk(db_async, async_client)
    address = f"{desk.site_key}@example.com"
    cap = public.MAX_CONFIRMATIONS_A_DAY
    for kind in [first, second]:
        for _ in range(cap + 1):
            assert (await desk.send(kind, email=address)).status_code == 201
    assert (
        await _received_notes(db_async, desk)
        == ([None] * cap + [public.OVER_DAILY_LIMIT]) * 2
    )
    assert await _mails_to(db_async, desk, address) == 2 * cap


async def test_confirmations_are_counted_under_a_lock(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client)
    site = await sites.require_public_site(db_async, desk.site_key)
    held = text(
        "SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' "
        "AND pid = pg_backend_pid()"
    )
    before = await db_async.scalar(held)
    # Each queue takes its own pace and mailbox locks alongside the form key.
    for index, kind in enumerate(("feedback", "footage"), start=1):
        payload = {**form(kind), "email": "sender@example.com"}
        await public.submit(db_async, site, SenderRequestCreate.model_validate(payload))
        assert await db_async.scalar(held) == (before or 0) + 3 * index
    await db_async.rollback()


async def test_a_suppressed_address_gets_no_confirmation(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client)
    address = form()["email"]
    db_async.add(EmailSuppression(email_hash=hash_email(address), reason="bounce"))
    await db_async.commit()
    assert (await desk.send("feedback", email=address)).status_code == 201
    assert await _mails_to(db_async, desk, address) == 0
    assert await _received_notes(db_async, desk) == [public.SUPPRESSED]


async def test_a_bounce_while_the_confirmation_waits_stops_it(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(public, "BUSY_AN_HOUR", 0)
    desk = await open_desk(db_async, async_client)
    address = form()["email"]
    assert (await desk.send("feedback", email=address)).status_code == 201
    db_async.add(EmailSuppression(email_hash=hash_email(address), reason="bounce"))
    await db_async.commit()
    waiting = await db_async.scalar(
        select(OutboundEmail).where(OutboundEmail.to_email == address)
    )
    assert waiting is not None
    sent: list[Any] = []

    def sender(**mail: Any) -> None:
        sent.append(mail)

    await dispatch.send_outbound_row(db_async, waiting, attempts=1, sender=sender)
    assert sent == []
    assert waiting.status == "skipped"
    assert waiting.last_error == "Address is on the suppression list"


@pytest.mark.parametrize("listed", [False, True])
async def test_outside_production_only_listed_addresses_get_request_mail(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    listed: bool,
) -> None:
    """Anybody can type a stranger's address, so all three mails follow the test list:
    the confirmation, the notice to staff and an answer."""
    monkeypatch.setattr("src.recipients.settings.ENVIRONMENT", "staging")
    desk = await open_desk(db_async, async_client)
    inbox = (await site_of(db_async, desk.site_key)).contact_recipient
    assert inbox is not None
    address = form()["email"]
    monkeypatch.setattr(
        email_settings,
        "NON_PRODUCTION_RECIPIENTS",
        f"{inbox},{address}" if listed else "",
    )
    request_id = await desk.request_id("feedback", email=address)

    async def states() -> dict[str, str]:
        rows = await db_async.execute(
            select(OutboundEmail.dedupe_key, OutboundEmail.status).where(
                OutboundEmail.organisation_id == desk.org_id,
                OutboundEmail.dedupe_key.contains(request_id),
            )
        )
        return {key: state for key, state in rows.all() if key}

    received = f"request:{request_id}:received"
    by_list = "pending" if listed else "skipped"
    assert await states() == {
        received: by_list,
        f"request-notice:{request_id}": by_list,
    }
    done = await desk.post(
        f"/requests/{request_id}/complete", desk.owner_headers, {"answer": "Thank you."}
    )
    assert done.status_code == 200, done.text
    known = {received, f"request-notice:{request_id}"}
    answers = [state for key, state in (await states()).items() if key not in known]
    assert answers == [by_list]


async def test_footage_arrival_and_flood_reach_only_named_readers(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(public, "BUSY_AN_HOUR", 1)
    desk = await open_desk(db_async, async_client)
    reader = await make_user(db_async)
    await desk.join(reader, "requests-officer", "requests-footage")
    await desk.member("requests-officer")
    await desk.member("requests-footage")
    inbox = (await site_of(db_async, desk.site_key)).contact_recipient
    assert inbox
    payload = form("footage")
    url = f"{API}/public/{desk.site_key}/requests"
    sent = await async_client.post(url, json=payload)
    assert sent.status_code == 201, sent.text
    retry = await async_client.post(url, json=payload)
    assert retry.json()["reference"] == sent.json()["reference"]
    for _ in range(2):
        assert (await desk.send("footage")).status_code == 201
    assert await _mails_to(db_async, desk, inbox) == 0
    assert await _mails_to(db_async, desk, payload["email"]) == 1
    ordinary = await desk.request_id("feedback")
    assert (await db_async.get_one(SenderRequest, ordinary)).mails_at is None
    assert await _mails_to(db_async, desk, inbox) == 1
    notices = (
        await db_async.scalars(
            select(Notification).where(Notification.organisation_id == desk.org_id)
        )
    ).all()
    assert sorted(row.event_key for row in notices) == [
        "requests.many_received",
        "requests.received",
    ]
    for row in notices:
        assert row.recipient_user_id == reader.id
        assert row.in_bell
        words = row.title + row.body
        assert "footage" not in words.lower()
        assert sent.json()["reference"] not in words
        assert payload["email"] not in words
    assert (await desk.send("feedback")).status_code == 201
    assert await db_async.scalar(
        select(Notification).where(
            Notification.event_key == "requests.many_received",
            Notification.recipient_user_id == desk.owner.id,
        )
    )
    receipts = (
        await db_async.scalars(
            select(AuditEntry).where(
                AuditEntry.organisation_id == desk.org_id,
                AuditEntry.record_type == "request",
            )
        )
    ).all()
    assert [row.action for row in receipts] == ["create", "create"]
    assert all(
        change["field"] != "mails_at" for row in receipts for change in row.changes
    )


@pytest.mark.parametrize("quiet", ["no_reader", "organisation", "everyone"])
async def test_no_reader_notified_logs_one_neutral_warning(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    quiet: str,
) -> None:
    desk = await open_desk(db_async, async_client)
    if quiet != "no_reader":
        for _ in range(2):
            reader = await make_user(db_async)
            await desk.join(reader, "requests-officer", "requests-footage")
            if quiet == "everyone":
                db_async.add(
                    NotificationPreference(
                        event_key="requests.received",
                        user_id=reader.id,
                        bell_enabled=False,
                        email_enabled=False,
                    )
                )
        if quiet == "organisation":
            db_async.add(Organisation(id=desk.org_id, code="EX", name="Example"))
            await db_async.flush()
            db_async.add(
                NotificationSetting(
                    event_key="requests.received",
                    organisation_id=desk.org_id,
                    enabled=False,
                )
            )
        await db_async.commit()
    messages: list[tuple[str, dict[str, Any]]] = []
    monkeypatch.setattr(
        public.logger, "warning", lambda message, **kw: messages.append((message, kw))
    )
    sent = await desk.send("footage")
    assert sent.status_code == 201
    assert messages == [
        (
            "No reader notified for an incoming request",
            {"extra": {"organisation_id": desk.org_id}},
        )
    ]
    assert not await db_async.scalar(
        select(Notification).where(Notification.organisation_id == desk.org_id)
    )


async def test_a_flood_slows_the_mails_rings_staff_once_and_closes_nothing(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(public, "BUSY_AN_HOUR", 1)
    desk = await open_desk(db_async, async_client)
    officer, bystander = await make_user(db_async), await make_user(db_async)
    await desk.join(officer, "requests-officer")
    await desk.join(bystander)
    addresses = [form()["email"] for _ in range(3)]
    for address in addresses:
        assert (await desk.send("feedback", email=address)).status_code == 201
    waits = []
    for address in addresses:
        due = await db_async.scalar(
            select(Outbox.next_attempt_at)
            .join(
                OutboundEmail,
                Outbox.payload["outbound_email_id"].astext
                == cast(OutboundEmail.id, String),
            )
            .where(OutboundEmail.to_email == address)
        )
        assert due is not None
        waits.append(due - utc_now())
    assert waits[0] <= timedelta(0)
    assert timedelta(seconds=30) < waits[1] <= timedelta(minutes=1)
    assert timedelta(seconds=90) < waits[2] <= timedelta(minutes=2)
    rung = await db_async.scalars(
        select(Notification.recipient_user_id).where(
            Notification.event_key == "requests.many_received",
            Notification.recipient_user_id.in_(
                [officer.id, bystander.id, desk.owner.id]
            ),
        )
    )
    assert sorted(rung.all()) == sorted([officer.id, desk.owner.id])


async def test_requests_at_once_in_a_flood_are_all_stored(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Each wants to write the hour's one notice; losing that race must cost nobody
    their request."""
    monkeypatch.setattr(public, "BUSY_AN_HOUR", 0)
    desk = await open_desk(db_async, async_client)
    answers = await asyncio.gather(*(desk.send("feedback") for _ in range(6)))
    assert [answer.status_code for answer in answers] == [201] * 6
    assert await _count(db_async, desk) == 6
    minutes = await db_async.scalars(
        select(SenderRequest.mails_at)
        .where(SenderRequest.organisation_id == desk.org_id)
        .order_by(SenderRequest.mails_at)
    )
    taken = [minute for minute in minutes if minute is not None]
    assert len(taken) == 6
    assert all(
        later - earlier >= timedelta(minutes=1)
        for earlier, later in itertools.pairwise(taken)
    )
    rung = await db_async.scalar(
        select(func.count())
        .select_from(Notification)
        .where(
            Notification.event_key == "requests.many_received",
            Notification.recipient_user_id == desk.owner.id,
        )
    )
    assert rung == 1


async def test_a_site_without_an_inbox_uses_the_contact_forms_one(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    desk = await open_desk(db_async, async_client)
    (await site_of(db_async, desk.site_key)).contact_recipient = None
    await db_async.commit()
    inbox = f"fallback-{desk.site_key}@example.com"
    monkeypatch.setattr(
        contact_service,
        "recipient_for",
        lambda key: inbox if key == desk.site_key else None,
    )
    assert (await desk.send("assistance")).status_code == 201
    assert await _mails_to(db_async, desk, inbox) == 1


async def test_a_site_without_an_inbox_is_logged(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    desk = await open_desk(db_async, async_client)
    (await site_of(db_async, desk.site_key)).contact_recipient = None
    await db_async.commit()
    warnings: list[str] = []
    logger = logging.getLogger("tests.requests.no_inbox")
    monkeypatch.setattr(
        logger, "warning", lambda message, **_: warnings.append(message)
    )
    monkeypatch.setattr(public, "logger", logger)
    assert (await desk.send("feedback")).status_code == 201
    assert warnings == ["Public request received, but the site has no inbox to tell"]


async def test_control_and_direction_characters_are_taken_out(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client)
    request_id = await desk.request_id(
        "feedback",
        name="Jane\u202e\nReader",
        details={
            "kind": "feedback",
            "type": "feedback",
            "message": "First\x07 line\nsecond\u2066 line",
        },
    )
    row = await db_async.get(SenderRequest, request_id)
    assert row is not None
    assert row.name == "Jane Reader"
    assert row.details is not None
    assert row.details["message"] == "First line\nsecond line"
