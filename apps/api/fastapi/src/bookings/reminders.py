"""Booking reminders (hourly job ``enqueue_booking_reminders``).

Confirmed bookings, and bookings still waiting for the business to confirm
(``pending``), that start within the business's reminder lead time
(``BookingProfile.reminder_lead_hours``: 2, 12, 24 or 48 hours, default 24) get
one reminder email on the platform outbox. A pending booking's reminder says the business has not
confirmed it yet. The outbox's unique ``(topic, dedupe_key)`` with
``booking-reminder:<booking id>`` makes the job safe to repeat: each booking is
queued once however often it runs, so a booking that was reminded as pending and
is confirmed later is not reminded a second time, and a business that changes its
lead time does not remind a booking again. Already queued bookings are left out in
SQL, so each run only loads bookings still due. The reminder carries a signed
manage link (``manage_link``, minted now) and, for a guest, the account invitation.

Mail can wait for hours when the provider is down, so each reminder is checked right
before it is sent (``send_check``). One for a booking that was cancelled or moved is
dropped. The next run queues a moved booking for its new time, and does not wait for the
old mail's next try (``_set_moved_aside``).

The same job queues reminders to book again (``enqueue_due_rebook_reminders``):
one email, once, for a customer who ticked the box when booking a service that
offers it (``Service.rebook_after_days``).
"""

import uuid
from datetime import datetime, time, timedelta

from sqlalchemy import (
    DateTime,
    Exists,
    String,
    and_,
    cast,
    exists,
    func,
    literal,
    or_,
    select,
)
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased
from sqlalchemy.orm.attributes import flag_modified

from src import email_layout as layout
from src import outbox, rls
from src.audit import rls_bypass
from src.config import settings
from src.contacts.models import Contact
from src.notifications import outbox_handlers
from src.notifications.sender_identity import business_identity
from src.outbox import Outbox, OutboxMessage, OutboxStatus
from src.utils.datetime import utc_now
from src.utils.timezones import local_to_utc, utc_to_local, zone

from . import emails, lifecycle, manage_link, public
from .config import bookings_settings
from .models import (
    Booking,
    BookingProfile,
    BookingStatus,
    Customer,
    Provider,
    Service,
)

#: The longest lead time a business can choose (``schemas.ReminderLeadHours``). It
#: bounds the scan on ``starts_at``; each business's own lead time narrows it.
MAX_REMINDER_WINDOW = timedelta(hours=48)
REMINDER_DEDUPE_PREFIX = "booking-reminder:"
REMINDED_STATUSES = (BookingStatus.CONFIRMED.value, BookingStatus.PENDING.value)
#: A visit that went ahead: completed, or confirmed and never marked otherwise
#: (many businesses never mark bookings completed). Cancelled, declined and
#: no-show visits get no reminder.
REBOOK_STATUSES = (BookingStatus.CONFIRMED.value, BookingStatus.COMPLETED.value)
#: A later booking with any of these statuses means the customer already booked
#: again, so the reminder is not needed.
REBOOKED_STATUSES = (
    BookingStatus.PENDING_PAYMENT.value,
    BookingStatus.PENDING.value,
    BookingStatus.CONFIRMED.value,
    BookingStatus.COMPLETED.value,
)
#: The reminder goes out at 10:00 in the business's time zone on the day it is
#: due, never in the night.
REBOOK_LOCAL_TIME = time(10, 0)
#: A reminder not sent within a week of its time (the worker was down, say) is
#: dropped: a late nudge is worse than none.
REBOOK_LATEST = timedelta(days=7)
REBOOK_BATCH = 500
#: How long the stop link in a reminder keeps working after the latest send time.
REBOOK_STOP_VALIDITY = timedelta(days=30)
REBOOK_DEDUPE_PREFIX = "booking-rebook:"


async def enqueue_due_reminders(
    session: AsyncSession,
    *,
    now: datetime | None = None,
    organisation_id: str | None = None,
) -> int:
    """The hourly job sweeps every business, so it runs under the audited
    row-level security bypass (ADR-0071). See ``_enqueue_due_reminders``."""
    async with rls.bypass(session, rls.BypassReason.WORKER):
        queued = await _enqueue_due_reminders(
            session, now=now, organisation_id=organisation_id
        )
    # One record per job, not per call into the sweep.
    await rls_bypass.record_bypass(
        session, rls.BypassReason.WORKER, job="booking_reminders"
    )
    return queued


