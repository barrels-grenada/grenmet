"""Download your data: the file is made from one state of the database.

- the contacts held by the account are locked in id order while the file is made, so a
  merge that starts meanwhile waits and the file has only the person's own rows;
- the sign-in is read again after the account lock, so a session that ended while the
  request waited gets no file, no audit line and no mail;
- a statement is read through one cursor, so a row removed between two pages is not
  skipped;
- a request the business has not accepted yet shows its deposit as due once accepted.
"""

import asyncio
import json
from collections.abc import AsyncIterator
from datetime import timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.auth import personal_data
from src.auth.models import Session as AuthSession
from src.auth.models import User
from src.auth.personal_data import Person
from src.bookings.models import Booking, Customer
from src.contacts import service as contacts_service
from src.contacts.link_history import linked_contacts
from src.contacts.models import Contact
from src.database import async_session_factory
from src.events.models import Message, Thread
from src.notifications.models import OutboundEmail
from src.utils.datetime import utc_now
from src.utils.email_hash import hash_email
from tests.auth.test_personal_export_linked_rows import (
    AFTER,
    LINK_AT,
    _account_with_business,
    _file_of,
    _made,
    _refs,
    _row,
    _rows,
)
from tests.auth.test_personal_export_route import EXPORT, _headers
from tests.factories import make_user
from tests.personal_data.people import seed_person
from tests.utils.lock_waits import wait_until_blocked

pytestmark = pytest.mark.asyncio


async def test_a_merge_that_starts_while_the_file_is_made_waits_for_it(
    db_async: AsyncSession,
) -> None:
    user_id, b = await _account_with_business(db_async)
    await _row(db_async, b, "link_account", LINK_AT)
    other = Contact(
        organisation_id=b.org_id,
        source="test",
        email="follow-other@example.com",
        email_hash=hash_email("follow-other@example.com"),
    )
    db_async.add(other)
    await db_async.flush()
    other_id = other.id
    other_customer = Customer(organisation_id=b.org_id, contact_id=other_id)
    db_async.add(other_customer)
    await db_async.flush()
    await _made(db_async, b, AFTER, "REF-OWN")
    kept_customer = b.customer_id
    b.customer_id = other_customer.id
    await _made(db_async, b, AFTER, "REF-OTHER")
    b.customer_id = kept_customer
    actor_id = (await make_user(db_async)).id
    await db_async.commit()

    async with async_session_factory() as reader, async_session_factory() as merger:
        # The history of the account's contacts is read: from here the file is made.
        assert (await linked_contacts(reader, Person(user_id)))[b.contact_id].linked_at
        actor = await merger.get(User, actor_id)
        assert actor is not None
        merge = asyncio.create_task(
            contacts_service.merge_contacts(
                merger, actor, b.contact_id, other_id, organisation_id=b.org_id
            )
        )
        await wait_until_blocked()
        assert not merge.done(), "the merge must wait for the file to be made"
        made = await _file_of(reader, user_id)
        assert _refs(made[0]) == ["REF-OWN"]
        assert "follow-other@example.com" not in made[1]
        await reader.rollback()
        await asyncio.wait_for(merge, timeout=10)
        await merger.commit()

    made = await _file_of(db_async, user_id)
    assert _rows(made[0], "bookings") == []


