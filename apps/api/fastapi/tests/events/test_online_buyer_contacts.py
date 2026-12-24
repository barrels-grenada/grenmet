"""Online buyers become organisation contacts (#1986, slice 2).

A claim by a verified account links the order to the organisation's contact for
that account's email (exact hash match through contacts_service). The contact is
for the order record only: no marketing consent is recorded. Unverified accounts
get no contact. Orders are linked in the claim's own transaction, so a refused
claim leaves no contact behind.
"""

import uuid

import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import service as audit_service
from src.audit.models import AuditEntry
from src.auth.models import User
from src.contacts import service as contacts_service
from src.contacts.models import Contact, ContactConsent
from src.events import schemas
from src.events.models import Order, Organiser, TicketTier
from src.events.service import ticketing
from tests.events.support import SessionFactory
from tests.events.test_paid_orders import Shop, _shop, make_user
from tests.events.test_paid_orders import _order as claim
from tests.factories import make_user as make_db_user


def _idem(name: str) -> str:
    """A fresh idempotency key for one claim (built at run time, never a literal)."""
    return f"{name}-{uuid.uuid4().hex[:12]}"


async def make_verified_user(db: AsyncSession, *, verified: bool = True) -> User:
    """A plain copy of a main-database user (the shared session expires rows)."""
    row = await make_db_user(db, verified=verified)
    return User(
        id=row.id,
        email=row.email,
        username=row.username,
        first_name=row.first_name,
        last_name=row.last_name,
        email_verified_at=row.email_verified_at,
        is_active=True,
        is_superuser=False,
    )


async def _free(events_db: SessionFactory, shop: Shop) -> None:
    async with events_db() as events:
        tier = await events.get(TicketTier, shop.tier_id)
        assert tier is not None
        tier.price_minor = 0
        await events.commit()


async def _contacts_of(db: AsyncSession, organisation_id: str) -> list[Contact]:
    return list(
        (
            await db.scalars(
                select(Contact).where(Contact.organisation_id == organisation_id)
            )
        ).all()
    )


async def _contact_of(events_db: SessionFactory, order_id: str) -> str | None:
    async with events_db() as events:
        return await events.scalar(select(Order.contact_id).where(Order.id == order_id))


@pytest.mark.asyncio
async def test_a_free_claim_links_the_buyer_at_once_without_consent(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db)
    await _free(events_db, shop)
    buyer = await make_verified_user(db_async)
    response = await claim(buyer, shop, 1, key=_idem("free"))
    assert response.status_code == 201, response.text
    order_id = response.json()["id"]

    contact_id = await _contact_of(events_db, order_id)
    assert contact_id is not None
    contact = await db_async.get(Contact, contact_id)
    assert contact is not None
    assert contact.organisation_id == shop.organisation_id
    assert contact.email == buyer.email
    assert contact.user_id == buyer.id
    assert contact.source == "events"
    consents = await db_async.scalar(
        select(func.count())
        .select_from(ContactConsent)
        .where(ContactConsent.contact_id == contact.id)
    )
    assert consents == 0


@pytest.mark.asyncio
async def test_a_paid_claim_links_the_buyer_while_the_order_is_pending(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db)
    buyer = await make_verified_user(db_async)
    response = await claim(buyer, shop, 1, key=_idem("paid"))
    assert response.status_code == 201, response.text
    assert response.json()["status"] == "pending_payment"

    contact_id = await _contact_of(events_db, response.json()["id"])
    assert contact_id is not None
    contact = await db_async.get(Contact, contact_id)
    assert contact is not None
    assert contact.user_id == buyer.id


@pytest.mark.asyncio
async def test_the_same_account_reuses_its_contact(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db)
    await _free(events_db, shop)
    buyer = await make_verified_user(db_async)
    first = await claim(buyer, shop, 1, key=_idem("repeat"))
    second = await claim(buyer, shop, 1, key=_idem("repeat"))
    assert first.status_code == 201
    assert second.status_code == 201

    assert await _contact_of(events_db, first.json()["id"]) == await _contact_of(
        events_db, second.json()["id"]
    )
    assert len(await _contacts_of(db_async, shop.organisation_id)) == 1


@pytest.mark.asyncio
async def test_an_unverified_account_gets_no_contact(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db)
    await _free(events_db, shop)
    buyer = await make_verified_user(db_async, verified=False)
    response = await claim(buyer, shop, 1, key=_idem("unverified"))
    assert response.status_code == 201, response.text
    assert await _contact_of(events_db, response.json()["id"]) is None
    assert await _contacts_of(db_async, shop.organisation_id) == []


@pytest.mark.asyncio
async def test_a_refused_claim_leaves_no_contact(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db, allocation=1)
    await _free(events_db, shop)
    first = await make_verified_user(db_async)
    assert (await claim(first, shop, 1, key=_idem("sold"))).status_code == 201
    second = await make_verified_user(db_async)

    refused = await claim(second, shop, 1, key=_idem("sold"))

    assert refused.status_code == 409
    assert len(await _contacts_of(db_async, shop.organisation_id)) == 1


