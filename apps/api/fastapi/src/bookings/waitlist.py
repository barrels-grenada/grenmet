"""Waitlist for a fully booked day (#2054, gap 8; owner decisions 30 Nov 2026).

A customer joins for one service on one local date, optionally one provider and a
time window (morning, afternoon, evening or any). Email and name are required;
the join needs the emailed code (or a signed-in account that already vouches for
the address), so nobody can put a stranger's address on a list. Limits: three
active entries per person per business; an entry ends at the end of its date.

When time frees up (``waitlist_hooks.slot_freed``: a cancellation, a move away or
time off removed), the outbox handler ``notify_opened`` mails the first three
matching entries, in join order, a "a time opened" email with a one-tap link to the
storefront. Nothing is held: the first to book wins. Each entry gets at most one
mail per opened slot (outbox dedupe key) and at most ``NOTIFY_LIMIT`` in total.
Booking that service on that date closes the entry (``waitlist_hooks``). The leave
link in every mail is signed for this entry and purpose (``manage_link``).

Retention: ``sweep`` expires entries past their date and purges closed ones
30 days later. Erasure deletes them (``models._erase_waitlist``).
"""

import hashlib
import logging
import uuid
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from typing import Any

from sqlalchemy import String, cast, exists, func, literal, or_, select, text
from sqlalchemy import delete as sa_delete
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from src import email_layout as layout
from src.auth.models import User
from src.config import settings
from src.contacts import service as contacts_service
from src.contacts.models import Contact
from src.notifications import outbox_handlers
from src.notifications.sender_identity import business_identity
from src.outbox import Outbox, OutboxMessage
from src.outbox import enqueue as enqueue_message
from src.utils.datetime import utc_now
from src.utils.timezones import local_to_utc, utc_to_local, zone

from . import email_code, emails, lifecycle, manage_link, service
from .config import bookings_settings
from .exceptions import (
    BookingNotFoundError,
    BookingValidationError,
    WaitlistRefusedError,
)
from .models import (
    WAITLIST_CLOSED,
    AvailabilityException,
    BookingExceptionKind,
    BookingProfile,
    BusinessClosure,
    Provider,
    ProviderService,
    Service,
    WaitlistEntry,
    WaitlistStatus,
    WorkingHours,
)
from .schemas import BookingWaitlistWindow
from .waitlist_hooks import SLOT_OPENED_TOPIC
from .waitlist_transitions import move_entry

logger = logging.getLogger(__name__)

#: Mails per entry, in total, across every opened slot.
NOTIFY_LIMIT = 3
#: Active entries one person may hold with one business.
ACTIVE_LIMIT = 3
#: Closed entries are purged this long after they closed.
PURGE_AFTER = timedelta(days=30)
#: Rows read per sweep run.
SWEEP_BATCH = 500
#: Local days one ``notify_opened`` run covers. A freed range longer than this
#: continues in a follow-up outbox message from the first day it did not cover, so
#: no date is skipped and each run stays bounded.
MAX_DAYS = 62
#: Follow-up messages one opening may chain. The booking horizon already bounds the
#: chain; this is the backstop if that ever fails (the cut is logged).
MAX_HOPS = 10
#: How long a notice run waits for a row or advisory lock before it fails and the
#: outbox retries it later, so a stuck notice cannot hold bookings for long.
NOTIFY_LOCK_TIMEOUT = "5s"
NOTICE_PREFIX = "waitlist-slot:"
#: Minutes after local midnight, by window. ``any`` is the whole day.
WINDOWS: dict[BookingWaitlistWindow, tuple[int, int]] = {
    BookingWaitlistWindow.ANY: (0, 1440),
    BookingWaitlistWindow.MORNING: (0, 720),
    BookingWaitlistWindow.AFTERNOON: (720, 1020),
    BookingWaitlistWindow.EVENING: (1020, 1440),
}
#: Email proofs for the waitlist are bound to this prefix, so a proof for a booking
#: never works here (and the other way round).
PROOF_PREFIX = "waitlist:"


