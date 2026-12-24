"""Outlet walk-in buyers become organisation contacts (#1986, slice 1).

Walk-ins carry a name or phone and never an email, so they are never matched:
each one is a new contact (``email_hash`` NULL). Online buyers are out of scope.
"""

import logging
import uuid

import pytest
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.contacts import service as contacts_service
from src.contacts.models import Contact, ContactConsent
from src.events import buyer_contacts
from src.events.models import Order, Organiser
from src.organisations.models import MembershipRole
from src.utils.datetime import utc_now
from src.utils.email_hash import hash_email
from tests.events.support import SessionFactory
from tests.events.test_online_buyer_contacts import make_verified_user
from tests.events.test_outlet import cash_event, open_till, sell
from tests.events.test_paid_orders import PRICE, Shop, _shop, make_user
from tests.organisations.support import make_org


async def _order(
    events_db: SessionFactory,
    shop: Shop,
    *,
    name: str | None = None,
    phone: str | None = None,
    channel: str = "outlet",
    user_id: uuid.UUID | None = None,
) -> uuid.UUID:
    async with events_db() as events:
        order = Order(
            listing_id=shop.listing_id,
            user_id=user_id,
            channel=channel,
            payment_method="cash_outlet" if channel == "outlet" else "none",
            status="confirmed",
            total_minor=PRICE,
            collected_minor=PRICE if channel == "outlet" else 0,
            buyer_name=name,
            buyer_phone=phone,
        )
        events.add(order)
        await events.commit()
        return order.id


async def _walk_in(
    events_db: SessionFactory,
    shop: Shop,
    *,
    name: str | None = None,
    phone: str | None = None,
) -> uuid.UUID:
    """A cash sale's order, given its walk-in contact the way a sale does."""
    async with events_db() as events:
        order = Order(
            listing_id=shop.listing_id,
            user_id=None,
            channel="outlet",
            payment_method="cash_outlet",
            status="confirmed",
            total_minor=PRICE,
            collected_minor=PRICE,
        )
        events.add(order)
        await events.flush()
        await buyer_contacts.link_walk_in(
            events, order, shop.organisation_id, name=name, phone=phone
        )
        await events.commit()
        return order.id


async def _contact_id_of(events_db: SessionFactory, order_id: uuid.UUID) -> str | None:
    async with events_db() as events:
        return await events.scalar(select(Order.contact_id).where(Order.id == order_id))


async def _run_backfill(events_db: SessionFactory, limit: int = 100) -> int:
    async with events_db() as events:
        done = (await buyer_contacts.backfill_batch(events, limit=limit)).linked
        await events.commit()
        return done


@pytest.mark.asyncio
async def test_two_nameless_walk_ins_stay_two_contacts(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db, linked=True)
    first = await _walk_in(events_db, shop, name="Walk-in", phone="473-555-0101")
    second = await _walk_in(events_db, shop, name="Walk-in", phone="473-555-0101")

    first_contact = await _contact_id_of(events_db, first)
    second_contact = await _contact_id_of(events_db, second)
    assert first_contact is not None
    assert second_contact is not None
    assert first_contact != second_contact
    rows = (
        await db_async.scalars(
            select(Contact).where(
                Contact.organisation_id == shop.organisation_id,
                Contact.source == "events",
            )
        )
    ).all()
    assert len(rows) == 2
    assert all(row.email_hash is None and row.email is None for row in rows)


@pytest.mark.asyncio
async def test_a_walk_in_never_joins_a_booking_contact_of_the_same_business(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db, linked=True)
    org_id = shop.organisation_id
    booked = await contacts_service.upsert_contact(
        db_async,
        org_id,
        email="ada@example.com",
        name="Ada",
        source="bookings",
    )
    await db_async.commit()
    order = await _walk_in(events_db, shop, name="Ada")

    walk_in = await _contact_id_of(events_db, order)
    assert walk_in is not None
    assert walk_in != booked.id
    await db_async.refresh(booked)
    assert booked.email_hash is not None  # the booking contact is untouched
    assert booked.name == "Ada"


