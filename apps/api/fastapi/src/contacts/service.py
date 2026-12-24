"""Organisation contact book (ADR-0028).

Functions flush and never commit; the caller owns the transaction. Other
domains call ``upsert_contact`` / ``find_by_email`` / ``set_consent``. People are
matched on the exact email hash only; ``merge_contacts`` is the one explicit way
to join two records. Logs never carry addresses, names or phone numbers.
"""

import logging
import uuid
from collections.abc import Iterator, Mapping, Sequence
from contextlib import contextmanager
from datetime import datetime
from enum import Enum
from typing import Any

from sqlalchemy import ColumnElement, and_, func, or_, select, update
from sqlalchemy.exc import IntegrityError, InvalidRequestError
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import service as audit_service
from src.audit.listener import ACTOR_KEY
from src.audit.models import AuditEntry
from src.auth.email_verification import is_email_verified, require_verified_email
from src.auth.models import User
from src.pagination import PaginationParams
from src.utils.datetime import utc_now
from src.utils.email_hash import (
    hash_account_id,
    hash_email,
    hash_email_variant,
    normalise_email,
)
from src.webhooks_out import service as webhook_service

from . import references
from .audit import SUBJECT
from .exceptions import ContactErasedError, ContactMergeError, ContactNotFoundError
from .models import ConsentPurpose, Contact, ContactConsent

logger = logging.getLogger(__name__)

ERASURE_SOURCE = "erasure"
MANUAL_SOURCE = "manual"


async def get_contact(
    session: AsyncSession, organisation_id: str, contact_id: str
) -> Contact:
    """The contact, only if it belongs to ``organisation_id`` (else 404)."""
    contact = await session.scalar(
        select(Contact).where(
            Contact.id == contact_id, Contact.organisation_id == organisation_id
        )
    )
    if contact is None:
        raise ContactNotFoundError
    return contact


async def find_by_email(
    session: AsyncSession, organisation_id: str, email: str, *, lock: bool = False
) -> Contact | None:
    """Exact email-hash lookup within one organisation (erased contacts included).

    ``lock`` takes the row ``FOR UPDATE`` and re-reads it from the database, so a
    caller that decides on what it read (the event backfill) holds the contact
    until its transaction ends; an erase of that contact waits for it.
    """
    query = select(Contact).where(
        Contact.organisation_id == organisation_id,
        Contact.email_hash == hash_email(email),
    )
    if lock:
        query = query.with_for_update().execution_options(populate_existing=True)
    found: Contact | None = await session.scalar(query)
    return found


async def is_known_address(
    session: AsyncSession, organisation_id: str, email: str
) -> bool:
    """True when ``email`` is a contact of this organisation, or may be its mailbox.

    Matches the exact email hash, or the variant hash (``email_variant_hash``), so
    ``victim+x@gmail.com`` and ``vic.tim@gmail.com`` count as ``victim@gmail.com``.
    This is the only use of the variant hash. It is read-only, runs one SQL query
    scoped to ``organisation_id``, and includes erased contacts. Over-matching is
    deliberate: a provider that treats ``+`` as a real character may see a new
    address counted as known, which costs its owner one emailed code.
    Under-matching would leave the look-alike hole open.

    An erased contact keeps only its exact ``email_hash`` tombstone (erasure clears
    ``email_variant_hash``), so it matches on its exact address alone.
    """
    found = await session.scalar(
        select(Contact.id)
        .where(
            Contact.organisation_id == organisation_id,
            or_(
                Contact.email_hash == hash_email(email),
                Contact.email_variant_hash == hash_email_variant(email),
            ),
        )
        .limit(1)
    )
    return found is not None


async def current_consents(
    session: AsyncSession, contact_id: str
) -> dict[ConsentPurpose, ContactConsent]:
    """Latest decision per purpose; purposes never decided are absent."""
    rows = await session.scalars(
        select(ContactConsent)
        .where(ContactConsent.contact_id == contact_id)
        .distinct(ContactConsent.purpose)
        .order_by(
            ContactConsent.purpose,
            ContactConsent.recorded_at.desc(),
            ContactConsent.id.desc(),
        )
    )
    return {ConsentPurpose(row.purpose): row for row in rows}