@pytest.mark.asyncio
async def test_a_legacy_organiser_claim_gets_no_contact(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db, linked=False)
    await _free(events_db, shop)
    buyer = await make_verified_user(db_async)
    response = await claim(buyer, shop, 1, key=_idem("legacy"))
    assert response.status_code == 201, response.text
    assert await _contact_of(events_db, response.json()["id"]) is None
    async with events_db() as events:
        organiser = await events.scalar(select(Organiser))
        assert organiser is not None
        assert organiser.organisation_id is None


@pytest.mark.asyncio
async def test_erasing_an_online_buyer_contact_keeps_the_order_clean(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db)
    await _free(events_db, shop)
    buyer: User = await make_verified_user(db_async)
    response = await claim(buyer, shop, 1, key=_idem("erase"))
    assert response.status_code == 201, response.text
    contact_id = await _contact_of(events_db, response.json()["id"])
    assert contact_id is not None
    contact = await db_async.get(Contact, contact_id)
    assert contact is not None
    actor = await make_user(db_async)

    await contacts_service.erase_contact(db_async, contact, actor=actor)
    await db_async.commit()

    await db_async.refresh(contact)
    assert contact.email is None
    assert contact.erased_at is not None
    assert contact.user_id is None
    async with events_db() as events:
        row = await events.get(Order, uuid.UUID(response.json()["id"]))
        assert row is not None
        assert row.buyer_name is None
        assert row.buyer_phone is None
        assert row.contact_id == contact_id


@pytest.mark.asyncio
async def test_a_contact_linked_to_another_account_is_not_given_to_the_buyer(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db)
    await _free(events_db, shop)
    buyer = await make_verified_user(db_async)
    other = await make_verified_user(db_async)
    contact = await contacts_service.upsert_contact(
        db_async, shop.organisation_id, email=buyer.email, source="bookings"
    )
    contact.user_id = other.id
    await db_async.commit()

    response = await claim(buyer, shop, 1, key=_idem("other-acct"))

    assert response.status_code == 201, response.text
    assert await _contact_of(events_db, response.json()["id"]) is None
    await db_async.refresh(contact)
    assert contact.user_id == other.id


@pytest.mark.asyncio
async def test_the_same_email_in_two_organisations_makes_two_contacts(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop_a = await _shop(db_async, events_db)
    shop_b = await _shop(db_async, events_db)
    await _free(events_db, shop_a)
    await _free(events_db, shop_b)
    buyer = await make_verified_user(db_async)

    order_a = await claim(buyer, shop_a, 1, key=_idem("two-orgs"))
    order_b = await claim(buyer, shop_b, 1, key=_idem("two-orgs"))
    assert order_a.status_code == 201
    assert order_b.status_code == 201

    contact_a = await _contact_of(events_db, order_a.json()["id"])
    contact_b = await _contact_of(events_db, order_b.json()["id"])
    assert contact_a is not None
    assert contact_b is not None
    assert contact_a != contact_b
    assert len(await _contacts_of(db_async, shop_a.organisation_id)) == 1
    assert len(await _contacts_of(db_async, shop_b.organisation_id)) == 1


@pytest.mark.asyncio
async def test_a_replayed_claim_creates_no_second_contact(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db)
    await _free(events_db, shop)
    buyer = await make_verified_user(db_async)

    same = _idem("replay")
    first = await claim(buyer, shop, 1, key=same)
    replay = await claim(buyer, shop, 1, key=same)

    assert first.status_code == 201
    assert replay.status_code == 201
    assert replay.json()["id"] == first.json()["id"]
    assert len(await _contacts_of(db_async, shop.organisation_id)) == 1


@pytest.mark.asyncio
async def test_the_creation_row_names_no_actor_when_the_buyer_claims(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db)
    await _free(events_db, shop)
    buyer = await make_verified_user(db_async)
    body = schemas.OrderCreate(
        items=[schemas.OrderItemInput(tier_id=shop.tier_id, quantity=1)]
    )
    async with events_db() as events:
        # The request session as get_current_user leaves it for a signed-in person.
        audit_service.set_actor(events, buyer.id)
        audit_service.set_actor_session(events, app=None)
        await ticketing.claim_tickets(
            events, buyer, shop.slug, body, idempotency_key=_idem("actor")
        )

    contact = (
        await db_async.scalars(
            select(Contact).where(
                Contact.organisation_id == shop.organisation_id,
                Contact.user_id == buyer.id,
            )
        )
    ).one()
    rows = (
        await db_async.scalars(
            select(AuditEntry).where(
                AuditEntry.record_type == "contact",
                AuditEntry.record_id == str(contact.id),
            )
        )
    ).all()
    assert "create" in {row.action for row in rows}
    assert all(row.actor_user_id is None for row in rows)


@pytest.mark.asyncio
async def test_a_buyer_starts_a_contact_of_their_own(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db)
    await _free(events_db, shop)
    buyer = await make_verified_user(db_async)
    earlier = await contacts_service.upsert_contact(
        db_async, shop.organisation_id, email=buyer.email, source="bookings"
    )
    earlier.former_user_id = uuid.uuid4()
    await db_async.commit()

    response = await claim(buyer, shop, 1, key=_idem("own"))
    assert response.status_code == 201, response.text

    contact_id = await _contact_of(events_db, response.json()["id"])
    assert contact_id not in (None, earlier.id)
    own = await db_async.get_one(Contact, contact_id)
    assert (own.user_id, own.mail_address) == (buyer.id, buyer.email)
