"""Studio actions (B5): the business's view of a booking and its decisions.

Every status change goes through ``public.transition``, the only place that
changes status and writes the ``BookingEvent``. ``actor_user_id`` is the
signed-in member, or ``None`` when an API key acts. Another organisation's booking
id answers 404. Service functions flush; routers commit.
"""

import logging
import uuid
from collections.abc import Callable, Sequence
from datetime import date, datetime, time, timedelta

from sqlalchemy import Row, func, select
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from src import email_layout as layout
from src.audit import service as audit_service
from src.auth.models import User
from src.contacts import service as contacts_service
from src.contacts.models import Contact
from src.exceptions import AppException
from src.payments import schemas as payment_schemas
from src.payments import service as payments_service
from src.payments.models import IntentStatus, ProviderKey
from src.utils.datetime import utc_now
from src.utils.timezones import local_to_utc, utc_to_local, zone

from . import (
    deposit_payments,
    emails,
    lifecycle,
    offers,
    public,
    references,
    service,
    waitlist_hooks,
)
from .completions import BUSINESS_COMPLETED_NOTE
from .events import reschedule_note
from .exceptions import (
    BookingConflictError,
    BookingDepositRecordError,
    BookingValidationError,
)
from .models import (
    Booking,
    BookingDepositReceivedMethod,
    BookingEvent,
    BookingEventReason,
    BookingProfile,
    BookingSource,
    BookingStatus,
    Customer,
    ProviderService,
    Service,
)
from .schemas import (
    BookingAddOnLine,
    BookingAgenda,
    BookingAgendaDay,
    BookingAgendaItem,
    BookingDepositReceivedCreate,
    BookingStudioCreate,
    BookingStudioCustomer,
    BookingStudioDetail,
    BookingStudioEvent,
)

MAX_AGENDA_DAYS = 62


# --- reading -------------------------------------------------------------------------


async def get_detail(
    session: AsyncSession, organisation_id: str, booking_id: uuid.UUID
) -> BookingStudioDetail:
    managed = await public.load_by_id(session, booking_id, organisation_id)
    return await _detail(session, managed)


def _history_reason(code: str | None) -> BookingEventReason | None:
    """The stored reason code, or None when it is not one of the fixed list. A value
    written outside the API must not take the whole booking page down (the column
    has no database constraint)."""
    if not code:
        return None
    try:
        return BookingEventReason(code)
    except ValueError:
        return None


async def _detail(
    session: AsyncSession,
    managed: public.Managed,
    *,
    accepted_without_payment: bool = False,
) -> BookingStudioDetail:
    booking, customer, contact = managed.booking, managed.customer, managed.contact
    events = (
        await session.scalars(
            select(BookingEvent)
            .where(BookingEvent.booking_id == booking.id)
            .order_by(BookingEvent.created_at, BookingEvent.id)
        )
    ).all()
    intent = await deposit_payments.find_deposit(session, booking)
    return BookingStudioDetail(
        id=booking.id,
        reference=booking.reference,
        status=BookingStatus(booking.status),
        source=BookingSource(booking.source),
        service_id=booking.service_id,
        service_name=managed.service.name,
        provider_id=booking.provider_id,
        provider_name=managed.provider.name,
        customer=BookingStudioCustomer(
            id=customer.id,
            name=public.booked_name(booking, contact),
            email=contact.email,
            phone=contact.phone,
            gets_mail=contact.gets_mail,
        ),
        starts_at=booking.starts_at,
        ends_at=booking.ends_at,
        timezone=managed.profile.timezone,
        rebook_reminder=booking.rebook_reminder,
        price_minor=booking.price_minor,
        price_varies=booking.price_varies,
        deposit_minor=booking.deposit_minor,
        deposit_to_business_minor=booking.deposit_to_business_minor,
        deposit_non_refundable=booking.deposit_non_refundable,
        returning_client=booking.returning_client_flagged_at is not None,
        payment_kind=deposit_payments.payment_kind(booking),
        balance_at_salon_minor=deposit_payments.balance_at_salon(
            booking.price_minor, booking.deposit_minor
        ),
        currency=booking.currency,
        notes=booking.notes,
        cancel_reason=booking.cancel_reason,
        cancelled_at=booking.cancelled_at,
        created_at=booking.created_at,
        deposit_received_at=booking.deposit_received_at,
        deposit_received_method=(
            BookingDepositReceivedMethod(booking.deposit_received_method)
            if booking.deposit_received_method
            else None
        ),
        deposit_received_reference=booking.deposit_received_reference,
        pay_after_acceptance=booking.pay_after_acceptance,
        accepted_at=booking.accepted_at,
        accepted_without_payment=accepted_without_payment,
        deposit_payment_link=(
            intent is not None
            and intent.provider is ProviderKey.STRIPE
            and intent.status
            in (IntentStatus.REQUIRES_PAYMENT, IntentStatus.PROCESSING)
        ),
        deposit_route=await deposit_payments.deposit_route(
            session, managed.profile, currency=booking.currency
        ),
        deposit_intent_id=intent.id if intent else None,
        deposit_provider=intent.provider if intent else None,
        deposit_captured_minor=intent.captured_minor if intent else 0,
        deposit_refunded_minor=intent.refunded_minor if intent else 0,
        events=[
            BookingStudioEvent(
                from_status=BookingStatus(e.from_status) if e.from_status else None,
                to_status=BookingStatus(e.to_status),
                actor_user_id=e.actor_user_id,
                note=e.note,
                reason=_history_reason(e.reason),
                created_at=e.created_at,
            )
            for e in events
        ],
        add_ons=[
            BookingAddOnLine(
                name=line.name,
                duration_min=line.duration_min,
                price_minor=line.price_minor,
            )
            for line in managed.add_ons
        ],
    )


