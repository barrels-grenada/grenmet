"""Account link rules in the contacts service (ADR-0058, follow-ups of #1383 / #1384).

The link re-reads the account's email and verification under its row lock, so an
address the person no longer holds cannot link. Unlink and link write value-free
audit rows with no actor, and a merge names the person who merged.
"""

import uuid
from datetime import timedelta

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.auth.models import User
from src.contacts import service
from src.contacts.exceptions import ContactMergeError
from src.contacts.models import Contact
from src.notifications.models import OutboundEmail, OutboundEmailStatus
from src.organisations.models import MembershipRole
from src.pagination import PaginationParams
from src.utils.datetime import utc_now
from tests.factories import make_user
from tests.organisations.support import make_org


def _address(prefix: str) -> str:
    return f"{prefix}-{uuid.uuid4().hex[:8]}@example.com"


async def _org_id(db: AsyncSession) -> str:
    owner = await make_user(db)
    org = await make_org(
        db,
        f"Link {uuid.uuid4().hex[:6]}",
        members=((owner, MembershipRole.OWNER),),
        apps=("contacts",),
    )
    return org.id


async def _audit(db: AsyncSession, contact_id: str) -> list[AuditEntry]:
    return list(
        (
            await db.scalars(
                select(AuditEntry)
                .where(
                    AuditEntry.record_type == "contact",
                    AuditEntry.record_id == contact_id,
                )
                .order_by(AuditEntry.created_at, AuditEntry.id)
            )
        ).all()
    )


async def test_a_link_uses_the_address_the_account_holds_now(db_async: AsyncSession):
    """A booking that loaded the payer before an email change must not link on the
    old address: the account's current email, read under its lock, decides."""
    org_id = await _org_id(db_async)
    old = _address("before")
    new = _address("after")
    account = await make_user(db_async, email=old)
    account.email = new
    await db_async.commit()
    contact = await service.upsert_contact(
        db_async, org_id, email=old, source="bookings"
    )

    linked = await service.link_verified_account(
        db_async, contact, booking_email=old, user_id=account.id
    )

    assert linked is False
    assert contact.user_id is None


async def test_a_link_follows_the_current_address_and_verification(
    db_async: AsyncSession,
):
    org_id = await _org_id(db_async)
    email = _address("current")
    account = await make_user(db_async, email=email)
    contact = await service.upsert_contact(
        db_async, org_id, email=email, source="bookings"
    )
    assert await service.link_verified_account(
        db_async, contact, booking_email=email, user_id=account.id
    )

    unverified_email = _address("unverified")
    unverified = await make_user(db_async, email=unverified_email, verified=False)
    other = await service.upsert_contact(
        db_async, org_id, email=unverified_email, source="bookings"
    )
    linked = await service.link_verified_account(
        db_async, other, booking_email=unverified_email, user_id=unverified.id
    )
    assert linked is False
    assert other.user_id is None


async def test_an_already_linked_contact_is_never_relinked(db_async: AsyncSession):
    """A contact keeps its first link. A repeat booking, including a replay by the
    same account, returns False without touching the link (no relink)."""
    org_id = await _org_id(db_async)
    email = _address("first")
    first = await make_user(db_async, email=email)
    contact = await service.upsert_contact(
        db_async, org_id, email=email, source="bookings"
    )
    assert await service.link_verified_account(
        db_async, contact, booking_email=email, user_id=first.id
    )

    linked = await service.link_verified_account(
        db_async, contact, booking_email=email, user_id=first.id
    )

    assert linked is False
    assert contact.user_id == first.id


async def test_link_and_unlink_write_value_free_rows_with_no_actor(
    db_async: AsyncSession,
):
    org_id = await _org_id(db_async)
    email = _address("audit")
    account = await make_user(db_async, email=email)
    contact = await service.upsert_contact(
        db_async, org_id, email=email, source="bookings"
    )
    await service.link_verified_account(
        db_async, contact, booking_email=email, user_id=account.id
    )

    cleared = await service.unlink_account(db_async, account.id)
    await db_async.commit()

    assert cleared == 1
    rows = [
        row
        for row in await _audit(db_async, contact.id)
        if row.action in {"link_account", "unlink_account"}
    ]
    assert [row.action for row in rows] == ["link_account", "unlink_account"]
    assert all(row.actor_user_id is None for row in rows)
    text = repr([row.changes for row in rows])
    assert str(account.id) not in text
    assert email not in text


