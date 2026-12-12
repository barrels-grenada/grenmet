"""Event buyers are read from their contact (#1986, slice 4: the read switch).

A linked order shows its contact's current name, phone and email on every read that
shows a buyer (organiser order list and detail, attendees, the door's manifest and
admission, the outlet sale). An unlinked order shows its own columns. An erased
contact shows nothing, and never the order columns: an erasure must not be undone by
a copy the order still holds.
"""

from __future__ import annotations

import uuid
from collections.abc import Awaitable, Callable
from typing import Any

import httpx
import pytest
from sqlalchemy import event, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.contacts import service as contacts_service
from src.contacts.models import Contact
from src.database import async_engine
from src.events import buyer_contacts
from src.events.models import Order, Organiser
from src.organisations import service as org_service
from src.organisations.models import Membership, MembershipGrant, MembershipRole
from tests.events.support import BASE, SessionFactory, client_with_real_roles
from tests.events.test_buyer_contacts import _contact_id_of, _run_backfill, _walk_in
from tests.events.test_buyer_contacts import _order as outlet_order
from tests.events.test_online_buyer_contacts import make_verified_user
from tests.events.test_org_orders import ORG, _desk, _h, _pending, _shop_with_events
from tests.events.test_outlet import cash_event, open_till, outlet, sell
from tests.events.test_paid_orders import _shop, make_user
from tests.organisations.support import headers_for, make_org

COLUMN_NAME = "Column Name"
COLUMN_PHONE = "473-555-0100"
GONE_NAME = "Gone Walk"
GONE_PHONE = "473-555-0109"


async def _set_contact(db: AsyncSession, contact_id: str, **fields: str) -> None:
    contact = await db.get(Contact, contact_id)
    assert contact is not None
    for key, value in fields.items():
        setattr(contact, key, value)
    await db.commit()


async def _rewrite_columns(events_db: SessionFactory, order_id: uuid.UUID) -> None:
    """Put back the copies an order holds from before its contact was erased."""
    async with events_db() as events:
        row = await events.get(Order, order_id)
        assert row is not None
        row.buyer_name = GONE_NAME
        row.buyer_phone = GONE_PHONE
        await events.commit()


async def _count_statements[T](call: Callable[[], Awaitable[T]]) -> tuple[T, int]:
    statements: list[str] = []

    def record(*args: Any) -> None:
        statements.append(str(args[2]))

    event.listen(async_engine.sync_engine, "before_cursor_execute", record)
    try:
        result = await call()
    finally:
        event.remove(async_engine.sync_engine, "before_cursor_execute", record)
    return result, len(statements)


# --- the organiser desk ---------------------------------------------------------------


async def _desk_sale(
    events_db: SessionFactory, db_async: AsyncSession
) -> tuple[Any, dict[str, Any], str, str, str]:
    """A cash sale with tickets, on an organiser whose organisation is the desk's
    owner's, so the organiser's org zone can read it. Returns the staff, the event,
    the organisation id, the order id and the contact id (the sale links it)."""
    staff, event = await _walk_in_desk(events_db, db_async)
    order_id, _ = await _walk_in_sale(staff, event)
    contact_id = await _contact_id_of(events_db, uuid.UUID(order_id))
    assert contact_id is not None
    return staff, event, await _org_of(db_async), order_id, contact_id


async def _org_of(db: AsyncSession) -> str:
    organisation_id = await db.scalar(
        select(Organiser.organisation_id).where(Organiser.slug == "harbour-crew")
    )
    assert organisation_id is not None
    return organisation_id


async def walk_in_order(
    events_db: SessionFactory, shop: Any, *, name: str, phone: str | None = None
) -> uuid.UUID:
    """A cash sale's order with its walk-in contact (the sale links it, #1986)."""
    return await _walk_in(events_db, shop, name=name, phone=phone)


async def _unlink(events_db: SessionFactory, order_id: str) -> None:
    async with events_db() as events:
        row = await events.get(Order, uuid.UUID(order_id))
        assert row is not None
        row.contact_id = None
        await events.commit()