#: Agenda flag: a booking waiting for its deposit whose hold releases within this.
HOLD_WARNING = timedelta(hours=2)


async def agenda_items(
    session: AsyncSession,
    profile: BookingProfile,
    rows: Sequence[Row[tuple[Booking, str, str]]],
) -> list[BookingAgendaItem]:
    """One ``BookingAgendaItem`` per ``(booking, service name, customer name)`` row, in
    the order given, with the add-ons, payment hold and deposit totals each costing one
    batched query for the whole page rather than one per booking.

    Both agenda routes use this, so they cannot drift apart: ``GET /org/bookings`` once
    built its items by hand, left out the required ``payment_kind`` and answered 500 for
    any window that held a booking (#2039)."""
    bookings = [booking for booking, _, _ in rows]
    add_on_lines = await service.booking_add_on_lines(
        session, [booking.id for booking in bookings]
    )
    moment = utc_now()
    holds = await deposit_payments.hold_minutes_for_bookings(session, profile, bookings)
    totals = await deposit_payments.deposit_totals(session, bookings)
    items: list[BookingAgendaItem] = []
    for booking, service_name, customer_name in rows:
        captured, refunded = totals.get(booking.id, (0, 0))
        hold_until = public.hold_ends_at(booking, holds.get(booking.id))
        expiring = hold_until is not None and hold_until <= moment + HOLD_WARNING
        items.append(
            BookingAgendaItem(
                id=booking.id,
                reference=booking.reference,
                provider_id=booking.provider_id,
                service_id=booking.service_id,
                service_name=service_name,
                customer_id=booking.customer_id,
                customer_name=customer_name,
                starts_at=booking.starts_at,
                ends_at=booking.ends_at,
                status=BookingStatus(booking.status),
                source=BookingSource(booking.source),
                price_minor=booking.price_minor,
                price_varies=booking.price_varies,
                deposit_minor=booking.deposit_minor,
                deposit_to_business_minor=booking.deposit_to_business_minor,
                deposit_received_at=booking.deposit_received_at,
                payment_kind=deposit_payments.payment_kind(booking),
                deposit_captured_minor=captured,
                deposit_refunded_minor=refunded,
                currency=booking.currency,
                add_on_names=[line.name for line in add_on_lines.get(booking.id, [])],
                returning_client=booking.returning_client_flagged_at is not None,
                expires_at=lifecycle.pending_expires_at(booking, profile),
                hold_expires_at=hold_until,
                hold_expires_soon=expiring,
                pay_after_acceptance=booking.pay_after_acceptance,
                accepted_at=booking.accepted_at,
            )
        )
    return items


async def search_by_reference(
    session: AsyncSession, organisation_id: str, *, reference: str
) -> list[BookingAgendaItem]:
    """The booking whose short reference is ``reference`` (case and spaces ignored),
    as an agenda item in a list of at most one. The reference is unique per business,
    so the match is exact: the lookup uses the unique index, never a scan.

    It searches only the business's own bookings and never answers to a manage token
    or signed link. Those stay the only way onto a manage page."""
    wanted = references.normalise_query(reference)
    if not wanted:
        return []
    rows = (
        await session.execute(
            select(
                Booking,
                Service.name,
                func.coalesce(Booking.booked_name, Contact.name, ""),
            )
            .join(Service, Service.id == Booking.service_id)
            .join(Customer, Customer.id == Booking.customer_id)
            .join(Contact, Contact.id == Customer.contact_id)
            .where(
                Booking.organisation_id == organisation_id,
                Booking.reference == wanted,
            )
        )
    ).all()
    if not rows:
        return []
    profile = await service.get_profile(session, organisation_id)
    return await agenda_items(session, profile, rows)


async def list_overlapping(
    session: AsyncSession,
    organisation_id: str,
    *,
    starts_from: datetime,
    ends_before: datetime,
) -> list[BookingAgendaItem]:
    """Bookings that overlap ``starts_from..ends_before``, earliest first, as full
    agenda items. Unlike ``agenda`` it is not grouped by day or paged.

    The profile is read only when there are bookings to describe. An organisation
    that has not set up Bookings has no profile, and must still get ``[]`` rather than
    the profile's 404, as it always did (``test_key_with_scope_reads_bookings``).

    The window is capped at ``MAX_AGENDA_DAYS``, like ``agenda``: the batched lookups
    bind every booking id in it, and an unbounded window can pass the driver's
    bind-parameter limit (#2045)."""
    first = service.as_naive_utc(starts_from)
    last = service.as_naive_utc(ends_before)
    if last - first > timedelta(days=MAX_AGENDA_DAYS):
        raise BookingValidationError(
            f"Ask for at most {MAX_AGENDA_DAYS} days at a time"
        )
    rows = (
        await session.execute(
            select(
                Booking,
                Service.name,
                func.coalesce(Booking.booked_name, Contact.name, ""),
            )
            .join(Service, Service.id == Booking.service_id)
            .join(Customer, Customer.id == Booking.customer_id)
            .join(Contact, Contact.id == Customer.contact_id)
            .where(
                Booking.organisation_id == organisation_id,
                Booking.starts_at < last,
                Booking.ends_at > first,
            )
            .order_by(Booking.starts_at, Booking.id)
        )
    ).all()
    if not rows:
        return []
    profile = await service.get_profile(session, organisation_id)
    return await agenda_items(session, profile, rows)


