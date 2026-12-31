"""Staging-only demo data for Barrels Bookings and Barrels Events.

Creates one synthetic studio (``demo-glow-studio``: profile, two providers with
weekly hours, three services one of which takes a deposit, bookings in every
state), one verified events organiser with two listings, ticket tiers and paid
and unpaid orders, and one pending organiser for the moderation queue. Everything
goes through the same service-layer functions the API uses.

It is for the staging dry-run of a cutover (docs/operations/babydoll-cutover.md)
and for demos. Staging is throwaway; production must never get this data.

Guards (all must hold, checked before anything is opened or written):

* ``ENVIRONMENT`` (the API's own setting) is exactly ``staging``. ``local`` and
  ``production`` are refused; local dev has ``seed_events_demo.py``.
* ``DEMO_SEED_ENABLED`` is ``true`` in the environment of this command.
* The configured database name (``POSTGRES_DB``) ends with ``_staging``.

Synthetic data only: fake names, addresses ``demo-*@example.com`` (RFC 2606
reserved; ``example.test`` is refused by the API's email validation), accounts
with random passwords nobody knows. No secrets are read or written.

Online bookings (pending, deposit unpaid, deposit paid) are made through
``public.create_booking`` and the deposit handler, so their rows and history are
what production produces; staff entries use ``studio.create_booking``. Every slot
sits inside the provider's weekly hours.

Mail: while the run works, nothing is queued in this process, and its session refuses
a row in an outgoing table. The mail that the hourly jobs would send later for the
demo's own bookings and tickets is closed in advance (``close_later_mail``).

The businesses are saved first, then the bookings and events, each as a whole: a run
that breaks off never leaves an order without its payment.

Idempotent: every item is looked up by a stable key first, so a second run
creates nothing and never overwrites edits. Bookings are found by their notes
(``[demo] <key>``): editing or clearing those notes in the studio makes the next
run create the booking again, or skip it when its hour is taken. Unpaid
bookings and orders are released by the platform's own expiry jobs after about 30
minutes (that is the behaviour under test); they are not recreated on a re-run.
Concurrent runs are serialised for their whole length by a session-level advisory
lock held on a connection of its own.

Usage, from ``apps/api/fastapi`` inside the staging ``api`` container::

    DEMO_SEED_ENABLED=true python scripts/seed_staging_demo.py            # preview
    DEMO_SEED_ENABLED=true python scripts/seed_staging_demo.py --apply [--member-email you@host]

``--member-email`` adds an existing staging account as owner of the demo studio
and of the verified demo organiser so a tester can sign in to both.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import secrets
import sys
import uuid
from contextlib import asynccontextmanager, contextmanager
from dataclasses import dataclass, field
from datetime import UTC, datetime, time, timedelta
from pathlib import Path
from typing import TYPE_CHECKING, Any, cast

if TYPE_CHECKING:
    from collections.abc import AsyncIterator, Callable, Iterator, Sequence
    from contextlib import AbstractAsyncContextManager

    from sqlalchemy import Select
    from sqlalchemy.ext.asyncio import AsyncSession

    from src.auth.models import User
    from src.organisations.models import MembershipRole

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

ENABLE_VAR = "DEMO_SEED_ENABLED"
ALLOWED_ENVIRONMENT = "staging"

STUDIO_ID = "demo-glow-studio"
STUDIO_NAME = "Demo Glow Studio (synthetic)"
STUDIO_SLUG = "demo-glow-studio"
DEMO_DEPOSIT_LINK = "https://paypal.me/demo-deposit"
ORGANISER_SLUG = "demo-island-events"
ORGANISER_NAME = "Demo Island Events"
PENDING_ORGANISER_SLUG = "demo-pending-promoters"
PENDING_ORGANISER_NAME = "Demo Pending Promoters"
EMAIL_DOMAIN = "example.com"
GRENADA_OFFSET = timedelta(hours=-4)
_LOCK_ID = 73190508
NOTE_PREFIX = "[demo] "

USERS: dict[str, tuple[str, str]] = {
    "studio": ("Demo", "Studio-Owner"),
    "organiser": ("Demo", "Organiser"),
    "pending": ("Demo", "Pending-Organiser"),
    "buyer1": ("Demo", "Buyer-One"),
    "buyer2": ("Demo", "Buyer-Two"),
    "buyer3": ("Demo", "Buyer-Three"),
    "moderator": ("Demo", "Moderator"),
    # Online customers: verified accounts whose email equals the booking email,
    # which is how production skips the email-code step for a signed-in payer.
    "customer-cf": ("Demo", "Customer-CF"),
    "customer-cg": ("Demo", "Customer-CG"),
    "customer-ch": ("Demo", "Customer-CH"),
}

# (category, name, minutes, price whole XCD, deposit whole XCD)
SERVICES = (
    ("Demo lashes", "Demo classic set", 120, 200, 50),
    ("Demo brows", "Demo brow shape", 30, 40, 0),
    ("Demo facials", "Demo express facial", 45, 90, 0),
)
# name, working weekdays (Monday = 0), local start, local end
PROVIDERS = (
    ("Demo Ana", (0, 1, 2, 3, 4), time(9), time(17)),
    ("Demo Bea", (1, 2, 3, 4, 5), time(10), time(18)),
)

type BookingSpec = tuple[str, int, int, int, int, str, str]
type ListingSpec = tuple[str, str, str, str, int, tuple[tuple[str, int, int], ...]]

# key, service index, provider index, nearest day offset, local hour, kind, customer.
# The day moves on to the provider's next (or, for a negative offset, previous)
# working weekday; hours are distinct per provider so nothing overlaps and every
# slot sits inside that provider's weekly hours.
BOOKINGS = (
    ("confirmed-1", 1, 0, 1, 13, "confirmed", "ca"),
    ("confirmed-2", 2, 1, 2, 14, "confirmed", "cb"),
    ("completed", 1, 0, -3, 11, "completed", "cc"),
    ("no-show", 2, 1, -5, 15, "no_show", "cd"),
    ("cancelled", 1, 1, -2, 10, "cancelled", "ce"),
    ("pending", 1, 0, 3, 15, "pending", "cf"),
    ("deposit-unpaid", 0, 0, 4, 9, "pending_payment", "cg"),
    ("deposit-paid", 0, 1, 5, 11, "deposit_paid", "ch"),
)
ONLINE_KINDS = ("pending", "pending_payment", "deposit_paid")

# title, summary, category, venue, day offset, tiers (name, minor XCD, allocation)
LISTINGS = (
    (
        "Demo Sunset Fete",
        "A synthetic sunset fete used to test ticketing.",
        "fete",
        "Demo Grounds",
        10,
        (("General", 5000, 100), ("VIP", 12000, 20)),
    ),
    (
        "Demo Night Market",
        "A synthetic night market used to test ticketing.",
        "food",
        "Demo Waterfront",
        14,
        (("Entry", 2500, 200),),
    ),
)

# listing index, tier name, quantity, buyer, paid
ORDERS = (
    (0, "General", 2, "buyer1", True),
    (0, "VIP", 1, "buyer2", False),
    (1, "Entry", 1, "buyer3", True),
)


class DemoSeedRefusedError(RuntimeError):
    """The environment or flag does not allow demo data."""


def check_allowed(environment: str, enabled: str | None, database: str) -> None:
    """Raise unless this is staging, the flag is explicitly on and the database
    is a staging one (its name ends with ``_staging``)."""
    if environment != ALLOWED_ENVIRONMENT:
        raise DemoSeedRefusedError(
            f"Refusing to seed demo data: ENVIRONMENT is '{environment}', "
            f"it must be '{ALLOWED_ENVIRONMENT}'"
        )
    if (enabled or "").strip().lower() != "true":
        raise DemoSeedRefusedError(
            f"Refusing to seed demo data: set {ENABLE_VAR}=true to opt in"
        )
    if not database.endswith("_staging"):
        raise DemoSeedRefusedError(
            f"Refusing to seed demo data: database '{database}' is not a "
            "staging database (its name must end with '_staging')"
        )


@dataclass
class SeedResult:
    created: list[str] = field(default_factory=list)
    #: What was left alone, and why.
    skipped: list[str] = field(default_factory=list)
    #: Naive UTC start of the run: every date is counted from it.
    started: datetime = field(default_factory=lambda: _utc_now())

    def add(self, what: str) -> None:
        self.created.append(what)


def _utc_now() -> datetime:
    from src.utils.datetime import utc_now

    return utc_now()


def email_for(key: str) -> str:
    return f"demo-{key}@{EMAIL_DOMAIN}"


def at(
    now: datetime, days: int, hour: int, weekdays: tuple[int, ...] | None = None
) -> datetime:
    """Grenada wall-clock ``hour`` on the day ``days`` from today, as aware UTC.

    With ``weekdays`` the day moves on (forward for ``days >= 0``, back
    otherwise) to the first Grenada weekday in that set."""
    day = (now + GRENADA_OFFSET).date() + timedelta(days=days)
    step = 1 if days >= 0 else -1
    while weekdays is not None and day.weekday() not in weekdays:
        day += timedelta(days=step)
    local = datetime(day.year, day.month, day.day, hour)
    return (local - GRENADA_OFFSET).replace(tzinfo=UTC)


@contextmanager
def manual_rail_only() -> Iterator[None]:
    """No payment provider is called: deposits and orders use the manual rail, also
    when somebody has connected Stripe or WiPay to a demo business."""
    from src.payments import service as payments_service
    from src.payments.config import payments_settings

    async def not_ready(*_args: Any, **_kwargs: Any) -> bool:
        return False

    key, ready = payments_settings.STRIPE_SECRET_KEY, payments_service.wipay_ready
    payments_settings.STRIPE_SECRET_KEY = None
    payments_service.wipay_ready = not_ready
    try:
        yield
    finally:
        payments_settings.STRIPE_SECRET_KEY = key
        payments_service.wipay_ready = ready


def usernames_for(key: str) -> tuple[str, str]:
    """The username of a demo account, and the one it got before 5 December 2026."""
    return username_for(key), f"demo_{key}"


def username_for(key: str) -> str:
    # Letters, digits and underscores only, and no reserved word (#2680).
    return "demo_" + key.replace("-", "_").replace("moderator", "modr")


async def _user(session: AsyncSession, key: str) -> User:
    from sqlalchemy import select

    from src.auth.models import User
    from src.auth.schemas import UserCreate
    from src.auth.service import create_user
    from src.utils.datetime import utc_now

    email = email_for(key)
    user = await session.scalar(select(User).where(User.email == email))
    if user is not None:
        return user
    first, last = USERS[key]
    user = await create_user(
        session=session,
        user_create=UserCreate(
            email=email,
            username=username_for(key),
            # Random and thrown away: nobody can sign in as a demo account.
            password=secrets.token_urlsafe(24),
            first_name=first,
            last_name=last,
        ),
    )
    user.email_verified_at = utc_now()
    await session.commit()
    return user


async def _entitle(
    session: AsyncSession, organisation_id: str, apps: tuple[str, ...]
) -> list[str]:
    from src.organisations import service as organisations
    from src.organisations.models import OrganisationApp

    made = []
    for key in apps:
        if await session.get(OrganisationApp, (organisation_id, key)) is None:
            await organisations.set_app_enabled(
                session, organisation_id=organisation_id, app_key=key, enabled=True
            )
            made.append(key)
    return made


async def _member(
    session: AsyncSession, organisation_id: str, user: User, role: MembershipRole
) -> bool:
    from sqlalchemy import select

    from src.organisations import service as organisations
    from src.organisations.models import Membership

    if await session.scalar(
        select(Membership.id).where(
            Membership.organisation_id == organisation_id,
            Membership.user_id == user.id,
        )
    ):
        return False
    await organisations.add_member(
        session,
        organisation_id=organisation_id,
        user_id=user.id,
        role=role,
    )
    return True


async def seed_studio(
    session: AsyncSession,
    owner: User,
    member: User | None,
    result: SeedResult,
) -> None:
    from sqlalchemy import select

    from src.bookings import service
    from src.bookings.models import BookingProfile, Provider, Service
    from src.bookings.schemas import (
        BookingProfileUpdate,
        BookingProviderCreate,
        BookingServiceCreate,
        BookingWorkingHoursUpdate,
        BookingWorkingPeriodIn,
    )
    from src.organisations import service as organisations
    from src.organisations.models import (
        MembershipRole,
        OrganisationKind,
        PlatformOrganisation,
    )

    if await session.get(PlatformOrganisation, STUDIO_ID) is None:
        await organisations.create_organisation(
            session,
            name=STUDIO_NAME,
            kind=OrganisationKind.CLIENT,
            slug=STUDIO_SLUG,
            organisation_id=STUDIO_ID,
        )
        result.add("studio:organisation")
    for key in await _entitle(
        session, STUDIO_ID, ("bookings", "contacts", "events", "payments")
    ):
        result.add(f"studio:entitlement:{key}")
    if await _member(session, STUDIO_ID, owner, MembershipRole.OWNER):
        result.add("studio:owner")
    if member is not None and await _member(
        session, STUDIO_ID, member, MembershipRole.OWNER
    ):
        result.add("studio:member")

    profile = await session.scalar(
        select(BookingProfile).where(BookingProfile.organisation_id == STUDIO_ID)
    )
    if profile is None:
        await service.upsert_profile(
            session,
            organisation_id=STUDIO_ID,
            payload=BookingProfileUpdate(
                public_slug=STUDIO_SLUG,
                display_name=STUDIO_NAME,
                enabled=True,
                timezone="America/Grenada",
                currency="XCD",
                slot_step_min=30,
                lead_time_min=60,
                horizon_days=60,
                cancel_cutoff_hours=24,
                requires_confirmation=True,
                # Deposits take the manual rail here; a business with no online rail
                # takes no deposit, so the demo studio names its own payment link.
                deposit_payment_link=DEMO_DEPOSIT_LINK,
            ),
        )
        result.add("studio:profile")
    elif profile.deposit_payment_link is None:
        # A profile seeded before the link was added: give it the link too, or its
        # deposits have no online route (#2124 item 12).
        profile.deposit_payment_link = DEMO_DEPOSIT_LINK
        result.add("studio:payment-link")

    existing = set(
        await session.scalars(
            select(Service.name).where(Service.organisation_id == STUDIO_ID)
        )
    )
    for order, (category, name, minutes, price, deposit) in enumerate(SERVICES):
        if name in existing:
            continue
        await service.create_service(
            session,
            organisation_id=STUDIO_ID,
            payload=BookingServiceCreate(
                name=name,
                category=category,
                duration_min=minutes,
                price_minor=price * 100,
                deposit_minor=deposit * 100,
                sort_order=order,
            ),
        )
        result.add(f"studio:service:{name}")

    service_ids = list(
        await session.scalars(
            select(Service.id).where(Service.organisation_id == STUDIO_ID)
        )
    )
    for name, weekdays, start, end in PROVIDERS:
        if await session.scalar(
            select(Provider.id).where(
                Provider.organisation_id == STUDIO_ID, Provider.name == name
            )
        ):
            continue
        created = await service.create_provider(
            session,
            organisation_id=STUDIO_ID,
            payload=BookingProviderCreate(name=name, service_ids=service_ids),
        )
        provider = await session.get(Provider, created["id"])
        assert provider is not None
        await service.replace_working_hours(
            session,
            provider,
            BookingWorkingHoursUpdate(
                periods=[
                    BookingWorkingPeriodIn(weekday=d, start_time=start, end_time=end)
                    for d in weekdays
                ]
            ),
        )
        result.add(f"studio:provider:{name}")
    await session.flush()


async def seed_bookings(
    session: AsyncSession,
    actor: User,
    now: datetime,
    result: SeedResult,
    bookings: Sequence[BookingSpec] = BOOKINGS,
) -> None:
    from sqlalchemy import select

    from src.bookings import deposit_payments, deposits, public, studio
    from src.bookings import service as studio_service
    from src.bookings.models import Booking, BookingStatus, Provider
    from src.bookings.models import Service as ServiceRow
    from src.bookings.schemas import BookingPublicCreate, BookingStudioCreate
    from src.payments import schemas as payment_schemas
    from src.payments import service as payments_service

    services = [
        await session.scalar(
            select(ServiceRow).where(
                ServiceRow.organisation_id == STUDIO_ID, ServiceRow.name == name
            )
        )
        for _category, name, *_rest in SERVICES
    ]
    providers = [
        await session.scalar(
            select(Provider).where(
                Provider.organisation_id == STUDIO_ID, Provider.name == name
            )
        )
        for name, *_rest in PROVIDERS
    ]
    done = set(
        await session.scalars(
            select(Booking.notes).where(
                Booking.organisation_id == STUDIO_ID,
                Booking.notes.like(f"{NOTE_PREFIX}%"),
            )
        )
    )
    for key, s_idx, p_idx, days, hour, kind, who in bookings:
        note = f"{NOTE_PREFIX}{key}"
        if note in done:
            continue
        svc, provider = services[s_idx], providers[p_idx]
        assert svc is not None
        assert provider is not None
        starts = at(now, days, hour, PROVIDERS[p_idx][1])
        email = email_for(f"customer-{who}")
        if kind in ONLINE_KINDS:
            # The customer-facing path, so rows, history, deposit intent and
            # status are exactly what production produces. A signed-in payer
            # whose verified email equals the booking email skips the
            # email-code proof (as it does in production).
            profile = await studio_service.get_profile(session, STUDIO_ID)
            payer = await _user(session, f"customer-{who}")
            _status, receipt = await public.create_booking(
                session,
                profile,
                BookingPublicCreate(
                    service_id=svc.id,
                    provider_id=provider.id,
                    starts_at=starts,
                    customer_name=f"Demo Customer {who.upper()}",
                    customer_email=email,
                    customer_phone="+1 473 555 0100",
                    notes=note,
                ),
                payer=payer,
                now=now,
            )
            booking_id = uuid.UUID(str(receipt["booking"]["id"]))
            if kind in ("pending_payment", "deposit_paid"):
                # The profile confirms by hand, so the booking is a request and
                # nothing is asked until the business accepts it: accepting
                # starts the deposit and its hold ("Accepted, awaiting payment").
                await studio.confirm(
                    session, STUDIO_ID, booking_id, actor_user_id=actor.id, now=now
                )
            if kind == "deposit_paid":
                intent = await payments_service.find_by_source(
                    session,
                    organisation_id=STUDIO_ID,
                    source_type=deposit_payments.SOURCE_TYPE,
                    source_id=str(booking_id),
                )
                if intent is None:
                    result.skipped.append(
                        f"booking:{key}: made without its deposit, because somebody "
                        "switched payments or the Barrels deposit off for the studio"
                    )
                else:
                    await payments_service.record_manual_payment(
                        session,
                        organisation_id=STUDIO_ID,
                        intent_id=intent.id,
                        actor=actor,
                        payload=payment_schemas.ManualPaymentCreate(
                            method=payment_schemas.ManualMethod.CASH,
                            reference="demo deposit",
                        ),
                    )
                    # What the outbox handler does in production: paying an accepted
                    # request confirms it.
                    await deposits.confirm_paid(
                        session, organisation_id=STUDIO_ID, booking_id=booking_id
                    )
        else:
            _status, detail = await studio.create_booking(
                session,
                STUDIO_ID,
                BookingStudioCreate(
                    service_id=svc.id,
                    provider_id=provider.id,
                    starts_at=starts,
                    customer_name=f"Demo Customer {who.upper()}",
                    customer_email=email,
                    customer_phone="+1 473 555 0100",
                    notes=note,
                ),
                actor_user_id=None,
                now=now,
            )
            managed = await public.load_by_id(
                session, uuid.UUID(str(detail["id"])), STUDIO_ID, lock=True
            )
            target = {
                "completed": BookingStatus.COMPLETED,
                "no_show": BookingStatus.NO_SHOW,
                "cancelled": BookingStatus.CANCELLED,
            }.get(kind)
            if target is not None:
                await public.transition(
                    session, managed.booking, target, note=f"Demo: {kind}"
                )
        await session.commit()
        result.add(f"studio:booking:{key}")


async def seed_booking_set(
    session: AsyncSession,
    now: datetime,
    result: SeedResult,
    bookings: Sequence[BookingSpec] = BOOKINGS,
) -> None:
    """One by one: a booking that the studio refuses is reported, and the rest made."""
    from src.exceptions import AppException

    for booking in bookings:
        try:
            owner = await _user(session, "studio")
            await seed_bookings(session, owner, now, result, [booking])
        except AppException as error:
            # Somebody tried the studio and took that hour, or closed it.
            await session.rollback()
            result.skipped.append(f"booking:{booking[0]}: {error}")


async def check_organisers(session: AsyncSession) -> None:
    """Refuse the run when somebody else made an organiser with a demo address: it
    must not get payments or an approval."""
    from sqlalchemy import select

    from src.auth.models import User
    from src.events.models import Organiser
    from src.organisations.models import Membership, MembershipRole

    for slug, name, key in (
        (ORGANISER_SLUG, ORGANISER_NAME, "organiser"),
        (PENDING_ORGANISER_SLUG, PENDING_ORGANISER_NAME, "pending"),
    ):
        organiser = await session.scalar(
            select(Organiser).where(Organiser.slug == slug)
        )
        if organiser is None:
            continue
        owner = await session.scalar(
            select(Membership.id)
            .join(User, User.id == Membership.user_id)
            .where(
                Membership.organisation_id == organiser.organisation_id,
                Membership.role == MembershipRole.OWNER.value,
                User.email == email_for(key),
            )
        )
        if organiser.name != name or owner is None:
            raise DemoSeedRefusedError(
                f"The organiser '{organiser.name}' has the address '{slug}' of the "
                "demo: the demo did not make it, or somebody has changed it"
            )


async def seed_organisers(
    session: AsyncSession,
    organiser_user: User,
    pending_user: User,
    moderator: User,
    member: User | None,
    result: SeedResult,
) -> None:
    from sqlalchemy import select

    from src.events.models import Organiser
    from src.events.service import create_organiser, organiser_verification
    from src.organisations.models import MembershipRole, PlatformOrganisation

    organiser = await session.scalar(
        select(Organiser).where(Organiser.slug == ORGANISER_SLUG)
    )
    if organiser is None:
        organiser = await create_organiser(
            session,
            organiser_user,
            name=ORGANISER_NAME,
            slug=ORGANISER_SLUG,
            bio="Synthetic organiser for staging demos.",
        )
        result.add("events:organiser")
    assert organiser.organisation_id is not None
    org_id = organiser.organisation_id
    for key in await _entitle(session, org_id, ("payments",)):
        result.add(f"events:entitlement:{key}")
    if member is not None and await _member(
        session, org_id, member, MembershipRole.OWNER
    ):
        result.add("events:member")
    platform = await session.get(PlatformOrganisation, org_id)
    assert platform is not None
    # Only while nobody has decided: a moderator may have withdrawn it since.
    if platform.verified_at is None and platform.verification_decided_at is None:
        # The approval path moderation uses (platform write, legacy flag,
        # activity row), decided by a dedicated demo moderator, never by the
        # organiser itself.
        await organiser_verification.apply_decision(
            session,
            moderator,
            org_id,
            verified=True,
            reason="Demo seed: synthetic organiser",
        )
        result.add("events:organiser-verified")
    await session.commit()

    if (
        await session.scalar(
            select(Organiser.id).where(Organiser.slug == PENDING_ORGANISER_SLUG)
        )
        is None
    ):
        await create_organiser(
            session,
            pending_user,
            name=PENDING_ORGANISER_NAME,
            slug=PENDING_ORGANISER_SLUG,
            bio="Waiting in the moderation queue.",
        )
        await session.commit()
        result.add("events:pending-organiser")


async def seed_events(
    session: AsyncSession,
    organiser_user: User,
    buyers: dict[str, User],
    result: SeedResult,
    now: datetime,
    specs: Sequence[ListingSpec] = LISTINGS,
) -> None:
    """Needs ``seed_organisers`` first, saved: whether an organiser may publish is
    read outside this transaction."""
    from sqlalchemy import select

    from src.events import order_fulfilment, order_payments, schemas
    from src.events.models import Listing, Order, Organiser, TicketTier
    from src.events.service import create_listing, ticketing
    from src.organisations import service as organisations
    from src.organisations import verification
    from src.payments import schemas as payment_schemas
    from src.payments import service as payments_service

    organiser = (
        await session.scalars(select(Organiser).where(Organiser.slug == ORGANISER_SLUG))
    ).one()
    assert organiser.organisation_id is not None
    org_id = organiser.organisation_id
    verification.clear_cache(org_id)
    if not await verification.organisation_is_verified(org_id):
        result.skipped.append(f"events: '{organiser.name}' is not approved any more")
        return
    for app_key in ("events", "payments"):
        if not await organisations.is_app_enabled(
            session, organisation_id=org_id, app_key=app_key
        ):
            result.skipped.append(
                f"events: somebody switched '{app_key}' off for '{organiser.name}'"
            )
            return

    listings: list[Listing] = []
    for title, summary, category, venue, days, tiers in specs:
        listing = await session.scalar(
            select(Listing).where(
                Listing.organiser_id == organiser.id, Listing.title == title
            )
        )
        if listing is None:
            starts = at(now, days, 18)
            created = await create_listing(
                session,
                organiser_user,
                schemas.ListingUpsert(
                    title=title,
                    summary=summary,
                    description=summary,
                    category=cast("schemas.Category", category),
                    parish="st-george",
                    venue=venue,
                    starts_at=starts,
                    ends_at=starts + timedelta(hours=5),
                    admission="ticketed",
                    capacity=300,
                    status="published",
                    tiers=[
                        schemas.TierInput(name=n, price_minor=p, allocation=a)
                        for n, p, a in tiers
                    ],
                ),
                [org_id],
            )
            listing = await session.scalar(
                select(Listing).where(Listing.slug == created.slug)
            )
            result.add(f"events:listing:{title}")
        assert listing is not None
        listings.append(listing)

    for l_idx, tier_name, quantity, buyer_key, paid in ORDERS:
        buyer = buyers[buyer_key]
        listing = listings[l_idx]
        if listing.status != "published" or listing.ends_at <= now:
            # An older run broke off before its orders, or somebody took it down.
            continue
        if await session.scalar(
            select(Order.id).where(
                Order.listing_id == listing.id, Order.user_id == buyer.id
            )
        ):
            continue
        tier = await session.scalar(
            select(TicketTier).where(
                TicketTier.listing_id == listing.id, TicketTier.name == tier_name
            )
        )
        assert tier is not None
        order = await ticketing.claim_tickets(
            session,
            buyer,
            listing.slug,
            schemas.OrderCreate(
                items=[schemas.OrderItemInput(tier_id=tier.id, quantity=quantity)]
            ),
            idempotency_key=f"demo-seed:{listing.slug}:{buyer_key}",
        )
        if paid:
            intent = await order_payments.intent_for(
                session, organisation_id=org_id, order_id=order.id
            )
            assert intent is not None
            await payments_service.record_manual_payment(
                session,
                organisation_id=org_id,
                intent_id=intent.id,
                actor=organiser_user,
                payload=payment_schemas.ManualPaymentCreate(
                    method=payment_schemas.ManualMethod.CASH,
                    reference="demo order",
                ),
            )
            await order_fulfilment.fulfil_paid(
                session,
                organisation_id=org_id,
                order_id=order.id,
                intent_id=intent.id,
            )
            await session.commit()
        state = "paid" if paid else "unpaid"
        result.add(f"events:order:{listing.slug}:{buyer_key}:{state}")


def own_bookings() -> Select[tuple[uuid.UUID]]:
    """The ids of the bookings of the demo's own invented customers. The notes alone do
    not tell: a tester can write the same."""
    from sqlalchemy import select

    from src.bookings.models import Booking, Customer
    from src.contacts.models import Contact

    customers = {email_for(f"customer-{booking[-1]}") for booking in BOOKINGS}
    return (
        select(Booking.id)
        .join(Customer, Customer.id == Booking.customer_id)
        .join(Contact, Contact.id == Customer.contact_id)
        .where(
            Booking.organisation_id == STUDIO_ID,
            Booking.notes.like(f"{NOTE_PREFIX}%"),
            Contact.email.in_(customers),
        )
    )


async def close_later_mail(session: AsyncSession) -> None:
    """Take the keys of the mail that the hourly jobs would queue later: the reminder
    of each demo booking and demo ticket, and the notices that a request or a deposit
    ran out. Those jobs queue each mail once, so a row that is already done stops it.

    Only for the demo's own customers, whose addresses nobody owns. A tester's booking
    keeps its mail, also when its notes look like the demo's."""
    from sqlalchemy import select
    from sqlalchemy.dialects.postgresql import insert

    from src.auth.models import User
    from src.bookings.models import Booking
    from src.bookings.reminders import REMINDER_DEDUPE_PREFIX
    from src.events.models import Listing, Organiser, Ticket
    from src.events.reminders import reminder_key
    from src.notifications.outbox_handlers import EMAIL_SEND
    from src.outbox import Outbox, OutboxStatus

    now = _utc_now()
    bookings = await session.scalars(own_bookings().where(Booking.starts_at > now))
    keys = [
        f"{prefix}{booking_id}"
        for booking_id in bookings
        for prefix in (
            REMINDER_DEDUPE_PREFIX,
            "booking-expired:",
            "booking-payment-lapsed:",
            "booking-studio-unpaid:",
        )
    ]
    tickets = await session.execute(
        select(Listing.id, User.id, Listing.starts_at)
        .join(Ticket, Ticket.listing_id == Listing.id)
        .join(User, User.id == Ticket.user_id)
        .join(Organiser, Organiser.id == Listing.organiser_id)
        .where(
            Organiser.slug == ORGANISER_SLUG,
            User.email.in_([email_for(key) for key in USERS]),
            Listing.starts_at > now,
        )
        .distinct()
    )
    keys += [reminder_key(*row) for row in tickets.tuples()]
    if not keys:
        return
    # On the connection: the session itself refuses every row in this table.
    connection = await session.connection()
    await connection.execute(
        insert(Outbox)
        .values(
            [
                {
                    "id": uuid.uuid4(),
                    "topic": EMAIL_SEND,
                    "payload": {},
                    "dedupe_key": key,
                    "status": OutboxStatus.DONE.value,
                    "last_error": "demo seed: not delivered",
                }
                for key in keys
            ]
        )
        .on_conflict_do_nothing(index_elements=["topic", "dedupe_key"])
    )


