"""Public request tables (ADR-0067, main database, ``requests`` schema).

Every table carries ``organisation_id``. A sender's name, email, phone and typed
answers live only on ``request`` and in ``request_event.text``; ``privacy.py``
clears them. User ids carry no foreign key. Datetimes are naive UTC.
"""

import secrets
import uuid
from datetime import date, datetime
from enum import Enum
from typing import Any

import sqlalchemy as sa
from sqlalchemy import String, Text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from src.orm import Base
from src.utils.datetime import utc_now

SCHEMA = "requests"
DEFAULT_RETENTION_DAYS = 180
MIN_RETENTION_DAYS = 90
MAX_RETENTION_DAYS = 730
#: No 0/O, 1/I/L or U: a reference is read out over the phone.
_ALPHABET = "23456789ABCDEFGHJKMNPQRSTVWXYZ"


class RequestKind(str, Enum):
    LOST_PROPERTY = "lost_property"
    ASSISTANCE = "assistance"
    FEEDBACK = "feedback"
    NOISE = "noise"
    FOOTAGE = "footage"
    FILMING = "filming"
    LATE_OPENING = "late_opening"
    COLD_STORAGE = "cold_storage"


#: Kinds that end with a decision, which needs ``requests.requests.approve``.
APPROVAL_KINDS = frozenset(
    {
        RequestKind.FILMING,
        RequestKind.LATE_OPENING,
        RequestKind.COLD_STORAGE,
        RequestKind.FOOTAGE,
    }
)


class RequestState(str, Enum):
    NEW = "new"
    IN_PROGRESS = "in_progress"
    WAITING_FOR_SENDER = "waiting_for_sender"
    DONE = "done"
    DECLINED = "declined"


class RequestDecision(str, Enum):
    """How a request ended, as the sender reads it."""

    APPROVED = "approved"
    DECLINED = "declined"
    DONE = "done"


class RequestAction(str, Enum):
    RECEIVED = "received"
    STARTED = "started"
    WAITING = "waiting"
    COMPLETED = "completed"
    DECLINED = "declined"
    APPROVED = "approved"
    REFUSED = "refused"
    REOPENED = "reopened"
    ASSIGNED = "assigned"
    NOTE = "note"
    CONTACT_REMOVED = "contact_removed"


class FoundItemState(str, Enum):
    STORED = "stored"
    MATCHED = "matched"
    HANDED_OVER = "handed_over"
    DISPOSED = "disposed"


class PropertyCategory(str, Enum):
    BAG = "bag"
    CLOTHING = "clothing"
    DOCUMENT = "document"
    ELECTRONICS = "electronics"
    JEWELLERY = "jewellery"
    KEYS = "keys"
    OTHER = "other"


def new_reference(prefix: str) -> str:
    """``REQ-7K4Q-X9MD-3HTP``: 12 random characters, so it cannot be guessed."""
    text = "".join(secrets.choice(_ALPHABET) for _ in range(12))
    return f"{prefix}-{text[:4]}-{text[4:8]}-{text[8:]}"


def _new_id(prefix: str) -> str:
    return f"{prefix}_{secrets.token_hex(8)}"


def _organisation() -> Mapped[str]:
    return mapped_column(
        String(100), sa.ForeignKey("org.organisation.id", ondelete="CASCADE")
    )


def _one_of(column: str, enum: type[Enum]) -> sa.CheckConstraint:
    values = ", ".join(f"'{member.value}'" for member in enum)
    return sa.CheckConstraint(f"{column} IN ({values})", name=column)


class RequestSettings(Base):
    """What one organisation takes. No row: nothing is open to the public."""

    __tablename__ = "settings"
    __table_args__ = (
        sa.CheckConstraint(
            f"retention_days BETWEEN {MIN_RETENTION_DAYS} AND {MAX_RETENTION_DAYS}",
            name="retention_days",
        ),
        {"schema": SCHEMA},
    )

    organisation_id: Mapped[str] = mapped_column(
        String(100),
        sa.ForeignKey("org.organisation.id", ondelete="CASCADE"),
        primary_key=True,
    )
    open_kinds: Mapped[list[str]] = mapped_column(JSONB, default=list)
    #: Airports the sender may choose between, as the public reads them.
    airports: Mapped[list[str]] = mapped_column(JSONB, default=list)
    #: Teams a request may be assigned to.
    teams: Mapped[list[str]] = mapped_column(JSONB, default=list)
    #: Days after closing before contact details and answers are removed.
    retention_days: Mapped[int] = mapped_column(default=DEFAULT_RETENTION_DAYS)
    updated_at: Mapped[datetime] = mapped_column(default=utc_now, onupdate=utc_now)


