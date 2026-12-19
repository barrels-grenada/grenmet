"""An erase that commits while an upsert is between its read and its write must not
restore the erased person's email (CodeRabbit on #2141, CWE-367).

The upsert locks the contact row before it reads it, so an erase of that row waits
for the upsert's transaction. The test starts the erase on a second connection while
the upsert holds the row, and checks the erase lands after the upsert, not inside it.
"""

import asyncio

import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.contacts import service as contacts_service
from src.contacts.models import Contact
from src.database import async_session_factory
from tests.organisations.support import make_org
from tests.utils.lock_waits import wait_until_blocked


@pytest.mark.asyncio
async def test_an_erase_racing_an_upsert_is_not_undone(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    org = (await make_org(db_async, "Erase race")).id
    live = await contacts_service.upsert_contact(
        db_async, org, email="Buyer@Example.com", name="Ann", source="events"
    )
    await db_async.commit()
    contact_id = live.id

    erase_task: asyncio.Task[None] | None = None

    async def erase_on_another_connection() -> None:
        async with async_session_factory() as other:
            row = await other.get(Contact, contact_id)
            assert row is not None
            await contacts_service.erase_contact(other, row)
            await other.commit()

    real_find = contacts_service.find_by_email

    async def read_then_race(
        session: AsyncSession,
        organisation_id: str,
        email: str,
        *,
        lock: bool = False,
    ) -> Contact | None:
        nonlocal erase_task
        found = await real_find(session, organisation_id, email, lock=lock)
        if erase_task is None:
            # The erase starts now. It must wait for this upsert, not land between
            # its read and its write.
            erase_task = asyncio.create_task(erase_on_another_connection())
            await wait_until_blocked()
        return found

    monkeypatch.setattr(contacts_service, "find_by_email", read_then_race)
    async with async_session_factory() as session:
        await contacts_service.upsert_contact(
            session, org, email="buyer@example.com", name="Ann", source="events"
        )
        await session.commit()
    monkeypatch.undo()
    assert erase_task is not None
    await erase_task

    await db_async.refresh(live)
    assert live.erased_at is not None
    assert live.email is None
    assert live.name is None


@pytest.mark.asyncio
async def test_the_integrity_error_recovery_uses_the_existing_contact(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Another request creates the contact between this upsert's read (which saw
    none) and its insert. The insert hits the unique key, and the locked re-read
    returns that contact: no duplicate, and the existing row is the one updated."""
    org = (await make_org(db_async, "Recovery")).id
    existing = await contacts_service.upsert_contact(
        db_async, org, email="ann@example.com", source="bookings"
    )
    await db_async.commit()

    real_find = contacts_service.find_by_email
    calls = 0

    async def first_read_misses(
        session: AsyncSession,
        organisation_id: str,
        email: str,
        *,
        lock: bool = False,
    ) -> Contact | None:
        nonlocal calls
        calls += 1
        if calls == 1:
            return None  # the read that saw nothing
        return await real_find(session, organisation_id, email, lock=lock)

    monkeypatch.setattr(contacts_service, "find_by_email", first_read_misses)
    recovered = await contacts_service.upsert_contact(
        db_async, org, email="ann@example.com", name="Ann", source="events"
    )
    monkeypatch.undo()
    await db_async.commit()

    assert recovered.id == existing.id
    assert recovered.name == "Ann"
    count = await db_async.scalar(
        select(func.count()).select_from(Contact).where(Contact.organisation_id == org)
    )
    assert count == 1