@asynccontextmanager
async def _serialised(session: AsyncSession) -> AsyncIterator[None]:
    """Hold the demo's session-level advisory lock for the whole run.

    The lock is taken on a connection of its own: ``session.commit()`` hands its
    connection back to the pool, and a session-level lock belongs to the
    connection that took it. A concurrent run waits here, then finds the rows the
    first one committed. The lock is released explicitly; a dropped connection
    releases it on the server too."""
    from sqlalchemy import text
    from sqlalchemy.ext.asyncio import AsyncEngine

    bind = session.bind
    assert isinstance(bind, AsyncEngine), "the demo seed needs an async engine"
    async with bind.connect() as lock_connection:
        await lock_connection.execute(
            text("SELECT pg_advisory_lock(:id)"), {"id": _LOCK_ID}
        )
        try:
            yield
        finally:
            await lock_connection.execute(
                text("SELECT pg_advisory_unlock(:id)"), {"id": _LOCK_ID}
            )
            await lock_connection.commit()


async def _verified_member(session: AsyncSession, member_email: str) -> User:
    """The ``--member-email`` account. It must exist and pass ADR-0018, the rule
    ``add_member`` applies to owners, so the run stops here rather than halfway."""
    from sqlalchemy import func, select

    from src.auth.email_verification import is_admin_activated, is_email_verified
    from src.auth.models import User

    member = await session.scalar(
        select(User).where(func.lower(User.email) == member_email.strip().lower())
    )
    if member is None:
        raise DemoSeedRefusedError(f"No account with email {member_email}")
    if not (is_email_verified(member) or await is_admin_activated(session, member)):
        raise DemoSeedRefusedError(
            f"The account {member_email} has no verified email, so it cannot own "
            "the demo studio or organiser; verify the address first"
        )
    return member


