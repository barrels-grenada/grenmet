"""Events totals by organisation and UTC day (ADR-0075).

Confirmed and later-refunded orders count once. Online paid orders use the
fulfilment time. Free claims and outlet cash sales are confirmed on creation.
An expired order stays excluded even if late money populated its paid_at.
RSVPs count by creation time while the row exists. Cancelling deletes the row.
"""

from datetime import date, datetime, time, timedelta

from sqlalchemy import case, func, literal, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.analytics import sources
from src.organisations import models as organisation_models
from src.organisations import service as organisations

from .models import Listing, Order, Organiser, Rsvp
from .transitions import OrderStatus

APP = "events"
ORDER_COMPLETED = "order_completed"
RSVP_CREATED = "rsvp_created"


async def events_per_organisation(
    session: AsyncSession, day: date
) -> list[sources.CountRow]:
    start = datetime.combine(day, time.min)
    end = start + timedelta(days=1)
    # Outlet cash is collected on creation and does not go through the ledger
    # handler that sets paid_at. Free claims also have no ledger payment.
    confirmed_at = case(
        (Order.payment_method == "online", Order.paid_at),
        else_=Order.created_at,
    )
    organisation_id = organisation_models.PlatformOrganisation.id
    owner = organisation_id == func.coalesce(
        Organiser.organisation_id, organisations.BARRELS_ORGANISATION_ID
    )
    orders = (
        select(organisation_id, literal(ORDER_COMPLETED), func.count())
        .select_from(Order)
        .join(Listing, Listing.id == Order.listing_id)
        .join(Organiser, Organiser.id == Listing.organiser_id)
        .join(organisation_models.PlatformOrganisation, owner)
        .where(
            Order.status.in_((OrderStatus.CONFIRMED.value, OrderStatus.REFUNDED.value)),
            confirmed_at >= start,
            confirmed_at < end,
        )
        .group_by(organisation_id)
    )
    rsvps = (
        select(organisation_id, literal(RSVP_CREATED), func.count())
        .select_from(Rsvp)
        .join(Listing, Listing.id == Rsvp.listing_id)
        .join(Organiser, Organiser.id == Listing.organiser_id)
        .join(organisation_models.PlatformOrganisation, owner)
        .where(Rsvp.created_at >= start, Rsvp.created_at < end)
        .group_by(organisation_id)
    )
    rows = await session.execute(orders.union_all(rsvps))
    return [
        sources.CountRow(organisation_id=org, app=APP, event=event, count=count)
        for org, event, count in rows
    ]


def register() -> None:
    sources.register_source(APP, events_per_organisation)
