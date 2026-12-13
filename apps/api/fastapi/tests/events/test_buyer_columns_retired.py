"""The old buyer columns on ``events.orders`` are no longer read or written (#1986).

The buyer of an order is its ``contact_id``. A cash sale creates its walk-in contact
and leaves ``buyer_name`` and ``buyer_phone`` NULL; a read of an order with no contact
shows no buyer; erasure and its backfill work from the contact, not the columns.
The columns themselves are dropped in a later contract migration.
"""

import uuid

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.contacts import erasure_backfill
from src.contacts import service as contacts_service
from src.contacts.models import Contact
from src.events import buyer_contacts
from src.events.models import Order, Organiser
from src.organisations.models import MembershipRole
from tests.events.support import SessionFactory
from tests.events.test_buyer_contacts import _contact_id_of, _order, _walk_in
from tests.events.test_outlet import cash_event, open_till, sell
from tests.events.test_paid_orders import _shop, make_user
from tests.organisations.support import make_org


async def _cash_event_of_org(db_async: AsyncSession, events_db: SessionFactory):
    """A cash event whose organiser belongs to a fresh organisation, till open."""
    staff, event = await cash_event(events_db, db_async)
    org = await make_org(
        db_async,
        f"Quay Co {uuid.uuid4().hex[:6]}",
        members=((staff, MembershipRole.OWNER),),
        apps=("events",),
    )
    async with events_db() as events:
        organiser = await events.scalar(
            select(Organiser).where(Organiser.slug == "harbour-crew")
        )
        assert organiser is not None
        organiser.organisation_id = org.id
        await events.commit()
    await open_till(staff, event)
    return staff, event, org


@pytest.mark.asyncio
async def test_a_cash_sale_links_a_walk_in_and_leaves_the_columns_null(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    staff, event, org = await _cash_event_of_org(db_async, events_db)

    response = await sell(
        staff, event, 1, 2500, buyer_name="Marcia", buyer_phone="473-555-0101"
    )
    assert response.status_code == 201, response.text
    order_id = uuid.UUID(response.json()["order_id"])

    contact_id = await _contact_id_of(events_db, order_id)
    assert contact_id is not None
    contact = await db_async.get(Contact, contact_id)
    assert contact is not None
    assert contact.name == "Marcia"
    assert contact.phone == "473-555-0101"
    assert contact.email_hash is None
    assert contact.organisation_id == org.id
    async with events_db() as events:
        row = await events.get(Order, order_id)
        assert row is not None
        assert row.buyer_name is None
        assert row.buyer_phone is None


def test_a_linked_order_shows_its_contact_and_not_its_columns() -> None:
    contacts = {
        "con_live": buyer_contacts.BuyerContact(
            name="Marcia", phone="473-555-0101", email=None, erased=False
        )
    }
    order = Order(contact_id="con_live", buyer_name="Old Name", buyer_phone="000-0000")

    view = buyer_contacts.buyer_view(order, contacts)

    assert view.linked
    assert not view.erased
    assert view.name == "Marcia"
    assert view.phone == "473-555-0101"


def test_an_order_without_a_contact_shows_no_buyer() -> None:
    order = Order(contact_id=None, buyer_name="Old Name", buyer_phone="000-0000")

    view = buyer_contacts.buyer_view(order, {})

    assert not view.linked
    assert view.name is None
    assert view.phone is None
    assert view.email is None


@pytest.mark.asyncio
async def test_erasing_a_walk_in_removes_the_buyer_from_its_order(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    staff, event, _org = await _cash_event_of_org(db_async, events_db)
    response = await sell(
        staff, event, 1, 2500, buyer_name="Marcia", buyer_phone="473-555-0101"
    )
    assert response.status_code == 201, response.text
    order_id = uuid.UUID(response.json()["order_id"])
    contact_id = await _contact_id_of(events_db, order_id)
    assert contact_id is not None
    contact = await db_async.get(Contact, contact_id)
    assert contact is not None
    actor = await make_user(db_async)

    await contacts_service.erase_contact(db_async, contact, actor=actor)
    await db_async.commit()

    async with events_db() as events:
        row = await events.get(Order, order_id)
        assert row is not None
        contacts = await buyer_contacts.load_buyer_contacts(
            events, str(contact.organisation_id), [row]
        )
        view = buyer_contacts.buyer_view(row, contacts)
    assert view.erased
    assert view.name is None
    assert view.phone is None


@pytest.mark.asyncio
async def test_the_erasure_backfill_clears_legacy_order_columns_of_an_erased_walk_in(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db, linked=True)
    order_id = await _walk_in(events_db, shop, name="Gone Walk", phone="473-555-0101")
    contact_id = await _contact_id_of(events_db, order_id)
    assert contact_id is not None
    contact = await db_async.get(Contact, contact_id)
    assert contact is not None
    await contacts_service.erase_contact(
        db_async, contact, actor=await make_user(db_async)
    )
    # Legacy values left on the order by a sale from before this change.
    row = await db_async.get(Order, order_id)
    assert row is not None
    row.buyer_name = "Gone Walk"
    row.buyer_phone = "473-555-0101"
    await db_async.commit()

    result = await erasure_backfill.backfill_erased_copies(db_async)

    # The legacy copy of an erased walk-in's order is found through its contact and cleared.
    assert result.contacts == 1
    assert result.copy_rows["order_rows"] == 1
    async with events_db() as events:
        row = await events.get(Order, order_id)
        assert row is not None
        assert row.buyer_name is None
        assert row.buyer_phone is None


@pytest.mark.asyncio
async def test_the_walk_in_backfill_does_not_read_the_order_columns(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db, linked=True)
    legacy = await _order(events_db, shop, name="Legacy Walk", phone="473-555-0101")

    async with events_db() as events:
        page = await buyer_contacts.backfill_batch(events, limit=10)
        await events.commit()

    assert page.linked == 0
    assert await _contact_id_of(events_db, legacy) is None