async def consent_history(
    session: AsyncSession, contact_id: str
) -> Sequence[ContactConsent]:
    result = await session.scalars(
        select(ContactConsent)
        .where(ContactConsent.contact_id == contact_id)
        .order_by(ContactConsent.recorded_at, ContactConsent.id)
    )
    return result.all()


async def set_consent(
    session: AsyncSession,
    contact: Contact,
    purpose: ConsentPurpose,
    granted: bool,
    *,
    source: str,
) -> ContactConsent:
    """Append a decision; earlier rows are never changed."""
    if contact.erased_at is not None:
        raise ContactErasedError
    now = utc_now()
    row = ContactConsent(
        contact_id=contact.id,
        organisation_id=contact.organisation_id,
        purpose=purpose.value,
        granted=granted,
        source=source,
        granted_at=now if granted else None,
        revoked_at=None if granted else now,
        recorded_at=now,
    )
    session.add(row)
    await session.flush()
    return row


async def _apply_consents(
    session: AsyncSession,
    contact: Contact,
    consents: Mapping[ConsentPurpose, bool],
    source: str,
) -> None:
    current = await current_consents(session, contact.id)
    for purpose, granted in consents.items():
        existing = current.get(purpose)
        if existing is not None and existing.granted == granted:
            continue  # no change, no new history row
        await set_consent(session, contact, purpose, granted, source=source)


async def upsert_contact(
    session: AsyncSession,
    organisation_id: str,
    *,
    email: str,
    name: str | None = None,
    phone: str | None = None,
    source: str,
    consents: Mapping[ConsentPurpose, bool] | None = None,
    revive: bool = True,
) -> Contact:
    """Create the contact for ``email`` or update the existing one.

    Matches the exact email hash only. Existing name and phone are kept when
    set (a form never overwrites curated details); blanks are filled. An erased
    contact that comes back is revived with only what is supplied now and no
    consent carried over. ``revive=False`` returns an erased contact untouched
    instead (no write, no consent), for callers that must not bring a forgotten
    person back, such as a backfill of old orders.
    """
    # The row is locked and re-read before the erased check and every write below,
    # so an erase of this contact either waits for this transaction or has already
    # committed and is seen here. Lock order: account (if any), then contact.
    contact = await find_by_email(session, organisation_id, email, lock=True)
    if contact is None:
        contact = Contact(
            organisation_id=organisation_id,
            email_hash=hash_email(email),
            email_variant_hash=hash_email_variant(email),
            email=email.strip(),
            name=name,
            phone=phone,
            source=source,
        )
        try:
            async with session.begin_nested():
                session.add(contact)
                await session.flush()
        except IntegrityError:
            # A concurrent request created it first; use theirs. The savepoint
            # rollback has already expunged our pending row, so only drop it if
            # it is still here (expunging an absent instance raises).
            if contact in session:
                session.expunge(contact)
            # Run the update path on their row: the insert hit the unique key, so the
            # row is committed and the locked lookup finds it (it fills blanks and
            # honours an erased row like any other existing contact).
            return await upsert_contact(
                session,
                organisation_id,
                email=email,
                name=name,
                phone=phone,
                source=source,
                consents=consents,
                revive=revive,
            )
    elif contact.erased_at is not None and not revive:
        return contact
    else:
        if contact.erased_at is not None:
            contact.erased_at = None
            contact.name = None
            contact.phone = None
            contact.source = source
        contact.email = email.strip()
        contact.email_variant_hash = hash_email_variant(email)
        if name and not contact.name:
            contact.name = name
        if phone and not contact.phone:
            contact.phone = phone
        await session.flush()
    if consents:
        await _apply_consents(session, contact, consents, source)
    return contact


@contextmanager
def system_actor(session: AsyncSession) -> Iterator[None]:
    """Attribute the writes inside to no user, then restore the caller's actor.

    The account link is not a change anyone in the business made, and the actor
    of an audit row is shown to the organisation's readers with their name."""
    previous = session.info.get(ACTOR_KEY)
    audit_service.set_actor(session, None)
    try:
        yield
    finally:
        audit_service.set_actor(session, previous)


