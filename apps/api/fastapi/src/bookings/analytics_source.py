"""What Bookings adds to analytics (ADR-0075 slice 1): its business events per day.

Installed by ``register()`` from the Bookings manifest's ``registrations``, so the
analytics platform module imports no Bookings code. Counts only, per organisation:
each history row (``BookingEvent``) counts as the business event of
``src.bookings.events`` (a booking created straight into a status also counts as
created), on the day the row was written.
"""

from collections import Counter
from datetime import date, datetime, time, timedelta

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.analytics import sources

from .events import event_for_status, events_for_creation
from .models import BookingEvent, BookingStatus

APP = "bookings"
RESCHEDULED = "booking_rescheduled"
#: Start of the history note both reschedule paths write (public and studio).
RESCHEDULE_NOTE = "Rescheduled from "


async def events_per_organisation(
    session: AsyncSession, day: date
) -> list[sources.CountRow]:
    start = datetime.combine(day, time.min)
    creation = BookingEvent.from_status.is_(None)
    same_status = BookingEvent.from_status == BookingEvent.to_status
    rescheduled = BookingEvent.note.startswith(RESCHEDULE_NOTE)
    rows = (
        await session.execute(
            select(
                BookingEvent.organisation_id,
                BookingEvent.to_status,
                creation,
                same_status,
                rescheduled,
                func.count(),
            )
            .where(
                BookingEvent.staff_note.is_(False),
                BookingEvent.created_at >= start,
                BookingEvent.created_at < start + timedelta(days=1),
            )
            .group_by(
                BookingEvent.organisation_id,
                BookingEvent.to_status,
                creation,
                same_status,
                rescheduled,
            )
        )
    ).all()
    counts: Counter[tuple[str, str]] = Counter()
    for organisation_id, to_status, is_creation, is_same, is_moved, count in rows:
        status = BookingStatus(to_status)
        if is_creation:
            names: tuple[str, ...] = events_for_creation(status)
        elif is_same:
            # Not a status change (a move, a manual payment, a note): only a
            # reschedule counts, so status counts never move for these rows.
            names = (RESCHEDULED,) if is_moved else ()
        else:
            names = (event_for_status(status),)
        for name in names:
            counts[(organisation_id, name)] += count
    return [
        sources.CountRow(organisation_id=org, app=APP, event=name, count=count)
        for (org, name), count in sorted(counts.items())
    ]


def register() -> None:
    sources.register_source("bookings", events_per_organisation)