class SenderRequest(Base):
    __tablename__ = "request"
    __table_args__ = (
        _one_of("kind", RequestKind),
        _one_of("state", RequestState),
        sa.CheckConstraint(
            "(state IN ('done', 'declined')) = (closed_at IS NOT NULL)", name="closed"
        ),
        sa.UniqueConstraint("reference"),
        sa.UniqueConstraint("id", "organisation_id"),
        sa.Index("request_inbox_idx", "organisation_id", "state", "created_at"),
        # One sender's data, in one organisation or on account deletion in all.
        sa.Index("request_email_idx", "email", "organisation_id"),
        sa.UniqueConstraint("site_key", "request_key"),
        sa.Index("request_sender_idx", "organisation_id", "sender_hash", "created_at"),
        sa.Index("request_recent_idx", "organisation_id", "created_at"),
        sa.Index(
            "request_mails_idx",
            "organisation_id",
            "mails_at",
            postgresql_where=sa.text("mails_at IS NOT NULL"),
        ),
        # The daily removal reads only requests that still hold details.
        sa.Index(
            "request_closed_idx",
            "closed_at",
            postgresql_where=sa.text("contact_removed_at IS NULL"),
        ),
        sa.Index(
            "request_untouched_idx",
            "updated_at",
            postgresql_where=sa.text("contact_removed_at IS NULL"),
        ),
        {"schema": SCHEMA},
    )

    id: Mapped[str] = mapped_column(
        String(40), primary_key=True, default=lambda: _new_id("req")
    )
    organisation_id: Mapped[str] = _organisation()
    reference: Mapped[str] = mapped_column(
        String(20), default=lambda: new_reference("REQ")
    )
    #: The form's own random id: a second try after a lost answer is the same request.
    site_key: Mapped[str] = mapped_column(String(40))
    request_key: Mapped[uuid.UUID]
    kind: Mapped[str] = mapped_column(String(20))
    state: Mapped[str] = mapped_column(String(20), default=RequestState.NEW.value)
    airport: Mapped[str | None] = mapped_column(String(80))
    #: Null once removed (``contact_removed_at``). The email is lower case.
    name: Mapped[str | None] = mapped_column(String(120))
    email: Mapped[str | None] = mapped_column(String(320))
    #: ``hash_email_variant`` of the email: counts confirmations across dots and tags.
    sender_hash: Mapped[str | None] = mapped_column(String(64))
    phone: Mapped[str | None] = mapped_column(String(40))
    details: Mapped[dict[str, Any] | None] = mapped_column(JSONB(none_as_null=True))
    assignee_user_id: Mapped[uuid.UUID | None]
    team: Mapped[str | None] = mapped_column(String(80))
    #: The retention period the form showed. Removal never waits longer than this.
    promised_days: Mapped[int]
    #: The minute its first mails were given in a flood; null when they went at once.
    mails_at: Mapped[datetime | None]
    closed_at: Mapped[datetime | None]
    contact_removed_at: Mapped[datetime | None]
    created_at: Mapped[datetime] = mapped_column(default=utc_now)
    #: When the state last changed: what the sender sees beside the state.
    state_changed_at: Mapped[datetime] = mapped_column(default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(default=utc_now, onupdate=utc_now)


class RequestEvent(Base):
    """One line of a request's history. Append-only, except that ``text`` is cleared."""

    __tablename__ = "request_event"
    __table_args__ = (
        sa.ForeignKeyConstraint(
            ["request_id", "organisation_id"],
            [f"{SCHEMA}.request.id", f"{SCHEMA}.request.organisation_id"],
            ondelete="CASCADE",
        ),
        _one_of("action", RequestAction),
        sa.Index("request_event_request_idx", "request_id", "organisation_id", "id"),
        {"schema": SCHEMA},
    )

    id: Mapped[int] = mapped_column(sa.BigInteger, sa.Identity(), primary_key=True)
    request_id: Mapped[str] = mapped_column(String(40))
    organisation_id: Mapped[str] = mapped_column(String(100))
    action: Mapped[str] = mapped_column(String(20))
    #: Null for the sender and for automatic removal.
    actor_user_id: Mapped[uuid.UUID | None]
    #: Person selected at this assignment, retained alongside the actor.
    assignee_user_id: Mapped[uuid.UUID | None]
    text: Mapped[str | None] = mapped_column(Text)
    #: True when ``text`` was mailed to the sender.
    sent_to_sender: Mapped[bool] = mapped_column(default=False)
    created_at: Mapped[datetime] = mapped_column(default=utc_now)


class FoundItem(Base):
    __tablename__ = "found_item"
    __table_args__ = (
        _one_of("category", PropertyCategory),
        _one_of("state", FoundItemState),
        sa.CheckConstraint(
            "state <> 'matched' OR request_id IS NOT NULL", name="matched"
        ),
        sa.ForeignKeyConstraint(
            ["request_id", "organisation_id"],
            [f"{SCHEMA}.request.id", f"{SCHEMA}.request.organisation_id"],
        ),
        sa.UniqueConstraint("reference"),
        sa.Index("found_item_list_idx", "organisation_id", "state", "found_on"),
        sa.Index("found_item_request_idx", "request_id", "organisation_id"),
        sa.Index(
            "found_item_removal_idx",
            "released_at",
            postgresql_where=sa.text("description IS NOT NULL"),
        ),
        {"schema": SCHEMA},
    )

    id: Mapped[str] = mapped_column(
        String(40), primary_key=True, default=lambda: _new_id("fnd")
    )
    organisation_id: Mapped[str] = _organisation()
    #: Written on the item's label.
    reference: Mapped[str] = mapped_column(
        String(20), default=lambda: new_reference("FND")
    )
    category: Mapped[str] = mapped_column(String(20))
    #: Null once removed after the item left. A document's description can name a person.
    description: Mapped[str | None] = mapped_column(String(500))
    found_on: Mapped[date]
    place_found: Mapped[str] = mapped_column(String(200))
    airport: Mapped[str | None] = mapped_column(String(80))
    storage_place: Mapped[str] = mapped_column(String(120))
    state: Mapped[str] = mapped_column(String(20), default=FoundItemState.STORED.value)
    request_id: Mapped[str | None] = mapped_column(String(40))
    recorded_by: Mapped[uuid.UUID]
    #: Who collected it, removed together with the description and the note.
    handed_over_to: Mapped[str | None] = mapped_column(String(120))
    #: Staff looked at a photo ID before the hand-over.
    identity_checked: Mapped[bool] = mapped_column(default=False)
    disposal_note: Mapped[str | None] = mapped_column(String(500))
    #: When and by whom it was handed over or disposed of.
    released_at: Mapped[datetime | None]
    released_by: Mapped[uuid.UUID | None]
    created_at: Mapped[datetime] = mapped_column(default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(default=utc_now, onupdate=utc_now)
