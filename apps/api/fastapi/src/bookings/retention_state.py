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
from collections import defaultdict
from collections.abc import Sequence
from datetime import datetime, timedelta

from sqlalchemy import select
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
    """Counts per state for one organisation. An erased contact is left out."""
    now = utc_now()
    rows = (
        await session.execute(
            select(Booking.customer_id, Booking.starts_at, Booking.status)
            .join(Customer, Customer.id == Booking.customer_id)
            .join(Contact, Contact.id == Customer.contact_id)
            .where(
                Booking.organisation_id == organisation_id,
                Customer.organisation_id == organisation_id,
                Contact.organisation_id == organisation_id,
                Contact.erased_at.is_(None),
            )
        )
    ).all()
    visits: dict[object, list[datetime]] = defaultdict(list)
    upcoming: set[object] = set()
    for customer_id, starts_at, status in rows:
        if starts_at < now and status in _VISITED:
            visits[customer_id].append(starts_at)
        elif starts_at >= now and status in _UPCOMING:
            upcoming.add(customer_id)
    counts = dict.fromkeys(RetentionState, 0)
    for customer_id in visits.keys() | upcoming:
        state = retention_state(
            visits.get(customer_id, []), has_upcoming=customer_id in upcoming, now=now
        )
        if state is not None:
            counts[state] += 1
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
