"""Erasing a contact clears ``booking.cancel_reason`` on that person's bookings, and the
reference that staff typed when a deposit arrived.

The reason is free text: staff's reason for a decline or cancellation (shown to the
customer and kept on the booking) or the customer's own reason when they cancel.
The booking row survives with its status and cancellation time. A different
customer of the same business keeps theirs. Assertions read the database.
"""

import uuid

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import service as audit_service
from src.audit.models import AuditEntry
from src.bookings.models import Booking
from src.contacts import service as contacts_service
from tests.bookings.test_erasure_clears_event_notes import _book_next, _contact_for
from tests.bookings.test_public_bookings import API, _studio


async def test_erasure_clears_cancel_reasons_and_keeps_the_cancelled_booking(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client, providers=3)
    gone = f"gone-cr-{uuid.uuid4().hex[:8]}@example.com"
    kept = f"kept-cr-{uuid.uuid4().hex[:8]}@example.com"
    gone_booking = await _book_next(db_async, async_client, studio, gone, "TEST gone")
    kept_booking = await _book_next(db_async, async_client, studio, kept, "TEST kept")

    staff_cancel = await async_client.post(
        f"{API}/org/bookings/{gone_booking}/cancel",
        headers=studio.headers,
        json={"reason": "Customer rang, 473-555-0123, allergic to latex"},
    )
    assert staff_cancel.status_code == 200, staff_cancel.text
    kept_cancel = await async_client.post(
        f"{API}/org/bookings/{kept_booking}/cancel",
        headers=studio.headers,
        json={"reason": "Van broke down"},
    )
    assert kept_cancel.status_code == 200, kept_cancel.text

    # A customer's own reason, as the public cancel route stores it.
    own = await db_async.get(Booking, gone_booking)
    assert own is not None
    own.cancel_reason = "Moving abroad, my doctor says no flights"
    await db_async.commit()
    gone_row = await db_async.get(Booking, gone_booking)
    assert gone_row is not None
    cancelled_at = gone_row.cancelled_at
    assert gone_row.cancel_reason is not None

    contact = await _contact_for(db_async, studio.org_id, gone)
    await contacts_service.erase_contact(db_async, contact)
    await db_async.commit()
    db_async.expire_all()

    erased = await db_async.get(Booking, gone_booking)
    assert erased is not None, "the booking row must survive erasure"
    assert erased.status == "cancelled"
    assert erased.cancelled_at == cancelled_at
    assert erased.cancel_reason is None

    survivor = await db_async.get(Booking, kept_booking)
    assert survivor is not None
    assert survivor.cancel_reason == "Van broke down"


async def test_erasure_clears_the_reference_of_a_deposit_and_its_audit_copies(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    """Often the name on a bank transfer. Another customer of the business keeps theirs."""
    studio = await _studio(db_async, async_client, providers=3)
    people = [
        f"{who}-dr-{uuid.uuid4().hex[:8]}@example.com" for who in ("gone", "kept")
    ]
    references = ["Transfer M. Joseph", "Transfer K. Charles"]
    bookings = [
        await _book_next(db_async, async_client, studio, email, "TEST deposit")
        for email in people
    ]
    for booking_id, reference in zip(bookings, references, strict=True):
        row = await db_async.get_one(Booking, booking_id)
        row.deposit_received_reference = reference
        for action, old, new in (
            ("deposit_received", None, reference),
            ("deposit_undone", reference, None),
        ):
            await audit_service.record_change(
                db_async,
                entity_type="booking",
                entity_id=str(booking_id),
                record_type="booking",
                record_id=str(booking_id),
                action=action,
                changes={
                    "deposit_received_method": (None, "cash"),
                    "deposit_received_reference": (old, new),
                },
                organisation_id=studio.org_id,
            )
    await db_async.commit()

    contact = await _contact_for(db_async, studio.org_id, people[0])
    await contacts_service.erase_contact(db_async, contact)
    await db_async.commit()
    db_async.expire_all()

    left = [
        (await db_async.get_one(Booking, booking_id)).deposit_received_reference
        for booking_id in bookings
    ]
    assert left == [None, references[1]]
    trails = [
        " ".join(
            str(changes)
            for changes in await db_async.scalars(
                select(AuditEntry.changes).where(
                    AuditEntry.entity_type == "booking",
                    AuditEntry.entity_id == str(booking_id),
                )
            )
        )
        for booking_id in bookings
    ]
    assert references[0] not in trails[0]
    assert trails[0].count("[redacted]") == 2
    assert "cash" in trails[0]
    assert trails[1].count(references[1]) == 2