async def _record_account_marker(
    session: AsyncSession,
    contact: Contact,
    action: str,
    changes: dict[str, tuple[Any, Any]],
    *,
    at: datetime | None = None,
) -> None:
    """A value-free history row: the account identity itself is never written."""
    await audit_service.record_change(
        session,
        entity_type=SUBJECT,
        entity_id=contact.organisation_id,
        record_type="contact",
        record_id=contact.id,
        action=action,
        changes=changes,
        organisation_id=contact.organisation_id,
        created_at=at,
    )


def take_name_from_linked_account(
    contact: Contact, *, name: str, user_id: uuid.UUID
) -> bool:
    """Rename ``contact`` to the name a verified account typed on its own booking.

    Only for a contact already linked to ``user_id`` (the link itself checked the
    account's verified email), and never for an erased contact. Every other caller
    keeps the stored name (``upsert_contact``). Names are not audited. Returns True
    when the name changed.
    """
    if not name or contact.erased_at is not None or contact.user_id != user_id:
        return False
    if contact.name == name:
        return False
    contact.name = name
    return True


async def lock_account(session: AsyncSession, user_id: uuid.UUID) -> User | None:
    """Lock the account row and return it as it is now. Lock order is account, then
    contact: take this before ``upsert_contact`` when the same transaction will call
    ``link_verified_account`` (``unlink_account`` takes the account first too).

    The row is read again under the lock (``populate_existing``), so a caller that
    loaded the user earlier gets the current email and verification, not a stale
    copy. Callers decide on the returned object, never on an earlier one.
    """
    account: User | None = await session.scalar(
        select(User)
        .where(User.id == user_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    return account


def _accounts_of(contact: Contact) -> set[str]:
    """The accounts that hold or held this contact, as keyed hashes."""
    ids = (contact.user_id, contact.former_user_id)
    marks = (contact.last_account_hash, contact.erased_account_hash)
    return {hash_account_id(i) for i in ids if i is not None} | {
        mark for mark in marks if mark is not None
    }


def _is_another_accounts(contact: Contact, user_id: uuid.UUID) -> bool:
    """Whether a different account holds or held this contact. The marks are those that a
    claim refuses on (``_claim_outcome``): the handle of a deleted account, the hash of one
    that changed its address, and the hash of one whose details were erased."""
    return bool(_accounts_of(contact) - {hash_account_id(user_id)})


#: The audit action of a contact that gave up its address: its time is read again.
RELEASED = "release_address"


async def _record_release(
    session: AsyncSession, contact: Contact, *, at: datetime | None = None
) -> None:
    await _record_account_marker(
        session, contact, RELEASED, {"email": (None, "released")}, at=at
    )


async def start_own_record(
    session: AsyncSession, organisation_id: str, *, account: User | None, email: str
) -> None:
    """Before ``upsert_contact`` for a signed-in person: a contact belongs to one account.

    When the contact under this address is another account's, it stays the business's
    record of that person: name, phone, history, handle and the address to read. It gives
    up only the hash that finds it (``Contact.mail_address`` is empty then), so the upsert
    starts a new contact, and each of the two people is reached by their own erasure.

    Only for the account's own verified address. The caller holds the account
    (``lock_account``) and passes what it read there."""
    if account is None or not is_email_verified(account):
        return
    if normalise_email(account.email) != normalise_email(email):
        return
    contact = await find_by_email(session, organisation_id, email, lock=True)
    if (
        contact is None
        or contact.user_id is not None
        or not _is_another_accounts(contact, account.id)
    ):
        return
    with system_actor(session):
        contact.email_hash = contact.email_variant_hash = None
        await _record_release(session, contact)
        await session.flush()


async def link_verified_account(
    session: AsyncSession,
    contact: Contact,
    *,
    booking_email: str,
    user_id: uuid.UUID,
) -> bool:
    """Link ``contact`` to the account that booked with it (ADR-0058).

    Only when the account's verified email is the booking's email, compared with
    the same normalisation the email hash uses. The account's email and verification
    are read again here under the account's row lock, never taken from the caller:
    a booking that loaded the payer before an email change must not link on the old
    address (#1384). ``unlink_account`` takes the same lock first, so a link and an
    email change cannot interleave. Name and phone never link. A contact that already
    has an account link is left alone, to this account or another (no relink), and so is
    one that another account held before (``start_own_record``). The contact row is locked
    and re-read after the account. Returns True when this call made the link.
    """
    if contact.user_id is not None:
        # Already linked (to this account or another): nothing to decide, so skip the
        # account lock. Taking it here would invert the lock order that
        # ``unlink_account`` relies on for a contact this booking already holds.
        return False
    account = await session.scalar(
        select(User)
        .where(User.id == user_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if account is None or not is_email_verified(account):
        return False
    await session.refresh(contact, with_for_update=True)
    if contact.erased_at is not None or contact.user_id is not None:
        return False
    if normalise_email(account.email) != normalise_email(booking_email):
        return False
    if _is_another_accounts(contact, user_id):
        return False
    with system_actor(session):
        contact.user_id = user_id
        await _record_account_marker(
            session, contact, "link_account", {"account": (None, "linked")}
        )
        await session.flush()
    return True


class ClaimOutcome(str, Enum):
    """What a claim did to one contact. ``REFUSED`` carries no reason on purpose: the
    reasons (another account holds the contact, it was erased, the address changed
    hands) are about other people and must not reach the caller."""

    LINKED = "linked"
    ALREADY_LINKED = "already_linked"
    REFUSED = "refused"


def _claim_outcome(
    contact: Contact, *, email_hash: str, user_id: uuid.UUID
) -> ClaimOutcome | None:
    """How ``contact`` stands for a claim by ``user_id``: ``ALREADY_LINKED``,
    ``REFUSED``, or None when it may be linked. Pure; the caller holds both locks.

    Refused, never merged or relinked: not the verified address (a contact is only
    ever matched on the exact hash), erased, a tombstone of an erased account
    (``erased_account_hash``), unlinked by an email change (``last_account_hash``,
    even this account's own: the address was let go on purpose and only a signed-in
    booking, which proves it again, relinks it), the handle a deleted account left
    (``former_user_id``), or linked to another account."""
    if contact.email_hash != email_hash:
        return ClaimOutcome.REFUSED
    if contact.erased_at is not None or contact.erased_account_hash is not None:
        return ClaimOutcome.REFUSED
    if contact.user_id == user_id:
        return ClaimOutcome.ALREADY_LINKED
    if (
        contact.user_id is not None
        or contact.last_account_hash is not None
        or contact.former_user_id is not None
    ):
        return ClaimOutcome.REFUSED
    return None


async def claim_by_verified_email(
    session: AsyncSession, *, user_id: uuid.UUID, contact_ids: Sequence[str]
) -> dict[str, ClaimOutcome]:
    """Link the named contacts to the account that holds their verified address.

    The claim flow of ADR-0058 (decision 1): the person proves the address by
    holding a verified account email, and a business's contact is theirs only when
    its stored hash equals the hash of that exact address (``hash_email``, the same
    normalisation as ``link_verified_account``). Nothing else matches: not name,
    phone, the variant hash or a booking's typed address. The account's email and
    verification are read again under its row lock (a stale caller object never
    decides, #1384) and ``EmailNotVerifiedError`` is raised if the address is not
    verified. Contacts then lock in id order, the order ``unlink_account`` uses.

    Returns one ``ClaimOutcome`` per requested id; an unknown id, another
    organisation's contact and a contact for someone else's address are all
    ``REFUSED``, indistinguishable. Idempotent: a contact this account already holds
    is ``ALREADY_LINKED`` and changes nothing. Writes value-free ``link_account``
    markers with no actor, like the signed-in booking link. The caller commits.
    """
    account = await lock_account(session, user_id)
    if account is None:
        raise ContactNotFoundError
    require_verified_email(account, "claim past bookings")
    email_hash = hash_email(account.email)
    ids = sorted(set(contact_ids))
    outcomes: dict[str, ClaimOutcome] = dict.fromkeys(ids, ClaimOutcome.REFUSED)
    if not ids:
        return outcomes
    contacts = (
        await session.scalars(
            select(Contact)
            .where(Contact.id.in_(ids))
            .order_by(Contact.id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).all()
    linked = 0
    with system_actor(session):
        for contact in contacts:
            decided = _claim_outcome(contact, email_hash=email_hash, user_id=user_id)
            if decided is not None:
                outcomes[contact.id] = decided
                continue
            contact.user_id = user_id
            await _record_account_marker(
                session,
                contact,
                "link_account",
                {"account": (None, "linked"), "via": (None, "claim")},
            )
            outcomes[contact.id] = ClaimOutcome.LINKED
            linked += 1
        await session.flush()
    if linked:
        logger.info("Contacts claimed by verified email", extra={"count": linked})
    return outcomes


async def unlink_account(
    session: AsyncSession, user_id: uuid.UUID, *, account_deleted: bool = False
) -> int:
    """Clear the account link on every contact of ``user_id``; returns how many.

    ``account_deleted`` keeps a pseudonymous handle (``former_user_id``) so a later
    erasure request still finds the person's contacts (#2007); an email change
    keeps none, because the account lives on.

    Called when the account's email changes or the account is deleted: a link
    earned by an address the person no longer holds must not keep their past
    bookings (ADR-0058). Future bookings relink only on a new verified match.

    The account row is locked first, the order ``link_verified_account`` uses, so a
    link that is committing now either lands before this select or waits for it.
    Contacts lock in id order, so two unlinks cannot deadlock (#1384).
    """
    await session.execute(select(User.id).where(User.id == user_id).with_for_update())
    contacts = (
        await session.scalars(
            select(Contact)
            .where(Contact.user_id == user_id)
            .order_by(Contact.id)
            .with_for_update()
        )
    ).all()
    with system_actor(session):
        for contact in contacts:
            contact.user_id = None
            if account_deleted:
                contact.former_user_id = user_id
            else:
                # The account lives on, so keep only a keyed hash: a later erasure
                # uses it to hide the account's unlinked orders (#2297).
                contact.last_account_hash = hash_account_id(user_id)
            await _record_account_marker(
                session, contact, "unlink_account", {"account": ("linked", "unlinked")}
            )
        await session.flush()
    return len(contacts)


async def create_without_email(
    session: AsyncSession,
    organisation_id: str,
    *,
    name: str | None,
    phone: str | None = None,
    source: str,
) -> Contact:
    """A new contact for someone with no email address (for example a walk-in).

    Never matched or reused: with no address there is nothing safe to match on, so
    each call is a new person (merge them by hand if they turn out to be one)."""
    contact = Contact(
        organisation_id=organisation_id,
        email_hash=None,
        email=None,
        name=name,
        phone=phone,
        source=source,
    )
    session.add(contact)
    await session.flush()
    return contact


async def update_contact(
    session: AsyncSession,
    contact: Contact,
    *,
    actor: User,
    fields: Mapping[str, str | None],
) -> Contact:
    """Change name or phone (the email is the identity and never edited)."""
    if contact.erased_at is not None:
        raise ContactErasedError
    audit_service.set_actor(session, actor.id)
    for key, value in fields.items():
        setattr(contact, key, value)
    await session.flush()
    return contact


async def merge_contacts(
    session: AsyncSession,
    actor: User,
    keep_id: str,
    drop_id: str,
    *,
    organisation_id: str,
) -> Contact:
    """Fold ``drop_id`` into ``keep_id`` (same organisation), audited.

    Consent history moves to the kept contact, whose ``created_at`` becomes the
    earlier of the two; blank name, phone and user link are filled from the
    dropped record. The dropped record is deleted.
    """
    if keep_id == drop_id:
        raise ContactMergeError("A contact cannot be merged into itself")
    keep = await get_contact(session, organisation_id, keep_id)
    drop = await get_contact(session, organisation_id, drop_id)
    # Lock both contacts in id order before any customer row is touched. A notes save
    # and an erase take the contact first, so a merge that took customers first could
    # deadlock with them (#2236). populate_existing re-reads both, so the erased check
    # sees what an erase committed while this merge waited.
    (
        await session.scalars(
            select(Contact)
            .where(Contact.id.in_([keep.id, drop.id]))
            .order_by(Contact.id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).all()
    if keep.erased_at is not None or drop.erased_at is not None:
        raise ContactErasedError
    # One column holds one deleted-account handle, and an erasure request for that
    # account reaches a contact only through it. A merge that would drop a handle
    # (two different handles, or a handle beside a live link) is refused rather than
    # losing it silently (#2092).
    handles = {
        value
        for value in (keep.former_user_id, drop.former_user_id)
        if value is not None
    }
    if len(handles) > 1:
        raise ContactMergeError(
            "Both contacts were kept for different deleted accounts, and one contact "
            "can keep only one of those links. Erase the contact whose details you no "
            "longer need (erasure removes its link) and keep the other contact as it "
            "is. Erased contacts cannot be merged, so do not merge afterwards."
        )
    # Same rule for the email-change hash (#2297): one column holds one, and a later
    # erasure keeps only the survivor, so differing values would show one account's
    # unlinked orders again.
    if (
        keep.last_account_hash is not None
        and drop.last_account_hash is not None
        and keep.last_account_hash != drop.last_account_hash
    ):
        raise ContactMergeError(
            "Both contacts were unlinked from different accounts after an email "
            "change, and one contact can keep only one of those links. Erase the "
            "contact whose details you no longer need and keep the other contact as "
            "it is. Erased contacts cannot be merged, so do not merge afterwards."
        )
    # A hash beside the other contact's live link or deleted-account handle for a
    # different account: erasure would store only the link's hash and lose this one
    # (#2297). The same account on both sides is the same person, so it merges.
    for hashed, other in ((keep, drop), (drop, keep)):
        if hashed.last_account_hash is None:
            continue
        for account in (other.user_id, other.former_user_id):
            if (
                account is not None
                and hash_account_id(account) != hashed.last_account_hash
            ):
                raise ContactMergeError(
                    "One contact was unlinked from an account after an email change "
                    "and the other is linked to a different account. A contact can "
                    "keep only one of those links. Erase the contact whose details "
                    "you no longer need and keep the other contact as it is. Erased "
                    "contacts cannot be merged, so do not merge afterwards."
                )
    if handles and (keep.user_id or drop.user_id) is not None:
        raise ContactMergeError(
            "One contact is kept for a deleted account and the other is linked to a "
            "live account. Keeping both would let that deleted account's erasure reach "
            "the live account's record. Erase the contact kept for the deleted account "
            "(erasure removes its link) and keep the other contact as it is. Erased "
            "contacts cannot be merged, so do not merge afterwards."
        )
    # The mark of an erased account, which the rules above do not read: a contact that
    # came back after an erasure still belongs to that account.
    kept_for, dropped_for = _accounts_of(keep), _accounts_of(drop)
    if kept_for and dropped_for and not kept_for & dropped_for:
        raise ContactMergeError(
            "The two contacts belong to different accounts, so they are two people. "
            "Keep both contacts as they are."
        )
    audit_service.set_actor(session, actor.id)
    await session.execute(
        update(ContactConsent)
        .where(ContactConsent.contact_id == drop.id)
        .values(contact_id=keep.id)
    )
    await references.move_all(session, from_id=drop.id, to_id=keep.id)
    keep.created_at = min(keep.created_at, drop.created_at)
    keep.name = keep.name or drop.name
    keep.phone = keep.phone or drop.phone
    keep.user_id = keep.user_id or drop.user_id
    # A merge must not lose the handle a deleted account left (#2007).
    keep.former_user_id = keep.former_user_id or drop.former_user_id
    keep.last_account_hash = keep.last_account_hash or drop.last_account_hash
    keep.erased_account_hash = keep.erased_account_hash or drop.erased_account_hash
    if keep.user_id is not None:
        # A live link wins: a stale handle beside it would let deleting the old
        # account (with its opt-in) erase the new owner's record.
        keep.former_user_id = None
    # An address-less contact (a walk-in) takes the other record's address. The
    # unique (organisation, email_hash) means the dropped row must go first.
    # An earlier address (one without its hash) gives way only to one that is in use.
    inherit = (
        (drop.email, drop.email_hash, drop.email_variant_hash)
        if keep.email_hash is None
        and (drop.email_hash is not None or keep.email is None)
        else None
    )
    released = await _released_at(session, drop) if inherit is not None else None
    await session.delete(drop)
    if inherit is not None:
        await session.flush()
        keep.email, keep.email_hash, keep.email_variant_hash = inherit
    if released is not None:
        # An earlier address comes with its time: the erasure reads it (``_released_at``).
        with system_actor(session):
            await _record_release(session, keep, at=released)
    await audit_service.record_change(
        session,
        entity_type=SUBJECT,
        entity_id=organisation_id,
        record_type="contact",
        record_id=keep.id,
        action="merge",
        changes={"merged_contact_id": (None, drop_id)},
        organisation_id=organisation_id,
    )
    await session.flush()
    logger.info("Contact merged", extra={"organisation_id": organisation_id})
    return keep


async def erase_account_contacts(
    session: AsyncSession, user_id: uuid.UUID, *, actor: User | None = None
) -> int:
    """Erase every business contact of one Barrels ID: those still linked to it and
    those linked before the account was deleted (``former_user_id``). Account
    deletion runs this when the person asks businesses to erase their details
    (#2007), and support can run it for a later request. Returns how many contacts
    were erased now; already-erased ones are re-run (``erase_contact``) but not
    counted. The caller commits."""
    contacts = (
        await session.scalars(
            select(Contact)
            .where(
                or_(
                    Contact.user_id == user_id,
                    Contact.former_user_id == user_id,
                    # Unlinked by an email change: only the keyed hash remains (#2297).
                    # Never a contact another account has linked to since, or left a
                    # deleted-account handle on: that is their record. Linking leaves the hash in place on purpose, so a
                    # later erasure of the contact still hides this account's orders.
                    and_(
                        Contact.last_account_hash == hash_account_id(user_id),
                        Contact.user_id.is_(None),
                        Contact.former_user_id.is_(None),
                    ),
                )
            )
            .order_by(Contact.id)
            .with_for_update()
        )
    ).all()
    erased = 0
    for contact in contacts:
        if contact.erased_at is None:
            erased += 1
        await erase_contact(session, contact, actor=actor)
    return erased


async def _released_at(session: AsyncSession, contact: Contact) -> datetime | None:
    """When this contact gave up its address (``start_own_record``), None while it is its
    own. Mail to the address from then on is somebody else's."""
    if contact.email_hash is not None or contact.email is None:
        return None
    released: datetime | None = await session.scalar(
        select(func.max(AuditEntry.created_at)).where(
            AuditEntry.entity_type == SUBJECT,
            AuditEntry.entity_id == contact.organisation_id,
            AuditEntry.record_type == "contact",
            AuditEntry.record_id == contact.id,
            AuditEntry.action == RELEASED,
        )
    )
    return released


async def erase_contact(
    session: AsyncSession, contact: Contact, *, actor: User | None = None
) -> Contact:
    """Blank personal details, keep the hash tombstone, revoke all consent.

    Safe to call again on an erased contact: it re-runs every registered domain's
    erase hook, so rules added since the first erasure apply as well.

    Registered domains clear their own copies of those details in the same
    transaction (``references.erase_all``), and the mail addressed to the contact
    is deleted (queued) or redacted (sent) by ``address_log.clear_contact_mail``.
    """
    # Lock the row and re-read it: a save in another domain that holds this contact
    # (bookings' private notes, #2071) finishes first, and this erase sees its result.
    contact_id = contact.id
    try:
        await session.refresh(contact, with_for_update=True)
    except InvalidRequestError as exc:
        # A merge deleted this contact while the erase waited for its lock (#2296):
        # refresh raises "Could not refresh instance" for a missing row. Anything
        # else (the row still exists) is not this race and propagates.
        still_there = await session.scalar(
            select(Contact.id).where(Contact.id == contact_id)
        )
        if still_there is not None:
            raise
        raise ContactNotFoundError from exc
    if contact.erased_at is not None:
        # Erasing again applies today's rules: a domain hook registered after this
        # contact was erased must reach its copies too (#2028). The hooks are
        # idempotent; the original erasure keeps its time, audit row and webhook.
        await references.erase_all(session, contact_id=contact.id)
        await session.flush()
        return contact
    audit_service.set_actor(session, actor.id if actor else None)
    current = await current_consents(session, contact.id)
    for purpose, consent in current.items():
        if consent.granted:
            await set_consent(session, contact, purpose, False, source=ERASURE_SOURCE)
    if contact.email is not None:
        # The queued and sent mail is found by the address, so it must run before the
        # address is blanked below (#1963). Imported here: notifications sits above
        # contacts in the import graph.
        from src.notifications import address_log

        await address_log.clear_contact_mail(
            session,
            organisation_id=contact.organisation_id,
            email=contact.email,
            before=await _released_at(session, contact),
        )
    contact.email = None
    # The variant hash is a second derived identifier that links a forgotten
    # person's address variants together. Erasure keeps only the exact tombstone
    # (``email_hash``), so an erased contact matches on its exact address alone.
    contact.email_variant_hash = None
    contact.name = None
    contact.phone = None
    # Keep only a keyed hash of the linked account (#2235): the orders still point at
    # the account, and the hash finds them after the account changes its email. The raw
    # id is cleared with the link.
    # A re-erasure with no current link keeps the hash it already has: a revived contact
    # keeps its hash (only erased contacts are matched), so the erased account stays
    # hidden. A new link replaces it, the most recent account (see docs/security.md).
    linked_account = contact.user_id or contact.former_user_id
    if linked_account is not None:
        contact.erased_account_hash = hash_account_id(linked_account)
    elif contact.last_account_hash is not None:
        # No current link: the account changed its email after it was unlinked (#2297).
        contact.erased_account_hash = contact.last_account_hash
    contact.last_account_hash = None
    contact.user_id = None
    contact.former_user_id = None
    contact.erased_at = utc_now()
    # A domain may hold a copy of these details beside its role row (bookings
    # keeps the name typed on each booking, which its views prefer), so the
    # copies go in the same transaction: blanking the contact is not enough.
    await references.erase_all(session, contact_id=contact.id)
    await audit_service.record_change(
        session,
        entity_type=SUBJECT,
        entity_id=contact.organisation_id,
        record_type="contact",
        record_id=contact.id,
        action="erase",
        changes={"erased_at": (None, contact.erased_at)},
        organisation_id=contact.organisation_id,
    )
    await session.flush()
    await webhook_service.emit_event_safely(
        session,
        contact.organisation_id,
        "contact.erased",
        {"contact_id": str(contact.id), "erased_at": contact.erased_at.isoformat()},
        event_id=f"contact.erased:{contact.id}",
    )
    logger.info("Contact erased", extra={"organisation_id": contact.organisation_id})
    return contact


def _search_filters(q: str | None) -> list[ColumnElement[bool]]:
    term = (q or "").strip()
    if not term:
        return []
    if "@" in term:
        # Also a contact that had this address earlier (``start_own_record``).
        return [
            or_(
                Contact.email_hash == hash_email(term),
                and_(
                    Contact.email_hash.is_(None),
                    func.lower(func.trim(Contact.email)) == normalise_email(term),
                ),
            )
        ]
    escaped = term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return [Contact.name.ilike(f"%{escaped}%", escape="\\")]


async def list_contacts(
    session: AsyncSession,
    *,
    organisation_id: str | None,
    q: str | None,
    include_erased: bool,
    pagination: PaginationParams,
) -> tuple[list[Contact], int]:
    """Page of contacts; ``organisation_id=None`` is the superuser view."""
    filters = _search_filters(q)
    if organisation_id is not None:
        filters.append(Contact.organisation_id == organisation_id)
    if not include_erased:
        filters.append(Contact.erased_at.is_(None))
    total = await session.scalar(
        select(func.count()).select_from(Contact).where(*filters)
    )
    rows = await session.scalars(
        select(Contact)
        .where(*filters)
        .order_by(Contact.created_at.desc(), Contact.id)
        .offset(pagination.skip)
        .limit(pagination.limit)
    )
    return list(rows), total or 0
