"""Event buyers as organisation contacts (ADR-0028, #1986 slices 1 and 2).

A cash buyer has a name or phone and never an email, so each one is a new
contact (``email_hash`` NULL): never matched, never merged, and two of them with
the same name stay two people. No marketing consent is recorded: buying a ticket is not
an opt-in. Bookings does not gate on the contacts product either, so this
creates the contact whatever the organisation holds: erasure must reach it.

Slice 2: a claim by a verified account links the order to the contact for that
account's email (exact hash, ``contacts_service.upsert_contact``), in the claim's
transaction. Still no marketing consent. Unverified accounts get no contact. The
contact is written under ``contacts_service.system_actor``, so its history never
names the buyer, and the order is linked only when the contact ends up linked to
this account.

Backfill (#1986 slice 3): ``backfill_batch`` links old online orders of verified
accounts that hold no contact, in bounded batches run by the worker, through the
same rule as slice 2, except that an erased contact is never revived by an old
order (see ``backfill_account_buyer``). Cash walk-ins are not backfilled: the old
``buyer_name`` and ``buyer_phone`` columns are no longer read (#1986, prerequisite
to dropping them), and the owner confirmed existing order data is test data.
"""

import uuid
from collections.abc import Callable, Iterable, Mapping, Set
from contextlib import AbstractAsyncContextManager
from dataclasses import dataclass
from typing import cast

from sqlalchemy import (
    ARRAY,
    String,
    Uuid,
    any_,
    literal,
    or_,
    select,
)
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.email_verification import is_email_verified
from src.auth.models import User
from src.contacts import service as contacts_service
from src.contacts.models import Contact
from src.utils.email_hash import hash_account_id, hash_email

from .models import Listing, Order, Organiser

WALK_IN_SOURCE = "events"
ACCOUNT_BUYER_SOURCE = "events"


def _blank_to_none(value: str | None) -> str | None:
    """A name or phone that is empty or only spaces identifies nobody: no value."""
    stripped = (value or "").strip()
    return stripped or None


@dataclass(frozen=True)
class BuyerContact:
    """What a read of an order's buyer needs from its contact, nothing more."""

    name: str | None
    phone: str | None
    email: str | None
    erased: bool


@dataclass(frozen=True)
class BuyerView:
    """The buyer an order shows. ``linked`` orders show their contact; an ``erased``
    contact shows no values at all. An unlinked order shows no buyer."""

    name: str | None
    phone: str | None
    email: str | None
    linked: bool
    erased: bool


async def load_buyer_contacts(
    db: AsyncSession, organisation_id: str | None, orders: Iterable[Order]
) -> dict[str, BuyerContact]:
    """The contacts of the given orders, in one query (none when no order is linked).

    Only contacts of ``organisation_id`` are read: a linked order whose contact is
    another organisation's is not returned, so it shows blank (fail closed). Only the
    columns a buyer view needs are read, and only for the orders given. The ids
    are one array parameter: a page can hold more ids than asyncpg allows as
    separate parameters (32,767).
    """
    ids = {order.contact_id for order in orders if order.contact_id is not None}
    if not ids or organisation_id is None:
        return {}
    rows = await db.execute(
        select(
            Contact.id, Contact.name, Contact.phone, Contact.email, Contact.erased_at
        ).where(
            # One array parameter: postgresql.array() would bind one per id.
            Contact.id == any_(literal(sorted(ids), ARRAY(String(100)))),
            Contact.organisation_id == organisation_id,
        )
    )
    return {
        row.id: BuyerContact(
            name=row.name,
            phone=row.phone,
            email=row.email,
            erased=row.erased_at is not None,
        )
        for row in rows
    }


async def erased_accounts(
    db: AsyncSession, organisation_id: str | None, user_ids: Iterable[uuid.UUID | None]
) -> set[uuid.UUID]:
    """The accounts that are an erased contact of ``organisation_id`` (#2103, #2235).

    An order keeps its account link after its contact is erased, and an order can
    hold that link with no contact (refused at claim time). An erased contact keeps
    two tombstones: its email hash, and the keyed hash of the account it was linked
    to (``erased_account_hash``, set at erasure). An account is erased when either
    matches, so an erased buyer whose account later changes its email stays hidden.
    Organiser reads use this set to show no account email or name, whatever the order
    links.
    """
    ids = {user_id for user_id in user_ids if user_id is not None}
    if not ids or organisation_id is None:
        return set()
    # One array parameter per query, never one per id: asyncpg refuses a statement
    # with more than 32,767 parameters, and a manifest can list that many buyers.
    accounts = (
        await db.execute(
            select(User.id, User.email).where(
                User.id == any_(literal(sorted(ids, key=str), ARRAY(Uuid())))
            )
        )
    ).all()
    by_email_hash = {hash_email(email): user_id for user_id, email in accounts if email}
    by_account_hash = {hash_account_id(user_id): user_id for user_id in ids}
    rows = (
        await db.execute(
            select(Contact.email_hash, Contact.erased_account_hash).where(
                Contact.organisation_id == organisation_id,
                Contact.erased_at.is_not(None),
                or_(
                    Contact.email_hash
                    == any_(literal(sorted(by_email_hash), ARRAY(String(64)))),
                    Contact.erased_account_hash
                    == any_(literal(sorted(by_account_hash), ARRAY(String(64)))),
                ),
            )
        )
    ).all()
    erased: set[uuid.UUID] = set()
    for email_hash, account_hash in rows:
        if email_hash in by_email_hash:
            erased.add(by_email_hash[email_hash])
        if account_hash in by_account_hash:
            erased.add(by_account_hash[account_hash])
    return erased