def _refuse(code: str, message: str) -> WaitlistRefusedError:
    """A join refused for a reason the customer can act on (``code`` is stable)."""
    return WaitlistRefusedError(code, message)


def window_bounds(window: BookingWaitlistWindow) -> tuple[int, int]:
    return WINDOWS[window]


def window_of(window_from: int, window_to: int) -> BookingWaitlistWindow:
    for name, bounds in WINDOWS.items():
        if bounds == (window_from, window_to):
            return name
    return BookingWaitlistWindow.ANY


def _window_label(window_from: int, window_to: int) -> str:
    return {
        BookingWaitlistWindow.ANY: "any time",
        BookingWaitlistWindow.MORNING: "in the morning",
        BookingWaitlistWindow.AFTERNOON: "in the afternoon",
        BookingWaitlistWindow.EVENING: "in the evening",
    }[window_of(window_from, window_to)]


def _tidy(text: str) -> str:
    return " ".join(text.split())


def _minutes(moment: datetime, tz: Any, day: date) -> int:
    """Minutes from the local midnight of ``day`` to the local time of ``moment``
    (naive UTC). A moment at the next local midnight gives 1440."""
    local = utc_to_local(moment, tz)
    return (local.date() - day).days * 1440 + local.hour * 60 + local.minute


def _check_date(profile: BookingProfile, wanted_on: date, now: datetime) -> None:
    today = utc_to_local(now, zone(profile.timezone)).date()
    if wanted_on < today or wanted_on > today + timedelta(days=profile.horizon_days):
        raise BookingValidationError(
            "Choose a date from today, within the business's booking window"
        )


def _binding(
    profile: BookingProfile, email: str, service_id: uuid.UUID, wanted_on: date
) -> email_code.Binding:
    midnight = local_to_utc(wanted_on, time(0), zone(profile.timezone))
    return email_code.bind(
        profile.organisation_id, email, f"{PROOF_PREFIX}{service_id}", midnight
    )


async def _active_service(
    session: AsyncSession, profile: BookingProfile, service_id: uuid.UUID
) -> Service:
    svc = await service.get_service(
        session, service_id, organisation_id=profile.organisation_id
    )
    if not svc.active or svc.is_add_on:
        raise BookingNotFoundError("Service")
    return svc


async def _require_working_day(
    session: AsyncSession,
    profile: BookingProfile,
    svc: Service,
    *,
    provider_id: uuid.UUID | None,
    wanted_on: date,
) -> None:
    """Refuse a day with no working hours for the service (or a whole-business closure).
    No time can open on such a day, so an entry there would never be told anything
    (#2209). Working hours are the weekly plan plus ``extra_hours`` exceptions that
    overlap the local day, as availability counts them; a closure still wins, because
    availability subtracts closures after adding extra hours. A fully booked working
    day is still accepted."""
    closed = await session.scalar(
        select(BusinessClosure.id)
        .where(
            BusinessClosure.organisation_id == profile.organisation_id,
            BusinessClosure.starts_on <= wanted_on,
            BusinessClosure.ends_on >= wanted_on,
        )
        .limit(1)
    )
    hours = (
        select(WorkingHours.id)
        .join(Provider, Provider.id == WorkingHours.provider_id)
        .join(ProviderService, ProviderService.provider_id == Provider.id)
        .where(
            Provider.organisation_id == profile.organisation_id,
            Provider.active.is_(True),
            ProviderService.service_id == svc.id,
            WorkingHours.weekday == wanted_on.weekday(),
        )
        .limit(1)
    )
    tz = zone(profile.timezone)
    day_start = local_to_utc(wanted_on, time(0), tz)
    day_end = local_to_utc(wanted_on + timedelta(days=1), time(0), tz)
    extra = (
        select(AvailabilityException.id)
        .join(Provider, Provider.id == AvailabilityException.provider_id)
        .join(ProviderService, ProviderService.provider_id == Provider.id)
        .where(
            Provider.organisation_id == profile.organisation_id,
            Provider.active.is_(True),
            ProviderService.service_id == svc.id,
            AvailabilityException.kind == BookingExceptionKind.EXTRA_HOURS.value,
            AvailabilityException.starts_at < day_end,
            AvailabilityException.ends_at > day_start,
        )
        .limit(1)
    )
    if provider_id is not None:
        hours = hours.where(Provider.id == provider_id)
        extra = extra.where(Provider.id == provider_id)
    has_hours = (
        await session.scalar(hours) is not None
        or await session.scalar(extra) is not None
    )
    if closed is not None or not has_hours:
        raise _refuse(
            "WAITLIST_DAY_CLOSED",
            "The business has no working hours on this day, so no time can open.",
        )


