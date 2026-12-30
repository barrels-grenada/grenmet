"""Waitlist for a fully booked day (#2054, gap 8).

A customer joins for one service and local date (optionally a provider and a part of
the day). When time frees up, the first three matching entries in join order get one
"a time opened" mail each. These tests cover the join rules (validation, the cap,
the switch, Turnstile, the honeypot, the email proof and the answers that never say
whether an address is a customer), the notices (order, once per opened time, at most
three per entry, the window), closing on a booking or a leave link, expiry and
retention, erasure, and the Studio routes' organisation scoping.
"""

import asyncio
import uuid
from datetime import date, datetime, time, timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import func, select, text, update
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from src import outbox, turnstile
from src.auth.email_verification import EmailNotVerifiedError
from src.bookings import email_code, outbox_handlers, waitlist, waitlist_hooks
from src.bookings import service as booking_service
from src.bookings.manage_link import PURPOSE_MANAGE, PURPOSE_WAITLIST_LEAVE, mint
from src.bookings.models import (
    Booking,
    BusinessClosure,
    WaitlistEntry,
    WaitlistStatus,
)
from src.bookings.schemas import BookingWaitlistWindow
from src.bookings.waitlist_transitions import WaitlistMoveError, move_entry
from src.contacts import references as contact_references
from src.contacts import service as contacts_service
from src.contacts.models import Contact
from src.database import async_session_factory
from src.notifications.outbox_handlers import EMAIL_SEND
from src.outbox import Outbox, OutboxMessage, OutboxStatus
from src.utils.datetime import utc_now
from src.utils.timezones import local_to_utc, utc_to_local, zone
from tests.bookings.booking_day import DAY
from tests.bookings.email_code_helpers import get_proof, latest_code
from tests.bookings.test_public_bookings import (
    API,
    Studio,
    _book,
    _slots,
    _studio,
)
from tests.email_payload import payload_html
from tests.events.test_paid_orders import sent_emails  # noqa: F401  (fixture)
from tests.factories import make_user
from tests.naive_time import naive_utc
from tests.organisations.support import headers_for
from tests.utils.lock_waits import wait_until_blocked

GRENADA = zone("America/Grenada")
NOTICE = "waitlist-slot:"


def _day(offset: int = 0) -> str:
    """The Monday ``offset`` weeks after DAY. The studio works Mondays only, so a join
    on any other day is refused (#2209)."""
    return (date.fromisoformat(DAY) + timedelta(days=7 * offset)).isoformat()


async def _waitlist_on(
    client: httpx.AsyncClient, studio: Studio, enabled: bool = True
) -> None:
    response = await client.put(
        f"{API}/org/waitlist/settings",
        headers=studio.headers,
        json={"enabled": enabled},
    )
    assert response.status_code == 200, response.text


async def _proof(
    db: AsyncSession,
    client: httpx.AsyncClient,
    studio: Studio,
    email: str,
    day: str = DAY,
) -> str:
    sent = await client.post(
        f"{API}/public/{studio.slug}/waitlist/email-code",
        json={
            "service_id": studio.service_id,
            "wanted_on": day,
            "customer_email": email,
        },
    )
    assert sent.status_code == 200, sent.text
    assert sent.json()["required"] is True
    code = await latest_code(db, studio.org_id)
    done = await client.post(
        f"{API}/public/{studio.slug}/waitlist/email-code/confirm",
        json={
            "service_id": studio.service_id,
            "wanted_on": day,
            "customer_email": email,
            "code": code,
        },
    )
    assert done.status_code == 200, done.text
    return done.json()["proof"]


def _join_body(
    studio: Studio, email: str, proof: str | None, day: str = DAY, **overrides: object
) -> dict[str, Any]:
    body: dict[str, Any] = {
        "service_id": studio.service_id,
        "wanted_on": day,
        "window": "any",
        "customer_name": "Ada Lovelace",
        "customer_email": email,
        "email_proof": proof,
    }
    body.update(overrides)
    return body


async def _join(
    db: AsyncSession,
    client: httpx.AsyncClient,
    studio: Studio,
    email: str,
    day: str = DAY,
    **overrides: object,
) -> httpx.Response:
    proof = await _proof(db, client, studio, email, day)
    return await client.post(
        f"{API}/public/{studio.slug}/waitlist",
        json=_join_body(studio, email, proof, day, **overrides),
    )


def _email(tag: str) -> str:
    return f"{tag}-{uuid.uuid4().hex[:8]}@example.com"


async def _entries(db: AsyncSession, studio: Studio) -> list[WaitlistEntry]:
    db.expire_all()
    return list(
        await db.scalars(
            select(WaitlistEntry)
            .where(WaitlistEntry.organisation_id == studio.org_id)
            .order_by(WaitlistEntry.created_at, WaitlistEntry.id)
        )
    )


async def _book_and_cancel(
    client: httpx.AsyncClient, studio: Studio, starts_at: str
) -> None:
    made = await _book(client, studio, starts_at)
    assert made.status_code == 201, made.text
    booking_id = made.json()["booking"]["id"]
    cancelled = await client.post(
        f"{API}/org/bookings/{booking_id}/cancel",
        headers=studio.headers,
        json={"reason": "Customer request"},
    )
    assert cancelled.status_code == 200, cancelled.text


async def _drain_slots(db: AsyncSession) -> None:
    assert outbox_handlers.slot_opened is not None
    assert waitlist_hooks.SLOT_OPENED_TOPIC in outbox.registered_topics()
    await outbox.drain(db, only_topics=[waitlist_hooks.SLOT_OPENED_TOPIC])
    await db.commit()


async def _notices(db: AsyncSession, studio: Studio) -> list[Outbox]:
    db.expire_all()
    rows = await db.scalars(
        select(Outbox)
        .where(
            Outbox.organisation_id == studio.org_id,
            Outbox.topic == EMAIL_SEND,
            Outbox.dedupe_key.like(f"{NOTICE}%"),
        )
        .order_by(Outbox.created_at, Outbox.id)
    )
    return list(rows)


def _to(row: Outbox) -> str:
    return str(row.payload["to_email"])


async def _open_day(
    db: AsyncSession, client: httpx.AsyncClient, studio: Studio, count: int = 1
) -> list[str]:
    del db
    """Book and cancel ``count`` slots on DAY, so ``count`` openings are queued."""
    slots = await _slots(client, studio)
    assert len(slots) >= count
    for starts_at in slots[:count]:
        await _book_and_cancel(client, studio, starts_at)
    return slots[:count]


# --- joining: validation, switch, cap, honeypot --------------------------------------