async def _enqueue_due_reminders(
    session: AsyncSession,
    *,
    now: datetime | None = None,
    organisation_id: str | None = None,
) -> int:
    """Queue reminders for bookings starting within their business's lead time
    (``reminder_lead_hours``). The caller commits.

    Returns how many reminders were newly queued. ``organisation_id`` limits the run
    to one organisation (tests, backfills)."""
    moment = now or utc_now()
    await _set_moved_aside(session, organisation_id, moment)
    lead = func.make_interval(0, 0, 0, 0, BookingProfile.reminder_lead_hours)
    # Already queued (once per booking, whatever the lead time was then): left out
    # in SQL, so a lead-time change never reminds a booking twice and sent
    # reminders are not loaded again every hour.
    queued_before = exists().where(
        Outbox.topic == outbox_handlers.EMAIL_SEND,
        Outbox.dedupe_key == literal(REMINDER_DEDUPE_PREFIX) + cast(Booking.id, String),
    )
    query = (
        select(Booking, BookingProfile, Service, Provider, Customer, Contact)
        .join(BookingProfile, BookingProfile.organisation_id == Booking.organisation_id)
        .join(Service, Service.id == Booking.service_id)
        .join(Provider, Provider.id == Booking.provider_id)
        .join(Customer, Customer.id == Booking.customer_id)
        .join(Contact, Contact.id == Customer.contact_id)
        .where(
            Booking.status.in_(REMINDED_STATUSES),
            Booking.starts_at > moment,
            Booking.starts_at <= moment + MAX_REMINDER_WINDOW,
            Booking.starts_at - lead <= moment,
            Contact.email_hash.is_not(None),
            Contact.email.is_not(None),
            ~queued_before,
        )
        .order_by(Booking.starts_at)
    )
    if organisation_id is not None:
        query = query.where(Booking.organisation_id == organisation_id)
    queued = 0
    for booking, profile, service, provider, customer, contact in (
        await session.execute(query)
    ).all():
        if not contact.mail_address:
            continue
        managed = public.Managed(
            booking,
            profile,
            service,
            provider,
            customer,
            contact,
            await public.add_on_lines(session, booking.id),
        )
        message = emails.customer_reminder(
            public.build_mail(managed),
            confirmed=booking.status == BookingStatus.CONFIRMED.value,
        )
        sender = await business_identity(
            session,
            booking.organisation_id,
            profile.display_name,
            profile.contact_email,
        )
        if await outbox_handlers.enqueue_email(
            session,
            to_email=contact.mail_address,
            subject=message.subject,
            template=layout.CARD_TEMPLATE,
            props=layout.to_props(message),
            transactional=True,
            dedupe_key=f"{REMINDER_DEDUPE_PREFIX}{booking.id}",
            useless_after=booking.starts_at,
            written_for=booking.starts_at.isoformat(),
            kind="broadcast",
            organisation_id=booking.organisation_id,
            from_name=sender.from_name,
            reply_to=sender.reply_to,
        ):
            queued += 1
    return queued


async def _set_moved_aside(
    session: AsyncSession, organisation_id: str | None, moment: datetime
) -> None:
    """Free the key of a changed reminder. A worker already sending it keeps its lock."""
    booking_key = literal(REMINDER_DEDUPE_PREFIX) + cast(Booking.id, String)
    moved = (
        select(Outbox, Booking.starts_at, BookingProfile.timezone)
        .join(Booking, Outbox.dedupe_key == booking_key)
        .join(BookingProfile, BookingProfile.organisation_id == Booking.organisation_id)
        .where(
            Booking.starts_at > moment,
            Outbox.topic == outbox_handlers.EMAIL_SEND,
            Outbox.status.in_((OutboxStatus.PENDING.value, OutboxStatus.DEAD.value)),
            or_(
                Outbox.payload["written_for"].astext.is_(None),
                cast(Outbox.payload["written_for"].astext, DateTime)
                != Booking.starts_at,
            ),
        )
        .with_for_update(of=Outbox, skip_locked=True)
    )
    if organisation_id is not None:
        moved = moved.where(Booking.organisation_id == organisation_id)
    found = await session.execute(moved.execution_options(populate_existing=True))
    for row, starts_at, timezone in found.all():
        if "written_for" not in row.payload and not _says_another_time(
            row, starts_at, timezone
        ):
            continue  # it may have arrived already, so it keeps its key
        retired_key = f"{row.dedupe_key}:{row.id}"
        # Old workers also leave done rows alone.
        if row.status == OutboxStatus.PENDING.value:
            outbox.erase_payload(row, row.updated_at)
        row.dedupe_key = retired_key
        flag_modified(row, "updated_at")
    await session.flush()


