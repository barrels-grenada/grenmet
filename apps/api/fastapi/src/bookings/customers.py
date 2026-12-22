"""The studio's customers list: one row per customer, built from the bookings.

Read only. Name, email and phone come from the contact (ADR-0028); the booking
facts are grouped, searched, ordered and paged in SQL.
"""

import re
import uuid

from sqlalchemy import ColumnElement, case, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import shown_names
from src.auth.models import User
from src.contacts.models import Contact
from src.utils.datetime import utc_now

from .exceptions import BookingConflictError, BookingNotFoundError
from .models import (
    ACTIVE_STATUSES,
    Booking,
    BookingStatus,
    Customer,
    CustomerNoteVersion,
)
from .schemas import (
    BookingCustomerList,
    BookingCustomerListItem,
    BookingCustomerNoteHistory,
    BookingCustomerNotes,
    BookingCustomerNoteVersion,
    BookingNoteSource,
)

#: A booking that was cancelled never counts towards a customer's bookings.
_COUNTED = [
    status.value for status in BookingStatus if status != BookingStatus.CANCELLED
]
#: A past booking is a visit when it was kept (not cancelled, not a no-show).
_VISITED = (BookingStatus.CONFIRMED.value, BookingStatus.COMPLETED.value)
_UPCOMING = [status.value for status in ACTIVE_STATUSES]
#: Shortest run of digits treated as a phone search.
_MIN_PHONE_DIGITS = 3


def _search(q: str | None) -> list[ColumnElement[bool]]:
    """Case-insensitive match on name, email or phone. A search made of digits
    (three or more, with no letter or ``@``) also matches phone numbers on
    their digits alone, so "4735550100" finds "+1 473 555 0100"; the same
    digits still match a name or an email that contains them."""
    term = (q or "").strip()
    if not term:
        return []
    escaped = term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    pattern = f"%{escaped}%"
    matches: list[ColumnElement[bool]] = [
        Contact.name.ilike(pattern, escape="\\"),
        Contact.email.ilike(pattern, escape="\\"),
        Contact.phone.ilike(pattern, escape="\\"),
    ]
    digits = re.sub(r"\D", "", term)
    if len(digits) >= _MIN_PHONE_DIGITS and not re.search(r"[A-Za-z@]", term):
        matches.append(
            func.regexp_replace(Contact.phone, r"\D", "", "g").like(f"%{digits}%")
        )
    return [or_(*matches)]


async def list_customers(
    session: AsyncSession,
    organisation_id: str,
    *,
    q: str | None,
    limit: int,
    offset: int,
) -> BookingCustomerList:
    """The organisation's customers that have at least one booking that was not
    cancelled: who has a booking coming up first (soonest first), then the most
    recent visit. An erased contact is left out: nothing is left to show."""
    moment = utc_now()
    counted = Booking.status.in_(_COUNTED)
    bookings_count = func.count(Booking.id).filter(counted)
    last_visit_at = func.max(
        case(
            (
                (Booking.starts_at < moment) & Booking.status.in_(_VISITED),
                Booking.starts_at,
            )
        )
    )
    next_booking_at = func.min(
        case(
            (
                (Booking.starts_at >= moment) & Booking.status.in_(_UPCOMING),
                Booking.starts_at,
            )
        )
    )
    grouped = (
        select(
            Customer.id.label("id"),
            Contact.name.label("name"),
            Contact.email.label("email"),
            Contact.phone.label("phone"),
            bookings_count.label("bookings_count"),
            last_visit_at.label("last_visit_at"),
            next_booking_at.label("next_booking_at"),
        )
        .join(Contact, Contact.id == Customer.contact_id)
        .join(Booking, Booking.customer_id == Customer.id)
        .where(
            Customer.organisation_id == organisation_id,
            Contact.organisation_id == organisation_id,
            Booking.organisation_id == organisation_id,
            Contact.erased_at.is_(None),
            *_search(q),
        )
        .group_by(Customer.id, Contact.id)
        .having(bookings_count > 0)
        .subquery()
    )
    total = await session.scalar(select(func.count()).select_from(grouped)) or 0
    rows = (
        await session.execute(
            select(grouped)
            .order_by(
                grouped.c.next_booking_at.asc().nulls_last(),
                grouped.c.last_visit_at.desc().nulls_last(),
                func.lower(func.coalesce(grouped.c.name, "")),
                grouped.c.id,
            )
            .limit(limit)
            .offset(offset)
        )
    ).all()
    return BookingCustomerList(
        total=total,
        limit=limit,
        offset=offset,
        customers=[
            BookingCustomerListItem(
                id=row.id,
                name=row.name or "",
                email=row.email,
                phone=row.phone,
                bookings_count=row.bookings_count,
                last_visit_at=row.last_visit_at,
                next_booking_at=row.next_booking_at,
                returning=row.bookings_count > 1,
            )
            for row in rows
        ],
    )


# --- private notes (#2054) -------------------------------------------------------------


async def _own_customer(
    session: AsyncSession, organisation_id: str, customer_id: uuid.UUID
) -> Customer:
    """This business's customer, or 404: another business's id reads as unknown."""
    customer = await session.scalar(
        select(Customer).where(
            Customer.id == customer_id, Customer.organisation_id == organisation_id
        )
    )
    if customer is None:
        raise BookingNotFoundError("Customer")
    return customer