def _require_open(profile: BookingProfile) -> None:
    if not profile.waitlist_enabled:
        raise _refuse(
            "WAITLIST_CLOSED",
            "This business is not taking waitlist requests right now.",
        )


async def request_code(
    session: AsyncSession,
    profile: BookingProfile,
    *,
    service_id: uuid.UUID,
    wanted_on: date,
    email: str,
    payer: User | None,
    now: datetime | None = None,
) -> int:
    """Email the code a join needs. Returns the code lifetime in seconds, or 0 when
    the signed-in payer already vouches for the address (nothing is sent). The
    answer never depends on whether the address is a customer."""
    moment = now or utc_now()
    _require_open(profile)
    svc = await _active_service(session, profile, service_id)
    _check_date(profile, wanted_on, moment)
    await _require_working_day(
        session, profile, svc, provider_id=None, wanted_on=wanted_on
    )
    if await email_code.is_exempt(session, payer, email):
        return 0
    sender = await business_identity(
        session, profile.organisation_id, profile.display_name, profile.contact_email
    )
    return await email_code.request_code(
        session,
        _binding(profile, email, svc.id, wanted_on),
        to_email=email,
        business=profile.display_name,
        from_name=sender.from_name,
        reply_to=sender.reply_to,
    )


async def confirm_code(
    profile: BookingProfile,
    *,
    service_id: uuid.UUID,
    wanted_on: date,
    email: str,
    code: str,
) -> tuple[str, int]:
    """Exchange the emailed code for the proof a join needs (single use, 15 minutes)."""
    _require_open(profile)
    # Checked before the binding is built: a far past or future date must not overflow
    # the local-midnight conversion.
    _check_date(profile, wanted_on, utc_now())
    return await email_code.confirm_code(
        _binding(profile, email, service_id, wanted_on), code
    )


@dataclass(frozen=True)
class Joined:
    """A join that changed nothing yet but the session. ``proof`` is the consumed
    emailed proof: the route releases it if the request's commit fails, so a join
    that never reached the database does not burn it."""

    entry: WaitlistEntry
    proof: email_code.ProofUse