@outbox_handlers.send_check(REMINDER_DEDUPE_PREFIX)
async def _reminder_not_to_send(
    session: AsyncSession, message: OutboxMessage
) -> str | None:
    """A reminder that waited: its booking is not on any more, or was moved."""
    booking_id, _, set_aside = message.dedupe_key.removeprefix(
        REMINDER_DEDUPE_PREFIX
    ).partition(":")
    if set_aside:
        return "The booking was moved to another time"
    booking = (
        await session.execute(
            select(Booking.status, Booking.starts_at, BookingProfile.timezone)
            .join(
                BookingProfile,
                BookingProfile.organisation_id == Booking.organisation_id,
            )
            .where(Booking.id == uuid.UUID(booking_id))
        )
    ).one_or_none()
    if booking is None or booking.status not in REMINDED_STATUSES:
        return "The booking is not on any more"
    if booking.starts_at <= utc_now():
        return "The booking has already started"
    written_for = message.payload.get("written_for")
    if written_for is None:
        return _says_another_time(message, booking.starts_at, booking.timezone)
    if written_for != booking.starts_at.isoformat():
        return "The booking was moved to another time"
    return None


def _says_another_time(
    row: Outbox | OutboxMessage, starts_at: datetime, timezone: str
) -> str | None:
    """Why a reminder from a server before the mark must not go out: its own "When" row
    does not name the booking's time."""
    rows = (row.payload.get("props") or {}).get("rows") or []
    said = [line["value"] for line in rows if line.get("label") == emails.WHEN_LABEL]
    if not said:
        return "The reminder needs to be rebuilt for the current time"
    if not said[0].startswith(emails.when_text(starts_at, zone(timezone))):
        return "The booking was moved to another time"
    return None


def rebook_stop_api_url(token: str) -> str | None:
    """The one-click stop address (``POST``) for a reminder's stop token, or None
    while no public API address is configured."""
    if settings.API_BASE_URL is None:
        return None
    base = str(settings.API_BASE_URL).rstrip("/")
    return f"{base}{settings.API_V1_STR}/bookings/public/rebook-reminders/{token}/stop"


def rebook_due_at(ends_at: datetime, days: int, timezone: str) -> datetime:
    """When a reminder to book again is due, as naive UTC: 10:00 local time on the
    local day ``days`` after the visit ended."""
    tz = zone(timezone)
    day = utc_to_local(ends_at + timedelta(days=days), tz).date()
    return local_to_utc(day, REBOOK_LOCAL_TIME, tz)


def _rebooked() -> Exists:
    """Whether the customer of ``Booking`` has a later booking."""
    later = aliased(Booking)
    return exists().where(
        later.customer_id == Booking.customer_id,
        later.id != Booking.id,
        later.starts_at > Booking.starts_at,
        later.status.in_(REBOOKED_STATUSES),
    )


#: A booking whose customer gets a reminder to book again: asked for it, the visit went
#: ahead, the business still offers it, and no later booking.
_WANTS_REBOOK = (
    Booking.rebook_reminder.is_(True),
    Booking.status.in_(REBOOK_STATUSES),
    Service.active.is_(True),
    Service.rebook_after_days.is_not(None),
    BookingProfile.enabled.is_(True),
    BookingProfile.paused_at.is_(None),
    ~_rebooked(),
)


@outbox_handlers.send_check(REBOOK_DEDUPE_PREFIX)
async def _rebook_not_to_send(
    session: AsyncSession, message: OutboxMessage
) -> str | None:
    """A reminder to book again that waited, asked by the rules it was queued by."""
    booking_id = message.dedupe_key.removeprefix(REBOOK_DEDUPE_PREFIX)
    wanted = await session.scalar(
        select(Booking.id)
        .join(Service, Service.id == Booking.service_id)
        .join(BookingProfile, BookingProfile.organisation_id == Booking.organisation_id)
        .where(Booking.id == uuid.UUID(booking_id), *_WANTS_REBOOK)
    )
    return None if wanted else "The reminder to book again is not wanted any more"