@pytest.mark.asyncio
async def test_a_linked_order_shows_the_contacts_current_name_and_phone(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    staff, event, org_id, order_id, contact_id = await _desk_sale(events_db, db_async)
    await _set_contact(
        db_async, contact_id, name="Marcia Current", phone="473-555-0199"
    )
    headers = headers_for(staff, org_id)

    async with await _desk() as client:
        listed = await client.get(
            f"{ORG}/events/{event['listing']}/orders", headers=headers
        )
        assert listed.status_code == 200, listed.text
        row = next(r for r in listed.json()["data"] if r["id"] == order_id)
        assert row["buyer_name"] == "Marcia Current"

        detail = await client.get(f"{ORG}/orders/{order_id}", headers=headers)
        assert detail.status_code == 200, detail.text
        assert detail.json()["buyer_name"] == "Marcia Current"
        assert detail.json()["buyer_phone"] == "473-555-0199"

        attendees = await client.get(
            f"{ORG}/events/{event['listing']}/attendees", headers=headers
        )
        assert attendees.status_code == 200, attendees.text
        assert {row["holder_name"] for row in attendees.json()["data"]} == {
            "Marcia Current"
        }


@pytest.mark.asyncio
async def test_an_unlinked_order_shows_no_buyer(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    staff, event, org_id, order_id, _ = await _desk_sale(events_db, db_async)
    await _unlink(events_db, order_id)
    headers = headers_for(staff, org_id)

    async with await _desk() as client:
        listed = await client.get(
            f"{ORG}/events/{event['listing']}/orders", headers=headers
        )
        row = next(r for r in listed.json()["data"] if r["id"] == order_id)
        assert row["buyer_name"] is None

        detail = await client.get(f"{ORG}/orders/{order_id}", headers=headers)
        assert detail.json()["buyer_name"] is None
        assert detail.json()["buyer_phone"] is None

        attendees = await client.get(
            f"{ORG}/events/{event['listing']}/attendees", headers=headers
        )
        assert attendees.status_code == 200, attendees.text
        assert isinstance(attendees.json()["data"], list)
        assert "Marcia" not in attendees.text


@pytest.mark.asyncio
async def test_an_erased_contact_shows_nothing_and_never_the_order_columns(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    staff, event, org_id, order_id, contact_id = await _desk_sale(events_db, db_async)
    contact = await db_async.get(Contact, contact_id)
    assert contact is not None
    await contacts_service.erase_contact(db_async, contact)
    await db_async.commit()
    await _rewrite_columns(events_db, uuid.UUID(order_id))
    headers = headers_for(staff, org_id)

    async with await _desk() as client:
        listed = await client.get(
            f"{ORG}/events/{event['listing']}/orders", headers=headers
        )
        row = next(r for r in listed.json()["data"] if r["id"] == order_id)
        assert row["buyer_name"] is None

        detail = await client.get(f"{ORG}/orders/{order_id}", headers=headers)
        body = detail.json()
        assert body["buyer_name"] is None
        assert body["buyer_phone"] is None
        assert body["buyer_email"] is None

        attendees = await client.get(
            f"{ORG}/events/{event['listing']}/attendees", headers=headers
        )
        assert {row["holder_name"] for row in attendees.json()["data"]} == {None}

    assert GONE_NAME not in listed.text + detail.text + attendees.text
    assert GONE_PHONE not in detail.text


@pytest.mark.asyncio
async def test_the_order_list_makes_the_same_queries_whatever_the_order_count(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db, allocation=40)
    for index in range(2):
        await walk_in_order(events_db, shop, name=f"Buyer {index}", phone=COLUMN_PHONE)

    async with await _desk() as client:

        async def fetch() -> httpx.Response:
            return await client.get(
                f"{ORG}/events/{shop.listing_id}/orders", headers=_h(shop)
            )

        small, small_queries = await _count_statements(fetch)
        assert small.json()["count"] == 2

        for index in range(2, 8):
            await walk_in_order(events_db, shop, name=f"Buyer {index}", phone="473")

        large, large_queries = await _count_statements(fetch)
        assert large.json()["count"] == 8
        assert len(large.json()["data"]) == 8

    assert large_queries == small_queries


# --- the door and the outlet --------------------------------------------------------


async def _walk_in_desk(
    events_db: SessionFactory, db_async: AsyncSession
) -> tuple[Any, dict[str, Any]]:
    """A cash event whose organiser belongs to an organisation, so sales link contacts."""
    staff, event = await cash_event(events_db, db_async)
    org = await make_org(
        db_async,
        f"Harbour Co {uuid.uuid4().hex[:6]}",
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
    return staff, event


async def _walk_in_sale(staff: Any, event: dict[str, Any]) -> tuple[str, str]:
    response = await sell(
        staff, event, 1, 2500, buyer_name="Marcia", buyer_phone="473-555-0101"
    )
    assert response.status_code == 201, response.text
    return response.json()["order_id"], response.json()["tickets"][0]["qr_token"]


@pytest.mark.asyncio
async def test_the_manifest_admission_and_outlet_show_the_contacts_current_name(
    events_db: SessionFactory, db_async: AsyncSession
) -> None:
    staff, event = await _walk_in_desk(events_db, db_async)
    order_id, qr_token = await _walk_in_sale(staff, event)
    contact_id = await _contact_id_of(events_db, uuid.UUID(order_id))
    assert contact_id is not None
    await _set_contact(
        db_async, contact_id, name="Marcia Current", phone="473-555-0199"
    )

    async with client_with_real_roles(staff) as client:
        manifest = await client.get(f"{BASE}/manage/{event['listing']}/manifest")
        assert manifest.status_code == 200, manifest.text
        assert {row["holder_name"] for row in manifest.json()["rows"]} == {
            "Marcia Current"
        }

        admitted = await client.post(
            f"{BASE}/manage/{event['listing']}/admissions", json={"code": qr_token}
        )
        assert admitted.status_code == 200, admitted.text
        assert admitted.json()["holder_name"] == "Marcia Current"

        sold = await client.get(outlet(event, f"/sales/{order_id}"))
        assert sold.status_code == 200, sold.text
        assert sold.json()["buyer_name"] == "Marcia Current"
        assert sold.json()["buyer_phone"] == "473-555-0199"


@pytest.mark.asyncio
async def test_an_erased_walk_in_is_blank_at_the_door_and_the_outlet(
    events_db: SessionFactory, db_async: AsyncSession
) -> None:
    staff, event = await _walk_in_desk(events_db, db_async)
    order_id, qr_token = await _walk_in_sale(staff, event)
    contact_id = await _contact_id_of(events_db, uuid.UUID(order_id))
    assert contact_id is not None
    contact = await db_async.get(Contact, contact_id)
    assert contact is not None
    await contacts_service.erase_contact(db_async, contact)
    await db_async.commit()
    await _rewrite_columns(events_db, uuid.UUID(order_id))

    async with client_with_real_roles(staff) as client:
        manifest = await client.get(f"{BASE}/manage/{event['listing']}/manifest")
        assert {row["holder_name"] for row in manifest.json()["rows"]} == {None}

        admitted = await client.post(
            f"{BASE}/manage/{event['listing']}/admissions", json={"code": qr_token}
        )
        assert admitted.status_code == 200, admitted.text
        assert admitted.json()["holder_name"] is None

        sold = await client.get(outlet(event, f"/sales/{order_id}"))
        assert sold.json()["buyer_name"] is None
        assert sold.json()["buyer_phone"] is None

    assert GONE_NAME not in manifest.text + admitted.text + sold.text
    assert GONE_PHONE not in sold.text


# --- the pure rule -------------------------------------------------------------------


def test_a_linked_order_reads_only_its_contact() -> None:
    order = Order(buyer_name=COLUMN_NAME, buyer_phone=COLUMN_PHONE, contact_id="con_x")
    contacts = {
        "con_x": buyer_contacts.BuyerContact(
            name="Now", phone=None, email="now@example.com", erased=False
        )
    }
    view = buyer_contacts.buyer_view(order, contacts)
    assert view.linked
    assert not view.erased
    assert (view.name, view.phone, view.email) == ("Now", None, "now@example.com")


def test_an_erased_linked_order_has_no_values_at_all() -> None:
    order = Order(buyer_name=COLUMN_NAME, buyer_phone=COLUMN_PHONE, contact_id="con_x")
    contacts = {
        "con_x": buyer_contacts.BuyerContact(
            name=None, phone=None, email=None, erased=True
        )
    }
    view = buyer_contacts.buyer_view(order, contacts)
    assert view.linked
    assert view.erased
    assert (view.name, view.phone, view.email) == (None, None, None)


def test_an_unlinked_order_shows_no_buyer_whatever_its_columns() -> None:
    order = Order(buyer_name=COLUMN_NAME, buyer_phone=COLUMN_PHONE, contact_id=None)
    view = buyer_contacts.buyer_view(order, {})
    assert not view.linked
    assert not view.erased
    assert (view.name, view.phone, view.email) == (None, None, None)


# --- who sees what (security review of #2158) -------------------------------------------


async def _grant_member(db: AsyncSession, shop: Any) -> dict[str, str]:
    """A plain member holding the events manager and refunds grants, no admin role."""
    staff = await make_user(db)
    membership = await org_service.add_member(
        db,
        organisation_id=shop.organisation_id,
        user_id=staff.id,
        role=MembershipRole.MEMBER,
    )
    assert isinstance(membership, Membership)
    for role_key in ("events-manager", "events-refunds"):
        db.add(
            MembershipGrant(
                id=f"grant_{uuid.uuid4().hex}",
                membership_id=membership.id,
                organisation_id=shop.organisation_id,
                role_key=role_key,
                granted_by=shop.owner.id,
            )
        )
    await db.commit()
    return headers_for(staff, shop.organisation_id)


@pytest.mark.asyncio
async def test_a_member_grant_sees_no_buyer_phone_or_email_but_an_admin_sees_both(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db, allocation=20)
    walk_in = await walk_in_order(events_db, shop, name="Ann", phone=COLUMN_PHONE)
    buyer = await make_verified_user(db_async)
    online = await outlet_order(
        events_db, shop, channel="online", user_id=buyer.id, name="Ben"
    )
    assert await _run_backfill(events_db) == 1  # the online order only
    member = await _grant_member(db_async, shop)

    async with await _desk() as client:
        for order_id in (walk_in, online):
            as_member = await client.get(f"{ORG}/orders/{order_id}", headers=member)
            assert as_member.status_code == 200, as_member.text
            assert as_member.json()["buyer_phone"] is None
            assert as_member.json()["buyer_email"] is None

        admin_walk_in = await client.get(f"{ORG}/orders/{walk_in}", headers=_h(shop))
        assert admin_walk_in.json()["buyer_phone"] == COLUMN_PHONE
        admin_online = await client.get(f"{ORG}/orders/{online}", headers=_h(shop))
        assert admin_online.json()["buyer_email"] == buyer.email


@pytest.mark.asyncio
async def test_a_linked_order_pointing_at_another_organisations_contact_is_blank(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db, allocation=20)
    order_id = await walk_in_order(events_db, shop, name="Ann", phone=COLUMN_PHONE)
    other = await make_org(db_async, f"Other Co {uuid.uuid4().hex[:6]}")
    foreign = await contacts_service.create_without_email(
        db_async,
        other.id,
        name="Other Person",
        phone="473-555-0300",
        source="events",
    )
    await db_async.commit()
    async with events_db() as events:
        row = await events.get(Order, order_id)
        assert row is not None
        row.contact_id = foreign.id
        await events.commit()

    async with await _desk() as client:
        listed = await client.get(
            f"{ORG}/events/{shop.listing_id}/orders", headers=_h(shop)
        )
        row_json = next(r for r in listed.json()["data"] if r["id"] == str(order_id))
        assert row_json["buyer_name"] is None
        detail = await client.get(f"{ORG}/orders/{order_id}", headers=_h(shop))
        assert detail.json()["buyer_name"] is None
        assert detail.json()["buyer_phone"] is None

    assert "Other Person" not in listed.text + detail.text
    assert "473-555-0300" not in detail.text


@pytest.mark.asyncio
async def test_a_replayed_payment_after_erasure_shows_no_buyer_details(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop_with_events(db_async, events_db, allocation=8)
    order_id, _ = await _pending(db_async, shop)
    contact = await contacts_service.create_without_email(
        db_async,
        shop.organisation_id,
        name="Before Erasure",
        phone=COLUMN_PHONE,
        source="events",
    )
    await db_async.commit()
    async with events_db() as events:
        row = await events.get(Order, uuid.UUID(order_id))
        assert row is not None
        row.contact_id = contact.id
        await events.commit()
    headers = {**_h(shop), "Idempotency-Key": f"replay-{order_id}"}
    body = {"method": "cash"}

    async with await _desk() as client:
        first = await client.post(
            f"{ORG}/orders/{order_id}/manual-payments", headers=headers, json=body
        )
        assert first.status_code == 201, first.text
        assert first.json()["buyer_name"] == "Before Erasure"

        erased = await db_async.get(Contact, contact.id)
        assert erased is not None
        await contacts_service.erase_contact(db_async, erased)
        await db_async.commit()

        replay = await client.post(
            f"{ORG}/orders/{order_id}/manual-payments", headers=headers, json=body
        )
    assert replay.status_code == 201, replay.text
    assert replay.headers.get("Idempotency-Replayed") == "true"
    assert replay.json()["buyer_name"] is None
    assert replay.json()["buyer_phone"] is None
    assert replay.json()["buyer_email"] is None
    assert "Before Erasure" not in replay.text


@pytest.mark.asyncio
async def test_loading_contacts_for_a_huge_page_binds_one_array_not_one_parameter_per_id(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    """asyncpg refuses more than 32,767 bind parameters, and an event can have far
    more linked buyers than that. The ids travel as one array, so any count loads."""
    shop = await _shop(db_async, events_db, allocation=20)
    order_id = await walk_in_order(events_db, shop, name="Ann", phone=COLUMN_PHONE)
    linked = await db_async.get(Order, order_id)
    assert linked is not None
    assert linked.contact_id is not None
    orders = [Order(contact_id=f"con_{uuid.uuid4().hex}") for _ in range(40_000)]
    orders.append(linked)

    contacts = await buyer_contacts.load_buyer_contacts(
        db_async, shop.organisation_id, orders
    )

    assert set(contacts) == {linked.contact_id}
    assert contacts[linked.contact_id].name == "Ann"