async def agenda(
    session: AsyncSession,
    organisation_id: str,
    *,
    from_date: date,
    to_date: date,
    provider_id: uuid.UUID | None,
    statuses: list[BookingStatus] | None,
    limit: int,
    offset: int,
) -> BookingAgenda:
    """Bookings that start on the local days ``from_date..to_date`` (inclusive),
    grouped by local day. Filtering, ordering and paging happen in SQL."""
    if to_date < from_date:
        raise BookingValidationError("to_date must not be before from_date")
    if (to_date - from_date).days >= MAX_AGENDA_DAYS:
        raise BookingValidationError(
            f"Ask for at most {MAX_AGENDA_DAYS} days at a time"
        )
    profile = await service.get_profile(session, organisation_id)
    tz = zone(profile.timezone)
    first = local_to_utc(from_date, time(0), tz)
    last = local_to_utc(to_date + timedelta(days=1), time(0), tz)
    conditions = [
        Booking.organisation_id == organisation_id,
        Booking.starts_at >= first,
        Booking.starts_at < last,
    ]
    if provider_id is not None:
        conditions.append(Booking.provider_id == provider_id)
    if statuses:
        conditions.append(Booking.status.in_([s.value for s in statuses]))
    total = (
        await session.scalar(
            select(func.count()).select_from(Booking).where(*conditions)
        )
        or 0
    )
    rows = (
        await session.execute(
            select(
                Booking,
                Service.name,
                func.coalesce(Booking.booked_name, Contact.name, ""),
            )
            .join(Service, Service.id == Booking.service_id)
            .join(Customer, Customer.id == Booking.customer_id)
            .join(Contact, Contact.id == Customer.contact_id)
            .where(*conditions)
            .order_by(Booking.starts_at, Booking.id)
            .limit(limit)
            .offset(offset)
        )
    ).all()
    items = await agenda_items(session, profile, rows)
    days: dict[date, list[BookingAgendaItem]] = {}
    for item in items:
        local_day = utc_to_local(item.starts_at, tz).date()
        days.setdefault(local_day, []).append(item)
    return BookingAgenda(
        timezone=profile.timezone,
        from_date=from_date,
        to_date=to_date,
        total=total,
        limit=limit,
        offset=offset,
        days=[BookingAgendaDay(day=day, bookings=days[day]) for day in sorted(days)],
    )


# --- actions -------------------------------------------------------------------------


logger = logging.getLogger(__name__)
WAIVED_NOTE = (
    "Accepted with online payment off: the deposit is now paid directly to the "
    "business, and the customer was not asked to pay by card. Mark it received when "
    "it arrives."
)
PAYMENT_NOT_STARTED = (
    "The payment could not be started, so the request is still pending. "
    "Try Confirm again in a moment."
)
TOO_CLOSE_TO_PAY_ONLINE = (
    "Too close to the start to take an online payment. Cancel the request, or let "
    "the customer book a later time."
)
ALREADY_ACCEPTED = "This request is already accepted and is waiting for payment"
PAID_WHILE_ACCEPTING = (
    "The deposit was paid while this request was being accepted. Open the booking "
    "again to see where it stands."
)


