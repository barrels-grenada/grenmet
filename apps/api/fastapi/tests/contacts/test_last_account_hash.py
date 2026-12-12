"""An email change keeps a keyed account hash on the contact for a later erasure (#2297)."""

import uuid

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.contacts import service as contacts_service
from src.contacts.schemas import ContactDetailPublic, ContactPublic
from src.utils.email_hash import hash_account_id
from tests.factories import make_user
from tests.organisations.support import make_org


async def _linked(db_async: AsyncSession):
    org = (await make_org(db_async, f"Last {uuid.uuid4().hex[:6]}")).id
    buyer = await make_user(db_async)
    contact = await contacts_service.upsert_contact(
        db_async, org, email=buyer.email, source="bookings"
    )
    contact.user_id = buyer.id
    await db_async.commit()
    return org, buyer, contact


@pytest.mark.asyncio
async def test_an_email_change_unlink_keeps_only_a_keyed_hash(
    db_async: AsyncSession,
) -> None:
    _, buyer, contact = await _linked(db_async)
    await contacts_service.unlink_account(db_async, buyer.id)
    await db_async.commit()
    assert contact.user_id is None
    assert contact.former_user_id is None
    assert contact.last_account_hash == hash_account_id(buyer.id)
    assert str(buyer.id) not in contact.last_account_hash


@pytest.mark.asyncio
async def test_an_account_deletion_unlink_keeps_no_hash(
    db_async: AsyncSession,
) -> None:
    _, buyer, contact = await _linked(db_async)
    await contacts_service.unlink_account(db_async, buyer.id, account_deleted=True)
    await db_async.commit()
    assert contact.last_account_hash is None
    assert contact.former_user_id == buyer.id


@pytest.mark.asyncio
async def test_erasing_after_an_email_change_stores_the_erased_hash(
    db_async: AsyncSession,
) -> None:
    _, buyer, contact = await _linked(db_async)
    await contacts_service.unlink_account(db_async, buyer.id)
    await db_async.commit()
    await contacts_service.erase_contact(db_async, contact)
    await db_async.commit()
    assert contact.erased_account_hash == hash_account_id(buyer.id)
    assert contact.last_account_hash is None


def test_no_response_schema_carries_the_hash() -> None:
    for schema in (ContactPublic, ContactDetailPublic):
        assert "last_account_hash" not in schema.model_fields
        assert "erased_account_hash" not in schema.model_fields


def test_the_audit_trail_excludes_the_hash() -> None:
    from src.audit import registry
    from src.contacts import audit as contact_audit
    from src.contacts.models import Contact

    contact_audit.register()
    tracked = registry.tracked(Contact)
    assert tracked is not None
    assert "last_account_hash" in tracked.exclude


async def _two(db_async: AsyncSession, first: str | None, second: str | None):
    org = (await make_org(db_async, f"Merge {uuid.uuid4().hex[:6]}")).id
    actor = await make_user(db_async)
    keep = await contacts_service.upsert_contact(
        db_async, org, email=f"k-{uuid.uuid4().hex[:8]}@example.com", source="x"
    )
    drop = await contacts_service.upsert_contact(
        db_async, org, email=f"d-{uuid.uuid4().hex[:8]}@example.com", source="x"
    )
    keep.last_account_hash, drop.last_account_hash = first, second
    await db_async.commit()
    return org, actor, keep, drop


@pytest.mark.asyncio
async def test_merging_different_account_hashes_is_refused(
    db_async: AsyncSession,
) -> None:
    from src.contacts.exceptions import ContactMergeError

    org, actor, keep, drop = await _two(db_async, "a" * 64, "b" * 64)
    with pytest.raises(ContactMergeError):
        await contacts_service.merge_contacts(
            db_async, actor, keep.id, drop.id, organisation_id=org
        )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("first", "second"),
    [(None, "b" * 64), ("a" * 64, None), ("c" * 64, "c" * 64)],
)
async def test_merging_one_or_equal_account_hashes_keeps_it(
    db_async: AsyncSession, first: str | None, second: str | None
) -> None:
    org, actor, keep, drop = await _two(db_async, first, second)
    merged = await contacts_service.merge_contacts(
        db_async, actor, keep.id, drop.id, organisation_id=org
    )
    await db_async.commit()
    assert merged.last_account_hash == (first or second)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("hash_of", "refused"), [("other", True), ("same", False), (None, False)]
)
async def test_merging_a_hash_beside_a_live_link(
    db_async: AsyncSession, hash_of: str | None, refused: bool
) -> None:
    from src.contacts.exceptions import ContactMergeError

    org, actor, keep, drop = await _two(db_async, None, None)
    live = await make_user(db_async)
    drop.user_id = live.id
    if hash_of == "other":
        keep.last_account_hash = hash_account_id(uuid.uuid4())
    elif hash_of == "same":
        keep.last_account_hash = hash_account_id(live.id)
    await db_async.commit()
    if refused:
        with pytest.raises(ContactMergeError):
            await contacts_service.merge_contacts(
                db_async, actor, keep.id, drop.id, organisation_id=org
            )
    else:
        merged = await contacts_service.merge_contacts(
            db_async, actor, keep.id, drop.id, organisation_id=org
        )
        assert merged.user_id == live.id


@pytest.mark.asyncio
async def test_an_account_erase_reaches_a_contact_unlinked_by_an_email_change(
    db_async: AsyncSession,
) -> None:
    _, buyer, contact = await _linked(db_async)
    await contacts_service.unlink_account(db_async, buyer.id)
    await db_async.commit()
    _other_org, _, other = await _linked(db_async)
    await contacts_service.unlink_account(
        db_async, (await make_user(db_async)).id
    )  # a different account: touches nothing here
    other.last_account_hash = hash_account_id(uuid.uuid4())
    await db_async.commit()

    erased = await contacts_service.erase_account_contacts(db_async, buyer.id)
    await db_async.commit()

    assert erased == 1
    assert contact.erased_at is not None
    assert contact.email is None
    assert contact.erased_account_hash == hash_account_id(buyer.id)
    assert other.erased_at is None


@pytest.mark.asyncio
async def test_an_account_erase_leaves_a_contact_another_account_linked_since(
    db_async: AsyncSession,
) -> None:
    _, first, contact = await _linked(db_async)
    await contacts_service.unlink_account(db_async, first.id)
    second = await make_user(db_async)
    contact.user_id = second.id
    await db_async.commit()

    erased = await contacts_service.erase_account_contacts(db_async, first.id)
    await db_async.commit()

    assert erased == 0
    assert contact.erased_at is None
    assert contact.user_id == second.id
    assert contact.email is not None
    assert contact.last_account_hash == hash_account_id(first.id)


@pytest.mark.asyncio
async def test_an_account_erase_leaves_a_contact_a_deleted_account_kept(
    db_async: AsyncSession,
) -> None:
    _, first, contact = await _linked(db_async)
    await contacts_service.unlink_account(db_async, first.id)
    second = await make_user(db_async)
    contact.user_id = second.id
    await db_async.commit()
    # The second account is deleted and keeps its contacts: a handle stays.
    await contacts_service.unlink_account(db_async, second.id, account_deleted=True)
    await db_async.commit()
    assert contact.former_user_id == second.id

    erased = await contacts_service.erase_account_contacts(db_async, first.id)
    await db_async.commit()

    assert erased == 0
    assert contact.erased_at is None
    assert contact.email is not None