async def enqueue_due_rebook_reminders(
    session: AsyncSession,
    *,
    now: datetime | None = None,
    organisation_id: str | None = None,
) -> int:
    """The hourly job sweeps every business, so it runs under the audited
    row-level security bypass (ADR-0071). See ``_enqueue_due_rebook_reminders``."""
    async with rls.bypass(session, rls.BypassReason.WORKER):
        queued = await _enqueue_due_rebook_reminders(
            session, now=now, organisation_id=organisation_id
        )
    # One record per job, not per call into the sweep.
    await rls_bypass.record_bypass(
        session, rls.BypassReason.WORKER, job="booking_rebook_reminders"
    )
    return queued


async def _enqueue_due_rebook_reminders(
    session: AsyncSession,
    *,
    now: datetime | None = None,
    organisation_id: str | None = None,
) -> int:
    """Queue the reminders to book again that are due. The caller commits.

    A booking qualifies when the customer ticked the box, the visit went ahead
    (``REBOOK_STATUSES``), the service is active and still offers the reminder,
    the business is live, the contact has an email, and the customer has not
    booked again since. Each is queued once (``booking-rebook:<booking id>``).
    It is non-transactional mail, so the sender skips suppressed addresses (hard
    bounces and spam complaints); there is no customer unsubscribe yet (#2054).
    Returns how many were newly queued."""
    moment = now or utc_now()
    # Already queued (finished outbox rows are kept 30 days, past the 7-day
    # window): left out in SQL, so sent reminders never fill the batch and
    # crowd out ones that are newly due.
    queued_before = exists().where(
        Outbox.topic == outbox_handlers.EMAIL_SEND,
        Outbox.dedupe_key == literal(REBOOK_DEDUPE_PREFIX) + cast(Booking.id, String),
    )
    nominal = Booking.ends_at + func.make_interval(0, 0, 0, Service.rebook_after_days)
    query = (
        select(Booking, BookingProfile, Service, Provider, Customer, Contact)
        .join(BookingProfile, BookingProfile.organisation_id == Booking.organisation_id)
        .join(Service, Service.id == Booking.service_id)
        .join(Provider, Provider.id == Booking.provider_id)
        .join(Customer, Customer.id == Booking.customer_id)
        .join(Contact, Contact.id == Customer.contact_id)
        .where(
            *_WANTS_REBOOK,
            Contact.email_hash.is_not(None),
            Contact.email.is_not(None),
            # The local 10:00 is within a day of the nominal moment either way.
            and_(
                nominal <= moment + timedelta(days=1),
                nominal >= moment - REBOOK_LATEST - timedelta(days=1),
            ),
            ~queued_before,
        )
        .order_by(Booking.ends_at)
        .limit(REBOOK_BATCH)
    )
    if organisation_id is not None:
        query = query.where(Booking.organisation_id == organisation_id)
    queued = 0
    for booking, profile, service, provider, customer, contact in (
        await session.execute(query)
    ).all():
        days = service.rebook_after_days
        if not contact.mail_address or days is None:
            continue
        due = rebook_due_at(booking.ends_at, days, profile.timezone)
        if not due <= moment < due + REBOOK_LATEST:
            continue
        managed = public.Managed(
            booking, profile, service, provider, customer, contact, ()
        )
        stop_token = manage_link.mint(
            booking.id,
            booking.ends_at,
            purpose=manage_link.PURPOSE_REBOOK_STOP,
            valid_until=due + REBOOK_LATEST + REBOOK_STOP_VALIDITY,
        )
        message = emails.customer_rebook(
            public.build_mail(managed),
            days=days,
            book_url=f"{lifecycle.book_again_url(profile)}?service={service.id}",
            stop_url=f"{bookings_settings.APP_URL.rstrip('/')}/reminders/stop/{stop_token}",
        )
        props = layout.to_props(message)
        one_click = rebook_stop_api_url(stop_token)
        if one_click:
            # The sender turns this into List-Unsubscribe headers (RFC 8058).
            props["unsubscribeLink"] = one_click
        sender = await business_identity(
            session,
            booking.organisation_id,
            profile.display_name,
            profile.contact_email,
        )
        if await outbox_handlers.enqueue_email(
            session,
            to_email=contact.mail_address,
            subject=message.subject,
            template=layout.CARD_TEMPLATE,
            props=props,
            transactional=False,
            dedupe_key=f"{REBOOK_DEDUPE_PREFIX}{booking.id}",
            kind="broadcast",
            organisation_id=booking.organisation_id,
            from_name=sender.from_name,
            reply_to=sender.reply_to,
        ):
            queued += 1
    return queued
