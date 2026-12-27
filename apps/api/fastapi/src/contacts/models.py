"""Organisation contacts (ADR-0028, main database, ``org`` schema).

``org.contact`` is one person an organisation serves, matched across products by
the exact HMAC email hash and never by anything else. ``org.contact_consent`` is
an append-only history of consent decisions per purpose; the current decision is
the latest row. Datetimes are naive UTC.
"""

import secrets
import uuid
from datetime import datetime
from enum import Enum

import sqlalchemy as sa
from sqlalchemy import BigInteger, ForeignKey, String
from sqlalchemy.orm import Mapped, mapped_column

from src.orm import Base
from src.utils.datetime import utc_now


class ConsentPurpose(str, Enum):
    MARKETING = "marketing"
    SERVICE = "service"
    ANALYTICS = "analytics"


def _values(enum: type[Enum]) -> str:
    return ", ".join(f"'{member.value}'" for member in enum)


def new_contact_id() -> str:
    return f"con_{secrets.token_hex(8)}"


class Contact(Base):
    __tablename__ = "contact"
    __table_args__ = (
        sa.UniqueConstraint(
            "organisation_id", "email_hash", name="contact_organisation_email_hash"
        ),
        # The claim lookup (#2447) has no organisation, which the unique key leads with.
        sa.Index("contact_email_hash_idx", "email_hash"),
        sa.Index(
            "contact_organisation_email_variant_hash_idx",
            "organisation_id",
            "email_variant_hash",
        ),
        {"schema": "org"},
    )

    id: Mapped[str] = mapped_column(
        String(100), primary_key=True, default=new_contact_id
    )
    organisation_id: Mapped[str] = mapped_column(
        String(100), ForeignKey("org.organisation.id", ondelete="CASCADE"), index=True
    )
    #: HMAC of the normalised address (``src.utils.email_hash``); kept as the
    #: tombstone after erasure. NULL for a person known without an address (a
    #: walk-in), who can never be matched by email, and for one whose address belongs to
    #: another contact now (``service.start_own_record``).
    email_hash: Mapped[str | None] = mapped_column(String(64))
    #: Kept only while the address is needed to send; blanked on erasure. Without its hash
    #: it is an earlier address: shown to the business, never written to. Send with
    #: ``mail_address``.
    email: Mapped[str | None] = mapped_column(String(320))
    #: HMAC of the coarser variant form of the address (``normalise_email_variant``:
    #: ``+tag`` stripped everywhere, dots stripped at dot-ignoring providers). Used
    #: ONLY by ``is_known_address`` to refuse a look-alike of a known customer. It
    #: is NOT identity: never match, merge or find a contact by it, never make it
    #: unique. Two different people can share a variant form (at a provider that
    #: treats ``x+a@example.com`` and ``x+b@example.com`` as two mailboxes, both
    #: are ``x@example.com`` here), so ``email_hash`` stays the only key. Cleared on
    #: erasure: an erased contact matches on its exact ``email_hash`` tombstone
    #: alone. NULL for an erased contact erased before this column existed, and for
    #: a walk-in.
    email_variant_hash: Mapped[str | None] = mapped_column(String(64))
    name: Mapped[str | None] = mapped_column(String(255))
    phone: Mapped[str | None] = mapped_column(String(40))
    #: Optional Barrels ID link. Deliberately not a foreign key: deleting an
    #: account must never cascade into an organisation's contact book.
    user_id: Mapped[uuid.UUID | None] = mapped_column(index=True)
    #: The Barrels ID this contact was linked to before that account was deleted
    #: (#2007). The account row is anonymised but kept, so this pseudonymous id still
    #: finds every contact a deleted person had, for a later erasure request. Not a
    #: live link: nothing signs in, earns rewards or lists bookings through it.
    #: Erasure clears it.
    former_user_id: Mapped[uuid.UUID | None] = mapped_column(index=True, default=None)
    #: Free-text key of the first system that knew this person.
    source: Mapped[str] = mapped_column(String(40))
    erased_at: Mapped[datetime | None]
    #: Keyed hash (``hash_account_id``) of the account this contact was linked to when
    #: it was erased, never the raw id. Lets organiser reads still hide an erased buyer
    #: after the account changes its email (#2235). Set only by erasure.
    erased_account_hash: Mapped[str | None] = mapped_column(String(64))
    #: Keyed hash (``hash_account_id``) of the account this contact was unlinked from
    #: when that account changed its email (#2297). The account lives on, so no raw
    #: handle is kept. Erasure moves it into ``erased_account_hash`` when no account is
    #: linked then. Never exposed or audited.
    last_account_hash: Mapped[str | None] = mapped_column(String(64))
    created_at: Mapped[datetime] = mapped_column(default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(default=utc_now, onupdate=utc_now)

    @property
    def mail_address(self) -> str | None:
        """The address to write to, None when there is none or it is an earlier one."""
        return self.email if self.email_hash is not None else None

    @property
    def gets_mail(self) -> bool:
        return self.mail_address is not None


class ContactConsent(Base):
    """One consent decision. Rows are only ever inserted (merge re-parents them)."""

    __tablename__ = "contact_consent"
    __table_args__ = (
        sa.CheckConstraint(f"purpose IN ({_values(ConsentPurpose)})", name="purpose"),
        sa.Index(
            "contact_consent_contact_purpose_idx",
            "contact_id",
            "purpose",
            "recorded_at",
        ),
        {"schema": "org"},
    )

    id: Mapped[int] = mapped_column(
        BigInteger, sa.Identity(), primary_key=True, autoincrement=True
    )
    contact_id: Mapped[str] = mapped_column(
        String(100), ForeignKey("org.contact.id", ondelete="CASCADE"), index=True
    )
    organisation_id: Mapped[str] = mapped_column(
        String(100), ForeignKey("org.organisation.id", ondelete="CASCADE"), index=True
    )
    purpose: Mapped[str] = mapped_column(String(20))
    granted: Mapped[bool]
    source: Mapped[str] = mapped_column(String(40))
    granted_at: Mapped[datetime | None]
    revoked_at: Mapped[datetime | None]
    recorded_at: Mapped[datetime] = mapped_column(default=utc_now)