async def confirm(
    session: AsyncSession,
    organisation_id: str,
    booking_id: uuid.UUID,
    *,
    actor_user_id: uuid.UUID | None,
    now: datetime | None = None,
) -> BookingStudioDetail:
    """The business accepts a ``pending`` request. It becomes ``confirmed``, or,
    when a card payment is due only after acceptance (``pay_after_acceptance``),
    ``pending_payment``: the payment hold starts now and the customer is emailed
    how much to pay and by when. Nothing is sent to webhooks (the booking was
    announced when it was made); the customer is emailed."""
    managed = await public.load_by_id(session, booking_id, organisation_id, lock=True)
    booking = managed.booking
    status = BookingStatus(booking.status)
    if status is BookingStatus.PENDING_PAYMENT:
        if booking.pay_after_acceptance and booking.accepted_at is not None:
            raise BookingConflictError(ALREADY_ACCEPTED)
        raise BookingConflictError("This booking is waiting for its deposit")
    moment = now or utc_now()
    proven = public.address_proven(booking)  # read before a deposit is waived below
    waived = False
    if status is BookingStatus.PENDING and await _payment_due_on_acceptance(
        session, booking
    ):
        if await deposit_payments.online_payment_open(session, managed.profile):
            return await _accept_for_payment(
                session, managed, actor_user_id=actor_user_id, now=moment
            )
        # Online payment is off now (the entitlement or the collection changed since
        # the request was made). The only way left to collect is directly, so the
        # deposit becomes one paid to the business: nothing is held or refunded by
        # Barrels, and the booking follows the direct-payment path from here on.
        waived = True
        # Never convert a deposit that turned out to be paid. The booking row lock
        # makes that unreachable today, but zeroing a real payment is not worth
        # risking if a capture ever lands outside this transaction.
        if not await deposit_payments.cancel_unpaid_deposit(session, booking):
            raise BookingConflictError(PAID_WHILE_ACCEPTING)
        booking.deposit_to_business_minor = booking.deposit_minor
        booking.deposit_minor = 0
        booking.pay_after_acceptance = False
    await public.transition(
        session,
        booking,
        BookingStatus.CONFIRMED,
        actor_user_id=actor_user_id,
        note=WAIVED_NOTE if waived else "Confirmed by the business",
        now=moment,
    )
    booking.accepted_at = moment
    await public.queue_customer_email(
        session,
        managed,
        emails.customer_confirmed(public.build_mail(managed)),
        f"booking-confirmed:{booking.id}",
        kind="requested" if proven else "broadcast",
    )
    await session.flush()
    return await _detail(session, managed, accepted_without_payment=waived)


async def _payment_due_on_acceptance(session: AsyncSession, booking: Booking) -> bool:
    """True when accepting this request must ask the customer to pay: it is paid
    after acceptance, something is due and nothing has been captured for it."""
    if not booking.pay_after_acceptance or booking.deposit_minor <= 0:
        return False
    intent = await deposit_payments.find_deposit(session, booking)
    return intent is None or intent.captured_minor <= 0


async def _accept_for_payment(
    session: AsyncSession,
    managed: public.Managed,
    *,
    actor_user_id: uuid.UUID | None,
    now: datetime,
) -> BookingStudioDetail:
    """``pending`` becomes ``pending_payment``: the request is accepted and now
    waits for its payment. The payment and its hold start here, never earlier;
    paying confirms the booking (``deposits.confirm_paid``) and an unpaid hold is
    released by the sweeper (``deposits.expire_unpaid``) like any other."""
    booking, profile = managed.booking, managed.profile
    closest = timedelta(minutes=deposit_payments.ACCEPT_MIN_MINUTES_TO_START)
    if booking.starts_at - now < closest:
        # Never an impossible deadline: the customer could not pay in time.
        raise BookingConflictError(TOO_CLOSE_TO_PAY_ONLINE)
    await public.transition(
        session,
        booking,
        BookingStatus.PENDING_PAYMENT,
        actor_user_id=actor_user_id,
        note="Accepted by the business; waiting for payment",
        now=now,
    )
    booking.accepted_at = now
    # The hold is fixed before the checkout is made, so a card checkout ends with it.
    hold = deposit_payments.snapshot_accepted_hold(
        profile,
        booking,
        now,
        online=await deposit_payments.online_checkout(
            session, profile, currency=booking.currency
        ),
    )
    try:
        checkout_url = await deposit_payments.start_deposit(
            session,
            booking,
            managed.contact.mail_address,
            title=deposit_payments.checkout_title(
                booking, managed.service, profile, booking.deposit_minor
            ),
            checkout_expires_at=now
            + timedelta(minutes=max(hold, deposit_payments.CHECKOUT_MIN_MINUTES)),
            strict=True,
        )
    except AppException as error:
        # Nothing is kept (the transaction is not committed), so the request is still
        # pending and Confirm can be tried again.
        logger.warning(
            "deposit payment could not start on acceptance",
            extra={"booking_id": str(booking.id), "error_type": type(error).__name__},
        )
        raise BookingConflictError(PAYMENT_NOT_STARTED) from error
    mail = public.build_mail(managed)
    await public.queue_customer_email(
        session,
        managed,
        emails.customer_accepted(
            mail,
            amount_minor=booking.deposit_minor,
            pay_by=now + timedelta(minutes=hold),
            # The manage page carries the pay button and the way back from the
            # checkout; the checkout itself is the fallback when there is no page.
            pay_url=(mail.manage_url or checkout_url) if checkout_url else None,
        ),
        f"booking-accepted:{booking.id}",
        kind="requested",  # it has a deposit, so the address was proven
    )
    await session.flush()
    return await _detail(session, managed)


async def decline(
    session: AsyncSession,
    organisation_id: str,
    booking_id: uuid.UUID,
    *,
    actor_user_id: uuid.UUID | None,
    reason: str,
    reason_code: BookingEventReason | None = None,
    now: datetime | None = None,
    defer_refund: bool = False,
) -> BookingStudioDetail:
    """A ``pending`` request is refused: cancelled, slot released, any captured
    deposit refunded in full, the customer emailed once. ``defer_refund`` queues the
    refund for the worker (no provider call in the caller's transaction)."""
    managed = await public.load_by_id(session, booking_id, organisation_id, lock=True)
    if BookingStatus(managed.booking.status) is not BookingStatus.PENDING:
        raise BookingConflictError("Only a booking request can be declined")
    return await _cancel(
        session,
        managed,
        actor_user_id=actor_user_id,
        reason=reason,
        reason_code=reason_code,
        refund=True,
        note="Declined by the business",
        email=emails.customer_declined,
        dedupe_key=f"booking-declined:{managed.booking.id}",
        now=now or utc_now(),
        defer_refund=defer_refund,
    )


