"""The named list of Bookings business events (ADR-0075 decision 7, #3996).

These are the facts a business owner counts: a booking made, confirmed,
cancelled and so on. The names are snake_case past tense, one per booking
status plus a reschedule. They carry no personal data: a count per event is
all the daily-count store (ADR-0075 decision 3) needs. When
``src/analytics/vocabulary.py`` lands this list moves in as the ``bookings``
app's events; ``tests/bookings/test_retention_state.py`` keeps it complete.
"""

from datetime import datetime

from .models import BookingStatus

BOOKINGS_BUSINESS_EVENTS: tuple[str, ...] = (
    "booking_created",
    "booking_confirmed",
    "booking_cancelled",
    "booking_rescheduled",
    "booking_completed",
    "booking_no_show",
    "booking_pending_payment",
)

_EVENT_FOR_STATUS: dict[BookingStatus, str] = {
    BookingStatus.PENDING_PAYMENT: "booking_pending_payment",
    BookingStatus.PENDING: "booking_created",
    BookingStatus.CONFIRMED: "booking_confirmed",
    BookingStatus.CANCELLED: "booking_cancelled",
    BookingStatus.NO_SHOW: "booking_no_show",
    BookingStatus.COMPLETED: "booking_completed",
}


def event_for_status(status: BookingStatus) -> str:
    """The business event a booking reaching ``status`` counts as."""
    return _EVENT_FOR_STATUS[status]


def events_for_creation(status: BookingStatus) -> tuple[str, ...]:
    """The business events a booking created straight into ``status`` counts as.

    A booking made already confirmed (no approval, no deposit) was both created
    and confirmed, so ``booking_created`` is never missed for it.
    """
    if status is BookingStatus.CONFIRMED:
        return ("booking_created", "booking_confirmed")
    return (event_for_status(status),)


#: Every reschedule writes a history row with the same status before and after and
#: a note starting with this. Both writers (customer and business) build the note
#: with ``reschedule_note``; analytics counts rows by this prefix.
RESCHEDULE_NOTE_PREFIX = "Rescheduled from "


def reschedule_note(previous: datetime, by: str) -> str:
    """The history note of a move away from ``previous`` (``by`` is a short actor)."""
    return f"{RESCHEDULE_NOTE_PREFIX}{previous:%Y-%m-%dT%H:%MZ} by {by}"