#: The most versions one history read returns, newest first.
HISTORY_LIMIT = 50


def _name(first: str | None, last: str | None, email: str | None) -> str | None:
    """A team member's name, or None when the account is gone or has none to show."""
    return shown_names.shown_name(first, last, email) if email else None


async def _latest_editor(session: AsyncSession, customer_id: uuid.UUID) -> str | None:
    """Who saved the newest version: None when it was a merge, or its account is gone
    or has no name. The newest version is chosen first, then its saver looked up, so
    a merge never shows an earlier person's name over text they did not write."""
    row = (
        await session.execute(
            select(User.first_name, User.last_name, User.email)
            .select_from(CustomerNoteVersion)
            .outerjoin(User, User.id == CustomerNoteVersion.changed_by_user_id)
            .where(CustomerNoteVersion.customer_id == customer_id)
            .order_by(CustomerNoteVersion.changed_at.desc(), CustomerNoteVersion.id)
            .limit(1)
        )
    ).first()
    return _name(*row) if row else None


async def _notes(session: AsyncSession, customer: Customer) -> BookingCustomerNotes:
    return BookingCustomerNotes(
        customer_id=customer.id,
        staff_notes=customer.staff_notes,
        updated_at=customer.staff_notes_updated_at,
        updated_by_name=(
            await _latest_editor(session, customer.id) if customer.staff_notes else None
        ),
    )


async def get_notes(
    session: AsyncSession, organisation_id: str, customer_id: uuid.UUID
) -> BookingCustomerNotes:
    customer = await _own_customer(session, organisation_id, customer_id)
    return await _notes(session, customer)


async def get_history(
    session: AsyncSession, organisation_id: str, customer_id: uuid.UUID
) -> BookingCustomerNoteHistory:
    """Every saved version of the notes, newest first (at most ``HISTORY_LIMIT``),
    with who saved it. Read only."""
    customer = await _own_customer(session, organisation_id, customer_id)
    rows = (
        await session.execute(
            select(CustomerNoteVersion, User.first_name, User.last_name, User.email)
            .outerjoin(User, User.id == CustomerNoteVersion.changed_by_user_id)
            .where(CustomerNoteVersion.customer_id == customer.id)
            .order_by(CustomerNoteVersion.changed_at.desc(), CustomerNoteVersion.id)
            .limit(HISTORY_LIMIT)
        )
    ).all()
    return BookingCustomerNoteHistory(
        customer_id=customer.id,
        versions=[
            BookingCustomerNoteVersion(
                staff_notes=version.staff_notes,
                source=BookingNoteSource(version.source),
                changed_by_name=_name(first, last, email),
                changed_at=version.changed_at,
            )
            for version, first, last, email in rows
        ],
    )


#: Re-locks after a merge moved the customer; more moves than this is a conflict.
_MAX_CUSTOMER_MOVES = 3


async def set_notes(
    session: AsyncSession,
    organisation_id: str,
    customer_id: uuid.UUID,
    staff_notes: str | None,
    *,
    actor_id: uuid.UUID,
) -> BookingCustomerNotes:
    """Replace the notes and keep the new text as a version (who and when). Flushes;
    the router commits. The text is never logged.

    An erased person's customer takes no new notes: erasure already ran, and nothing
    would clear health detail written afterwards (409)."""
    customer = await _own_customer(session, organisation_id, customer_id)
    # Lock the contact the customer belongs to, then re-read the customer under that
    # lock. A merge can move the customer to another contact (or delete it) after the
    # read above, so repeat until the customer and its lock agree (#2236). Erasing
    # that contact waits for this save, and clears what it wrote, or has committed and
    # this refuses. Without the lock a commit between the check and the write restored
    # the notes the erase had just cleared (#2071).
    contact_id = customer.contact_id
    for _ in range(_MAX_CUSTOMER_MOVES):
        erased = await session.scalar(
            select(Contact.erased_at).where(Contact.id == contact_id).with_for_update()
        )
        current = await session.scalar(
            select(Customer)
            .where(
                Customer.id == customer_id,
                Customer.organisation_id == organisation_id,
            )
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if current is None:
            # Folded into another customer by a merge while this save waited.
            raise BookingNotFoundError("Customer")
        if current.contact_id == contact_id:
            break
        contact_id = current.contact_id
    else:
        raise BookingConflictError(
            "This customer was being merged while the notes were saved. Try again."
        )
    customer = current
    if erased is not None:
        raise BookingConflictError(
            "This customer's details were erased, so no notes can be kept about them."
        )
    if staff_notes == customer.staff_notes:
        # A re-save of the same text (a double click) adds no version.
        return await _notes(session, customer)
    now = utc_now()
    customer.staff_notes = staff_notes
    customer.staff_notes_updated_at = now if staff_notes else None
    session.add(
        CustomerNoteVersion(
            organisation_id=organisation_id,
            customer_id=customer.id,
            staff_notes=staff_notes,
            source=BookingNoteSource.EDIT.value,
            changed_by_user_id=actor_id,
            changed_at=now,
        )
    )
    await session.flush()
    return await _notes(session, customer)