@pytest.mark.asyncio
async def test_a_walk_in_is_a_contact_of_its_own_business_only(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop_a = await _shop(db_async, events_db, linked=True)
    shop_b = await _shop(db_async, events_db, linked=True)
    order = await _walk_in(events_db, shop_a, name="Marcia")

    contact_id = await _contact_id_of(events_db, order)
    assert contact_id is not None
    contact = await db_async.get(Contact, contact_id)
    assert contact is not None
    assert contact.organisation_id == shop_a.organisation_id
    assert contact.organisation_id != shop_b.organisation_id


@pytest.mark.asyncio
async def test_backfill_records_no_consent(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db, linked=True)
    order = await _walk_in(events_db, shop, name="Walk-in")

    contact_id = await _contact_id_of(events_db, order)
    assert contact_id is not None
    consents = await db_async.scalar(
        select(func.count())
        .select_from(ContactConsent)
        .where(ContactConsent.contact_id == contact_id)
    )
    assert consents == 0


@pytest.mark.asyncio
async def test_backfill_is_resumable_and_a_rolled_back_batch_leaves_nothing(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db, linked=True)
    first = await _order(events_db, shop, name="One")
    second = await _order(events_db, shop, name="Two")

    # Legacy cash rows are not read by the backfill (#1986): nothing is linked.
    async with events_db() as events:
        await buyer_contacts.backfill_batch(events, limit=100)
        await events.rollback()
    assert await _run_backfill(events_db, limit=1) == 0
    assert await _contact_id_of(events_db, first) is None
    assert await _contact_id_of(events_db, second) is None


@pytest.mark.asyncio
async def test_legacy_organisers_and_unverified_buyers_are_left_alone(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    linked = await _shop(db_async, events_db, linked=True)
    legacy = await _shop(db_async, events_db, linked=False)
    unverified = await make_verified_user(db_async, verified=False)
    online = await _order(events_db, linked, channel="online", user_id=unverified.id)
    unlinked_walk_in = await _order(events_db, legacy, name="Legacy walk-in")

    assert await _run_backfill(events_db) == 0

    assert await _contact_id_of(events_db, online) is None
    assert await _contact_id_of(events_db, unlinked_walk_in) is None


@pytest.mark.asyncio
async def test_backfill_links_a_verified_online_order_to_its_account_contact(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db, linked=True)
    buyer = await make_verified_user(db_async)
    order = await _order(events_db, shop, channel="online", user_id=buyer.id)

    assert await _run_backfill(events_db) == 1

    contact_id = await _contact_id_of(events_db, order)
    assert contact_id is not None
    contact = await db_async.get(Contact, contact_id)
    assert contact is not None
    assert contact.organisation_id == shop.organisation_id
    assert contact.user_id == buyer.id
    assert contact.email_hash is not None
    assert contact.name is None
    assert contact.phone is None
    consents = await db_async.scalar(
        select(func.count())
        .select_from(ContactConsent)
        .where(ContactConsent.contact_id == contact_id)
    )
    assert consents == 0


@pytest.mark.asyncio
async def test_backfill_matches_an_existing_contact_by_exact_email_hash(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db, linked=True)
    buyer = await make_verified_user(db_async)
    existing = await contacts_service.upsert_contact(
        db_async, shop.organisation_id, email=buyer.email, source="bookings"
    )
    await db_async.commit()
    order = await _order(events_db, shop, channel="online", user_id=buyer.id)

    await _run_backfill(events_db)

    assert await _contact_id_of(events_db, order) == existing.id
    count = await db_async.scalar(
        select(func.count())
        .select_from(Contact)
        .where(Contact.organisation_id == shop.organisation_id)
    )
    assert count == 1  # no second contact for the same address


@pytest.mark.asyncio
async def test_backfill_never_revives_an_erased_contact(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db, linked=True)
    buyer = await make_verified_user(db_async)
    gone = await contacts_service.upsert_contact(
        db_async,
        shop.organisation_id,
        email=buyer.email,
        name="Forgotten",
        source="events",
    )
    await contacts_service.erase_contact(db_async, gone)
    await db_async.commit()
    order = await _order(events_db, shop, channel="online", user_id=buyer.id)

    await _run_backfill(events_db)
    await _run_backfill(events_db)

    assert await _contact_id_of(events_db, order) == gone.id
    await db_async.refresh(gone)
    assert gone.erased_at is not None
    assert gone.email is None
    assert gone.name is None
    assert gone.user_id is None
    count = await db_async.scalar(
        select(func.count())
        .select_from(Contact)
        .where(Contact.organisation_id == shop.organisation_id)
    )
    assert count == 1


@pytest.mark.asyncio
async def test_erasing_a_backfilled_online_contact_reaches_its_order(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db, linked=True)
    buyer = await make_verified_user(db_async)
    order = await _order(events_db, shop, channel="online", user_id=buyer.id)
    await _run_backfill(events_db)
    contact_id = await _contact_id_of(events_db, order)
    assert contact_id is not None
    contact = await db_async.get(Contact, contact_id)
    assert contact is not None
    actor = await make_user(db_async)

    await contacts_service.erase_contact(db_async, contact, actor=actor)
    await db_async.commit()

    await db_async.refresh(contact)
    assert contact.erased_at is not None
    assert contact.email is None
    assert contact.user_id is None
    assert await _contact_id_of(events_db, order) == contact_id


@pytest.mark.asyncio
async def test_erasing_a_backfilled_walk_in_reaches_its_order(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db, linked=True)
    order = await _walk_in(events_db, shop, name="Marcia", phone="473-555-0101")
    contact_id = await _contact_id_of(events_db, order)
    assert contact_id is not None
    contact = await db_async.get(Contact, contact_id)
    assert contact is not None
    actor = await make_user(db_async)

    await contacts_service.erase_contact(db_async, contact, actor=actor)
    await db_async.commit()

    async with events_db() as events:
        row = await events.get(Order, order)
        assert row is not None
        assert row.contact_id == contact_id  # the order is kept, its buyer erased


@pytest.mark.asyncio
async def test_backfill_batches_and_reruns_are_no_ops(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db, linked=True)
    buyer = await make_verified_user(db_async)
    await _order(events_db, shop, channel="online", user_id=buyer.id)
    await _order(events_db, shop, name="One")  # legacy cash row: not backfilled
    await _order(events_db, shop, name="Two")

    total = 0
    for _ in range(10):
        linked = await _run_backfill(events_db, limit=1)
        if linked == 0:
            break
        total += linked
    assert total == 1
    assert await _run_backfill(events_db, limit=1) == 0
    assert await _run_backfill(events_db) == 0


@pytest.mark.asyncio
async def test_the_backfill_job_logs_counts_and_no_personal_data(
    db_async: AsyncSession,
    events_db: SessionFactory,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src import database
    from src.events import jobs as event_jobs
    from src.worker import main as worker_main

    shop = await _shop(db_async, events_db, linked=True)
    buyer = await make_verified_user(db_async)
    await _order(events_db, shop, channel="online", user_id=buyer.id)
    await _order(events_db, shop, name="Secret Walkin", phone="473-555-0199")
    monkeypatch.setattr(database, "async_session_factory", events_db)

    # Capture on the job's own logger: caplog can miss records when another test
    # switches propagation off (see tests/contacts/test_erasure_backfill.py).
    captured: list[logging.LogRecord] = []

    class _Collect(logging.Handler):
        def emit(self, record: logging.LogRecord) -> None:
            captured.append(record)

    target = logging.getLogger(event_jobs.__name__)
    handler = _Collect(level=logging.DEBUG)
    was_disabled, old_level = target.disabled, target.level
    target.disabled = False
    target.setLevel(logging.DEBUG)
    target.addHandler(handler)
    try:
        await worker_main.backfill_event_buyer_contacts({"job_id": "job-slice-3"})
    finally:
        target.removeHandler(handler)
        target.disabled = was_disabled
        target.setLevel(old_level)

    messages = [r.getMessage() for r in captured if "backfill_event" in r.getMessage()]
    assert messages == [
        "backfill_event_buyer_contacts linked=1 examined=1 refused=0 job_id=job-slice-3"
    ]
    logged = "\n".join(r.getMessage() for r in captured)
    for personal in ("Secret Walkin", "473-555-0199", buyer.email):
        assert personal not in logged


@pytest.mark.asyncio
async def test_a_blank_name_and_phone_count_as_no_name(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db, linked=True)
    blank = await _walk_in(events_db, shop, name="", phone="   ")
    spaces = await _walk_in(events_db, shop, name="   ")
    named = await _walk_in(events_db, shop, name="  ", phone="473-555-0102")

    assert await _contact_id_of(events_db, blank) is None
    assert await _contact_id_of(events_db, spaces) is None
    contact_id = await _contact_id_of(events_db, named)
    assert contact_id is not None
    contact = await db_async.get(Contact, contact_id)
    assert contact is not None
    assert contact.name is None  # a blank name is stored as no name
    assert contact.phone == "473-555-0102"


@pytest.mark.asyncio
async def test_a_nameless_cash_sale_gets_no_contact(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db, linked=True)
    order = await _order(events_db, shop)

    await _run_backfill(events_db)

    assert await _contact_id_of(events_db, order) is None


@pytest.mark.asyncio
async def test_erasing_a_walk_in_keeps_its_order_linked_to_the_erased_contact(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db, linked=True)
    order = await _walk_in(events_db, shop, name="Marcia", phone="473-555-0101")
    contact_id = await _contact_id_of(events_db, order)
    assert contact_id is not None
    contact = await db_async.get(Contact, contact_id)
    assert contact is not None
    actor = await make_user(db_async)

    await contacts_service.erase_contact(db_async, contact, actor=actor)
    await db_async.commit()

    async with events_db() as events:
        row = await events.get(Order, order)
        assert row is not None
        assert row.contact_id == contact_id  # the order itself is kept


@pytest.mark.asyncio
async def test_a_new_cash_sale_links_its_walk_in_at_once(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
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

    response = await sell(
        staff, event, 1, 2500, buyer_name="Marcia", buyer_phone="473-555-0101"
    )
    assert response.status_code == 201, response.text
    order_id = response.json()["order_id"]

    contact_id = await _contact_id_of(events_db, uuid.UUID(order_id))
    assert contact_id is not None
    contact = await db_async.get(Contact, contact_id)
    assert contact is not None
    assert contact.name == "Marcia"
    assert contact.email_hash is None
    assert contact.organisation_id == org.id


@pytest.mark.asyncio
async def test_an_erase_landing_after_the_check_is_not_written_back(
    db_async: AsyncSession, events_db: SessionFactory, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The check saw a live contact; an erase commits before the link writes. The
    backfill must leave the erased tombstone without details and must not revive it."""
    shop = await _shop(db_async, events_db, linked=True)
    buyer = await make_verified_user(db_async)
    live = await contacts_service.upsert_contact(
        db_async,
        shop.organisation_id,
        email=buyer.email,
        name="Forgotten",
        source="bookings",
    )
    await db_async.commit()
    order = await _order(events_db, shop, channel="online", user_id=buyer.id)
    contact_id = live.id

    real_find = contacts_service.find_by_email

    async def check_then_erase(
        session: AsyncSession,
        organisation_id: str,
        email: str,
        *,
        lock: bool = False,
    ) -> Contact | None:
        found = await real_find(session, organisation_id, email, lock=lock)
        if found is not None and found.erased_at is None:
            await session.execute(
                update(Contact)
                .where(Contact.id == contact_id)
                .values(
                    erased_at=utc_now(),
                    email=None,
                    name=None,
                    phone=None,
                    user_id=None,
                )
            )
        return found

    monkeypatch.setattr(contacts_service, "find_by_email", check_then_erase)
    await _run_backfill(events_db)
    monkeypatch.undo()

    assert await _contact_id_of(events_db, order) == contact_id
    await db_async.refresh(live)
    assert live.erased_at is not None
    assert live.email is None
    assert live.name is None
    assert live.phone is None
    assert live.user_id is None
    count = await db_async.scalar(
        select(func.count())
        .select_from(Contact)
        .where(Contact.organisation_id == shop.organisation_id)
    )
    assert count == 1


@pytest.mark.asyncio
async def test_upsert_without_revive_returns_an_erased_contact_untouched(
    db_async: AsyncSession,
) -> None:
    org = (await make_org(db_async, "Revive test")).id
    gone = await contacts_service.upsert_contact(
        db_async, org, email="gone@example.com", name="Gone", source="events"
    )
    await contacts_service.erase_contact(db_async, gone)
    await db_async.commit()

    same = await contacts_service.upsert_contact(
        db_async,
        org,
        email="gone@example.com",
        name="Returned",
        source="events",
        revive=False,
    )

    assert same.id == gone.id
    assert same.erased_at is not None
    assert same.email is None
    assert same.name is None
    # The default still revives (a new purchase by a returning person).
    revived = await contacts_service.upsert_contact(
        db_async, org, email="gone@example.com", name="Again", source="events"
    )
    assert revived.erased_at is None
    assert revived.name == "Again"


@pytest.mark.asyncio
async def test_refused_orders_do_not_stall_the_backfill(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    """Orders whose contact is linked to another account are refused every run. The
    cursor steps past them within one run, so the linkable order behind them is
    still linked."""
    shop = await _shop(db_async, events_db, linked=True)
    refused_buyer = await make_verified_user(db_async)
    contact = await contacts_service.upsert_contact(
        db_async, shop.organisation_id, email=refused_buyer.email, source="bookings"
    )
    contact.user_id = uuid.uuid4()  # linked to some other account
    await db_async.commit()
    for _ in range(3):
        await _order(events_db, shop, channel="online", user_id=refused_buyer.id)
    fine_buyer = await make_verified_user(db_async)
    fine = await _order(events_db, shop, channel="online", user_id=fine_buyer.id)

    page = await buyer_contacts.backfill_all(events_db, page_size=1, max_pages=10)

    assert page.linked == 1
    assert page.refused == 3
    assert await _contact_id_of(events_db, fine) is not None


async def _order_row(events_db: SessionFactory, order_id: uuid.UUID) -> Order:
    async with events_db() as events:
        row = await events.get(Order, order_id)
        assert row is not None
        return row


async def _change_account_elsewhere(
    events_db: SessionFactory, user_id: uuid.UUID, **values: object
) -> None:
    """Commit an account change from a second session, as a concurrent request would."""
    async with events_db() as other:
        await other.execute(update(User).where(User.id == user_id).values(**values))
        await other.commit()


@pytest.mark.asyncio
async def test_backfill_uses_the_email_read_under_the_account_lock(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    """The backfill session loads the buyer (as the page join does) before the email
    changes in another session. The contact must be for the current email: removing
    ``populate_existing`` from ``lock_account`` makes this test fail."""
    shop = await _shop(db_async, events_db, linked=True)
    buyer = await make_verified_user(db_async)
    old_email = buyer.email
    new_email = f"moved-{uuid.uuid4().hex[:8]}@example.com"
    order = await _order(events_db, shop, channel="online", user_id=buyer.id)

    async with events_db() as events:
        # The page join loads the User into this session with the old email.
        row = await events.get(Order, order)
        assert row is not None
        loaded = await events.get(User, buyer.id)
        assert loaded is not None
        assert loaded.email == old_email

        await _change_account_elsewhere(events_db, buyer.id, email=new_email)

        linked = await buyer_contacts.backfill_account_buyer(
            events, row, loaded, shop.organisation_id
        )
        await events.commit()

    assert linked is True
    contact_id = await _contact_id_of(events_db, order)
    assert contact_id is not None
    contact = await db_async.get(Contact, contact_id)
    assert contact is not None
    assert contact.email_hash == hash_email(new_email)
    assert contact.email_hash != hash_email(old_email)
    assert contact.user_id == buyer.id


@pytest.mark.asyncio
async def test_backfill_refuses_an_account_unverified_after_the_page_was_loaded(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    """The backfill session loads the buyer as verified, then the account is
    unverified in another session. The order must be refused. Removing
    ``populate_existing`` from ``lock_account`` makes this test fail."""
    shop = await _shop(db_async, events_db, linked=True)
    buyer = await make_verified_user(db_async)
    order = await _order(events_db, shop, channel="online", user_id=buyer.id)

    async with events_db() as events:
        row = await events.get(Order, order)
        assert row is not None
        loaded = await events.get(User, buyer.id)
        assert loaded is not None
        assert loaded.email_verified_at is not None

        await _change_account_elsewhere(events_db, buyer.id, email_verified_at=None)

        linked = await buyer_contacts.backfill_account_buyer(
            events, row, loaded, shop.organisation_id
        )
        await events.commit()

    assert linked is False
    assert await _contact_id_of(events_db, order) is None
    count = await db_async.scalar(
        select(func.count())
        .select_from(Contact)
        .where(Contact.organisation_id == shop.organisation_id)
    )
    assert count == 0


@pytest.mark.asyncio
async def test_an_old_order_gets_a_contact_of_the_buyers_own(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db, linked=True)
    buyer = await make_verified_user(db_async)
    earlier = await contacts_service.upsert_contact(
        db_async, shop.organisation_id, email=buyer.email, source="bookings"
    )
    earlier.former_user_id = uuid.uuid4()
    await db_async.commit()
    order = await _order(events_db, shop, channel="online", user_id=buyer.id)

    assert await _run_backfill(events_db) == 1

    contact_id = await _contact_id_of(events_db, order)
    assert contact_id not in (None, earlier.id)
    own = await db_async.get_one(Contact, contact_id)
    assert (own.user_id, own.mail_address) == (buyer.id, buyer.email)