@pytest.mark.usefixtures("code_store")
async def test_joining_needs_the_switch_on(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    refused = await async_client.post(
        f"{API}/public/{studio.slug}/waitlist",
        json=_join_body(studio, _email("off"), None),
    )
    assert refused.status_code == 409, refused.text
    assert refused.json()["code"] == "WAITLIST_CLOSED"
    assert await _entries(db_async, studio) == []


@pytest.mark.usefixtures("code_store")
async def test_a_join_stores_one_entry_and_a_repeat_returns_it(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    await _waitlist_on(async_client, studio)
    email = _email("ada")
    first = await _join(db_async, async_client, studio, email, window="morning")
    assert first.status_code == 201, first.text
    receipt = first.json()
    assert receipt["window"] == "morning"
    assert receipt["wanted_on"] == DAY
    again = await _join(db_async, async_client, studio, email, window="evening")
    assert again.status_code == 201, again.text
    assert again.json()["id"] == receipt["id"]
    entries = await _entries(db_async, studio)
    assert len(entries) == 1
    assert entries[0].status == WaitlistStatus.ACTIVE.value


@pytest.mark.usefixtures("code_store")
async def test_the_receipt_is_the_same_for_a_known_address_and_a_new_one(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    await _waitlist_on(async_client, studio)
    known = _email("known")
    assert (await _join(db_async, async_client, studio, known)).status_code == 201
    # The second address is known now; the answer must look like a new one.
    proof_known = await _proof(db_async, async_client, studio, known, _day(1))
    new = _email("new")
    proof_new = await _proof(db_async, async_client, studio, new, _day(1))
    again = await async_client.post(
        f"{API}/public/{studio.slug}/waitlist",
        json=_join_body(studio, known, proof_known, _day(1)),
    )
    fresh = await async_client.post(
        f"{API}/public/{studio.slug}/waitlist",
        json=_join_body(studio, new, proof_new, _day(1)),
    )
    assert again.status_code == fresh.status_code == 201
    assert set(again.json()) == set(fresh.json())


@pytest.mark.usefixtures("code_store")
async def test_the_code_answer_does_not_depend_on_the_address(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    await _waitlist_on(async_client, studio)
    known = _email("code-known")
    await _join(db_async, async_client, studio, known)
    body = {
        "service_id": studio.service_id,
        "wanted_on": _day(2),
        "customer_email": known,
    }
    for_known = await async_client.post(
        f"{API}/public/{studio.slug}/waitlist/email-code", json=body
    )
    body["customer_email"] = _email("code-new")
    for_new = await async_client.post(
        f"{API}/public/{studio.slug}/waitlist/email-code", json=body
    )
    assert for_known.json() == for_new.json()
    assert for_known.json()["required"] is True


@pytest.mark.usefixtures("code_store")
async def test_a_join_without_the_emailed_proof_is_refused(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    await _waitlist_on(async_client, studio)
    response = await async_client.post(
        f"{API}/public/{studio.slug}/waitlist",
        json=_join_body(studio, _email("noproof"), None),
    )
    assert response.status_code == 403, response.text
    assert await _entries(db_async, studio) == []


@pytest.mark.usefixtures("code_store")
async def test_a_proof_for_a_booking_does_not_join_the_waitlist(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    await _waitlist_on(async_client, studio)
    email = _email("swap")
    slot = (await _slots(async_client, studio))[0]
    starts = datetime.fromisoformat(slot.replace("Z", "+00:00")).replace(tzinfo=None)
    binding = email_code.bind(studio.org_id, email, studio.service_id, starts)
    booking_proof = email_code.sign_proof(binding)
    response = await async_client.post(
        f"{API}/public/{studio.slug}/waitlist",
        json=_join_body(studio, email, booking_proof),
    )
    assert response.status_code == 403, response.text


@pytest.mark.parametrize(
    ("day", "field"),
    [("2020-01-01", "past"), ("2040-01-01", "horizon")],
)
@pytest.mark.usefixtures("code_store")
async def test_a_date_outside_the_booking_window_is_refused(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    day: str,
    field: str,
) -> None:
    studio = await _studio(db_async, async_client)
    await _waitlist_on(async_client, studio)
    response = await async_client.post(
        f"{API}/public/{studio.slug}/waitlist",
        json=_join_body(studio, _email(field), None, day),
    )
    assert response.status_code == 422, response.text


@pytest.mark.usefixtures("code_store")
async def test_a_customer_holds_at_most_three_active_entries(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    await _waitlist_on(async_client, studio)
    email = _email("cap")
    for offset in range(3):
        assert (
            await _join(db_async, async_client, studio, email, _day(offset))
        ).status_code == 201
    full = await _join(db_async, async_client, studio, email, _day(3))
    assert full.status_code == 409, full.text
    assert full.json()["code"] == "WAITLIST_FULL"
    assert len(await _entries(db_async, studio)) == 3


@pytest.mark.usefixtures("code_store")
async def test_the_honeypot_answers_success_and_stores_nothing(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    await _waitlist_on(async_client, studio)
    email = _email("bot")
    proof = await _proof(db_async, async_client, studio, email)
    response = await async_client.post(
        f"{API}/public/{studio.slug}/waitlist",
        json=_join_body(studio, email, proof, website="http://spam.example"),
    )
    assert response.status_code == 201, response.text
    assert await _entries(db_async, studio) == []


@pytest.mark.usefixtures("code_store")
async def test_a_failed_turnstile_check_joins_nothing(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    studio = await _studio(db_async, async_client)
    await _waitlist_on(async_client, studio)
    email = _email("turnstile")
    proof = await _proof(db_async, async_client, studio, email)
    monkeypatch.setattr(turnstile.turnstile_settings, "TURNSTILE_ENABLED", True)
    monkeypatch.setattr(turnstile.turnstile_settings, "TURNSTILE_SECRET_KEY", "s3cret")
    monkeypatch.setattr(
        turnstile,
        "_transport",
        httpx.MockTransport(lambda _: httpx.Response(200, json={"success": False})),
    )
    response = await async_client.post(
        f"{API}/public/{studio.slug}/waitlist",
        json={**_join_body(studio, email, proof), "turnstile_token": "bad"},
    )
    assert response.status_code == 400, response.text
    assert await _entries(db_async, studio) == []


# --- notices when time frees up -------------------------------------------------------


@pytest.mark.usefixtures("code_store", "production_delivery")
async def test_a_queued_notice_is_not_sent_after_the_entry_expires(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    sent_emails: list[dict[str, Any]],  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    studio = await _studio(db_async, async_client)
    await _waitlist_on(async_client, studio)
    email = _email("late-notice")
    assert (await _join(db_async, async_client, studio, email)).status_code == 201
    await _open_day(db_async, async_client, studio)
    await _drain_slots(db_async)
    [notice] = await _notices(db_async, studio)
    subject = notice.payload["subject"]
    [entry] = await _entries(db_async, studio)
    assert entry.status == WaitlistStatus.ACTIVE.value
    expires = entry.expires_at
    monkeypatch.setattr(waitlist, "utc_now", lambda: expires)

    await outbox.drain(db_async, only_topics=[EMAIL_SEND])

    assert not any(mail["subject"] == subject for mail in sent_emails)
    assert await _notices(db_async, studio) == []


@pytest.mark.usefixtures("code_store")
async def test_the_first_three_in_join_order_are_told_and_nobody_else(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    await _waitlist_on(async_client, studio)
    emails = [_email(f"q{n}") for n in range(4)]
    for email in emails:
        assert (await _join(db_async, async_client, studio, email)).status_code == 201
    await _open_day(db_async, async_client, studio)
    await _drain_slots(db_async)

    notices = await _notices(db_async, studio)
    assert [_to(row) for row in notices] == emails[:3]
    assert all("/waitlist/leave/" in payload_html(row.payload) for row in notices)
    statuses = {
        entry.contact_id: entry.notify_count
        for entry in await _entries(db_async, studio)
    }
    assert sorted(statuses.values()) == [0, 1, 1, 1]


@pytest.mark.usefixtures("code_store")
async def test_an_opened_time_is_mailed_once_per_entry(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    await _waitlist_on(async_client, studio)
    email = _email("once")
    await _join(db_async, async_client, studio, email)
    await _open_day(db_async, async_client, studio)
    # Read the freed interval before the drain: a finished row's payload is cleared.
    first = (
        (
            await db_async.scalars(
                select(Outbox).where(Outbox.topic == waitlist_hooks.SLOT_OPENED_TOPIC)
            )
        )
        .one()
        .payload
    )
    await _drain_slots(db_async)
    # The same time freed again (the same window and provider) queues no second mail.
    service_id = uuid.UUID(studio.service_id)
    provider_id = uuid.UUID(studio.provider_ids[0])
    start = datetime.fromisoformat(str(first["starts_at"]))
    await waitlist_hooks.slot_freed(
        db_async,
        studio.org_id,
        provider_id=provider_id,
        starts_at=start,
        ends_at=datetime.fromisoformat(str(first["ends_at"])),
        service_id=service_id,
        event_key=f"again-{uuid.uuid4()}",
    )
    await db_async.commit()
    await _drain_slots(db_async)
    assert len(await _notices(db_async, studio)) == 1


@pytest.mark.usefixtures("code_store")
async def test_an_entry_is_mailed_at_most_three_times_in_total(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    await _waitlist_on(async_client, studio)
    email = _email("many")
    await _join(db_async, async_client, studio, email)
    await _open_day(db_async, async_client, studio, count=4)
    await _drain_slots(db_async)
    assert len(await _notices(db_async, studio)) == 3
    (entry,) = await _entries(db_async, studio)
    assert entry.notify_count == 3


@pytest.mark.usefixtures("code_store")
async def test_a_morning_entry_is_not_told_about_an_afternoon_opening(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    await _waitlist_on(async_client, studio)
    morning, afternoon = _email("am"), _email("pm")
    await _join(db_async, async_client, studio, morning, window="morning")
    await _join(db_async, async_client, studio, afternoon, window="afternoon")
    start = local_to_utc(date.fromisoformat(DAY), time(15, 0), GRENADA)
    await waitlist_hooks.slot_freed(
        db_async,
        studio.org_id,
        provider_id=uuid.UUID(studio.provider_ids[0]),
        starts_at=start,
        ends_at=start + timedelta(minutes=60),
        service_id=uuid.UUID(studio.service_id),
        event_key=f"pm-{uuid.uuid4()}",
    )
    await db_async.commit()
    await _drain_slots(db_async)
    assert [_to(row) for row in await _notices(db_async, studio)] == [afternoon]


@pytest.mark.usefixtures("code_store")
async def test_a_move_away_frees_the_old_time(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    await _waitlist_on(async_client, studio)
    email = _email("moved")
    await _join(db_async, async_client, studio, email)
    slots = await _slots(async_client, studio)
    made = await _book(async_client, studio, slots[0])
    assert made.status_code == 201, made.text
    booking_id = made.json()["booking"]["id"]
    later = slots[-1]
    moved = await async_client.post(
        f"{API}/org/bookings/{booking_id}/reschedule",
        headers=studio.headers,
        json={"starts_at": later},
    )
    assert moved.status_code == 200, moved.text
    await _drain_slots(db_async)
    assert [_to(row) for row in await _notices(db_async, studio)] == [email]


@pytest.mark.usefixtures("code_store")
async def test_time_off_removed_frees_the_time(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    await _waitlist_on(async_client, studio)
    email = _email("timeoff")
    await _join(db_async, async_client, studio, email)
    start = local_to_utc(date.fromisoformat(DAY), time(10, 0), GRENADA)
    created = await async_client.post(
        f"{API}/org/providers/{studio.provider_ids[0]}/exceptions",
        headers=studio.headers,
        json={
            "kind": "time_off",
            "starts_at": start.isoformat() + "Z",
            "ends_at": (start + timedelta(hours=2)).isoformat() + "Z",
        },
    )
    assert created.status_code == 201, created.text
    removed = await async_client.delete(
        f"{API}/org/exceptions/{created.json()['id']}", headers=studio.headers
    )
    assert removed.status_code == 204, removed.text
    await _drain_slots(db_async)
    assert [_to(row) for row in await _notices(db_async, studio)] == [email]


@pytest.mark.usefixtures("code_store")
async def test_nothing_is_queued_while_the_switch_is_off(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    await _waitlist_on(async_client, studio)
    await _join(db_async, async_client, studio, _email("off-later"))
    await _waitlist_on(async_client, studio, enabled=False)
    await _open_day(db_async, async_client, studio)
    await _drain_slots(db_async)
    assert await _notices(db_async, studio) == []


# --- a booking, or a leave link, closes the entry ------------------------------------


@pytest.mark.usefixtures("code_store")
async def test_booking_that_day_closes_the_entry(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    await _waitlist_on(async_client, studio)
    email = _email("booker")
    await _join(db_async, async_client, studio, email)
    slot = (await _slots(async_client, studio))[0]
    proof = await get_proof(db_async, async_client, studio, slot, email)
    made = await _book(
        async_client, studio, slot, customer_email=email, email_proof=proof
    )
    assert made.status_code == 201, made.text
    (entry,) = await _entries(db_async, studio)
    assert entry.status == WaitlistStatus.BOOKED.value
    assert entry.closed_at is not None


@pytest.mark.usefixtures("code_store")
async def test_the_leave_link_closes_the_entry_and_only_that_link(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    await _waitlist_on(async_client, studio)
    await _join(db_async, async_client, studio, _email("leaver"))
    (entry,) = await _entries(db_async, studio)
    entry_id, expires = entry.id, entry.expires_at
    token = mint(entry_id, expires, purpose=PURPOSE_WAITLIST_LEAVE, valid_until=expires)

    first = await async_client.post(f"{API}/public/waitlist/{token}/leave")
    again = await async_client.post(f"{API}/public/waitlist/{token}/leave")
    assert first.status_code == again.status_code == 204
    (left,) = await _entries(db_async, studio)
    assert left.status == WaitlistStatus.LEFT.value

    other = await _join(db_async, async_client, studio, _email("other"), _day(1))
    assert other.status_code == 201

    tampered = token[:-2] + ("AA" if token[-2:] != "AA" else "BB")
    bad = await async_client.post(f"{API}/public/waitlist/{tampered}/leave")
    assert bad.status_code == 404
    manage = mint(entry_id, expires, purpose=PURPOSE_MANAGE, valid_until=expires)
    assert (
        await async_client.post(f"{API}/public/waitlist/{manage}/leave")
    ).status_code == 404
    expired = mint(
        entry_id,
        expires,
        purpose=PURPOSE_WAITLIST_LEAVE,
        valid_until=naive_utc(2020, 1, 1),
    )
    assert (
        await async_client.post(f"{API}/public/waitlist/{expired}/leave")
    ).status_code == 404


# --- expiry and retention ----------------------------------------------------------------


@pytest.mark.usefixtures("code_store")
async def test_entries_expire_at_the_end_of_their_date_and_closed_ones_are_purged(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    await _waitlist_on(async_client, studio)
    await _join(db_async, async_client, studio, _email("expire"))
    await _join(db_async, async_client, studio, _email("keep"), _day(5))
    (first, later) = await _entries(db_async, studio)
    first_id, later_id, ends = first.id, later.id, first.expires_at
    assert ends == local_to_utc(
        date.fromisoformat(DAY) + timedelta(days=1), time(0), GRENADA
    )

    expired, purged = await waitlist.sweep(db_async, now=ends + timedelta(minutes=1))
    await db_async.commit()
    assert (expired, purged) == (1, 0)
    db_async.expire_all()
    assert (
        await db_async.get(WaitlistEntry, first_id)
    ).status == WaitlistStatus.EXPIRED.value
    assert (
        await db_async.get(WaitlistEntry, later_id)
    ).status == WaitlistStatus.ACTIVE.value

    # 30 days after closing the expired entry is purged; the active one never is.
    expired, purged = await waitlist.sweep(
        db_async, now=ends + waitlist.PURGE_AFTER + timedelta(days=1)
    )
    await db_async.commit()
    assert purged == 1
    db_async.expire_all()
    assert await db_async.get(WaitlistEntry, first_id) is None
    assert await db_async.get(WaitlistEntry, later_id) is not None


@pytest.mark.usefixtures("code_store")
async def test_a_closed_entry_is_kept_for_thirty_days(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    await _waitlist_on(async_client, studio)
    await _join(db_async, async_client, studio, _email("recent"))
    (entry,) = await _entries(db_async, studio)
    closed = naive_utc(2026, 12, 1, 12, 0)
    await db_async.execute(
        update(WaitlistEntry)
        .where(WaitlistEntry.id == entry.id)
        .values(status=WaitlistStatus.LEFT.value, closed_at=closed)
    )
    await db_async.commit()
    assert (await waitlist.sweep(db_async, now=closed + timedelta(days=29)))[1] == 0
    assert (await waitlist.sweep(db_async, now=closed + timedelta(days=31)))[1] == 1


# --- erasure, merges and organisation scope ---------------------------------------------


@pytest.mark.usefixtures("code_store")
async def test_erasing_the_contact_removes_its_entries(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    await _waitlist_on(async_client, studio)
    await _join(db_async, async_client, studio, _email("erase"))
    (entry,) = await _entries(db_async, studio)
    await contact_references.erase_all(db_async, contact_id=entry.contact_id)
    await db_async.commit()
    assert await _entries(db_async, studio) == []


@pytest.mark.usefixtures("code_store")
async def test_a_staff_member_sees_and_removes_only_their_own_entries(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    await _waitlist_on(async_client, studio)
    await _join(db_async, async_client, studio, _email("mine"))
    (entry,) = await _entries(db_async, studio)
    listing = await async_client.get(
        f"{API}/org/waitlist",
        headers=studio.headers,
        params={"service_id": studio.service_id, "wanted_on": DAY},
    )
    assert listing.status_code == 200, listing.text
    body = listing.json()
    assert body["enabled"] is True
    assert [row["status"] for row in body["entries"]] == ["active"]
    assert body["entries"][0]["customer_email"] is not None

    other = await _studio(db_async, async_client)
    seen = await async_client.get(
        f"{API}/org/waitlist",
        headers=other.headers,
        params={"service_id": studio.service_id, "wanted_on": DAY},
    )
    assert seen.status_code in (200, 404)
    if seen.status_code == 200:
        assert seen.json()["entries"] == []
    gone = await async_client.delete(
        f"{API}/org/waitlist/{entry.id}", headers=other.headers
    )
    assert gone.status_code == 404

    removed = await async_client.delete(
        f"{API}/org/waitlist/{entry.id}", headers=studio.headers
    )
    assert removed.status_code == 204, removed.text
    (after,) = await _entries(db_async, studio)
    assert after.status == WaitlistStatus.REMOVED.value


@pytest.mark.no_db_reset
async def test_the_studio_routes_need_a_session(
    async_client: httpx.AsyncClient,
) -> None:
    response = await async_client.get(
        f"{API}/org/waitlist",
        params={"service_id": str(uuid.uuid4()), "wanted_on": DAY},
    )
    assert response.status_code == 401
    switched = await async_client.put(
        f"{API}/org/waitlist/settings", json={"enabled": True}
    )
    assert switched.status_code == 401


@pytest.mark.no_db_reset
async def test_the_leave_route_has_no_session_and_no_customer_data(
    async_client: httpx.AsyncClient,
) -> None:
    response = await async_client.post(f"{API}/public/waitlist/{'x' * 20}/leave")
    assert response.status_code == 404
    assert "@" not in response.text


@pytest.mark.usefixtures("code_store")
async def test_the_live_entry_count_is_bounded_per_contact(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    await _waitlist_on(async_client, studio)
    await _join(db_async, async_client, studio, _email("bounded"))
    count = await db_async.scalar(
        select(func.count(WaitlistEntry.id)).where(
            WaitlistEntry.organisation_id == studio.org_id
        )
    )
    assert count == 1


@pytest.mark.usefixtures("code_store")
async def test_an_unreachable_cloudflare_does_not_let_a_signed_in_payer_skip_the_proof(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    # Booking refuses the account exemption when Cloudflare cannot be reached; the
    # waitlist join does the same (the emailed proof is then the only check).
    studio = await _studio(db_async, async_client)
    await _waitlist_on(async_client, studio)
    email = _email("payer")
    payer = await make_user(db_async, email=email)
    # Flush, not commit: a commit would expire the payer and the profile.
    await db_async.flush()
    profile = await booking_service.get_public_profile(db_async, studio.slug)
    join_args: dict[str, Any] = {
        "service_id": uuid.UUID(studio.service_id),
        "wanted_on": date.fromisoformat(DAY),
        "window": BookingWaitlistWindow.ANY,
        "provider_id": None,
        "name": "Pat Payer",
        "email": email,
        "phone": None,
        "email_proof": None,
        "payer": payer,
    }
    with pytest.raises(EmailNotVerifiedError):
        await waitlist.join(db_async, profile, email_only=True, **join_args)
    # The refusal happens before any write. Count with a plain query: the _entries
    # helper expires the session, which would reload the payer and profile below.
    refused = await db_async.scalar(
        select(func.count(WaitlistEntry.id)).where(
            WaitlistEntry.organisation_id == studio.org_id
        )
    )
    assert refused == 0

    # Cloudflare reachable: the verified account vouches for its own address.
    joined = await waitlist.join(db_async, profile, email_only=False, **join_args)
    entry = joined.entry
    assert entry.status == WaitlistStatus.ACTIVE.value
    await db_async.commit()


# --- review fixes (#2161): guard, merge, buffers, caps, commit failure, Turnstile ---


def test_a_closed_entry_does_not_reopen() -> None:
    entry = WaitlistEntry(status=WaitlistStatus.LEFT.value)
    with pytest.raises(WaitlistMoveError):
        move_entry(entry, WaitlistStatus.ACTIVE, now=naive_utc(2026, 12, 1))
    with pytest.raises(WaitlistMoveError):
        move_entry(entry, WaitlistStatus.REMOVED, now=naive_utc(2026, 12, 1))
    assert entry.status == WaitlistStatus.LEFT.value


def test_the_notice_span_counts_from_today_not_from_the_range_start() -> None:
    tz = zone("America/Grenada")
    starts = naive_utc(2020, 1, 1, 12, 0)
    ends = naive_utc(2030, 1, 1, 12, 0)
    today = date(2026, 12, 1)
    assert waitlist._span(starts, ends, tz, today) == (today, date(2030, 1, 1))
    assert waitlist._span(starts, starts, tz, today) is None


@pytest.mark.usefixtures("code_store")
async def test_a_slot_freed_by_a_cancel_carries_the_buffers(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    await _waitlist_on(async_client, studio)
    await _join(db_async, async_client, studio, _email("buffers"))
    await _open_day(db_async, async_client, studio)
    rows = list(
        await db_async.scalars(
            select(Outbox).where(Outbox.topic == waitlist_hooks.SLOT_OPENED_TOPIC)
        )
    )
    assert len(rows) == 1
    booking = (
        await db_async.scalars(
            select(Booking).where(Booking.organisation_id == studio.org_id)
        )
    ).one()
    assert rows[0].payload["starts_at"] == booking.blocked_from.isoformat()
    assert rows[0].payload["ends_at"] == booking.blocked_until.isoformat()
    assert booking.blocked_until > booking.ends_at


@pytest.mark.usefixtures("code_store")
async def test_a_sweep_leaves_an_entry_that_closed_before_it_ran_alone(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    await _waitlist_on(async_client, studio)
    await _join(db_async, async_client, studio, _email("closed-first"))
    (entry,) = await _entries(db_async, studio)
    entry_id, expires = entry.id, entry.expires_at
    token = mint(entry_id, expires, purpose=PURPOSE_WAITLIST_LEAVE, valid_until=expires)
    assert (
        await async_client.post(f"{API}/public/waitlist/{token}/leave")
    ).status_code == 204
    (left,) = await _entries(db_async, studio)
    left_at = left.closed_at
    assert left.status == WaitlistStatus.LEFT.value

    expired, _ = await waitlist.sweep(db_async, now=expires + timedelta(days=1))
    await db_async.commit()
    assert expired == 0
    db_async.expire_all()
    kept = await db_async.get(WaitlistEntry, entry_id)
    assert kept is not None
    assert kept.status == WaitlistStatus.LEFT.value
    assert kept.closed_at == left_at


@pytest.mark.usefixtures("code_store")
async def test_a_confirm_for_a_date_outside_the_window_is_refused_before_binding(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    await _waitlist_on(async_client, studio)
    for day in ("0001-01-01", "2040-01-01"):
        response = await async_client.post(
            f"{API}/public/{studio.slug}/waitlist/email-code/confirm",
            json={
                "service_id": studio.service_id,
                "wanted_on": day,
                "customer_email": _email("far"),
                "code": "123456",
            },
        )
        assert response.status_code == 422, response.text


@pytest.mark.usefixtures("code_store")
async def test_a_merge_moves_closed_and_removed_entries_and_removes_a_clash(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    """The dropped contact holds: an active clash, an active entry, a closed one and a
    removed one. Every row leaves the dropped contact; the clash is removed."""
    from src.contacts import references as merge_references

    studio = await _studio(db_async, async_client)
    await _waitlist_on(async_client, studio)
    kept_email, dropped_email = _email("kept"), _email("dropped")
    clash, free, closed = _day(0), _day(1), _day(2)
    await _join(db_async, async_client, studio, kept_email, clash)
    await _join(db_async, async_client, studio, dropped_email, clash)  # clashes
    await _join(db_async, async_client, studio, dropped_email, free)  # active
    await _join(db_async, async_client, studio, dropped_email, closed)  # will be left
    by_day = {e.wanted_on.isoformat(): e for e in await _entries(db_async, studio)}
    left = by_day[closed]
    left_token = mint(
        left.id,
        left.expires_at,
        purpose=PURPOSE_WAITLIST_LEAVE,
        valid_until=left.expires_at,
    )
    assert (
        await async_client.post(f"{API}/public/waitlist/{left_token}/leave")
    ).status_code == 204
    # Left, so the dropped contact has room for one more under the three-entry cap.
    removed_day = _day(3)
    await _join(db_async, async_client, studio, dropped_email, removed_day)
    removed_id = {e.wanted_on.isoformat(): e for e in await _entries(db_async, studio)}[
        removed_day
    ].id
    assert (
        await async_client.delete(
            f"{API}/org/waitlist/{removed_id}", headers=studio.headers
        )
    ).status_code == 204

    entries = await _entries(db_async, studio)
    clash_rows = sorted(
        (e for e in entries if e.wanted_on.isoformat() == clash),
        key=lambda e: e.created_at,
    )
    kept_id = clash_rows[0].contact_id  # the first joiner holds the kept contact
    dropped_id = next(e.contact_id for e in entries if e.wanted_on.isoformat() == free)
    assert dropped_id != kept_id

    await merge_references.move_all(db_async, from_id=dropped_id, to_id=kept_id)
    await db_async.commit()

    db_async.expire_all()
    left_behind = await db_async.scalar(
        select(func.count(WaitlistEntry.id)).where(
            WaitlistEntry.contact_id == dropped_id
        )
    )
    assert left_behind == 0
    moved = [e for e in await _entries(db_async, studio) if e.contact_id == kept_id]
    statuses = {}
    for e in moved:
        statuses.setdefault(e.wanted_on.isoformat(), []).append(e.status)
    assert sorted(statuses[clash]) == [
        WaitlistStatus.ACTIVE.value,
        WaitlistStatus.REMOVED.value,
    ]
    assert statuses[free] == [WaitlistStatus.ACTIVE.value]
    assert statuses[closed] == [WaitlistStatus.LEFT.value]
    assert statuses[removed_day] == [WaitlistStatus.REMOVED.value]
    assert all(e.closed_at is not None for e in moved if e.status != "active")


@pytest.mark.usefixtures("code_store")
async def test_a_join_whose_commit_fails_gives_its_proof_back(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    studio = await _studio(db_async, async_client)
    await _waitlist_on(async_client, studio)
    email = _email("commit-fail")
    proof = await _proof(db_async, async_client, studio, email)
    real_commit = AsyncSession.commit
    armed = {"on": True}

    async def failing_commit(self: AsyncSession) -> None:
        if armed["on"]:
            armed["on"] = False
            raise RuntimeError("commit lost")
        await real_commit(self)

    monkeypatch.setattr(AsyncSession, "commit", failing_commit)
    body = _join_body(studio, email, proof)
    try:
        first = await async_client.post(
            f"{API}/public/{studio.slug}/waitlist", json=body
        )
        assert first.status_code >= 500
    except RuntimeError:
        pass
    monkeypatch.setattr(AsyncSession, "commit", real_commit)
    assert await _entries(db_async, studio) == []

    # The same proof works again: the failed join did not burn it.
    again = await async_client.post(f"{API}/public/{studio.slug}/waitlist", json=body)
    assert again.status_code == 201, again.text


@pytest.mark.parametrize(
    ("outage", "expected"),
    [(False, 201), (True, 403)],
)
async def test_a_signed_in_payer_skips_the_proof_only_while_turnstile_answers(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
    outage: bool,
    expected: int,
) -> None:
    """Through the real join endpoint, with only Cloudflare's HTTP answer stubbed."""
    studio = await _studio(db_async, async_client)
    await _waitlist_on(async_client, studio)
    payer = await make_user(db_async, email=_email("signed"))
    await db_async.flush()
    headers = headers_for(payer)
    monkeypatch.setattr(turnstile.turnstile_settings, "TURNSTILE_ENABLED", True)
    monkeypatch.setattr(turnstile.turnstile_settings, "TURNSTILE_SECRET_KEY", "s3cret")

    def cloudflare(request: httpx.Request) -> httpx.Response:
        if outage:
            raise httpx.ConnectError("Cloudflare unreachable", request=request)
        return httpx.Response(200, json={"success": True})

    monkeypatch.setattr(turnstile, "_transport", httpx.MockTransport(cloudflare))
    body = {
        **_join_body(studio, payer.email, None),
        "turnstile_token": "token-from-the-widget",
    }
    response = await async_client.post(
        f"{API}/public/{studio.slug}/waitlist", json=body, headers=headers
    )
    assert response.status_code == expected, response.text
    assert len(await _entries(db_async, studio)) == (1 if expected == 201 else 0)


async def test_the_storefront_and_settings_say_whether_the_waitlist_is_on(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    """The booking page offers the waitlist only while the business has it on, and
    Settings shows the same switch (#2054). Off by default."""
    studio = await _studio(db_async, async_client)

    async def flags() -> tuple[bool, bool]:
        page = await async_client.get(f"{API}/public/{studio.slug}")
        assert page.status_code == 200, page.text
        settings = await async_client.get(f"{API}/org/settings", headers=studio.headers)
        assert settings.status_code == 200, settings.text
        return page.json()["waitlist_enabled"], settings.json()["waitlist_enabled"]

    assert await flags() == (False, False)
    await _waitlist_on(async_client, studio, enabled=True)
    assert await flags() == (True, True)
    await _waitlist_on(async_client, studio, enabled=False)
    assert await flags() == (False, False)


# --- review follow-ups (#2171): switch-off race, reach, fair order -------------------


async def _pending_openings(db: AsyncSession) -> list[OutboxMessage]:
    """The queued ``bookings.slot_opened`` messages, as the worker's handler gets them."""
    rows = await db.scalars(
        select(Outbox)
        .where(
            Outbox.topic == waitlist_hooks.SLOT_OPENED_TOPIC,
            Outbox.status == OutboxStatus.PENDING.value,
        )
        .order_by(Outbox.created_at, Outbox.id)
    )
    return [
        OutboxMessage(
            id=row.id,
            organisation_id=row.organisation_id,
            topic=row.topic,
            payload=dict(row.payload),
            dedupe_key=row.dedupe_key,
            attempts=row.attempts,
        )
        for row in rows
    ]


async def _drain_until_quiet(db: AsyncSession) -> None:
    """Run the opening handler until nothing is due. A continuation is queued for a
    later time, so each pass looks a few minutes ahead, as the worker's next poll would."""
    for _ in range(10):
        done = await outbox.drain(
            db,
            only_topics=[waitlist_hooks.SLOT_OPENED_TOPIC],
            now=utc_now() + timedelta(minutes=5),
        )
        await db.commit()
        if not done:
            return
    raise AssertionError("the opening handler did not settle")


def _today(now: datetime | None = None) -> date:
    return utc_to_local(now or utc_now(), GRENADA).date()


@pytest.mark.usefixtures("code_store")
async def test_a_switch_off_waits_for_the_notices_it_races(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    """A notice run holds a shared lock on the switch until its mails are queued, so a
    switch-off (an update of that row) cannot commit in between."""
    studio = await _studio(db_async, async_client)
    await _waitlist_on(async_client, studio)
    await _join(db_async, async_client, studio, _email("race"))
    await _open_day(db_async, async_client, studio)
    (message,) = await _pending_openings(db_async)
    assert await waitlist.notify_opened(db_async, message) == 1
    async with async_session_factory() as other:
        await other.execute(text("SET lock_timeout = '300ms'"))

        async def disable_and_commit() -> None:
            await waitlist.set_enabled(other, studio.org_id, False)
            await other.commit()

        with pytest.raises(DBAPIError):
            await disable_and_commit()
    await db_async.rollback()


@pytest.mark.usefixtures("code_store")
async def test_a_time_off_removal_reaches_a_date_past_the_first_batch(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    """Time off from today to day 90 is removed on a 120-day business: the entry on
    day 80 is told, although one run covers at most ``MAX_DAYS`` local days."""
    studio = await _studio(db_async, async_client, horizon_days=120)
    await _waitlist_on(async_client, studio)
    today = _today()
    email = _email("far")
    # The studio works Mondays only, so the far day is the first Monday after day 80.
    far = today + timedelta(days=80)
    far_day = (far + timedelta(days=-far.weekday() % 7)).isoformat()
    joined = await _join(db_async, async_client, studio, email, day=far_day)
    assert joined.status_code == 201, joined.text
    until = local_to_utc(today + timedelta(days=91), time(0), GRENADA)
    created = await async_client.post(
        f"{API}/org/providers/{studio.provider_ids[0]}/exceptions",
        headers=studio.headers,
        json={
            "kind": "time_off",
            "starts_at": (utc_now() + timedelta(hours=1)).isoformat() + "Z",
            "ends_at": until.isoformat() + "Z",
        },
    )
    assert created.status_code == 201, created.text
    removed = await async_client.delete(
        f"{API}/org/exceptions/{created.json()['id']}", headers=studio.headers
    )
    assert removed.status_code == 204, removed.text
    await _drain_until_quiet(db_async)
    assert [_to(row) for row in await _notices(db_async, studio)] == [email]


@pytest.mark.usefixtures("code_store")
async def test_two_openings_for_one_date_notify_in_join_order(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    """While one run is choosing entries for a date, a second run for the same business,
    service and date waits for it. The second then takes the first three that are still
    eligible in join order, so the fourth is not told ahead of them."""
    studio = await _studio(db_async, async_client)
    await _waitlist_on(async_client, studio)
    for n in range(4):
        await _join(db_async, async_client, studio, _email(f"fair{n}"))
    await _open_day(db_async, async_client, studio, count=2)
    first, second = await _pending_openings(db_async)
    assert await waitlist.notify_opened(db_async, first) == 3
    other = async_session_factory()
    try:
        task = asyncio.create_task(waitlist.notify_opened(other, second))
        await wait_until_blocked()
        assert not task.done(), "the second run must wait for the first to commit"
        await db_async.commit()
        assert await task == 3
        await other.commit()
    finally:
        await other.close()
    counts = [entry.notify_count for entry in await _entries(db_async, studio)]
    assert counts == [2, 2, 2, 0]


@pytest.mark.usefixtures("code_store")
async def test_a_removal_of_a_range_ending_in_year_9999_stops_at_the_horizon(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    """A freed range that runs on for years is cut at the business's booking horizon,
    so the continuation chain is bounded by the horizon, not by the range."""
    studio = await _studio(db_async, async_client, horizon_days=120)
    await _waitlist_on(async_client, studio)
    await _join(db_async, async_client, studio, _email("forever"))
    await waitlist_hooks.slot_freed(
        db_async,
        studio.org_id,
        provider_id=uuid.UUID(studio.provider_ids[0]),
        starts_at=utc_now() + timedelta(hours=1),
        ends_at=naive_utc(9999, 12, 31, 23, 0),
        service_id=None,
        event_key=f"forever-{uuid.uuid4()}",
    )
    await db_async.commit()
    await _drain_until_quiet(db_async)
    rows = list(
        await db_async.scalars(
            select(Outbox).where(Outbox.topic == waitlist_hooks.SLOT_OPENED_TOPIC)
        )
    )
    # 121 local days (today and the 120 after) at 62 per run: two runs, one hop.
    assert len(rows) == 2
    assert all(row.status == OutboxStatus.DONE.value for row in rows)


@pytest.mark.usefixtures("code_store")
async def test_an_opening_with_a_far_past_or_future_value_does_not_raise(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    """Dates near the calendar's ends overflow a local conversion; the range is clamped
    in UTC first, so the handler answers instead of raising."""
    studio = await _studio(db_async, async_client)
    await _waitlist_on(async_client, studio)
    await _join(db_async, async_client, studio, _email("edge"))
    message = OutboxMessage(
        id=uuid.uuid4(),
        organisation_id=studio.org_id,
        topic=waitlist_hooks.SLOT_OPENED_TOPIC,
        payload={
            "provider_id": studio.provider_ids[0],
            "service_id": None,
            "starts_at": "0001-01-01T00:00:00",
            "ends_at": "9999-12-31T23:00:00",
        },
        dedupe_key="edge",
        attempts=0,
    )
    # The range covers the entry's date, so the one entry is told; nothing raises.
    assert await waitlist.notify_opened(db_async, message) == 1


# --- #2209: a day with no working hours is refused --------------------------------


def _tuesday() -> str:
    """The studio works Mondays only (``test_public_bookings._studio``)."""
    return (date.fromisoformat(DAY) + timedelta(days=1)).isoformat()


@pytest.mark.usefixtures("code_store")
async def test_a_join_on_a_closed_weekday_is_refused(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    await _waitlist_on(async_client, studio)
    closed = _tuesday()
    sent = await async_client.post(
        f"{API}/public/{studio.slug}/waitlist/email-code",
        json={
            "service_id": studio.service_id,
            "wanted_on": closed,
            "customer_email": _email("closed-code"),
        },
    )
    assert sent.status_code == 409, sent.text
    assert sent.json()["code"] == "WAITLIST_DAY_CLOSED"
    # Refused before the proof is checked, so a join without one gets the same code.
    joined = await async_client.post(
        f"{API}/public/{studio.slug}/waitlist",
        json=_join_body(studio, _email("closed"), None, closed),
    )
    assert joined.status_code == 409, joined.text
    assert joined.json()["code"] == "WAITLIST_DAY_CLOSED"
    assert await _entries(db_async, studio) == []


@pytest.mark.usefixtures("code_store")
async def test_a_whole_business_closure_refuses_a_join_on_that_day(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    await _waitlist_on(async_client, studio)
    db_async.add(
        BusinessClosure(
            organisation_id=studio.org_id,
            starts_on=date.fromisoformat(DAY),
            ends_on=date.fromisoformat(DAY),
            reason="Public holiday",
        )
    )
    await db_async.commit()
    joined = await async_client.post(
        f"{API}/public/{studio.slug}/waitlist",
        json=_join_body(studio, _email("closure"), None, DAY),
    )
    assert joined.status_code == 409, joined.text
    assert joined.json()["code"] == "WAITLIST_DAY_CLOSED"
    assert await _entries(db_async, studio) == []


async def _extra_hours(
    client: httpx.AsyncClient, studio: Studio, day: date, start: int, end: int
) -> None:
    """Extra hours on one local day, through the provider exceptions route."""
    created = await client.post(
        f"{API}/org/providers/{studio.provider_ids[0]}/exceptions",
        headers=studio.headers,
        json={
            "kind": "extra_hours",
            "starts_at": local_to_utc(day, time(start, 0), GRENADA).isoformat() + "Z",
            "ends_at": local_to_utc(day, time(end, 0), GRENADA).isoformat() + "Z",
        },
    )
    assert created.status_code == 201, created.text


@pytest.mark.usefixtures("code_store")
async def test_an_extra_hours_day_with_no_weekly_hours_takes_joins(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    """The studio works Mondays, but adds hours for one Sunday: that Sunday shows
    slots, so a join for it is accepted (#2262 review)."""
    studio = await _studio(db_async, async_client)
    await _waitlist_on(async_client, studio)
    sunday = date.fromisoformat(DAY) + timedelta(days=6)
    await _extra_hours(async_client, studio, sunday, 9, 12)
    shown = await async_client.get(
        f"{API}/public/{studio.slug}/availability",
        params={
            "service_id": studio.service_id,
            "first_day": sunday.isoformat(),
            "last_day": sunday.isoformat(),
        },
    )
    assert shown.status_code == 200, shown.text
    assert shown.json()["slots"], shown.text
    joined = await _join(
        db_async, async_client, studio, _email("sunday"), sunday.isoformat()
    )
    assert joined.status_code == 201, joined.text


@pytest.mark.usefixtures("code_store")
async def test_a_closure_on_an_extra_hours_day_still_refuses_the_join(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    await _waitlist_on(async_client, studio)
    sunday = date.fromisoformat(DAY) + timedelta(days=6)
    await _extra_hours(async_client, studio, sunday, 9, 12)
    db_async.add(
        BusinessClosure(
            organisation_id=studio.org_id,
            starts_on=sunday,
            ends_on=sunday,
            reason="Closed for a funeral",
        )
    )
    await db_async.commit()
    joined = await async_client.post(
        f"{API}/public/{studio.slug}/waitlist",
        json=_join_body(studio, _email("closed-extra"), None, sunday.isoformat()),
    )
    assert joined.status_code == 409, joined.text
    assert joined.json()["code"] == "WAITLIST_DAY_CLOSED"


@pytest.mark.usefixtures("code_store")
async def test_a_fully_booked_working_day_still_takes_joins(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    await _waitlist_on(async_client, studio)
    # Book the first open slot again and again: a booking's buffer hides its neighbours.
    while open_slots := await _slots(async_client, studio):
        made = await _book(async_client, studio, open_slots[0])
        assert made.status_code == 201, made.text
    assert await _slots(async_client, studio) == []
    joined = await _join(db_async, async_client, studio, _email("full"))
    assert joined.status_code == 201, joined.text
    assert len(await _entries(db_async, studio)) == 1


# --- #2203: notices skip time already past -------------------------------------------


@pytest.mark.usefixtures("code_store")
async def test_a_noon_cancellation_tells_only_the_windows_still_ahead(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    """A full-day booking cancelled at noon frees 09:00-17:00, but 09:00-12:00 has
    passed: the morning entry is not told, the afternoon and any-time ones are."""
    studio = await _studio(db_async, async_client)
    await _waitlist_on(async_client, studio)
    morning, afternoon, anytime = (
        _email("am-noon"),
        _email("pm-noon"),
        _email("any-noon"),
    )
    await _join(db_async, async_client, studio, morning, window="morning")
    await _join(db_async, async_client, studio, afternoon, window="afternoon")
    await _join(db_async, async_client, studio, anytime, window="any")
    day = date.fromisoformat(DAY)
    await waitlist_hooks.slot_freed(
        db_async,
        studio.org_id,
        provider_id=uuid.UUID(studio.provider_ids[0]),
        starts_at=local_to_utc(day, time(9, 0), GRENADA),
        ends_at=local_to_utc(day, time(17, 0), GRENADA),
        service_id=uuid.UUID(studio.service_id),
        event_key=f"noon-{uuid.uuid4()}",
    )
    await db_async.commit()
    (message,) = await _pending_openings(db_async)
    noon = local_to_utc(day, time(12, 0), GRENADA)
    assert await waitlist.notify_opened(db_async, message, now=noon) == 2
    assert sorted(_to(row) for row in await _notices(db_async, studio)) == sorted(
        [afternoon, anytime]
    )


# --- #2203: one lock order for entries ----------------------------------------------


@pytest.mark.usefixtures("code_store")
async def test_the_contact_merge_locks_entries_in_join_order(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    """A merge locks the dropped contact's entries in the order a notice run takes them:
    day, then service, then ``created_at, id``. A notice locks one day at a time (earliest
    first) and each day's services in id order, so the two cannot wait on each other in
    opposite turns."""
    from sqlalchemy import event
    from sqlalchemy.dialects import postgresql

    from src.contacts import references as merge_references

    studio = await _studio(db_async, async_client)
    await _waitlist_on(async_client, studio)
    await _join(db_async, async_client, studio, _email("kept-lock"), _day(0))
    dropped = _email("dropped-lock")
    # Joined later for an earlier day: date order and join order disagree.
    await _join(db_async, async_client, studio, dropped, _day(2))
    await _join(db_async, async_client, studio, dropped, _day(1))
    by_day = {e.wanted_on.isoformat(): e for e in await _entries(db_async, studio)}
    kept_id, dropped_id = by_day[_day(0)].contact_id, by_day[_day(2)].contact_id

    locking: list[str] = []

    def record(state: Any) -> None:
        sql = str(state.statement.compile(dialect=postgresql.dialect()))
        if "waitlist_entry" in sql and "FOR UPDATE" in sql:
            locking.append(sql)

    event.listen(db_async.sync_session, "do_orm_execute", record)
    try:
        await merge_references.move_all(db_async, from_id=dropped_id, to_id=kept_id)
    finally:
        event.remove(db_async.sync_session, "do_orm_execute", record)
    assert len(locking) == 1, locking
    order = locking[0].split("ORDER BY", 1)[1].split("FOR UPDATE", 1)[0]
    columns = [part.strip().split(".")[-1] for part in order.split(",")]
    assert columns == ["wanted_on", "service_id", "created_at", "id"]


async def test_a_signed_in_person_waits_under_a_contact_of_their_own(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    """The contact under their address is another account's. The notice of a free time goes
    to the person who waits."""
    studio = await _studio(db_async, async_client)
    await _waitlist_on(async_client, studio)
    email = _email("own")
    earlier = await contacts_service.upsert_contact(
        db_async, studio.org_id, email=email, source="bookings"
    )
    earlier.former_user_id = uuid.uuid4()
    person = await make_user(db_async, email=email)
    await db_async.commit()
    earlier_id = earlier.id

    joined = await async_client.post(
        f"{API}/public/{studio.slug}/waitlist",
        json=_join_body(studio, email, None),
        headers=headers_for(person),
    )

    assert joined.status_code == 201, joined.text
    [entry] = await _entries(db_async, studio)
    assert entry.contact_id != earlier_id
    contact = await db_async.get_one(Contact, entry.contact_id)
    assert contact.mail_address == email