def buyer_view(
    order: Order,
    contacts: Mapping[str, BuyerContact],
    erased_users: Set[uuid.UUID] = frozenset(),
) -> BuyerView:
    """The buyer to show for an order (#1986 slice 4, the read switch).

    A linked order reads its contact. An erased contact, or a linked order whose
    contact is not in ``contacts`` (the caller did not load it), shows nothing. An
    unlinked order (no contact: unverified account, legacy organiser, or a sale with
    no name or phone) shows no buyer; the old buyer columns are not read (#1986).
    An order whose account is erased (in ``erased_users``) shows nothing either (#2235).
    """
    if order.contact_id is None:
        erased = order.user_id is not None and order.user_id in erased_users
        return BuyerView(name=None, phone=None, email=None, linked=False, erased=erased)
    contact = contacts.get(order.contact_id)
    if contact is None or contact.erased:
        return BuyerView(name=None, phone=None, email=None, linked=True, erased=True)
    return BuyerView(
        name=contact.name,
        phone=contact.phone,
        email=contact.email,
        linked=True,
        erased=False,
    )


async def organisation_for_listing(db: AsyncSession, listing_id: object) -> str | None:
    """The platform organisation behind a listing's organiser; NULL for legacy ones."""
    return await db.scalar(
        select(Organiser.organisation_id)
        .join(Listing, Listing.organiser_id == Organiser.id)
        .where(Listing.id == listing_id)
    )


async def link_walk_in(
    db: AsyncSession,
    order: Order,
    organisation_id: str | None,
    *,
    name: str | None,
    phone: str | None,
) -> None:
    """Give a new cash order its walk-in contact. Flushes; the caller commits.

    ``name`` and ``phone`` are what the sale recorded (the order keeps no copy).
    Nothing happens when the organiser has no organisation or the sale recorded
    neither a name nor a phone.
    """
    if organisation_id is None:
        return
    name = _blank_to_none(name)
    phone = _blank_to_none(phone)
    if name is None and phone is None:
        return
    contact = await contacts_service.create_without_email(
        db,
        organisation_id,
        name=name,
        phone=phone,
        source=WALK_IN_SOURCE,
    )
    order.contact_id = contact.id


async def _account_contact(
    db: AsyncSession, email: str, organisation_id: str, *, revive: bool
) -> Contact:
    """The contact for a verified account's email, created or updated. Flushes.

    The caller holds the account lock and passes the email it read under it.
    """
    # The buyer's own request is not an edit anyone in the business made: the
    # creation row names no actor (the account is never shown to the business).
    with contacts_service.system_actor(db):
        contact = await contacts_service.upsert_contact(
            db,
            organisation_id,
            email=email,
            source=ACCOUNT_BUYER_SOURCE,
            revive=revive,
        )
        # Flush here, so an update to an existing contact (a revival, or a filled-in
        # field) is also written with no actor, not at the next autoflush outside.
        await db.flush()
    return contact


async def link_account_buyer(
    db: AsyncSession, order: Order, buyer: User, organisation_id: str | None
) -> None:
    """Give a new online order its buyer's contact (#1986 slice 2). Flushes.

    Only for a verified account: its email is the one the account proves, so the
    contact is the same person the account is. No marketing consent is recorded.
    The link itself is contacts' rule (verified email, one account per contact);
    the order is linked only when the contact ends up linked to this account.
    """
    if organisation_id is None:
        return
    account = await contacts_service.lock_account(db, buyer.id)
    if account is None or not is_email_verified(account):
        return
    await contacts_service.start_own_record(
        db, organisation_id, account=account, email=account.email
    )
    contact = await _account_contact(db, account.email, organisation_id, revive=True)
    await contacts_service.link_verified_account(
        db, contact, booking_email=account.email, user_id=account.id
    )
    # Only a contact this account now holds: a refused link (erased, or linked to
    # another account) leaves the order with no contact rather than someone else's.
    if contact.user_id == account.id:
        order.contact_id = contact.id


