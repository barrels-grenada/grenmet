"""A notes save and an erase of the same person cannot undo each other (#2071).

The save checks that the contact is live, then writes the notes. An erase that
commits between the check and the write must not be undone by that write: the save
locks the contact row, so the erase waits for the save and clears what it wrote. The
test pauses the save between its check and its write, starts the erase on a second
connection, and checks that the erased person keeps no notes afterwards.
"""

import asyncio
import uuid
from typing import Any

import httpx
import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.bookings import customers
from src.bookings.exceptions import BookingConflictError, BookingNotFoundError
from src.bookings.models import Customer, CustomerNoteVersion
from src.contacts import service as contacts_service
from src.contacts.models import Contact
from src.database import async_session_factory
from tests.bookings.test_customer_notes import _customer
from tests.bookings.test_public_bookings import _studio
from tests.factories import make_user


@pytest.mark.asyncio
async def test_an_erase_racing_a_notes_save_keeps_the_person_without_notes(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    studio = await _studio(db_async, async_client)
    customer_id = await _customer(async_client, studio)
    customer_uuid = uuid.UUID(customer_id)
    contact_id = await db_async.scalar(
        select(Customer.contact_id).where(Customer.id == customer_uuid)
    )
    assert contact_id is not None
    actor = await make_user(db_async)
    await db_async.commit()

    erase_task: asyncio.Task[None] | None = None

    arrived = asyncio.Event()

    async def erase_on_another_connection() -> None:
        async with async_session_factory() as other:
            row = await other.get(Contact, contact_id)
            assert row is not None
            real_refresh = other.refresh

            async def refresh_then_signal(
                instance: Any, *args: Any, **kwargs: Any
            ) -> None:
                # erase_contact's first statement is the contact's FOR UPDATE refresh.
                arrived.set()
                await real_refresh(instance, *args, **kwargs)

            monkeypatch.setattr(other, "refresh", refresh_then_signal)
            await contacts_service.erase_contact(other, row)
            await other.commit()

    real_scalar = db_async.scalar

    async def scalar_then_race(statement: Any, *args: Any, **kwargs: Any) -> Any:
        # The save's live check: it has read the contact and is about to write.
        nonlocal erase_task
        result = await real_scalar(statement, *args, **kwargs)
        if erase_task is None and "erased_at" in str(statement):
            erase_task = asyncio.create_task(erase_on_another_connection())
            await _pause_the_save_until(arrived, erase_task)
        return result

    monkeypatch.setattr(db_async, "scalar", scalar_then_race)
    await customers.set_notes(
        db_async, studio.org_id, customer_uuid, "Latex", actor_id=actor.id
    )
    monkeypatch.undo()
    await db_async.commit()
    assert erase_task is not None
    await erase_task

    async with async_session_factory() as check:
        customer = await check.get(Customer, customer_uuid)
        assert customer is not None
        assert customer.staff_notes is None
        versions = await check.scalar(
            select(func.count())
            .select_from(CustomerNoteVersion)
            .where(CustomerNoteVersion.customer_id == customer_uuid)
        )
        assert versions == 0
        contact = await check.get(Contact, contact_id)
        assert contact is not None
        assert contact.erased_at is not None


async def _pause_the_save_until(
    arrived: asyncio.Event, racer: asyncio.Task[None]
) -> None:
    """Hold the save at its check until the racing call reaches its lock statement (an
    explicit event, not a timed pause). Then give the racer up to five seconds: with the
    save's lock held it stays blocked until the save commits; without that lock it
    finishes first, and the save then writes after the erase or merge (the bug)."""
    await asyncio.wait_for(arrived.wait(), timeout=5)
    await asyncio.wait({racer}, timeout=5)


@pytest.mark.asyncio
async def test_a_merge_racing_a_notes_save_does_not_deadlock(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A contact merge and a notes save of the same two people. The save holds the
    kept contact's row lock while the merge runs on another connection. The merge takes
    both contacts first, so it waits for the save instead of locking the customers and
    deadlocking with it (#2236). Without that order Postgres aborts one side."""
    studio = await _studio(db_async, async_client)
    keep_customer = uuid.UUID(await _customer(async_client, studio))
    drop_customer = uuid.UUID(
        await _customer(
            async_client,
            studio,
            slot=1,
            customer_email=f"drop-{uuid.uuid4().hex[:8]}@example.com",
        )
    )
    actor = await make_user(db_async)
    await db_async.commit()
    # The dropped customer has notes, so the merge folds them into the kept customer.
    await customers.set_notes(
        db_async, studio.org_id, drop_customer, "Dropped note", actor_id=actor.id
    )
    await db_async.commit()
    keep_contact = await db_async.scalar(
        select(Customer.contact_id).where(Customer.id == keep_customer)
    )
    drop_contact = await db_async.scalar(
        select(Customer.contact_id).where(Customer.id == drop_customer)
    )
    assert keep_contact is not None
    assert drop_contact is not None

    merge_task: asyncio.Task[None] | None = None

    arrived = asyncio.Event()

    async def merge_on_another_connection() -> None:
        async with async_session_factory() as other:
            real_scalars = other.scalars

            async def scalars_then_signal(
                statement: Any, *args: Any, **kwargs: Any
            ) -> Any:
                # The merge's contact lock is the only FOR UPDATE over contact rows.
                if "FOR UPDATE" in str(statement) and "erased_at" in str(statement):
                    arrived.set()
                return await real_scalars(statement, *args, **kwargs)

            monkeypatch.setattr(other, "scalars", scalars_then_signal)
            await contacts_service.merge_contacts(
                other,
                actor,
                keep_contact,
                drop_contact,
                organisation_id=studio.org_id,
            )
            await other.commit()

    real_scalar = db_async.scalar

    async def scalar_then_race(statement: Any, *args: Any, **kwargs: Any) -> Any:
        # The save has taken the kept contact's lock and is about to write.
        nonlocal merge_task
        result = await real_scalar(statement, *args, **kwargs)
        if merge_task is None and "erased_at" in str(statement):
            merge_task = asyncio.create_task(merge_on_another_connection())
            await _pause_the_save_until(arrived, merge_task)
        return result

    monkeypatch.setattr(db_async, "scalar", scalar_then_race)
    await customers.set_notes(
        db_async, studio.org_id, keep_customer, "Latex", actor_id=actor.id
    )
    monkeypatch.undo()
    await db_async.commit()
    assert merge_task is not None
    # No deadlock error from either side: the merge finishes after the save commits.
    await asyncio.wait_for(merge_task, timeout=30)


@pytest.mark.asyncio
async def test_a_clear_after_a_save_that_committed_while_it_waited_clears_it(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
) -> None:
    """The clear was read before another save committed. Its comparison must use the
    committed text, or it finds nothing to change and leaves that text (#2236)."""
    studio = await _studio(db_async, async_client)
    customer_id = uuid.UUID(await _customer(async_client, studio))
    actor = await make_user(db_async)
    await db_async.commit()
    stale = await db_async.get(Customer, customer_id)
    assert stale is not None
    assert stale.staff_notes is None

    async with async_session_factory() as other:
        await customers.set_notes(
            other, studio.org_id, customer_id, "Latex", actor_id=actor.id
        )
        await other.commit()

    await customers.set_notes(
        db_async, studio.org_id, customer_id, None, actor_id=actor.id
    )
    await db_async.commit()
    async with async_session_factory() as check:
        customer = await check.get(Customer, customer_id)
        assert customer is not None
        assert customer.staff_notes is None


@pytest.mark.asyncio
async def test_a_save_after_a_merge_moved_its_customer_refuses_the_erased_contact(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The save read the customer on contact D. Before it takes D's lock, a merge moves
    the customer onto contact K (D is deleted) and K is erased. The save must re-read
    the customer, lock K, and refuse: no notes may be written onto an erased contact
    (#2236)."""
    studio = await _studio(db_async, async_client)
    customer_id = uuid.UUID(await _customer(async_client, studio))
    drop_contact = await db_async.scalar(
        select(Customer.contact_id).where(Customer.id == customer_id)
    )
    keep = await contacts_service.upsert_contact(
        db_async,
        studio.org_id,
        email=f"keep-{uuid.uuid4().hex[:8]}@example.com",
        source="bookings",
    )
    actor = await make_user(db_async)
    await db_async.commit()
    keep_id = keep.id
    assert drop_contact is not None
    raced = False

    async def merge_then_erase_the_kept_contact() -> None:
        async with async_session_factory() as other:
            await contacts_service.merge_contacts(
                other, actor, keep_id, drop_contact, organisation_id=studio.org_id
            )
            await other.commit()
        async with async_session_factory() as other:
            row = await other.get(Contact, keep_id)
            assert row is not None
            await contacts_service.erase_contact(other, row)
            await other.commit()

    real_scalar = db_async.scalar

    async def scalar_then_race(statement: Any, *args: Any, **kwargs: Any) -> Any:
        # The save has read the customer and holds no lock yet.
        nonlocal raced
        result = await real_scalar(statement, *args, **kwargs)
        if not raced and "staff_notes" in str(statement):
            raced = True
            await merge_then_erase_the_kept_contact()
        return result

    monkeypatch.setattr(db_async, "scalar", scalar_then_race)
    try:
        with pytest.raises(BookingConflictError):
            await customers.set_notes(
                db_async, studio.org_id, customer_id, "Latex", actor_id=actor.id
            )
    finally:
        monkeypatch.undo()
    await db_async.rollback()

    assert raced
    async with async_session_factory() as check:
        customer = await check.get(Customer, customer_id)
        assert customer is not None
        assert customer.contact_id == keep_id
        assert customer.staff_notes is None


@pytest.mark.asyncio
async def test_a_save_on_a_customer_a_merge_folded_away_is_not_found(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Both contacts have a customer, so the merge folds the dropped customer into the
    kept one and deletes it. A save that read the dropped customer must say not found,
    not write notes to a row that no longer exists (#2236)."""
    studio = await _studio(db_async, async_client)
    dropped = uuid.UUID(await _customer(async_client, studio))
    kept = uuid.UUID(
        await _customer(
            async_client,
            studio,
            slot=1,
            customer_email=f"kept-{uuid.uuid4().hex[:8]}@example.com",
        )
    )
    actor = await make_user(db_async)
    await db_async.commit()
    drop_contact = await db_async.scalar(
        select(Customer.contact_id).where(Customer.id == dropped)
    )
    keep_contact = await db_async.scalar(
        select(Customer.contact_id).where(Customer.id == kept)
    )
    assert drop_contact is not None
    assert keep_contact is not None
    raced = False

    async def merge_the_two_contacts() -> None:
        async with async_session_factory() as other:
            await contacts_service.merge_contacts(
                other, actor, keep_contact, drop_contact, organisation_id=studio.org_id
            )
            await other.commit()

    real_scalar = db_async.scalar

    async def scalar_then_race(statement: Any, *args: Any, **kwargs: Any) -> Any:
        nonlocal raced
        result = await real_scalar(statement, *args, **kwargs)
        if not raced and "staff_notes" in str(statement):
            raced = True
            await merge_the_two_contacts()
        return result

    monkeypatch.setattr(db_async, "scalar", scalar_then_race)
    try:
        with pytest.raises(BookingNotFoundError):
            await customers.set_notes(
                db_async, studio.org_id, dropped, "Latex", actor_id=actor.id
            )
    finally:
        monkeypatch.undo()
    await db_async.rollback()
    assert raced