async def join(
    session: AsyncSession,
    profile: BookingProfile,
    *,
    service_id: uuid.UUID,
    wanted_on: date,
    window: BookingWaitlistWindow,
    provider_id: uuid.UUID | None,
    name: str,
    email: str,
    phone: str | None,
    email_proof: str | None,
    payer: User | None,
    email_only: bool = False,
    now: datetime | None = None,
) -> Joined:
    """Put the customer on the waitlist. Joining again for the same service and date
    returns the entry already held (no second row, no error), so a double tap is
    harmless. The caller commits."""
    moment = now or utc_now()
    _require_open(profile)
    svc = await _active_service(session, profile, service_id)
    _check_date(profile, wanted_on, moment)
    if provider_id is not None:
        offers = await session.scalar(
            select(Provider.id)
            .join(ProviderService, ProviderService.provider_id == Provider.id)
            .where(
                Provider.id == provider_id,
                Provider.organisation_id == profile.organisation_id,
                Provider.active.is_(True),
                ProviderService.service_id == svc.id,
            )
        )
        if offers is None:
            raise BookingNotFoundError("Provider")
    await _require_working_day(
        session, profile, svc, provider_id=provider_id, wanted_on=wanted_on
    )
    # Cloudflare unreachable (``email_only``): the emailed proof is the only check,
    # so a signed-in payer's own verification does not stand in for it (as booking).
    use = await email_code.require_proof(
        session,
        _binding(profile, email, svc.id, wanted_on),
        payer=payer,
        email=email,
        proof=email_proof,
        action="join the waitlist",
        allow_exempt=not email_only,
    )
    try:
        entry = await _join_entry(
            session,
            profile,
            svc,
            wanted_on=wanted_on,
            window=window,
            provider_id=provider_id,
            name=name,
            email=email,
            phone=phone,
            payer=payer,
            now=moment,
        )
    except BaseException:
        # The proof is single use, but a join that never happened must not burn it.
        await use.release()
        raise
    return Joined(entry=entry, proof=use)


async def _join_entry(
    session: AsyncSession,
    profile: BookingProfile,
    svc: Service,
    *,
    wanted_on: date,
    window: BookingWaitlistWindow,
    provider_id: uuid.UUID | None,
    name: str,
    email: str,
    phone: str | None,
    payer: User | None,
    now: datetime,
) -> WaitlistEntry:
    if payer is not None:
        # The account, then the contact, as when a booking is made.
        await contacts_service.start_own_record(
            session,
            profile.organisation_id,
            account=await contacts_service.lock_account(session, payer.id),
            email=email,
        )
    contact = await contacts_service.upsert_contact(
        session,
        profile.organisation_id,
        email=email.strip(),
        name=_tidy(name) or None,
        phone=phone.strip() if phone else None,
        source="bookings",
    )
    # The contact row is locked, so two joins from one person count one after the other.
    await session.execute(
        select(Contact.id).where(Contact.id == contact.id).with_for_update()
    )
    existing = await _held(session, profile, contact.id, svc.id, wanted_on)
    if existing is not None:
        return existing
    active = await session.scalar(
        select(func.count(WaitlistEntry.id)).where(
            WaitlistEntry.organisation_id == profile.organisation_id,
            WaitlistEntry.contact_id == contact.id,
            WaitlistEntry.status == WaitlistStatus.ACTIVE.value,
            WaitlistEntry.expires_at > now,
        )
    )
    if (active or 0) >= ACTIVE_LIMIT:
        raise _refuse(
            "WAITLIST_FULL",
            "This email already has the most waitlist places this business allows. "
            "Leave one from the link in its email, or contact the business.",
        )
    window_from, window_to = window_bounds(window)
    tz = zone(profile.timezone)
    entry = WaitlistEntry(
        organisation_id=profile.organisation_id,
        service_id=svc.id,
        provider_id=provider_id,
        contact_id=contact.id,
        wanted_on=wanted_on,
        window_from=window_from,
        window_to=window_to,
        status=WaitlistStatus.ACTIVE.value,
        expires_at=local_to_utc(wanted_on + timedelta(days=1), time(0), tz),
        created_at=now,
    )
    try:
        async with session.begin_nested():
            session.add(entry)
            await session.flush()
    except IntegrityError:
        # A racing join for the same service and date won; hand back its entry.
        found = await _held(session, profile, contact.id, svc.id, wanted_on)
        if found is None:
            raise
        return found
    logger.info(
        "Waitlist entry added",
        extra={"organisation_id": profile.organisation_id},
    )
    return entry


async def _held(
    session: AsyncSession,
    profile: BookingProfile,
    contact_id: str,
    service_id: uuid.UUID,
    wanted_on: date,
) -> WaitlistEntry | None:
    found: WaitlistEntry | None = await session.scalar(
        select(WaitlistEntry).where(
            WaitlistEntry.organisation_id == profile.organisation_id,
            WaitlistEntry.contact_id == contact_id,
            WaitlistEntry.service_id == service_id,
            WaitlistEntry.wanted_on == wanted_on,
            WaitlistEntry.status == WaitlistStatus.ACTIVE.value,
        )
    )
    return found