async def test_unlink_clears_every_link_of_the_account_only(db_async: AsyncSession):
    org_one = await _org_id(db_async)
    org_two = await _org_id(db_async)
    email = _address("two-orgs")
    account = await make_user(db_async, email=email)
    other = await make_user(db_async, email=_address("someone-else"))
    first = await service.upsert_contact(
        db_async, org_one, email=email, source="bookings"
    )
    second = await service.upsert_contact(
        db_async, org_two, email=email, source="bookings"
    )
    bystander = await service.upsert_contact(
        db_async, org_two, email=other.email, source="bookings"
    )
    await service.link_verified_account(
        db_async, first, booking_email=email, user_id=account.id
    )
    await service.link_verified_account(
        db_async, second, booking_email=email, user_id=account.id
    )
    await service.link_verified_account(
        db_async, bystander, booking_email=other.email, user_id=other.id
    )

    cleared = await service.unlink_account(db_async, account.id)
    await db_async.commit()

    assert cleared == 2
    assert await db_async.get(Contact, first.id) is not None
    assert (await db_async.get(Contact, first.id)).user_id is None
    assert (await db_async.get(Contact, second.id)).user_id is None
    assert (await db_async.get(Contact, bystander.id)).user_id == other.id


async def test_unlink_with_nothing_linked_writes_nothing(db_async: AsyncSession):
    account = await make_user(db_async, email=_address("unlinked"))

    assert await service.unlink_account(db_async, account.id) == 0


EARLIER = ("a deleted account", "an account that moved", "an erased account")


async def _held_once(
    db: AsyncSession, org_id: str, earlier: str
) -> tuple[Contact, User, str]:
    """A contact with details, the account that held it, and the address both let go."""
    email = _address("shared")
    first = await make_user(db, email=email)
    contact = await service.upsert_contact(
        db,
        org_id,
        email=email,
        name="First Person",
        phone="+14735550161",
        source="bookings",
    )
    assert await service.link_verified_account(
        db, contact, booking_email=email, user_id=first.id
    )
    if earlier == "an erased account":
        # Erased, and then the address was typed again by somebody without an account.
        await service.erase_contact(db, contact)
        await service.upsert_contact(
            db, org_id, email=email, name="First Person", source="bookings"
        )
    else:
        await service.unlink_account(
            db, first.id, account_deleted=earlier == "a deleted account"
        )
    first.email = _address("elsewhere")
    await db.commit()
    return contact, first, email


@pytest.mark.parametrize("earlier", EARLIER)
async def test_a_contact_belongs_to_one_account(db_async: AsyncSession, earlier: str):
    org_id = await _org_id(db_async)
    contact, _, email = await _held_once(db_async, org_id, earlier)
    second = await make_user(db_async, email=email)

    linked = await service.link_verified_account(
        db_async, contact, booking_email=email, user_id=second.id
    )

    assert linked is False
    assert contact.user_id is None


@pytest.mark.parametrize("earlier", EARLIER)
async def test_an_account_starts_a_contact_of_its_own(
    db_async: AsyncSession, earlier: str
):
    """The business keeps the first contact with its address to read. Mail and later
    bookings go to the second one."""
    org_id = await _org_id(db_async)
    contact, _, email = await _held_once(db_async, org_id, earlier)
    second = await make_user(db_async, email=email)

    await service.start_own_record(db_async, org_id, account=second, email=email)
    own = await service.upsert_contact(
        db_async, org_id, email=email, name="Second Person", source="bookings"
    )
    assert await service.link_verified_account(
        db_async, own, booking_email=email, user_id=second.id
    )
    await db_async.commit()

    assert own.id != contact.id
    assert (own.name, own.phone, own.mail_address) == ("Second Person", None, email)
    assert (contact.name, contact.user_id) == ("First Person", None)
    assert (contact.email, contact.mail_address) == (email, None)
    found, _ = await service.list_contacts(
        db_async,
        organisation_id=org_id,
        q=email.upper(),
        include_erased=False,
        pagination=PaginationParams(page=1, size=10),
    )
    assert {row.id: row.gets_mail for row in found} == {contact.id: False, own.id: True}
    [released] = [
        row
        for row in await _audit(db_async, contact.id)
        if row.action == "release_address"
    ]
    assert released.actor_user_id is None
    assert email not in str(released.changes)