async def test_a_sign_in_that_ends_while_the_download_waits_gets_no_file(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    """An email change on another device ends the other sessions while this request
    waits for the account lock: it is refused, with no audit line and no mail."""
    user = await make_user(db_async)
    user_id, address = user.id, user.email
    headers = await _headers(db_async, user)
    async with async_session_factory() as other:
        await other.execute(select(User.id).where(User.id == user_id).with_for_update())
        await other.execute(delete(AuthSession).where(AuthSession.user_id == user_id))
        await other.execute(
            update(User)
            .where(User.id == user_id)
            .values(email="follow-new-address@example.com")
        )
        request = asyncio.create_task(
            async_client.post(EXPORT, json={"format": "json"}, headers=headers)
        )
        await wait_until_blocked()
        assert not request.done()
        await other.commit()
        response = await asyncio.wait_for(request, timeout=10)
    assert response.status_code == 403
    assert response.json()["code"] == "recent_sign_in_required"
    assert "sections" not in response.text
    db_async.expire_all()
    assert (
        list(
            await db_async.scalars(
                select(AuditEntry).where(AuditEntry.record_type == "personal_export")
            )
        )
        == []
    )
    sent = list(
        await db_async.scalars(
            select(OutboundEmail).where(
                OutboundEmail.to_email.in_([address, "follow-new-address@example.com"])
            )
        )
    )
    assert [m for m in sent if "download" in m.subject.lower()] == []


@pytest.mark.parametrize("one_device", [False, True])
async def test_a_sign_in_that_is_revoked_while_the_download_waits_gets_no_file(
    async_client: httpx.AsyncClient, db_async: AsyncSession, one_device: bool
) -> None:
    """A password change on another device and "sign out this device" only set
    ``revoked_at``: the waiting request is refused all the same."""
    user = await make_user(db_async)
    user_id, address = user.id, user.email
    headers = await _headers(db_async, user)
    async with async_session_factory() as other:
        await other.execute(select(User.id).where(User.id == user_id).with_for_update())
        ended = update(AuthSession).where(AuthSession.user_id == user_id)
        if one_device:
            ended = ended.where(AuthSession.revoked_at.is_(None))
        await other.execute(ended.values(revoked_at=utc_now()))
        request = asyncio.create_task(
            async_client.post(EXPORT, json={"format": "json"}, headers=headers)
        )
        await wait_until_blocked()
        assert not request.done()
        await other.commit()
        response = await asyncio.wait_for(request, timeout=10)
    assert response.status_code == 403
    assert response.json()["code"] == "recent_sign_in_required"
    assert "sections" not in response.text
    db_async.expire_all()
    assert (
        list(
            await db_async.scalars(
                select(AuditEntry).where(AuditEntry.record_type == "personal_export")
            )
        )
        == []
    )
    sent = list(
        await db_async.scalars(
            select(OutboundEmail).where(OutboundEmail.to_email == address)
        )
    )
    assert [m for m in sent if "download" in m.subject.lower()] == []


async def test_a_download_with_a_live_sign_in_is_still_made_after_the_lock(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    person = await seed_person(db_async)
    user = await db_async.get(User, person.user_id)
    assert user is not None
    headers = await _headers(db_async, user)
    response = await async_client.post(EXPORT, json={"format": "json"}, headers=headers)
    assert response.status_code == 200


async def test_a_row_removed_between_two_pages_does_not_hide_another(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    thread = Thread(kind="group")
    user = await make_user(db_async)
    user_id = user.id
    db_async.add(thread)
    await db_async.flush()
    now = utc_now()
    rows = [
        Message(
            thread_id=thread.id,
            author_id=user_id,
            body=f"page-{i}",
            sent_at=now + timedelta(seconds=i),
        )
        for i in range(6)
    ]
    db_async.add_all(rows)
    await db_async.commit()
    first_id = rows[0].id

    removed = False

    async def remove_the_first() -> None:
        nonlocal removed
        if removed:
            return
        removed = True
        async with async_session_factory() as other:
            await other.execute(delete(Message).where(Message.id == first_id))
            await other.commit()

    # After the first page is read, another request removes the oldest row. Each page
    # may be a new query (an offset) or a fetch from one cursor: both are watched.
    original_execute = db_async.execute
    original_stream = db_async.stream

    async def execute(*args: Any, **kwargs: Any) -> Any:
        result = await original_execute(*args, **kwargs)
        await remove_the_first()
        return result

    async def stream(*args: Any, **kwargs: Any) -> Any:
        result = await original_stream(*args, **kwargs)
        return _AfterFirstPage(result, remove_the_first)

    monkeypatch.setattr(db_async, "execute", execute)
    monkeypatch.setattr(db_async, "stream", stream)
    found = await personal_data.read_pages(
        db_async,
        select(Message.body)
        .where(Message.author_id == user_id)
        .order_by(Message.sent_at, Message.id),
        page_size=2,
    )
    assert removed
    assert [r.body for r in found] == [f"page-{i}" for i in range(6)]


class _AfterFirstPage:
    """A streamed result that runs ``after`` once its first page is handed out."""

    def __init__(self, result: Any, after: Any) -> None:
        self._result = result
        self._after = after

    async def partitions(self, size: int) -> AsyncIterator[Any]:
        first = True
        async for page in self._result.partitions(size):
            yield page
            if first:
                first = False
                await self._after()


async def test_a_request_the_business_has_not_accepted_owes_nothing_yet(
    db_async: AsyncSession,
) -> None:
    user_id, b = await _account_with_business(db_async)
    await _row(db_async, b, "link_account", LINK_AT)
    for reference, status, after_acceptance, accepted_at in (
        ("REF-WAITING", "pending", True, None),
        ("REF-ACCEPTED", "pending_payment", True, AFTER),
        ("REF-DIRECT", "pending", False, None),
        ("REF-DECLINED", "cancelled", True, None),
        ("REF-CANCELLED", "cancelled", True, AFTER),
    ):
        b.count += 1
        starts = AFTER + timedelta(days=30 + b.count)
        db_async.add(
            Booking(
                organisation_id=b.org_id,
                provider_id=b.provider_id,
                service_id=b.service_id,
                customer_id=b.customer_id,
                starts_at=starts,
                ends_at=starts + timedelta(minutes=30),
                blocked_from=starts,
                blocked_until=starts + timedelta(minutes=30),
                currency="XCD",
                reference=reference,
                status=status,
                pay_after_acceptance=after_acceptance,
                accepted_at=accepted_at,
                cancelled_at=AFTER + timedelta(minutes=15)
                if status == "cancelled"
                else None,
                price_minor=10000,
                deposit_minor=2500,
                created_at=AFTER,
            )
        )
    await db_async.commit()
    made, dump = await _file_of(db_async, user_id)
    by_reference = {r["reference"]: r for r in _rows(made, "bookings")}
    waiting = by_reference["REF-WAITING"]
    assert waiting["deposit_due_online"] is None
    assert waiting["deposit_due_once_accepted"] == "25.00 XCD"
    declined = by_reference["REF-DECLINED"]
    assert declined["deposit_due_online"] is None
    assert declined["deposit_due_once_accepted"] is None
    for reference in ("REF-ACCEPTED", "REF-DIRECT", "REF-CANCELLED"):
        row = by_reference[reference]
        assert row["deposit_due_online"] == "25.00 XCD"
        assert row["deposit_due_once_accepted"] is None
    assert json.loads(dump)


async def test_the_account_s_contacts_are_read_once_for_a_download(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    from src.auth import personal_export
    from src.contacts import link_history

    user_id, b = await _account_with_business(db_async)
    await _row(db_async, b, "link_account", LINK_AT)
    await db_async.commit()
    reads = 0
    original = link_history.read_pages

    async def counted(*args: Any, **kwargs: Any) -> Any:
        nonlocal reads
        reads += 1
        return await original(*args, **kwargs)

    monkeypatch.setattr(link_history, "read_pages", counted)
    await personal_export.build_export(db_async, user_id=user_id)
    assert reads == 1


async def test_the_lists_name_what_the_employer_and_the_organisation_keep() -> None:
    from src.auth.personal_export import NOT_INCLUDED

    said = json.dumps(NOT_INCLUDED)
    for words in (
        "read-and-sign receipts",
        "staff training",
        "the operations log",
        "visitor passes",
        "the runs you drove",
        "incident reports",
        "safety cases",
        "the hazard register",
        "Safety reports sent without signing in",
        "Your name can be in them because of the work, a key or a signature.",
        "with the reason given for each",
    ):
        assert words in said, words
    assert "not as your own data" not in said