async def leave(
    session: AsyncSession, token: str, *, now: datetime | None = None
) -> None:
    """Close the entry the leave link belongs to. Idempotent; an unknown, expired or
    tampered link is the same 404. The caller commits."""
    moment = now or utc_now()
    entry_id = manage_link.verify(
        token, now=moment, purpose=manage_link.PURPOSE_WAITLIST_LEAVE
    )
    if entry_id is None:
        raise BookingNotFoundError("Waitlist entry")
    entry = await session.scalar(
        select(WaitlistEntry).where(WaitlistEntry.id == entry_id).with_for_update()
    )
    if entry is None:
        raise BookingNotFoundError("Waitlist entry")
    if entry.status == WaitlistStatus.ACTIVE.value:
        move_entry(entry, WaitlistStatus.LEFT, now=moment)
        await session.flush()


async def list_entries(
    session: AsyncSession,
    organisation_id: str,
    *,
    service_id: uuid.UUID,
    wanted_on: date,
    limit: int,
    offset: int,
) -> list[tuple[WaitlistEntry, Contact]]:
    """Every entry for one service and date, in join order, one page at a time."""
    rows = await session.execute(
        select(WaitlistEntry, Contact)
        .join(Contact, Contact.id == WaitlistEntry.contact_id)
        .where(
            WaitlistEntry.organisation_id == organisation_id,
            WaitlistEntry.service_id == service_id,
            WaitlistEntry.wanted_on == wanted_on,
        )
        .order_by(WaitlistEntry.created_at, WaitlistEntry.id)
        .limit(limit)
        .offset(offset)
    )
    return [(entry, contact) for entry, contact in rows.all()]


async def remove(
    session: AsyncSession,
    organisation_id: str,
    entry_id: uuid.UUID,
    *,
    now: datetime | None = None,
) -> None:
    """Staff remove an entry. Removing a closed entry is a no-op. The caller commits."""
    entry = await session.scalar(
        select(WaitlistEntry)
        .where(
            WaitlistEntry.id == entry_id,
            WaitlistEntry.organisation_id == organisation_id,
        )
        .with_for_update()
    )
    if entry is None:
        raise BookingNotFoundError("Waitlist entry")
    if entry.status == WaitlistStatus.ACTIVE.value:
        move_entry(entry, WaitlistStatus.REMOVED, now=now or utc_now())
        await session.flush()


async def set_enabled(
    session: AsyncSession, organisation_id: str, enabled: bool
) -> bool:
    """The business's switch. Switching off stops joins and new mails; entries held
    stay and resume if it is switched on again before their date ends. No commit."""
    profile = await session.scalar(
        select(BookingProfile).where(BookingProfile.organisation_id == organisation_id)
    )
    if profile is None:
        raise BookingNotFoundError("Booking profile")
    profile.waitlist_enabled = enabled
    await session.flush()
    return enabled


def _span(
    starts_at: datetime, ends_at: datetime, tz: Any, today: date
) -> tuple[date, date] | None:
    """The first and last local day a freed range touches, from today on (a past part
    of the range is not news). None when nothing is left."""
    first = max(utc_to_local(starts_at, tz).date(), today)
    last = utc_to_local(ends_at - timedelta(seconds=1), tz).date()
    return (first, last) if first <= last else None


def notice_digest(provider_id: uuid.UUID, day: date, from_min: int, to_min: int) -> str:
    return hashlib.sha256(
        f"{provider_id}|{day.isoformat()}|{from_min}|{to_min}".encode()
    ).hexdigest()[:32]


