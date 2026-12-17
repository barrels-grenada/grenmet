"""Customer retention state per business (ADR-0075 decision 7, #3996).

The headline metric for Bookings: how many of a business's customers are new,
current, at risk, dormant or resurrected. A visit is a past booking that was
kept (confirmed or completed); cancelled bookings and no-shows are not visits.
Computed from Postgres on each read; nothing is stored and the answer is
counts only, never a customer.

Rules, first match wins (thresholds are the constants below):

* new: the first visit was within ``NEW_DAYS``, or there is no visit yet but a
  booking is coming up.
* resurrected: the last visit was within ``CURRENT_DAYS`` and the visit before
  it was more than ``DORMANT_DAYS`` earlier.
* current: the last visit was within ``CURRENT_DAYS``.
* at risk: the last visit was within ``DORMANT_DAYS``.
* dormant: the last visit was longer ago.
"""

import enum
from collections.abc import Sequence
from datetime import datetime, timedelta

from sqlalchemy import and_, case, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.contacts.models import Contact
from src.utils.datetime import utc_now

from .models import ACTIVE_STATUSES, Booking, BookingStatus, Customer
from .schemas import BookingRetentionCounts, BookingRetentionSummary

NEW_DAYS = 30
CURRENT_DAYS = 90
DORMANT_DAYS = 180

_VISITED = (BookingStatus.CONFIRMED.value, BookingStatus.COMPLETED.value)
_UPCOMING = [status.value for status in ACTIVE_STATUSES]


class RetentionState(str, enum.Enum):
    NEW = "new"
    CURRENT = "current"
    AT_RISK = "at_risk"
    DORMANT = "dormant"
    RESURRECTED = "resurrected"


def retention_state(
    visits: Sequence[datetime], *, has_upcoming: bool, now: datetime
) -> RetentionState | None:
    """The state of one customer, or None when there is nothing to count."""
    ordered = sorted(visits)
    if not ordered:
        return RetentionState.NEW if has_upcoming else None
    if now - ordered[0] <= timedelta(days=NEW_DAYS):
        return RetentionState.NEW
    last_age = now - ordered[-1]
    if last_age <= timedelta(days=CURRENT_DAYS):
        if len(ordered) > 1 and ordered[-1] - ordered[-2] > timedelta(
            days=DORMANT_DAYS
        ):
            return RetentionState.RESURRECTED
        return RetentionState.CURRENT
    if last_age <= timedelta(days=DORMANT_DAYS):
        return RetentionState.AT_RISK
    return RetentionState.DORMANT


async def get_summary(
    session: AsyncSession, organisation_id: str
) -> BookingRetentionSummary:
    """Counts per state for one organisation. An erased contact is left out.

    Grouped in SQL (same rules as ``retention_state``): one pass labels each
    booking as a visit or an upcoming one and pairs a visit with the visit
    before it (``lag``), a second level reduces that to one row per customer,
    and the state is a ``CASE`` counted by the database.
    """
    now = utc_now()
    is_visit = and_(Booking.starts_at < now, Booking.status.in_(_VISITED))
    is_upcoming = and_(Booking.starts_at >= now, Booking.status.in_(_UPCOMING))
    rows = (
        select(
            Booking.customer_id.label("customer_id"),
            Booking.starts_at.label("starts_at"),
            is_visit.label("is_visit"),
            is_upcoming.label("is_upcoming"),
            func.lag(Booking.starts_at)
            .over(
                partition_by=(Booking.customer_id, is_visit),
                order_by=Booking.starts_at,
            )
            .label("previous"),
        )
        .join(Customer, Customer.id == Booking.customer_id)
        .join(Contact, Contact.id == Customer.contact_id)
        .where(
            Booking.organisation_id == organisation_id,
            Customer.organisation_id == organisation_id,
            Contact.organisation_id == organisation_id,
            Contact.erased_at.is_(None),
        )
        .subquery()
    )
    visit = rows.c.is_visit
    per_customer = (
        select(
            func.min(rows.c.starts_at).filter(visit).label("first_visit"),
            func.max(rows.c.starts_at).filter(visit).label("last_visit"),
            func.max(rows.c.previous).filter(visit).label("before_last"),
            func.bool_or(rows.c.is_upcoming).label("has_upcoming"),
        )
        .group_by(rows.c.customer_id)
        .subquery()
    )
    first, last = per_customer.c.first_visit, per_customer.c.last_visit
    state = case(
        (first.is_(None), case((per_customer.c.has_upcoming, "new"), else_=None)),
        (first >= now - timedelta(days=NEW_DAYS), "new"),
        (
            last >= now - timedelta(days=CURRENT_DAYS),
            case(
                (
                    per_customer.c.before_last < last - timedelta(days=DORMANT_DAYS),
                    "resurrected",
                ),
                else_="current",
            ),
        ),
        (last >= now - timedelta(days=DORMANT_DAYS), "at_risk"),
        else_="dormant",
    ).label("state")
    states = select(state).subquery()
    result = (
        await session.execute(
            select(states.c.state, func.count())
            .where(states.c.state.is_not(None))
            .group_by(states.c.state)
        )
    ).all()
    counts = dict.fromkeys(RetentionState, 0)
    for name, number in result:
        counts[RetentionState(name)] = number
    return BookingRetentionSummary(
        total=sum(counts.values()),
        counts=BookingRetentionCounts(
            new=counts[RetentionState.NEW],
            current=counts[RetentionState.CURRENT],
            at_risk=counts[RetentionState.AT_RISK],
            dormant=counts[RetentionState.DORMANT],
            resurrected=counts[RetentionState.RESURRECTED],
        ),
    )