async def cancel(
    session: AsyncSession,
    organisation_id: str,
    booking_id: uuid.UUID,
    *,
    actor_user_id: uuid.UUID | None,
    reason: str,
    refund_deposit: bool | None,
    reason_code: BookingEventReason | None = None,
    now: datetime | None = None,
) -> BookingStudioDetail:
    """The business cancels an active booking. A captured deposit follows the
    cutoff policy unless ``refund_deposit`` says otherwise."""
    managed = await public.load_by_id(session, booking_id, organisation_id, lock=True)
    return await _cancel(
        session,
        managed,
        actor_user_id=actor_user_id,
        reason=reason,
        reason_code=reason_code,
        refund=refund_deposit,
        note="Cancelled by the business",
        email=emails.customer_cancelled_by_studio,
        dedupe_key=f"booking-cancelled-by-studio:{managed.booking.id}",
        now=now or utc_now(),
    )


async def _cancel(
    session: AsyncSession,
    managed: public.Managed,
    *,
    actor_user_id: uuid.UUID | None,
    reason: str,
    reason_code: BookingEventReason | None,
    refund: bool | None,
    note: str,
    email: Callable[[emails.BookingEmail, str | None], layout.EmailCard],
    dedupe_key: str,
    now: datetime,
    defer_refund: bool = False,
) -> BookingStudioDetail:
    booking = managed.booking
    previous = BookingStatus(booking.status)
    booking.cancel_reason = reason.strip()[:300]
    await public.transition(
        session,
        booking,
        BookingStatus.CANCELLED,
        actor_user_id=actor_user_id,
        note=note,
        reason=reason_code,
        now=now,
    )
    money = await deposit_payments.settle_cancellation(
        session,
        booking,
        managed.profile,
        previous=previous,
        refund=refund,
        now=now,
        defer_refund=defer_refund,
    )
    if money and deposit_payments.REFUND_BY_HAND in money:
        await public.refund_refused_notice(session, managed, "cancelled")
    if money:
        public.record_event(
            session,
            booking,
            BookingStatus.CANCELLED,
            BookingStatus.CANCELLED,
            actor_user_id=actor_user_id,
            note=money,
        )
    await public.emit_webhook(
        session,
        booking,
        "booking.cancelled",
        event_id=f"booking.cancelled:{booking.id}",
    )
    await public.queue_customer_email(
        session,
        managed,
        email(public.build_mail(managed), booking.cancel_reason),
        dedupe_key,
        kind="broadcast",
    )
    await session.flush()
    return await _detail(session, managed)


RESCHEDULABLE = (BookingStatus.PENDING, BookingStatus.CONFIRMED)


async def reschedule(
    session: AsyncSession,
    organisation_id: str,
    booking_id: uuid.UUID,
    new_starts_at: datetime,
    *,
    actor_user_id: uuid.UUID | None,
    now: datetime | None = None,
) -> BookingStudioDetail:
    """The business moves a pending or confirmed booking to another time, with
    the same provider and service, and the customer is emailed.

    Like entering a booking by hand, it does not consult the availability engine
    (staff may move a booking outside the weekly hours or inside the lead
    time); the new time must be in the future and on a whole minute (the slot
    grid), and ``booking_no_overlap`` still refuses a clash with 409. The status,
    token and any deposit stay as they are. Moving to the time it already has
    changes nothing and sends nothing. The email and the webhook are keyed to
    this move's own history row, so moving 10:00 to 11:00 and back to 10:00
    notifies three times, never swallowing the third."""
    moment = now or utc_now()
    managed = await public.load_by_id(session, booking_id, organisation_id, lock=True)
    booking, svc = managed.booking, managed.service
    if BookingStatus(booking.status) not in RESCHEDULABLE:
        raise BookingConflictError("Only a pending or confirmed booking can be moved")
    starts_at = service.as_naive_utc(new_starts_at)
    if starts_at == booking.starts_at:
        return await _detail(session, managed)
    if starts_at.second or starts_at.microsecond:
        raise BookingValidationError("The new time must be on a whole minute")
    if starts_at <= moment:
        raise BookingValidationError("The new time must be in the future")

    previous, previous_ends = booking.starts_at, booking.ends_at
    await public.move_booking(session, booking, svc, starts_at)
    current = BookingStatus(booking.status)
    event = public.record_event(
        session,
        booking,
        current,
        current,
        actor_user_id=actor_user_id,
        note=reschedule_note(previous, "the business"),
    )
    move = event.id
    await public.emit_webhook(
        session,
        booking,
        "booking.rescheduled",
        previous_starts_at=previous,
        previous_ends_at=previous_ends,
        event_id=f"booking.rescheduled:{booking.id}:{move}",
    )
    await public.queue_customer_email(
        session,
        managed,
        emails.customer_rescheduled_by_studio(
            public.build_mail(managed), confirmed=current is BookingStatus.CONFIRMED
        ),
        f"booking-rescheduled-by-studio:{booking.id}:{move}",
        kind="broadcast",
    )
    await session.flush()
    return await _detail(session, managed)


