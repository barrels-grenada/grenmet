"""A contact merge never drops a deleted account's handle silently (#2092).

``former_user_id`` is one column, and an erasure request for that account reaches a
contact only through it. A merge that would discard a handle (two different handles,
or a handle beside a live link) is refused, so the handle is never lost quietly. A
merge into an unlinked kept contact still carries the handle over.
"""

import uuid

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.contacts import service as contacts_service
from src.contacts.exceptions import ContactErasedError, ContactMergeError
from src.contacts.models import Contact
from tests.factories import make_user
from tests.organisations.support import make_org


async def _contact(db: AsyncSession, org_id: str, **fields: object) -> Contact:
    contact = await contacts_service.upsert_contact(
        db, org_id, email=f"m-{uuid.uuid4().hex[:8]}@example.com", source="bookings"
    )
    for key, value in fields.items():
        setattr(contact, key, value)
    await db.flush()
    return contact


@pytest.mark.asyncio
async def test_a_merge_refuses_two_different_former_handles(
    db_async: AsyncSession,
) -> None:
    org = (await make_org(db_async, f"Merge {uuid.uuid4().hex[:6]}")).id
    actor = await make_user(db_async)
    keep = await _contact(db_async, org, former_user_id=uuid.uuid4())
    drop = await _contact(db_async, org, former_user_id=uuid.uuid4())
    keep_id, drop_id = keep.id, drop.id
    keep_handle, drop_handle = keep.former_user_id, drop.former_user_id
    await db_async.commit()

    with pytest.raises(
        ContactMergeError, match="Erase the contact whose details"
    ) as refusal:
        await contacts_service.merge_contacts(
            db_async, actor, str(keep_id), str(drop_id), organisation_id=org
        )
    assert "then merge" not in str(refusal.value)
    await db_async.rollback()

    refreshed = await db_async.get(Contact, keep_id)
    still_there = await db_async.get(Contact, drop_id)
    assert still_there is not None
    assert refreshed is not None
    assert (refreshed.former_user_id, still_there.former_user_id) == (
        keep_handle,
        drop_handle,
    )

    # The recovery the message gives: erase the unwanted contact, keep the other.
    await contacts_service.erase_contact(db_async, still_there)
    await db_async.commit()
    kept = await db_async.get(Contact, keep_id)
    assert kept is not None
    assert kept.erased_at is None
    assert kept.former_user_id == keep_handle
    # A merge after that erasure is refused, which is why the message says not to merge.
    with pytest.raises(ContactErasedError):
        await contacts_service.merge_contacts(
            db_async, actor, str(keep_id), str(drop_id), organisation_id=org
        )


@pytest.mark.asyncio
async def test_a_merge_refuses_a_former_handle_beside_a_live_link(
    db_async: AsyncSession,
) -> None:
    org = (await make_org(db_async, f"Merge {uuid.uuid4().hex[:6]}")).id
    actor = await make_user(db_async)
    keep = await _contact(db_async, org, user_id=uuid.uuid4())
    drop = await _contact(db_async, org, former_user_id=uuid.uuid4())
    keep_id, drop_id = keep.id, drop.id
    await db_async.commit()

    with pytest.raises(ContactMergeError, match="Erase the contact kept") as refusal:
        await contacts_service.merge_contacts(
            db_async, actor, str(keep_id), str(drop_id), organisation_id=org
        )
    assert "then merge" not in str(refusal.value)
    await db_async.rollback()

    still_there = await db_async.get(Contact, drop_id)
    assert still_there is not None
    assert still_there.former_user_id is not None

    # The recovery the message gives: erase the deleted-account contact, keep the
    # live-linked one as it is.
    await contacts_service.erase_contact(db_async, still_there)
    await db_async.commit()
    live = await db_async.get(Contact, keep_id)
    assert live is not None
    assert live.erased_at is None
    assert live.user_id is not None


@pytest.mark.asyncio
async def test_a_merge_into_an_unlinked_contact_carries_the_handle(
    db_async: AsyncSession,
) -> None:
    org = (await make_org(db_async, f"Merge {uuid.uuid4().hex[:6]}")).id
    actor = await make_user(db_async)
    handle = uuid.uuid4()
    keep = await _contact(db_async, org)
    drop = await _contact(db_async, org, former_user_id=handle)
    keep_id, drop_id = keep.id, drop.id
    await db_async.commit()

    merged = await contacts_service.merge_contacts(
        db_async, actor, str(keep_id), str(drop_id), organisation_id=org
    )
    await db_async.commit()

    assert merged.former_user_id == handle


@pytest.mark.asyncio
async def test_a_former_handle_is_never_beside_an_account_link(
    db_async: AsyncSession,
) -> None:
    """The contact of a deleted account keeps its handle and is not linked to a later
    account with the same email (#2092)."""
    org = (await make_org(db_async, f"Relink {uuid.uuid4().hex[:6]}")).id
    buyer = await make_user(db_async)
    contact = await contacts_service.upsert_contact(
        db_async, org, email=buyer.email, source="bookings"
    )
    handle = contact.former_user_id = uuid.uuid4()
    await db_async.commit()

    linked = await contacts_service.link_verified_account(
        db_async, contact, booking_email=buyer.email, user_id=buyer.id
    )
    await db_async.commit()

    assert linked is False
    assert contact.user_id is None
    assert contact.former_user_id == handle