@asynccontextmanager
async def quiet_run(
    session: AsyncSession,
) -> AsyncIterator[Callable[[], AbstractAsyncContextManager[AsyncSession]]]:
    """One run at a time, which tells nobody. Gives ``whole``: a session of its own
    whose work is saved together, or not at all.

    The services commit as they go. In ``whole`` each commit only closes a savepoint."""
    from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

    from scripts.sample_data.common import forbid_outgoing, nothing_queued

    engine = session.bind
    assert isinstance(engine, AsyncEngine), "the demo seed needs an async engine"

    @asynccontextmanager
    async def whole() -> AsyncIterator[AsyncSession]:
        async with (
            engine.connect() as connection,
            connection.begin(),
            AsyncSession(
                connection,
                expire_on_commit=False,
                join_transaction_mode="create_savepoint",
            ) as own,
        ):
            forbid_outgoing(own)
            yield own
            await close_later_mail(own)
            await own.commit()

    async with _serialised(session):
        with nothing_queued(), manual_rail_only():
            yield whole


async def seed_businesses(
    session: AsyncSession, result: SeedResult, *, member_email: str | None = None
) -> None:
    """The accounts, the studio and the organisers. Saved before the rest."""
    await check_organisers(session)
    member = await _verified_member(session, member_email) if member_email else None
    users = {key: await _user(session, key) for key in USERS}
    await seed_studio(session, users["studio"], member, result)
    await seed_organisers(
        session,
        users["organiser"],
        users["pending"],
        users["moderator"],
        member,
        result,
    )


