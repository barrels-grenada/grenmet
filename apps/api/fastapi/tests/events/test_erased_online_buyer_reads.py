"""An erased online buyer is not identified on any organiser read (#2103).

The order keeps ``user_id`` after its contact is erased. No organiser read may use
that account link to show the buyer's email or name once the contact is erased, on
any projection: the order list, the order detail, the attendees and the door.
"""

from __future__ import annotations

import uuid
from typing import Any

import pytest
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.contacts import service as contacts_service
from src.contacts.models import Contact
from src.events.models import MemberProfile, Order, Ticket
from src.events.tickets import qr_token
from tests.events.support import BASE, SessionFactory, client_with_real_roles, profiles
from tests.events.test_buyer_contacts import _order as outlet_order
from tests.events.test_buyer_read_switch import _desk, _desk_sale
from tests.events.test_online_buyer_contacts import (
    _contact_of,
    _free,
    _idem,
    make_verified_user,
)
from tests.events.test_org_orders import ORG, _h
from tests.events.test_paid_orders import _order as claim
from tests.events.test_paid_orders import _shop
from tests.organisations.support import headers_for


async def _claimed_then_erased(
    db_async: AsyncSession, events_db: SessionFactory
) -> tuple[object, uuid.UUID, str]:
    """A free online claim by a verified account, then its contact erased.
    Returns (shop, order id, buyer email)."""
    shop = await _shop(db_async, events_db)
    await _free(events_db, shop)
    buyer = await make_verified_user(db_async)
    response = await claim(buyer, shop, 1, key=_idem("erased-read"))
    assert response.status_code == 201, response.text
    contact_id = await _contact_of(events_db, response.json()["id"])
    assert contact_id is not None
    contact = await db_async.get(Contact, contact_id)
    assert contact is not None
    await contacts_service.erase_contact(db_async, contact)
    await db_async.commit()
    return shop, uuid.UUID(response.json()["id"]), buyer.email