async def notify_opened(
    session: AsyncSession, message: OutboxMessage, *, now: datetime | None = None
) -> int:
    """The ``bookings.slot_opened`` handler: mail the first matching entries for the
    time that freed up. Returns how many mails were queued. The caller's outbox
    transaction commits them."""
    if message.organisation_id is None:
        return 0
    moment = now or utc_now()
    payload = message.payload
    provider_id = uuid.UUID(str(payload["provider_id"]))
    raw_service = payload.get("service_id")
    service_id = uuid.UUID(str(raw_service)) if raw_service else None
    starts_at = datetime.fromisoformat(str(payload["starts_at"]))
    ends_at = datetime.fromisoformat(str(payload["ends_at"]))
    hops = int(payload.get("hops") or 0)
    if ends_at <= moment:
        return 0
    await session.execute(text(f"SET LOCAL lock_timeout = '{NOTIFY_LOCK_TIMEOUT}'"))
    # A shared row lock, held until the caller commits the mails it queues. A switch-off
    # (an update of this row) waits for it; one that committed first is seen as off here.
    # The trade-off: a booking that creates a booking-day row for this business waits
    # while a notice run is open. The switch-off must take effect at once, which a
    # weaker key-share lock would not guarantee.
    profile = await session.scalar(
        select(BookingProfile)
        .where(BookingProfile.organisation_id == message.organisation_id)
        .with_for_update(read=True)
    )
    if profile is None or not profile.waitlist_enabled:
        return 0
    tz = zone(profile.timezone)
    today = utc_to_local(moment, tz).date()
    # Clamp in UTC before any local conversion, so a far-past or far-future value cannot
    # overflow the calendar. Nothing after the bookable window can hold an entry.
    horizon_cap = local_to_utc(
        today + timedelta(days=profile.horizon_days + 1), time(0), tz
    )
    # Time that has passed, or is inside the business's minimum notice, cannot be
    # booked, so nobody is told it opened (#2203).
    starts_at = max(starts_at, moment + timedelta(minutes=profile.lead_time_min))
    ends_at = min(ends_at, horizon_cap)
    if starts_at >= ends_at:
        return 0
    span = _span(starts_at, ends_at, tz, today)
    if span is None:
        return 0
    first, last = span
    batch_last = min(last, first + timedelta(days=MAX_DAYS - 1))
    queued = 0
    day = first
    while day <= batch_last:
        day_start = local_to_utc(day, time(0), tz)
        day_end = local_to_utc(day + timedelta(days=1), time(0), tz)
        clip_from = max(starts_at, day_start)
        clip_to = min(ends_at, day_end)
        if clip_to > clip_from:
            queued += await _notify_day(
                session,
                profile,
                provider_id=provider_id,
                service_id=service_id,
                day=day,
                from_min=_minutes(clip_from, tz, day),
                to_min=_minutes(clip_to, tz, day),
                now=moment,
            )
        day += timedelta(days=1)
    if batch_last < last and hops + 1 >= MAX_HOPS:
        logger.warning(
            "Waitlist opening cut short at the chain limit",
            extra={"organisation_id": profile.organisation_id},
        )
    elif batch_last < last:
        # The rest of the range continues in its own message, so no date is dropped.
        await enqueue_message(
            session,
            topic=SLOT_OPENED_TOPIC,
            organisation_id=message.organisation_id,
            payload={
                "provider_id": str(provider_id),
                "service_id": str(service_id) if service_id else None,
                "starts_at": local_to_utc(
                    batch_last + timedelta(days=1), time(0), tz
                ).isoformat(),
                "ends_at": ends_at.isoformat(),
                "hops": hops + 1,
            },
            dedupe_key=f"bookings-slot-opened:{message.id}:continued",
        )
    return queued


