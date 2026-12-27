"""Bookings' part of "Download your data": your bookings and waiting lists.

Found through the business's contact record that is linked to the account, and only the
rows made at or after the latest link of that contact (``contacts.link_history``). A
contact with no link date gives none, and a claim that is the contact's first row gives
every row. Never the text typed with a booking (the note, the name on the booking, the
cancellation reason: a booking does not show which account typed it), the business's
private notes, or the staff's timeline text; the history is status and time. A deposit is
what was due or asked for, never a proof that it was paid.
"""

from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.personal_data import Person, Section, money, read_pages, utc_text
from src.bookings.deposit_payments import awaits_acceptance
from src.bookings.models import (
    Booking,
    BookingAddOn,
    BookingEvent,
    BookingProfile,
    BookingSource,
    BookingStatus,
    Customer,
    Service,
    WaitlistEntry,
)
from src.contacts.link_history import linked_contacts, made_since_link
from src.contacts.models import Contact
from src.organisations.models import PlatformOrganisation
from src.utils.timezones import DEFAULT_TIMEZONE

#: Whether the booking was made on the public booking page, and not entered by the business.
_TYPED_ONLINE = Booking.source == BookingSource.ONLINE.value


def _collector(b: Any) -> str | None:
    """Who collects the deposit: the business by hand, or Barrels online."""
    if b.deposit_to_business_minor:
        return "the business"
    return "Barrels, online" if b.deposit_minor else None


def _online_deposit_due(b: Any) -> str | None:
    if not b.deposit_minor or awaits_acceptance(b):
        return None
    if (
        b.pay_after_acceptance
        and b.status == BookingStatus.CANCELLED.value
        and b.accepted_at is None
    ):
        return None
    return money(b.deposit_minor, b.currency)


def _clock(minutes: int) -> str:
    """Minutes after midnight as a time of day: 540 is ``09:00``."""
    return f"{minutes // 60:02d}:{minutes % 60:02d}"