async def no_show(
    session: AsyncSession,
    organisation_id: str,
    booking_id: uuid.UUID,
    *,
    actor_user_id: uuid.UUID | None,
) -> BookingStudioDetail:
    return await _finish(
        session, organisation_id, booking_id, BookingStatus.NO_SHOW, actor_user_id
    )


async def complete(
    session: AsyncSession,
    organisation_id: str,
    booking_id: uuid.UUID,
    *,
    actor_user_id: uuid.UUID | None,
) -> BookingStudioDetail:
    """Mark a confirmed booking done; the rewards action is emitted by
    ``public.transition``."""
    return await _finish(
        session, organisation_id, booking_id, BookingStatus.COMPLETED, actor_user_id
    )


async def _finish(
    session: AsyncSession,
    organisation_id: str,
    booking_id: uuid.UUID,
    target: BookingStatus,
    actor_user_id: uuid.UUID | None,
) -> BookingStudioDetail:
    managed = await public.load_by_id(session, booking_id, organisation_id, lock=True)
    await public.transition(
        session,
        managed.booking,
        target,
        actor_user_id=actor_user_id,
        note=BUSINESS_COMPLETED_NOTE,
    )
    return await _detail(session, managed)


# --- create ------------------------------------------------------------------------


async def create_booking(
    session: AsyncSession,
    organisation_id: str,
    payload: BookingStudioCreate,
    *,
    actor_user_id: uuid.UUID | None,
    now: datetime | None = None,
) -> tuple[int, dict[str, object]]:
    """The business books a slot itself. Returns ``(201, detail as JSON)`` for
    ``run_idempotent``.

    Staff may book inside the lead time, past the horizon and outside the
    weekly hours (a walk-in, an after-hours favour, an appointment re-entered
    from another system), so the availability engine is not consulted. What
    still protects the diary is the ``booking_no_overlap`` constraint: a
    provider's time (buffers included) is never double-booked. The booking is
    ``confirmed`` with no deposit; the customer is emailed only on request."""
    moment = now or utc_now()
    profile = await service.get_profile(session, organisation_id)
    svc = await service.get_service(
        session, payload.service_id, organisation_id=organisation_id
    )
    provider = await service.get_provider(
        session, payload.provider_id, organisation_id=organisation_id
    )
    if not svc.active or not provider.active:
        raise BookingValidationError("That service or provider is not active")
    offered = await session.scalar(
        select(ProviderService).where(
            ProviderService.provider_id == provider.id,
            ProviderService.service_id == svc.id,
        )
    )
    if offered is None:
        raise BookingValidationError(f"{provider.name} does not offer {svc.name}")
    # The provider's own price and length for this service (#2054).
    offer = offers.effective_offer(svc, offered)
    if payload.send_confirmation and payload.customer_email is None:
        raise BookingValidationError("A confirmation email needs customer_email")

    customer, contact = await _studio_customer(
        session, organisation_id, payload, moment
    )
    reference = await references.next_reference(session, profile)
    issued = public.issue_manage_token(reference)
    starts_at = service.as_naive_utc(payload.starts_at)
    ends_at = starts_at + timedelta(minutes=offer.duration_min)
    booking = Booking(
        organisation_id=organisation_id,
        provider_id=provider.id,
        service_id=svc.id,
        customer_id=customer.id,
        reference=reference,
        # What this entry shows, whatever name the contact already holds.
        booked_name=public.single_line(payload.customer_name) or None,
        starts_at=starts_at,
        ends_at=ends_at,
        blocked_from=starts_at - timedelta(minutes=svc.buffer_before_min),
        blocked_until=ends_at + timedelta(minutes=svc.buffer_after_min),
        status=BookingStatus.CONFIRMED.value,
        source=BookingSource.STUDIO.value,
        price_minor=offer.price_minor,
        price_varies=svc.price_varies,
        deposit_minor=0,
        currency=profile.currency,
        notes=payload.notes.strip() if payload.notes else None,
        manage_token_hash=issued.token_hash,
        manage_secret_hash=issued.secret_hash,
    )
    try:
        async with session.begin_nested():
            session.add(booking)
            await session.flush()
    except DBAPIError as error:
        if not service.is_overlap_violation(error):
            raise
        raise BookingConflictError(public.SLOT_TAKEN) from error

    public.record_event(
        session,
        booking,
        None,
        BookingStatus.CONFIRMED,
        actor_user_id=actor_user_id,
        note="Entered by the business",
    )
    await waitlist_hooks.close_for_booking(
        session,
        profile.organisation_id,
        contact_id=contact.id,
        service_id=svc.id,
        wanted_on=utc_to_local(booking.starts_at, zone(profile.timezone)).date(),
    )
    await public.emit_webhook(
        session, booking, "booking.created", event_id=f"booking.created:{booking.id}"
    )
    managed = public.Managed(booking, profile, svc, provider, customer, contact)
    if payload.send_confirmation:
        await public.queue_customer_email(
            session,
            managed,
            emails.customer_received(
                public.build_mail(managed, issued.token), confirmed=True
            ),
            f"booking-confirmation:{booking.id}",
            kind="broadcast",
        )
    await session.flush()
    detail = await _detail(session, managed)
    return 201, detail.model_dump(mode="json")