async def test_the_same_account_comes_back_to_its_contact(db_async: AsyncSession):
    """The address was changed and changed back, and is verified again."""
    org_id = await _org_id(db_async)
    contact, first, email = await _held_once(db_async, org_id, "an account that moved")
    first.email = email
    await db_async.commit()

    await service.start_own_record(db_async, org_id, account=first, email=email)
    assert contact.mail_address == email
    assert await service.link_verified_account(
        db_async, contact, booking_email=email, user_id=first.id
    )
    assert contact.user_id == first.id


@pytest.mark.parametrize("case", ["not verified", "another address", "linked"])
async def test_a_contact_keeps_its_address_without_need(
    db_async: AsyncSession, case: str
):
    org_id = await _org_id(db_async)
    contact, first, email = await _held_once(db_async, org_id, "an account that moved")
    second = await make_user(
        db_async,
        email=_address("other") if case == "another address" else email,
        verified=case != "not verified",
    )
    if case == "linked":
        contact.user_id = first.id
    await db_async.commit()

    await service.start_own_record(db_async, org_id, account=second, email=email)

    assert contact.mail_address == email


async def test_a_merge_keeps_an_address_to_read(db_async: AsyncSession):
    """Two contacts of one person: a walk-in without an address, and one whose address
    is another contact's now."""
    org_id = await _org_id(db_async)
    contact, _, email = await _held_once(db_async, org_id, "an account that moved")
    contact.email_hash = contact.email_variant_hash = None
    walk_in = await service.create_without_email(
        db_async, org_id, name="First Person", source="events"
    )
    await db_async.commit()
    owner = await make_user(db_async, superuser=True)

    kept = await service.merge_contacts(
        db_async, owner, contact.id, walk_in.id, organisation_id=org_id
    )

    assert (kept.id, kept.email, kept.mail_address) == (contact.id, email, None)


async def test_two_accounts_contacts_are_not_merged(db_async: AsyncSession):
    """One came back after an erasure, the other is linked. Merged with a contact of nobody,
    the mark of the erased account stays."""
    org_id = await _org_id(db_async)
    contact, _, email = await _held_once(db_async, org_id, "an erased account")
    second = await make_user(db_async, email=email)
    await service.start_own_record(db_async, org_id, account=second, email=email)
    own = await service.upsert_contact(db_async, org_id, email=email, source="bookings")
    assert await service.link_verified_account(
        db_async, own, booking_email=email, user_id=second.id
    )
    walk_in = await service.create_without_email(
        db_async, org_id, name="First Person", source="events"
    )
    await db_async.commit()
    owner = await make_user(db_async, superuser=True)

    for keep, drop in ((own, contact), (contact, own)):
        with pytest.raises(ContactMergeError, match="different accounts"):
            await service.merge_contacts(
                db_async, owner, keep.id, drop.id, organisation_id=org_id
            )
    mark = contact.erased_account_hash
    assert mark is not None
    kept = await service.merge_contacts(
        db_async, owner, walk_in.id, contact.id, organisation_id=org_id
    )
    assert kept.erased_account_hash == mark


@pytest.mark.parametrize("merged", [False, True])
async def test_an_erasure_clears_the_mail_up_to_the_day_the_address_was_given_up(
    db_async: AsyncSession, merged: bool
):
    """Also when the other contact is merged with an older one, which moves its start, and
    when a contact without an address took this one in."""
    org_id = await _org_id(db_async)
    contact, first, email = await _held_once(db_async, org_id, "an account that moved")
    second = await make_user(db_async, email=email)
    mails = {
        when: OutboundEmail(
            to_email=email,
            subject=when,
            template="card",
            props={},
            transactional=True,
            status=OutboundEmailStatus.SENT.value,
            attempts=1,
            created_at=utc_now() + timedelta(days=-1 if when == "before" else 1),
            organisation_id=org_id,
        )
        for when in ("before", "after")
    }
    db_async.add_all(mails.values())
    await service.start_own_record(db_async, org_id, account=second, email=email)
    own = await service.upsert_contact(db_async, org_id, email=email, source="bookings")
    own.created_at = utc_now() - timedelta(days=30)
    if merged:
        walk_in = await service.create_without_email(
            db_async, org_id, name="First Person", source="events"
        )
        owner = await make_user(db_async, superuser=True)
        contact = await service.merge_contacts(
            db_async, owner, walk_in.id, contact.id, organisation_id=org_id
        )
        assert contact.id == walk_in.id
    await db_async.commit()

    assert await service.erase_account_contacts(db_async, first.id) == 1
    await db_async.commit()

    assert contact.erased_at is not None
    assert own.mail_address == email
    assert mails["before"].to_email != email
    assert mails["after"].to_email == email