async def seed_activity(session: AsyncSession, result: SeedResult) -> None:
    """The bookings, the events and their orders."""
    now = result.started  # naive UTC, like every service-layer timestamp
    await seed_booking_set(session, now, result)
    users = {key: await _user(session, key) for key in USERS}
    await seed_events(session, users["organiser"], users, result, now)


async def seed_demo(
    session: AsyncSession, *, member_email: str | None = None
) -> SeedResult:
    """Create what is missing. Call ``check_allowed`` first; this function does not
    know which environment it is in."""
    result = SeedResult()
    async with quiet_run(session) as whole:
        async with whole() as own:
            await seed_businesses(own, result, member_email=member_email)
        async with whole() as own:
            await seed_activity(own, result)
    return result


def preview() -> dict[str, object]:
    return {
        "dry_run": True,
        "would_create": {
            "studio": STUDIO_ID,
            "services": [s[1] for s in SERVICES],
            "providers": [p[0] for p in PROVIDERS],
            "bookings": [b[0] for b in BOOKINGS],
            "organisers": [ORGANISER_SLUG, PENDING_ORGANISER_SLUG],
            "listings": [spec[0] for spec in LISTINGS],
            "orders": len(ORDERS),
        },
        "note": "pass --apply to write; items already present are skipped",
    }


async def run(*, apply: bool, member_email: str | None) -> int:
    from src.config import settings

    check_allowed(
        settings.ENVIRONMENT, os.environ.get(ENABLE_VAR), settings.POSTGRES_DB
    )
    if not apply:
        sys.stdout.write(json.dumps(preview(), indent=2) + "\n")
        return 0
    from src.database import async_session_factory

    async with async_session_factory() as session:
        result = await seed_demo(session, member_email=member_email)
    sys.stdout.write(
        json.dumps(
            {"dry_run": False, "created": result.created, "skipped": result.skipped}
        )
        + "\n"
    )
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=(__doc__ or "").split("\n\n")[0])
    parser.add_argument("--apply", action="store_true", help="write the demo rows")
    parser.add_argument("--member-email", help="existing account to add as owner")
    args = parser.parse_args()
    try:
        return asyncio.run(run(apply=args.apply, member_email=args.member_email))
    except DemoSeedRefusedError as error:
        sys.stderr.write(f"{error}\n")
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