async def _notify_day(
    session: AsyncSession,
    profile: BookingProfile,
    *,
    provider_id: uuid.UUID,
    service_id: uuid.UUID | None,
    day: date,
    from_min: int,
    to_min: int,
    now: datetime,
) -> int:
    digest = notice_digest(provider_id, day, from_min, to_min)
    if service_id is not None:
        services = [service_id]
    else:
        # Time off frees every service the provider offers; locked in one order so two
        # runs never wait on each other's services in opposite turns.
        services = sorted(
            await session.scalars(
                select(ProviderService.service_id).where(
                    ProviderService.provider_id == provider_id
                )
            )
        )
    queued = 0
    for svc_id in services:
        await _lock_slot(session, profile.organisation_id, svc_id, day)
        queued += await _notify_service_day(
            session,
            profile,
            provider_id=provider_id,
            service_id=svc_id,
            day=day,
            from_min=from_min,
            to_min=to_min,
            digest=digest,
            now=now,
        )
    await session.flush()
    return queued


async def _lock_slot(
    session: AsyncSession, organisation_id: str, service_id: uuid.UUID, day: date
) -> None:
    """Serialise the choice of entries for one business, service and local date until
    the caller commits. Without it, two runs could pass over earlier entries that the
    other run is about to mail (``FOR UPDATE SKIP LOCKED`` skips rows, it does not
    order them)."""
    await session.execute(
        text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"),
        {
            "key": f"bookings-waitlist-slot:{organisation_id}:{service_id}:"
            f"{day.isoformat()}"
        },
    )


async def _notify_service_day(
    session: AsyncSession,
    profile: BookingProfile,
    *,
    provider_id: uuid.UUID,
    service_id: uuid.UUID,
    day: date,
    from_min: int,
    to_min: int,
    digest: str,
    now: datetime,
) -> int:
    # Already mailed for this exact opened time: left out in SQL, so repeats never
    # use up the batch of three.
    notified = exists().where(
        Outbox.topic == outbox_handlers.EMAIL_SEND,
        Outbox.dedupe_key
        == literal(NOTICE_PREFIX)
        + cast(WaitlistEntry.id, String)
        + literal(f":{digest}"),
    )
    offered = select(ProviderService.service_id).where(
        ProviderService.provider_id == provider_id
    )
    query = (
        select(WaitlistEntry, Contact, Service)
        .join(Contact, Contact.id == WaitlistEntry.contact_id)
        .join(Service, Service.id == WaitlistEntry.service_id)
        .where(
            WaitlistEntry.organisation_id == profile.organisation_id,
            WaitlistEntry.service_id == service_id,
            WaitlistEntry.status == WaitlistStatus.ACTIVE.value,
            WaitlistEntry.wanted_on == day,
            WaitlistEntry.expires_at > now,
            WaitlistEntry.notify_count < NOTIFY_LIMIT,
            or_(
                WaitlistEntry.provider_id.is_(None),
                WaitlistEntry.provider_id == provider_id,
            ),
            WaitlistEntry.service_id.in_(offered),
            WaitlistEntry.window_from < to_min,
            WaitlistEntry.window_to > from_min,
            Contact.email_hash.is_not(None),
            Contact.email.is_not(None),
            ~notified,
        )
        .order_by(WaitlistEntry.created_at, WaitlistEntry.id)
        .limit(NOTIFY_LIMIT)
        # Plain row locks: the slot lock already makes this run the only one choosing
        # for this date, so waiting on a row a booking holds is short and safe.
        .with_for_update(of=WaitlistEntry)
    )
    queued = 0
    for entry, contact, svc in (await session.execute(query)).all():
        if not contact.mail_address:
            continue
        sent = await _queue_notice(
            session,
            profile,
            entry=entry,
            contact_email=contact.mail_address,
            svc=svc,
            day=day,
            digest=digest,
        )
        if sent:
            entry.notify_count += 1
            entry.notified_at = now
            queued += 1
    return queued