async def _studio_customer(
    session: AsyncSession,
    organisation_id: str,
    payload: BookingStudioCreate,
    now: datetime,
) -> tuple[Customer, Contact]:
    """Reuse the contact with this email; without an email each entry is a new
    contact (a walk-in cannot be matched safely by name). No marketing consent is
    recorded: staff did not ask."""
    name = public.single_line(payload.customer_name)
    phone = payload.customer_phone.strip() if payload.customer_phone else None
    if payload.customer_email:
        contact = await contacts_service.upsert_contact(
            session,
            organisation_id,
            email=str(payload.customer_email).strip().lower(),
            name=name,
            phone=phone,
            source="bookings",
        )
    else:
        contact = await contacts_service.create_without_email(
            session, organisation_id, name=name, phone=phone, source="bookings"
        )
    customer = await public.customer_for_contact(session, organisation_id, contact, now)
    return customer, contact


# --- manual deposit ------------------------------------------------------------------

_DEPOSIT_OPEN = (
    BookingStatus.PENDING_PAYMENT,
    BookingStatus.PENDING,
    BookingStatus.CONFIRMED,
)


async def record_manual_deposit(
    session: AsyncSession,
    organisation_id: str,
    booking_id: uuid.UUID,
    payload: payment_schemas.ManualPaymentCreate,
    *,
    actor: User,
) -> tuple[int, dict[str, object]]:
    """Staff took the deposit outside Stripe (cash, bank transfer, cheque).

    Records it through the payments manual rail so the ledger, the
    ``bookings.deposit_paid`` outbox topic and ``deposit_captured_minor`` in the
    studio detail all follow from one charge. Locks the booking row, so two
    racing calls end with one charge and one 409. A deposit already captured
    (by Stripe or by hand) is 409; a ``pending_payment`` booking is confirmed by
    the outbox handler, exactly as for any other paid deposit."""
    managed = await public.load_by_id(session, booking_id, organisation_id, lock=True)
    booking = managed.booking
    if booking.deposit_minor <= 0:
        raise BookingConflictError("This booking has no deposit to record")
    if BookingStatus(booking.status) not in _DEPOSIT_OPEN:
        raise BookingConflictError("A closed booking cannot take a deposit")
    key = deposit_payments.intent_key(booking.id)
    intent = await payments_service.lock_intent_by_key(
        session, organisation_id=organisation_id, idempotency_key=key
    )
    if intent is None:
        await deposit_payments.start_manual_deposit(session, booking)
        intent = await payments_service.lock_intent_by_key(
            session, organisation_id=organisation_id, idempotency_key=key
        )
        if intent is None:  # pragma: no cover - create_intent just wrote it
            raise BookingConflictError("The deposit could not be started")
    if intent.source_type != deposit_payments.SOURCE_TYPE or intent.source_id != str(
        booking.id
    ):
        raise BookingConflictError("That payment does not belong to this booking")
    if intent.status == IntentStatus.SUCCEEDED.value:
        raise BookingConflictError("The deposit has already been paid")
    if intent.status in (IntentStatus.FAILED.value, IntentStatus.CANCELLED.value):
        raise BookingConflictError(
            "The card payment for this deposit has failed or expired, so it "
            "cannot be recorded by hand; the customer needs to book again"
        )
    if (
        intent.amount_minor != booking.deposit_minor
        or intent.currency != booking.currency
    ):
        raise BookingConflictError(
            "The deposit payment does not match the booking's deposit"
        )
    if intent.provider != ProviderKey.MANUAL.value:
        raise BookingConflictError(
            "The deposit is being paid online; that payment must expire or fail "
            "first (up to 30 minutes) before it can be recorded by hand"
        )
    paid = await payments_service.record_manual_payment(
        session,
        organisation_id=organisation_id,
        intent_id=intent.id,
        actor=actor,
        payload=payload,
    )
    audit_service.set_actor(session, actor.id)
    await audit_service.record_change(
        session,
        entity_type="booking",
        entity_id=str(booking.id),
        record_type="booking",
        record_id=str(booking.id),
        action="manual_deposit",
        changes={
            "deposit_captured_minor": (0, paid.captured_minor),
            "method": (None, payload.method.value),
            "reference": (None, payload.reference),
        },
        sensitive=frozenset({"reference"}),
        organisation_id=organisation_id,
    )
    status = BookingStatus(booking.status)
    public.record_event(
        session,
        booking,
        status,
        status,
        actor_user_id=actor.id,
        note=f"{deposit_payments.payment_noun(booking)} recorded by hand ({payload.method.value})",
    )
    await session.flush()
    detail = await _detail(session, managed)
    return 200, detail.model_dump(mode="json")


# --- deposit paid to the business (issue #1869) ---------------------------------------