async def about(session: AsyncSession, person: Person) -> list[Section]:
    linked = await linked_contacts(session, person)
    made_since = made_since_link(linked, Contact.id, Booking.created_at)
    bookings = await read_pages(
        session,
        select(
            Booking.id,
            PlatformOrganisation.name.label("business"),
            Service.name.label("service"),
            Booking.reference,
            Booking.starts_at,
            Booking.ends_at,
            Booking.status,
            Booking.pay_after_acceptance,
            Booking.accepted_at,
            Booking.price_minor,
            Booking.deposit_minor,
            Booking.deposit_to_business_minor,
            Booking.deposit_received_at,
            Booking.currency,
            Booking.rebook_reminder,
            _TYPED_ONLINE.label("online"),
            Booking.created_at,
            Booking.cancelled_at,
        )
        .join(Customer, Customer.id == Booking.customer_id)
        .join(Contact, Contact.id == Customer.contact_id)
        .join(Service, Service.id == Booking.service_id)
        .join(PlatformOrganisation, PlatformOrganisation.id == Booking.organisation_id)
        .where(Contact.user_id == person.user_id, made_since)
        .order_by(Booking.starts_at, Booking.id),
    )
    history = await read_pages(
        session,
        select(
            BookingEvent.booking_id,
            BookingEvent.from_status,
            BookingEvent.to_status,
            BookingEvent.created_at,
        )
        .join(Booking, Booking.id == BookingEvent.booking_id)
        .join(Customer, Customer.id == Booking.customer_id)
        .join(Contact, Contact.id == Customer.contact_id)
        .where(
            Contact.user_id == person.user_id,
            made_since,
            BookingEvent.staff_note.is_(False),
        )
        .order_by(BookingEvent.created_at, BookingEvent.id),
    )
    steps: dict[object, list[dict[str, str | None]]] = {}
    for e in history:
        steps.setdefault(e.booking_id, []).append(
            {"from": e.from_status, "to": e.to_status, "at": utc_text(e.created_at)}
        )
    added = await read_pages(
        session,
        select(BookingAddOn.booking_id, BookingAddOn.name)
        .join(Booking, Booking.id == BookingAddOn.booking_id)
        .join(Customer, Customer.id == Booking.customer_id)
        .join(Contact, Contact.id == Customer.contact_id)
        .where(Contact.user_id == person.user_id, made_since)
        .order_by(BookingAddOn.created_at, BookingAddOn.id),
    )
    add_ons: dict[object, list[str]] = {}
    for a in added:
        add_ons.setdefault(a.booking_id, []).append(a.name)
    waiting = await read_pages(
        session,
        select(
            PlatformOrganisation.name.label("business"),
            Service.name.label("service"),
            WaitlistEntry.wanted_on,
            WaitlistEntry.window_from,
            WaitlistEntry.window_to,
            WaitlistEntry.status,
            WaitlistEntry.created_at,
            WaitlistEntry.expires_at,
            BookingProfile.timezone,
        )
        .select_from(WaitlistEntry)
        .join(Service, Service.id == WaitlistEntry.service_id)
        .join(Contact, Contact.id == WaitlistEntry.contact_id)
        .join(
            PlatformOrganisation,
            PlatformOrganisation.id == WaitlistEntry.organisation_id,
        )
        .outerjoin(
            BookingProfile,
            BookingProfile.organisation_id == WaitlistEntry.organisation_id,
        )
        .where(
            Contact.user_id == person.user_id,
            made_since_link(linked, Contact.id, WaitlistEntry.created_at),
        )
        .order_by(WaitlistEntry.created_at, WaitlistEntry.id),
    )
    return [
        Section(
            "bookings",
            "Your bookings",
            [
                {
                    "business": b.business,
                    "service": b.service,
                    "added_services": add_ons.get(b.id, []),
                    "reference": b.reference,
                    "starts_at": utc_text(b.starts_at),
                    "ends_at": utc_text(b.ends_at),
                    "status": b.status,
                    "price": money(b.price_minor, b.currency),
                    "deposit_due_online": _online_deposit_due(b),
                    "deposit_due_once_accepted": money(b.deposit_minor, b.currency)
                    if awaits_acceptance(b)
                    else None,
                    "deposit_asked_by_the_business": money(
                        b.deposit_to_business_minor, b.currency
                    )
                    if b.deposit_to_business_minor
                    else None,
                    "who_collects_the_deposit": _collector(b),
                    "deposit_received_by_the_business_at": utc_text(
                        b.deposit_received_at
                    ),
                    "entered": "online" if b.online else "by the business",
                    "reminder_to_book_again": b.rebook_reminder,
                    "made_at": utc_text(b.created_at),
                    "cancelled_at": utc_text(b.cancelled_at),
                    "status_history": steps.get(b.id, []),
                }
                for b in bookings
            ],
            note="A deposit here is what was due or asked for, not a receipt. A pending request shows a deposit due only once accepted. A request cancelled before acceptance shows no online amount due. Only bookings "
            "made since the business's record was linked to your account, or that you claimed, are here. If we have no date for the link, none are here. The notes, "
            "names and reasons typed with a booking, the business's own notes about you and "
            "its staff's remarks are not in this file.",
        ),
        Section(
            "booking_waiting_lists",
            "Waiting lists you are on",
            [
                {
                    "business": w.business,
                    "service": w.service,
                    "wanted_on": utc_text(w.wanted_on),
                    "time_zone": w.timezone or DEFAULT_TIMEZONE,
                    "from_time": _clock(w.window_from),
                    "to_time": _clock(w.window_to),
                    "status": w.status,
                    "joined_at": utc_text(w.created_at),
                    "expires_at": utc_text(w.expires_at),
                }
                for w in waiting
            ],
            note="Only entries made since the business's record was linked to your account, or that you claimed. If we have no date for the link, none are here.",
        ),
    ]
