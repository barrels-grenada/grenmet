"""Readable manage links in the later mails (issue #1952, after #2155).

The creation mail carries ``<REFERENCE>-<secret>``, and only the secret's hash is
kept. A later mail cannot repeat that secret, so it carries ``<REFERENCE>-<tag>``
instead: 22 characters, an HMAC over the booking, its business, its reference and
its stored secret hash, under the manage-link key. It is minted when the mail is
built and stored nowhere. It opens, exports, moves and cancels like the secret form,
and it lapses when that form does: the stored hash is cleared (retention) or the
booking ended more than ``GRACE`` ago. Every refusal is the same 404.
"""

import uuid
from datetime import timedelta

import httpx
import pytest
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from src.bookings import manage_link, manage_secret, reminders
from src.bookings.models import Booking
from src.utils import signed_token
from tests.bookings.test_deposits import _paid_booking
from tests.bookings.test_manage_links import (
    _mail_html,
    _manage_token,
    _open,
)
from tests.bookings.test_public_bookings import (
    API,
    _book,
    _booked,
    _booking_for,
    _slots,
    _studio,
)
from tests.bookings.test_readable_manage_link import _other_secret, _split
from tests.naive_time import naive_utc

NAIVE = naive_utc(2026, 12, 1, 10, 0)


async def _later_token(
    db: AsyncSession, org_id: str, prefix: str, reference: str
) -> str:
    """The manage link of the mail with this dedupe prefix: readable, not signed."""
    token = _manage_token(await _mail_html(db, org_id, prefix))
    assert not manage_link.is_signed(token), token
    _split(token, reference)
    return token


def _tag_of(token: str, reference: str) -> str:
    return token.removeprefix(f"{reference}-")


async def _minted(db: AsyncSession, booking_id: str) -> str:
    """The later-mail token this booking would get now (nothing is stored)."""
    booking = await _booking_for(db, booking_id)
    assert booking.reference is not None
    assert booking.manage_secret_hash is not None
    return manage_link.mint_readable(
        booking.reference,
        booking.id,
        booking.organisation_id,
        booking.manage_secret_hash,
    )


# --- pure -----------------------------------------------------------------------------


def test_a_later_token_is_the_reference_and_22_url_safe_characters() -> None:
    token = manage_link.mint_readable("BBB-1001", uuid.uuid4(), "org-one", "a" * 64)
    assert manage_secret.parse(token) == ("BBB-1001", _tag_of(token, "BBB-1001"))
    assert not manage_link.is_signed(token)
    assert manage_secret.SECRET_LENGTH == len(_tag_of(token, "BBB-1001")) == 22


def test_the_tag_depends_on_every_input_it_covers() -> None:
    booking = uuid.uuid4()
    base = manage_link.mint_readable("BBB-1001", booking, "org-one", "a" * 64)
    changed = {
        "the reference": manage_link.mint_readable(
            "BBB-1002", booking, "org-one", "a" * 64
        ),
        "the booking": manage_link.mint_readable(
            "BBB-1001", uuid.uuid4(), "org-one", "a" * 64
        ),
        "the business": manage_link.mint_readable(
            "BBB-1001", booking, "org-two", "a" * 64
        ),
        "the secret hash": manage_link.mint_readable(
            "BBB-1001", booking, "org-one", "b" * 64
        ),
    }
    for label, token in changed.items():
        assert token != base, label
    # Deterministic: the same inputs mint the same link, so a mail re-minted later
    # still opens.
    assert manage_link.mint_readable("BBB-1001", booking, "org-one", "a" * 64) == base


def test_a_later_link_lapses_a_week_after_its_booking_ends() -> None:
    booking = uuid.uuid4()
    token = manage_link.mint_readable("BBB-1001", booking, "org-one", "a" * 64)
    tag = _tag_of(token, "BBB-1001")
    args = {
        "booking_id": booking,
        "reference": "BBB-1001",
        "organisation_id": "org-one",
        "secret_hash": "a" * 64,
        "ends_at": NAIVE,
    }
    assert manage_link.readable_matches(tag, now=NAIVE, **args)
    assert manage_link.readable_matches(tag, now=NAIVE + manage_link.GRACE, **args)
    later = NAIVE + manage_link.GRACE + timedelta(seconds=1)
    assert not manage_link.readable_matches(tag, now=later, **args)


