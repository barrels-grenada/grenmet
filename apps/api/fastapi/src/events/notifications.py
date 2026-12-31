"""Events' notification catalogue (F6). Registered at startup with the others.

Bodies carry public listing details only: a title, an organiser name and a time.
"""

import uuid

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.notifications import events
from src.notifications.events import EventDef

LISTING_PUBLISHED = "events.listing_published"
LISTING_CANCELLED = "events.listing_cancelled"
LISTING_POSTPONED = "events.listing_postponed"
ORGANISER_APPROVED = "events.organiser_approved"
ORGANISER_REJECTED = "events.organiser_rejected"
TICKET_ISSUED = "events.ticket_issued"


async def _claimed_by(
    session: AsyncSession, receiver: uuid.UUID, order_id: str | None
) -> bool:
    """Whether the tickets of this order are the receiver's own."""
    from .models import Order

    if order_id is None:
        return False
    owner = select(Order.user_id).where(Order.id == uuid.UUID(order_id))
    return await session.scalar(owner) == receiver


def register() -> None:
    events.register(
        EventDef(
            key=LISTING_PUBLISHED,
            label="New event from an organiser you follow",
            description="An organiser you follow published an event.",
            audience="Members who follow the organiser",
            title="New event: {{ title }}",
            body="{{ organiser }} published {{ title }} on {{ starts }}.",
            variables=("title", "organiser", "starts"),
            receivers=events.EVERYONE,
        )
    )
    events.register(
        EventDef(
            key=LISTING_CANCELLED,
            label="Event cancelled",
            description="An event you are going to or saved was cancelled.",
            audience="Members going to or saving the event",
            title="Cancelled: {{ title }}",
            body="{{ organiser }} cancelled {{ title }}, planned for {{ starts }}.",
            variables=("title", "organiser", "starts"),
            receivers=events.EVERYONE,
            email_mutable=False,
        )
    )
    events.register(
        EventDef(
            key=LISTING_POSTPONED,
            label="Event rescheduled",
            description="An event you are going to or saved moved to a new time.",
            audience="Members going to or saving the event",
            title="New time: {{ title }}",
            body="{{ organiser }} moved {{ title }} to {{ starts }}.",
            variables=("title", "organiser", "starts"),
            receivers=events.EVERYONE,
            email_mutable=False,
        )
    )
    events.register(
        EventDef(
            key=ORGANISER_APPROVED,
            label="Organiser verified",
            description="Barrels verified your organiser account.",
            audience="Owners and admins of the organiser",
            title="{{ organiser }} is verified",
            body="Barrels verified {{ organiser }}.",
            variables=("organiser",),
            receivers=events.ORGANISATION_MEMBERS,
            email_mutable=False,
        )
    )
    events.register(
        EventDef(
            key=ORGANISER_REJECTED,
            label="Organiser not verified",
            description="Barrels could not verify your organiser account.",
            audience="Owners and admins of the organiser",
            title="{{ organiser }} was not verified",
            body="Barrels could not verify {{ organiser }}: {{ reason }} Update your details and resubmit for review.",
            variables=("organiser", "reason"),
            receivers=events.ORGANISATION_MEMBERS,
            email_mutable=False,
        )
    )
    events.register(
        EventDef(
            key=TICKET_ISSUED,
            asked_for=_claimed_by,
            label="Tickets issued",
            description="You claimed tickets for an event.",
            audience="The member who claimed the tickets",
            title="Your tickets: {{ title }}",
            body="You have {{ count }} ticket(s) for {{ title }} on {{ starts }}. Open My tickets to show the QR code at the door.",
            variables=("title", "count", "starts"),
            receivers=events.EVERYONE,
            email_mutable=False,
        )
    )
