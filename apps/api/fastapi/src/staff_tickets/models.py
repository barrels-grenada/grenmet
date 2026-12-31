"""Staff tickets (main database, ``staff_tickets`` schema)."""

import uuid
from datetime import datetime
from enum import Enum

import sqlalchemy as sa
from sqlalchemy import ForeignKey, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from src.orm import Base
from src.utils.datetime import utc_now

SCHEMA = "staff_tickets"


class TicketKind(str, Enum):
    """What a ticket is about, which decides the team it goes to (``kinds.py``)."""

    COMPUTERS = "computers"
    OTHER = "other"


class TicketState(str, Enum):
    RECEIVED = "received"
    IN_PROGRESS = "in_progress"
    DONE = "done"
    WITHDRAWN = "withdrawn"


class TicketAction(str, Enum):
    """One line of a ticket's history."""

    REPORTED = "reported"
    ASSIGNED = "assigned"
    PASSED_ON = "passed_on"
    MESSAGE = "message"
    FINISHED = "finished"
    REOPENED = "reopened"
    WITHDRAWN = "withdrawn"


def _values(enum_class: type[Enum]) -> sa.Enum:
    return sa.Enum(
        enum_class,
        native_enum=False,
        length=20,
        create_constraint=False,
        values_callable=lambda members: [member.value for member in members],
    )


class Ticket(Base):
    __tablename__ = "ticket"
    __table_args__ = (
        sa.UniqueConstraint(
            "reporter_user_id", "once_key", name="uq_staff_tickets_ticket_once"
        ),
        sa.Index(
            "ix_staff_tickets_ticket_team",
            "organisation_id",
            "kind",
            "state",
            "reported_at",
        ),
        sa.Index("ix_staff_tickets_ticket_reporter", "reporter_user_id", "reported_at"),
        sa.Index("ix_staff_tickets_ticket_closed_at", "closed_at"),
        sa.CheckConstraint(
            "state IN ('received', 'in_progress', 'done', 'withdrawn')", name="state"
        ),
        sa.CheckConstraint(
            "(state IN ('done', 'withdrawn')) = (closed_at IS NOT NULL)", name="closed"
        ),
        {"schema": SCHEMA},
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    number: Mapped[int] = mapped_column(sa.Integer, sa.Identity(), unique=True)
    organisation_id: Mapped[str] = mapped_column(
        String(100), ForeignKey("hr.organisation.id")
    )
    kind: Mapped[TicketKind] = mapped_column(_values(TicketKind))
    state: Mapped[TicketState] = mapped_column(
        _values(TicketState), default=TicketState.RECEIVED
    )
    what: Mapped[str] = mapped_column(Text)
    place: Mapped[str] = mapped_column(String(200))
    reporter_user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("user.id"))
    assignee_user_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("user.id", ondelete="SET NULL"), index=True
    )
    #: Chosen by the form when it opens: a lost answer sent again is one ticket.
    once_key: Mapped[uuid.UUID]
    #: Counts the steps, so that two people cannot decide on a ticket they saw
    #: differently. A message is not a step.
    version: Mapped[int] = mapped_column(default=1)
    reported_at: Mapped[datetime] = mapped_column(default=utc_now)
    state_changed_at: Mapped[datetime] = mapped_column(default=utc_now)
    closed_at: Mapped[datetime | None]


class TicketEvent(Base):
    __tablename__ = "ticket_event"
    __table_args__ = (
        sa.UniqueConstraint(
            "ticket_id",
            "author_user_id",
            "once_key",
            name="uq_staff_tickets_event_once",
        ),
        sa.Index("ix_staff_tickets_event_ticket", "ticket_id", "position"),
        {"schema": SCHEMA},
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    #: The order of the history: two lines can share a moment.
    position: Mapped[int] = mapped_column(sa.BigInteger, sa.Identity())
    ticket_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey(f"{SCHEMA}.ticket.id", ondelete="CASCADE")
    )
    action: Mapped[TicketAction] = mapped_column(_values(TicketAction))
    author_user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("user.id"), index=True)
    #: Who it was given to (``assigned``).
    person_user_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("user.id", ondelete="SET NULL"), index=True
    )
    #: The kind it went to (``passed_on``).
    kind: Mapped[TicketKind | None] = mapped_column(_values(TicketKind))
    text: Mapped[str | None] = mapped_column(Text)
    once_key: Mapped[uuid.UUID | None]
    at: Mapped[datetime] = mapped_column(default=utc_now)