def test_the_tag_is_compared_in_constant_time(monkeypatch: pytest.MonkeyPatch) -> None:
    booking = uuid.uuid4()
    tag = _tag_of(
        manage_link.mint_readable("BBB-1001", booking, "org-one", "a" * 64), "BBB-1001"
    )
    calls: list[tuple[bytes, bytes]] = []
    real = signed_token.hmac.compare_digest

    def spy(a: bytes, b: bytes) -> bool:
        calls.append((a, b))
        return real(a, b)

    monkeypatch.setattr(signed_token.hmac, "compare_digest", spy)
    args = {
        "booking_id": booking,
        "reference": "BBB-1001",
        "organisation_id": "org-one",
        "secret_hash": "a" * 64,
        "ends_at": NAIVE,
        "now": NAIVE,
    }
    assert manage_link.readable_matches(tag, **args)
    wrong = _other_secret(tag)
    assert not manage_link.readable_matches(wrong, **args)
    # Both were compared with the expected tag: the wrong one is not skipped.
    assert (tag.encode(), tag.encode()) in calls
    assert (tag.encode(), wrong.encode()) in calls


# --- the mails ------------------------------------------------------------------------


async def test_every_later_mail_carries_a_readable_link(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio, receipt, slots = await _booked(db_async, async_client)
    booking_id = receipt["booking"]["id"]
    reference = receipt["booking"]["reference"]

    queued = await reminders.enqueue_due_reminders(
        db_async,
        now=(await _booking_for(db_async, booking_id)).starts_at - timedelta(hours=20),
        organisation_id=studio.org_id,
    )
    assert queued == 1
    await db_async.commit()
    reminder = await _later_token(
        db_async, studio.org_id, f"booking-reminder:{booking_id}", reference
    )
    assert (await _open(async_client, reminder)).status_code == 200

    moved = await async_client.post(
        f"{API}/public/bookings/{receipt['manage_token']}/reschedule",
        json={"starts_at": slots[-1]},
    )
    assert moved.status_code == 200, moved.text
    customer = await _later_token(
        db_async, studio.org_id, f"booking-rescheduled:{booking_id}:", reference
    )
    assert (await _open(async_client, customer)).status_code == 200

    staff = await async_client.post(
        f"{API}/org/bookings/{booking_id}/reschedule",
        headers=studio.headers,
        json={"starts_at": slots[0]},
    )
    assert staff.status_code == 200, staff.text
    by_studio = await _later_token(
        db_async,
        studio.org_id,
        f"booking-rescheduled-by-studio:{booking_id}:",
        reference,
    )
    assert (await _open(async_client, by_studio)).status_code == 200
    # The creation link still opens the booking too.
    assert (await _open(async_client, receipt["manage_token"])).status_code == 200


async def test_the_confirmed_and_deposit_paid_mails_carry_readable_links(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client, requires_confirmation=True)
    slots = await _slots(async_client, studio)
    receipt = (await _book(async_client, studio, slots[0])).json()
    booking_id = receipt["booking"]["id"]
    reference = receipt["booking"]["reference"]
    confirm = await async_client.post(
        f"{API}/org/bookings/{booking_id}/confirm", headers=studio.headers
    )
    assert confirm.status_code == 200, confirm.text
    confirmed = await _later_token(
        db_async, studio.org_id, f"booking-confirmed:{booking_id}", reference
    )
    assert (await _open(async_client, confirmed)).status_code == 200

    paid_studio, paid_id = await _paid_booking(db_async, async_client)
    paid_reference = (await _booking_for(db_async, paid_id)).reference
    assert paid_reference is not None
    paid = await _later_token(
        db_async, paid_studio.org_id, f"booking-confirmation:{paid_id}", paid_reference
    )
    assert (await _open(async_client, paid)).status_code == 200


async def test_a_later_link_views_exports_moves_and_cancels(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio, receipt, slots = await _booked(db_async, async_client)
    booking_id = receipt["booking"]["id"]
    reference = receipt["booking"]["reference"]
    moved = await async_client.post(
        f"{API}/public/bookings/{receipt['manage_token']}/reschedule",
        json={"starts_at": slots[-1]},
    )
    assert moved.status_code == 200, moved.text
    token = await _later_token(
        db_async, studio.org_id, f"booking-rescheduled:{booking_id}:", reference
    )

    opened = await _open(async_client, token)
    assert opened.status_code == 200
    assert opened.json()["id"] == booking_id
    ics = await async_client.get(f"{API}/public/bookings/{token}/ics")
    assert ics.status_code == 200, ics.text
    again = await async_client.post(
        f"{API}/public/bookings/{token}/reschedule", json={"starts_at": slots[1]}
    )
    assert again.status_code == 200, again.text
    cancel = await async_client.post(f"{API}/public/bookings/{token}/cancel")
    assert cancel.status_code == 200, cancel.text
    assert cancel.json()["status"] == "cancelled"


async def test_a_booking_without_a_readable_address_keeps_the_signed_link(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    """A booking made before readable links (no secret hash), or without a reference,
    keeps the signed link in its later mails, and that still opens it."""
    studio, receipt, slots = await _booked(db_async, async_client)
    booking_id = receipt["booking"]["id"]
    booking = await _booking_for(db_async, booking_id)
    booking.manage_secret_hash = None
    await db_async.commit()
    signed = manage_link.mint(booking.id, booking.ends_at)
    moved = await async_client.post(
        f"{API}/public/bookings/{signed}/reschedule",
        json={"starts_at": slots[-1]},
    )
    assert moved.status_code == 200, moved.text
    html = await _mail_html(
        db_async, studio.org_id, f"booking-rescheduled:{booking_id}:"
    )
    token = _manage_token(html)
    assert manage_link.is_signed(token)
    assert (await _open(async_client, token)).status_code == 200


# --- refusals -------------------------------------------------------------------------


async def test_a_tampered_or_wrong_later_link_is_the_same_404(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio, one, slots = await _booked(db_async, async_client)
    two = (await _book(async_client, studio, slots[-1])).json()
    one_ref, two_ref = one["booking"]["reference"], two["booking"]["reference"]
    token = await _minted(db_async, one["booking"]["id"])
    tag = _tag_of(token, one_ref)
    assert (await _open(async_client, token)).status_code == 200

    unknown = await _open(async_client, "a" * 43)
    assert unknown.status_code == 404
    refused = {
        "a tampered tag": f"{one_ref}-{_other_secret(tag)}",
        "another booking's reference": f"{two_ref}-{tag}",
        "an unknown reference": f"ZZZ-99999-{tag}",
    }
    for label, bad in refused.items():
        for path in ("", "/ics"):
            response = await async_client.get(f"{API}/public/bookings/{bad}{path}")
            assert response.status_code == 404, (label, path)
            assert response.json() == unknown.json(), (label, path)
        cancel = await async_client.post(f"{API}/public/bookings/{bad}/cancel")
        assert cancel.status_code == 404, label
        assert cancel.json() == unknown.json(), label
    assert (await _open(async_client, one["manage_token"])).json()[
        "status"
    ] == "confirmed"


async def test_another_business_with_the_same_reference_gets_no_access(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    _, one, _ = await _booked(db_async, async_client)
    _, two, _ = await _booked(db_async, async_client)
    shared = one["booking"]["reference"]
    await db_async.execute(
        update(Booking)
        .where(Booking.id == uuid.UUID(two["booking"]["id"]))
        .values(reference=shared)
    )
    await db_async.commit()
    one_token = await _minted(db_async, one["booking"]["id"])
    two_token = await _minted(db_async, two["booking"]["id"])
    assert (await _open(async_client, one_token)).status_code == 200
    assert (await _open(async_client, two_token)).status_code == 200

    # Read each booking's fields before the next fetch expires the session.
    one_booking = await _booking_for(db_async, one["booking"]["id"])
    one_id, one_org, one_hash = (
        one_booking.id,
        one_booking.organisation_id,
        one_booking.manage_secret_hash,
    )
    two_booking = await _booking_for(db_async, two["booking"]["id"])
    two_id, two_org, two_hash = (
        two_booking.id,
        two_booking.organisation_id,
        two_booking.manage_secret_hash,
    )
    assert one_hash is not None
    assert two_hash is not None
    assert one_org != two_org
    # A tag minted for one business's booking does not open the other's, whichever
    # side's organisation or hash is swapped in.
    swapped = {
        "two's booking under business one": manage_link.mint_readable(
            shared, two_id, one_org, two_hash
        ),
        "one's booking under business two": manage_link.mint_readable(
            shared, one_id, two_org, one_hash
        ),
    }
    unknown = await _open(async_client, "a" * 43)
    for label, token in swapped.items():
        response = await _open(async_client, token)
        assert response.status_code == 404, label
        assert response.json() == unknown.json(), label


async def test_a_cleared_or_lapsed_later_link_is_the_same_404(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    _, receipt, _ = await _booked(db_async, async_client)
    booking_id = receipt["booking"]["id"]
    token = await _minted(db_async, booking_id)
    unknown = await _open(async_client, "a" * 43)

    booking = await _booking_for(db_async, booking_id)
    shift = timedelta(days=30)
    booking.starts_at -= shift
    booking.ends_at -= shift
    booking.blocked_from -= shift
    booking.blocked_until -= shift
    await db_async.commit()
    lapsed = await _open(async_client, token)
    assert lapsed.status_code == 404
    assert lapsed.json() == unknown.json()

    booking = await _booking_for(db_async, booking_id)
    booking.starts_at += shift
    booking.ends_at += shift
    booking.blocked_from += shift
    booking.blocked_until += shift
    booking.manage_token_hash = None
    booking.manage_secret_hash = None
    await db_async.commit()
    cleared = await _open(async_client, token)
    assert cleared.status_code == 404
    assert cleared.json() == unknown.json()


async def test_the_creation_link_and_the_later_link_both_keep_working(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    _, receipt, _ = await _booked(db_async, async_client)
    token = await _minted(db_async, receipt["booking"]["id"])
    assert token != receipt["manage_token"]
    assert (await _open(async_client, receipt["manage_token"])).status_code == 200
    assert (await _open(async_client, token)).status_code == 200