@pytest.mark.asyncio
async def test_an_erased_linked_online_buyer_shows_no_account_identity(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop, order_id, email = await _claimed_then_erased(db_async, events_db)

    async with await _desk() as client:
        listed = await client.get(
            f"{ORG}/events/{shop.listing_id}/orders", headers=_h(shop)
        )
        assert listed.status_code == 200, listed.text
        detail = await client.get(f"{ORG}/orders/{order_id}", headers=_h(shop))
        assert detail.status_code == 200, detail.text
        attendees = await client.get(
            f"{ORG}/events/{shop.listing_id}/attendees", headers=_h(shop)
        )
        assert attendees.status_code == 200, attendees.text

    assert detail.json()["buyer_email"] is None
    assert detail.json()["buyer_name"] is None
    assert {row["holder_name"] for row in attendees.json()["data"]} == {None}
    assert email not in listed.text + detail.text + attendees.text


@pytest.mark.asyncio
async def test_an_unlinked_order_of_an_erased_buyer_shows_no_account_email(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    """The order was refused a contact (the contact was linked to another account
    at claim time), so it holds only the account link. The buyer's contact is then
    erased: the account's email must not reach the organiser through the link."""
    shop = await _shop(db_async, events_db, allocation=20)
    buyer = await make_verified_user(db_async)
    order_id = await outlet_order(
        events_db, shop, channel="online", user_id=buyer.id, name="Ben"
    )
    contact = await contacts_service.upsert_contact(
        db_async, shop.organisation_id, email=buyer.email, source="bookings"
    )
    await db_async.commit()
    async with events_db() as events:
        row = await events.get(Order, order_id)
        assert row is not None
        row.contact_id = None
        await events.commit()
    await contacts_service.erase_contact(db_async, contact)
    await db_async.commit()
    assert contact.erased_at is not None

    async with await _desk() as client:
        detail = await client.get(f"{ORG}/orders/{order_id}", headers=_h(shop))
        assert detail.status_code == 200, detail.text
        listed = await client.get(
            f"{ORG}/events/{shop.listing_id}/orders", headers=_h(shop)
        )

    assert detail.json()["buyer_email"] is None
    assert buyer.email not in detail.text + listed.text


@pytest.mark.asyncio
async def test_an_unlinked_order_of_an_erased_buyer_shows_no_identity_at_the_door(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    """The ticket and order link the account, but the order holds no contact, and the
    account's email is an erased contact of the organisation (#2207). The door
    (manifest and admission) and the attendee list show no holder name and no email."""
    staff, event, org_id, order_id, _ = await _desk_sale(events_db, db_async)
    buyer = await make_verified_user(db_async)
    # A name apart from the door staff's, so the assertion below sees only the buyer.
    buyer.first_name, buyer.last_name = "Erased", "Buyer"
    await profiles(events_db, buyer)
    listing = event["listing"]
    async with events_db() as events:
        profile = await events.scalar(
            select(MemberProfile).where(MemberProfile.user_id == buyer.id)
        )
        assert profile is not None
        assert profile.display_name
        name = profile.display_name
        ticket = await events.scalar(
            select(Ticket).where(Ticket.order_id == uuid.UUID(order_id))
        )
        order = await events.get(Order, uuid.UUID(order_id))
        assert ticket is not None
        assert order is not None
        code = qr_token(ticket.code)
        ticket.user_id = buyer.id
        # An account-linked order is an online one (a check forbids it on the outlet).
        order.channel = "online"
        order.payment_method = "none"
        order.collected_minor = 0
        order.user_id = buyer.id
        order.contact_id = None
        order.buyer_name = None
        order.buyer_phone = None
        await events.commit()

    erased = await contacts_service.upsert_contact(
        db_async, org_id, email=buyer.email, source="bookings"
    )
    await db_async.commit()
    await contacts_service.erase_contact(db_async, erased)
    await db_async.commit()

    async with client_with_real_roles(staff) as client:
        manifest = await client.get(f"{BASE}/manage/{listing}/manifest")
        assert manifest.status_code == 200, manifest.text
        admitted = await client.post(
            f"{BASE}/manage/{listing}/admissions", json={"code": code}
        )
        assert admitted.status_code == 200, admitted.text
    async with await _desk() as desk:
        attendees = await desk.get(
            f"{ORG}/events/{listing}/attendees", headers=headers_for(staff, org_id)
        )
        assert attendees.status_code == 200, attendees.text

    assert {row["holder_name"] for row in manifest.json()["rows"]} == {None}
    assert admitted.json()["holder_name"] is None
    assert {row["holder_name"] for row in attendees.json()["data"]} == {None}
    shown = manifest.text + admitted.text + attendees.text
    assert buyer.email not in shown
    assert name not in shown


async def _erased_unlinked_order(
    db_async: AsyncSession,
    events_db: SessionFactory,
    *,
    stored_name: str | None = None,
    stored_phone: str | None = None,
    email_change_first: bool = False,
) -> tuple[Any, str, str, uuid.UUID, Any, str, str]:
    """An online order that holds the account link but no contact, and an erased
    contact linked to that account at erasure (as a real claim links it). Returns
    (staff, listing id, org id, order id, buyer, the buyer's display name, the ticket
    code for the door)."""
    staff, event, org_id, order_id, _ = await _desk_sale(events_db, db_async)
    buyer = await make_verified_user(db_async)
    buyer.first_name, buyer.last_name = "Erased", "Buyer"
    await profiles(events_db, buyer)
    listing = event["listing"]
    async with events_db() as events:
        profile = await events.scalar(
            select(MemberProfile).where(MemberProfile.user_id == buyer.id)
        )
        assert profile is not None
        assert profile.display_name
        name = profile.display_name
        ticket = await events.scalar(
            select(Ticket).where(Ticket.order_id == uuid.UUID(order_id))
        )
        order = await events.get(Order, uuid.UUID(order_id))
        assert ticket is not None
        assert order is not None
        code = ticket.code
        ticket.user_id = buyer.id
        order.channel = "online"
        order.payment_method = "none"
        order.collected_minor = 0
        order.user_id = buyer.id
        order.contact_id = None
        order.buyer_name = stored_name
        order.buyer_phone = stored_phone
        await events.commit()
    contact = await contacts_service.upsert_contact(
        db_async, org_id, email=buyer.email, source="bookings"
    )
    contact.user_id = buyer.id
    await db_async.commit()
    if email_change_first:
        # What auth does on an email change (ADR-0058): unlink, then the new email.
        await contacts_service.unlink_account(db_async, buyer.id)
        await db_async.execute(
            update(User)
            .where(User.id == buyer.id)
            .values(email=f"changed-{uuid.uuid4().hex[:8]}@example.com")
        )
        await db_async.commit()
    await contacts_service.erase_contact(db_async, contact)
    await db_async.commit()
    return staff, listing, org_id, uuid.UUID(order_id), buyer, name, qr_token(code)


async def _read_everything(
    staff: Any, listing: str, org_id: str, order_id: uuid.UUID, code: str
) -> tuple[str, dict[str, Any]]:
    """Every organiser read that shows a buyer: detail, list, attendees, door."""
    headers = headers_for(staff, org_id)
    async with await _desk() as desk:
        detail = await desk.get(f"{ORG}/orders/{order_id}", headers=headers)
        assert detail.status_code == 200, detail.text
        listed = await desk.get(f"{ORG}/events/{listing}/orders", headers=headers)
        assert listed.status_code == 200, listed.text
        attendees = await desk.get(f"{ORG}/events/{listing}/attendees", headers=headers)
        assert attendees.status_code == 200, attendees.text
    async with client_with_real_roles(staff) as client:
        manifest = await client.get(f"{BASE}/manage/{listing}/manifest")
        assert manifest.status_code == 200, manifest.text
        admitted = await client.post(
            f"{BASE}/manage/{listing}/admissions", json={"code": code}
        )
        assert admitted.status_code == 200, admitted.text
    text = detail.text + listed.text + attendees.text + manifest.text + admitted.text
    rows = {
        "detail": detail.json(),
        "listed": next(r for r in listed.json()["data"] if r["id"] == str(order_id)),
        "attendees": attendees.json()["data"],
        "manifest": manifest.json()["rows"],
        "admitted": admitted.json(),
    }
    return text, rows


@pytest.mark.asyncio
async def test_an_erased_buyer_who_changes_email_stays_hidden(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    """The erased contact matched the account by its email. After the account changes
    its email, the account link (a keyed hash of the account id) still hides it (#2235)."""
    staff, listing, org_id, order_id, buyer, name, code = await _erased_unlinked_order(
        db_async, events_db
    )
    old_email = buyer.email
    new_email = f"changed-{uuid.uuid4().hex[:8]}@example.com"
    await db_async.execute(
        update(User).where(User.id == buyer.id).values(email=new_email)
    )
    await db_async.commit()

    text, rows = await _read_everything(staff, listing, org_id, order_id, code)

    assert rows["detail"]["buyer_email"] is None
    assert rows["detail"]["buyer_name"] is None
    assert rows["listed"]["buyer_name"] is None
    assert {r["holder_name"] for r in rows["attendees"]} == {None}
    assert {r["holder_name"] for r in rows["manifest"]} == {None}
    assert rows["admitted"]["holder_name"] is None
    for private in (old_email, new_email, name):
        assert private not in text


@pytest.mark.asyncio
async def test_the_stored_name_and_phone_of_an_unlinked_order_are_hidden(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    """An unlinked order keeps its own buyer name and phone. Once its buyer is erased
    those copies must not show on any organiser read (#2235, non-blocking)."""
    staff, listing, org_id, order_id, _, name, code = await _erased_unlinked_order(
        db_async,
        events_db,
        stored_name="Stored Ben",
        stored_phone="473-555-0199",
    )

    text, rows = await _read_everything(staff, listing, org_id, order_id, code)

    assert rows["detail"]["buyer_name"] is None
    assert rows["detail"]["buyer_phone"] is None
    assert rows["listed"]["buyer_name"] is None
    assert {r["holder_name"] for r in rows["attendees"]} == {None}
    assert "Stored Ben" not in text
    assert "473-555-0199" not in text
    assert name not in text


@pytest.mark.asyncio
async def test_erasure_after_an_email_change_hides_the_unlinked_orders(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    """The account changed its email first, so ADR-0058 unlinked the contact and kept
    no handle. Erasing the contact still hides the account's unlinked order (#2297),
    and the hash never reaches a response or the audit trail."""
    from src.audit.models import AuditEntry
    from src.utils.email_hash import hash_account_id

    staff, listing, org_id, order_id, buyer, name, code = await _erased_unlinked_order(
        db_async,
        events_db,
        stored_name="Stored Ben",
        stored_phone="473-555-0199",
        email_change_first=True,
    )

    text, rows = await _read_everything(staff, listing, org_id, order_id, code)

    assert rows["detail"]["buyer_name"] is None
    assert rows["detail"]["buyer_phone"] is None
    assert rows["listed"]["buyer_name"] is None
    assert {r["holder_name"] for r in rows["attendees"]} == {None}
    assert {r["holder_name"] for r in rows["manifest"]} == {None}
    assert "Stored Ben" not in text
    assert "473-555-0199" not in text
    assert name not in text
    digest = hash_account_id(buyer.id)
    assert digest not in text
    entries = (
        await db_async.scalars(select(AuditEntry).where(AuditEntry.entity_id == org_id))
    ).all()
    assert entries
    assert digest not in str([entry.changes for entry in entries])