# A completed booking takes its deposit too: the business often takes a cash deposit
# at the visit, after it has marked the booking done. Cancelled, declined and no-show
# bookings do not.
_DEPOSIT_RECEIVABLE = (
    BookingStatus.PENDING,
    BookingStatus.CONFIRMED,
    BookingStatus.COMPLETED,
)
_METHOD_LABELS = {
    BookingDepositReceivedMethod.CASH: "cash",
    BookingDepositReceivedMethod.BANK_TRANSFER: "bank transfer",
    BookingDepositReceivedMethod.PAYPAL: "PayPal",
    BookingDepositReceivedMethod.OTHER: "other",
}


def _require_business_deposit(booking: Booking) -> None:
    if booking.deposit_to_business_minor <= 0:
        raise BookingDepositRecordError(
            "This booking has no deposit paid to the business", "NO_BUSINESS_DEPOSIT"
        )
    if BookingStatus(booking.status) not in _DEPOSIT_RECEIVABLE:
        raise BookingDepositRecordError(
            "Only a pending, confirmed or completed booking can have its deposit recorded",
            "BOOKING_NOT_OPEN",
        )


async def mark_deposit_received(
    session: AsyncSession,
    organisation_id: str,
    booking_id: uuid.UUID,
    payload: BookingDepositReceivedCreate,
    *,
    actor: User,
    now: datetime | None = None,
) -> BookingStudioDetail:
    """Staff record that the deposit paid to the business by hand arrived. No money
    moves through Barrels and no ledger entry is written. Audited, with a staff-only
    history note that sends no calendar update. Mails are not sent. For a customer whose
    contact is erased the reference is not kept: it is often the name on a transfer."""
    moment = now or utc_now()
    managed = await public.load_by_id(session, booking_id, organisation_id, lock=True)
    booking = managed.booking
    _require_business_deposit(booking)
    if booking.deposit_received_at is not None:
        raise BookingDepositRecordError(
            "This deposit is already marked received", "DEPOSIT_ALREADY_RECEIVED"
        )
    received_at = (
        service.as_naive_utc(payload.received_at)
        if payload.received_at is not None
        else moment
    )
    if received_at > moment:
        raise BookingDepositRecordError(
            "The time a deposit arrived cannot be in the future",
            "DEPOSIT_RECEIVED_IN_FUTURE",
            422,
        )
    reference = (payload.reference or "").strip() or None
    note = f"Deposit received by {_METHOD_LABELS[payload.method]}"
    if reference:
        # Read after the booking is locked: an erasure that ran meanwhile has cleared it.
        await session.refresh(managed.contact, ["erased_at"])
        if managed.contact.erased_at is not None:
            reference = None
            note += ". The reference is not kept: the customer's details are erased"
    booking.deposit_received_at = received_at
    booking.deposit_received_method = payload.method.value
    booking.deposit_received_reference = reference
    audit_service.set_actor(session, actor.id)
    await audit_service.record_change(
        session,
        entity_type="booking",
        entity_id=str(booking.id),
        record_type="booking",
        record_id=str(booking.id),
        action="deposit_received",
        changes={
            "deposit_received_at": (None, received_at.isoformat()),
            "deposit_received_method": (None, payload.method.value),
            "deposit_received_reference": (None, reference),
        },
        sensitive=frozenset({"deposit_received_reference"}),
        organisation_id=organisation_id,
    )
    status = BookingStatus(booking.status)
    public.record_event(
        session,
        booking,
        status,
        status,
        actor_user_id=actor.id,
        note=note,
        staff_note=True,
    )
    await session.flush()
    return await _detail(session, managed)


async def undo_deposit_received(
    session: AsyncSession,
    organisation_id: str,
    booking_id: uuid.UUID,
    *,
    actor: User,
) -> BookingStudioDetail:
    """Staff take back a deposit receipt recorded in error. Audited, with a staff-only
    history note."""
    managed = await public.load_by_id(session, booking_id, organisation_id, lock=True)
    booking = managed.booking
    _require_business_deposit(booking)
    if booking.deposit_received_at is None:
        raise BookingDepositRecordError(
            "This deposit is not marked received", "DEPOSIT_NOT_RECEIVED"
        )
    previous_at = booking.deposit_received_at
    previous_method = booking.deposit_received_method
    previous_reference = booking.deposit_received_reference
    booking.deposit_received_at = None
    booking.deposit_received_method = None
    booking.deposit_received_reference = None
    audit_service.set_actor(session, actor.id)
    await audit_service.record_change(
        session,
        entity_type="booking",
        entity_id=str(booking.id),
        record_type="booking",
        record_id=str(booking.id),
        action="deposit_undone",
        changes={
            "deposit_received_at": (previous_at.isoformat(), None),
            "deposit_received_method": (previous_method, None),
            "deposit_received_reference": (previous_reference, None),
        },
        sensitive=frozenset({"deposit_received_reference"}),
        organisation_id=organisation_id,
    )
    status = BookingStatus(booking.status)
    public.record_event(
        session,
        booking,
        status,
        status,
        actor_user_id=actor.id,
        note="Deposit receipt undone",
        staff_note=True,
    )
    await session.flush()
    return await _detail(session, managed)