async def backfill_account_buyer(
    db: AsyncSession, order: Order, buyer: User, organisation_id: str
) -> bool:
    """Link an old online order to its buyer's contact (#1986 slice 3). Flushes.

    Returns False when the order is refused, so the caller can count it: the
    account is no longer verified (or gone), or its contact is linked to another
    account. The account is read again under its lock first, so an email change or
    an unverification after the page was loaded is seen, never a stale copy. The
    contact row is then read under a lock and decided on as read. An erased
    contact, or one erased before the link lands, is linked as a tombstone (it
    holds no details), so the order leaves the backlog. A new contact is created
    without reviving anything.
    """
    account = await contacts_service.lock_account(db, buyer.id)
    if account is None or not is_email_verified(account):
        return False
    await contacts_service.start_own_record(
        db, organisation_id, account=account, email=account.email
    )
    existing = await contacts_service.find_by_email(
        db, organisation_id, account.email, lock=True
    )
    if existing is None:
        contact = await _account_contact(
            db, account.email, organisation_id, revive=False
        )
    else:
        contact = existing
    if contact.erased_at is not None:
        order.contact_id = contact.id
        await db.flush()
        return True
    await contacts_service.link_verified_account(
        db, contact, booking_email=account.email, user_id=account.id
    )
    if contact.erased_at is not None:
        # Erased while the link waited (link_verified_account re-reads the row):
        # the tombstone holds no details, and the link was refused, so do not
        # link the account. The order still leaves the backlog.
        order.contact_id = contact.id
        await db.flush()
        return True
    if contact.user_id == account.id:
        order.contact_id = contact.id
        await db.flush()
        return True
    return False


@dataclass(frozen=True)
class BackfillPage:
    """What one page of the backfill did. ``last_id`` is the cursor for the next
    page of online orders (None when none were examined)."""

    linked: int
    #: Online orders of verified accounts examined in this page.
    examined: int
    #: Of those, the ones refused (the contact is linked to another account).
    refused: int
    last_id: uuid.UUID | None


async def _backfill_account_buyers(
    db: AsyncSession, *, limit: int, after: uuid.UUID | None
) -> tuple[int, int, int, uuid.UUID | None]:
    """Examine up to ``limit`` unlinked online orders of verified accounts after the
    cursor. Returns (linked, examined, refused, last id)."""
    query = (
        select(Order, Organiser.organisation_id, User)
        .join(Listing, Listing.id == Order.listing_id)
        .join(Organiser, Organiser.id == Listing.organiser_id)
        .join(User, User.id == Order.user_id)
        .where(
            Order.channel == "online",
            Order.user_id.is_not(None),
            Order.contact_id.is_(None),
            Organiser.organisation_id.is_not(None),
            User.email_verified_at.is_not(None),
        )
    )
    if after is not None:
        query = query.where(Order.id > after)
    rows = (
        await db.execute(
            query.order_by(Order.id)
            .limit(limit)
            .with_for_update(of=Order, skip_locked=True)
        )
    ).all()
    linked = refused = 0
    last_id: uuid.UUID | None = None
    for order, organisation_id, buyer in rows:
        last_id = order.id
        if await backfill_account_buyer(db, order, buyer, cast(str, organisation_id)):
            linked += 1
        else:
            refused += 1
    return linked, len(rows), refused, last_id


async def backfill_batch(
    db: AsyncSession, *, limit: int, after: uuid.UUID | None = None
) -> BackfillPage:
    """Link up to ``limit`` unlinked online orders of verified accounts after the
    cursor ``after``.

    Idempotent: only orders with no ``contact_id`` are selected, and each order's
    contact and link are written together. The caller commits the page, so a page
    that dies before its commit leaves nothing behind and a rerun picks it up.
    Orders that can never be linked (an unverified account, a legacy organiser with
    no organisation) are filtered out in SQL. A refused order (its contact is linked
    to another account) stays unlinked; the cursor steps past it within a run (see
    ``backfill_all``).
    """
    accounts, examined, refused, last_id = await _backfill_account_buyers(
        db, limit=limit, after=after
    )
    return BackfillPage(
        linked=accounts,
        examined=examined,
        refused=refused,
        last_id=last_id,
    )


async def backfill_all(
    session_factory: Callable[[], AbstractAsyncContextManager[AsyncSession]],
    *,
    page_size: int,
    max_pages: int,
) -> BackfillPage:
    """Run up to ``max_pages`` pages in one job, each page its own short transaction.

    A page that examined fewer than ``page_size`` online orders is the last one.
    The cursor moves past refused orders, so one run reaches the linkable orders
    behind them. A refused order is examined again on the next run (it stays
    unlinked), so the run budget is ``page_size * max_pages`` examined orders.
    """
    linked = examined = refused = 0
    after: uuid.UUID | None = None
    for _ in range(max_pages):
        async with session_factory() as session:
            page = await backfill_batch(session, limit=page_size, after=after)
            await session.commit()
        linked += page.linked
        examined += page.examined
        refused += page.refused
        if page.last_id is None or page.examined < page_size:
            break
        after = page.last_id
    return BackfillPage(
        linked=linked, examined=examined, refused=refused, last_id=after
    )