async def _queue_notice(
    session: AsyncSession,
    profile: BookingProfile,
    *,
    entry: WaitlistEntry,
    contact_email: str,
    svc: Service,
    day: date,
    digest: str,
) -> bool:
    """Queue the "a time opened" mail for one entry. False when it was queued before."""
    leave_token = manage_link.mint(
        entry.id,
        entry.expires_at,
        purpose=manage_link.PURPOSE_WAITLIST_LEAVE,
        valid_until=entry.expires_at,
    )
    book_url = (
        f"{lifecycle.book_again_url(profile)}?service={svc.id}&date={day.isoformat()}"
    )
    leave_url = f"{bookings_settings.APP_URL.rstrip('/')}/waitlist/leave/{leave_token}"
    card = emails.waitlist_slot_opened(
        business=profile.display_name,
        service_name=svc.name,
        day=day,
        window_text=_window_label(entry.window_from, entry.window_to),
        book_url=book_url,
        leave_url=leave_url,
    )
    props = layout.to_props(card)
    one_click = leave_api_url(leave_token)
    if one_click:
        # The sender turns this into List-Unsubscribe headers (RFC 8058).
        props["unsubscribeLink"] = one_click
    sender = await business_identity(
        session,
        profile.organisation_id,
        profile.display_name,
        profile.contact_email,
    )
    return await outbox_handlers.enqueue_email(
        session,
        to_email=contact_email,
        kind="broadcast",
        subject=card.subject,
        template=layout.CARD_TEMPLATE,
        props=props,
        transactional=False,
        dedupe_key=f"{NOTICE_PREFIX}{entry.id}:{digest}",
        organisation_id=profile.organisation_id,
        from_name=sender.from_name,
        reply_to=sender.reply_to,
    )


@outbox_handlers.send_check(NOTICE_PREFIX)
async def _notice_not_to_send(
    session: AsyncSession, message: OutboxMessage
) -> str | None:
    """Drop a "time opened" mail once the entry has closed or its date has ended."""
    entry_id = message.dedupe_key.removeprefix(NOTICE_PREFIX).partition(":")[0]
    status = await session.scalar(
        select(WaitlistEntry.status).where(
            WaitlistEntry.id == uuid.UUID(entry_id),
            WaitlistEntry.expires_at > utc_now(),
        )
    )
    if status == WaitlistStatus.ACTIVE.value:
        return None
    return "No longer on the waitlist"


def leave_api_url(token: str) -> str | None:
    """The one-click leave address (``POST``) for RFC 8058, or None while no public
    API address is configured."""
    if settings.API_BASE_URL is None:
        return None
    base = str(settings.API_BASE_URL).rstrip("/")
    return f"{base}{settings.API_V1_STR}/bookings/public/waitlist/{token}/leave"


async def sweep(
    session: AsyncSession, *, now: datetime | None = None
) -> tuple[int, int]:
    """Expire active entries whose date has ended, and purge closed entries 30 days
    after they closed. Returns ``(expired, purged)``. The caller commits."""
    moment = now or utc_now()
    due = list(
        await session.scalars(
            select(WaitlistEntry)
            .where(
                WaitlistEntry.status == WaitlistStatus.ACTIVE.value,
                WaitlistEntry.expires_at <= moment,
            )
            .order_by(WaitlistEntry.expires_at)
            .limit(SWEEP_BATCH)
            # Locked as read: a row a leave or a booking closed a moment ago is no
            # longer active when it is re-read, so it is skipped, not re-expired.
            .with_for_update(of=WaitlistEntry, skip_locked=True)
        )
    )
    for entry in due:
        move_entry(entry, WaitlistStatus.EXPIRED, now=entry.expires_at)
    stale = (
        select(WaitlistEntry.id)
        .where(
            WaitlistEntry.status.in_(WAITLIST_CLOSED),
            WaitlistEntry.closed_at < moment - PURGE_AFTER,
        )
        .limit(SWEEP_BATCH)
    )
    purged = await session.execute(
        sa_delete(WaitlistEntry).where(WaitlistEntry.id.in_(stale))
    )
    await session.flush()
    return len(due), int(getattr(purged, "rowcount", 0) or 0)
