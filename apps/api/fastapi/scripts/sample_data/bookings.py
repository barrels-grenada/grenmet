"""The demo studio and the demo event organiser, with dates that are still to come.

``scripts/seed_staging_demo.py`` makes them, and this uses its functions, so local
development gets the same studio and events as staging. That script makes every booking
and event once, so its dates pass. When none is left in the future this adds a new set
beside the old one, which stays as history.

The businesses are saved first, then the bookings and events as a whole, so a run that
breaks off never leaves half a set. The demo works in sessions of its own
(``quiet_run``), which refuse outgoing rows like the session of the other areas.
"""

from __future__ import annotations

from typing import TYPE_CHECKING

from sqlalchemy import or_, select

from scripts import seed_staging_demo as demo
from scripts.sample_data.common import SampleSeedRefusedError, own_account
from src.bookings.models import Booking, BookingStatus
from src.events.models import Listing, Organiser
from src.exceptions import AppException
from src.organisations.models import PlatformOrganisation

if TYPE_CHECKING:
    from datetime import datetime

    from sqlalchemy.ext.asyncio import AsyncSession

    from scripts.sample_data.common import Database, SeedResult


def plan() -> list[str]:
    return [
        f"'{demo.STUDIO_NAME}' and its events organiser, unless they are there",
        f"{len(demo.BOOKINGS)} bookings around today, when no demo booking is still "
        "to come",
        f"{len(demo.LISTINGS)} events with orders in the next two weeks, when no demo "
        "event is still to come",
    ]


def databases() -> list[Database | None]:
    """None besides the main one."""
    return []


async def check(session: AsyncSession) -> None:
    """Refuse the run when an account, an id or an address of the demo is not its own."""
    for key, names in demo.USERS.items():
        await own_account(session, demo.email_for(key), demo.username_for(key), names)
    own = (demo.STUDIO_ID, demo.STUDIO_SLUG, demo.STUDIO_NAME)
    for business in await session.scalars(
        select(PlatformOrganisation).where(
            (PlatformOrganisation.id == demo.STUDIO_ID)
            | (PlatformOrganisation.slug == demo.STUDIO_SLUG)
        )
    ):
        if (business.id, business.slug, business.name) != own:
            raise _taken(business.name)
    organisers = {
        demo.ORGANISER_SLUG: demo.ORGANISER_NAME,
        demo.PENDING_ORGANISER_SLUG: demo.PENDING_ORGANISER_NAME,
    }
    for organiser in await session.scalars(
        select(Organiser).where(Organiser.slug.in_(organisers))
    ):
        if organiser.name != organisers[organiser.slug]:
            raise _taken(organiser.name)


def _taken(name: str) -> SampleSeedRefusedError:
    return SampleSeedRefusedError(
        f"'{name}' has the id or the address of the demo studio or of a demo "
        "organiser: the demo did not make it, or somebody has changed it"
    )


async def seed(session: AsyncSession, result: SeedResult) -> None:
    done = demo.SeedResult()
    now = done.started
    async with demo.quiet_run(session) as whole:
        async with whole() as own:
            await demo.seed_businesses(own, done)
        async with whole() as own:
            await demo.seed_activity(own, done)
            approved = not done.skipped
            if not await _booking_ahead(own, now):
                await _bookings(own, now, done)
            if approved and not await _event_ahead(own, now):
                await _events(own, now, done)
    result.created += done.created
    result.skipped += done.skipped


async def _booking_ahead(session: AsyncSession, now: datetime) -> bool:
    found = await session.scalar(
        select(Booking.id)
        .where(
            Booking.organisation_id == demo.STUDIO_ID,
            Booking.notes.like(f"{demo.NOTE_PREFIX}%"),
            Booking.starts_at > now,
            Booking.status != BookingStatus.CANCELLED,
        )
        .limit(1)
    )
    return found is not None


async def _event_ahead(session: AsyncSession, now: datetime) -> bool:
    found = await session.scalar(
        select(Listing.id)
        .join(Organiser, Organiser.id == Listing.organiser_id)
        .where(
            Organiser.slug == demo.ORGANISER_SLUG,
            or_(*(Listing.title.startswith(spec[0]) for spec in demo.LISTINGS)),
            Listing.starts_at > now,
        )
        .limit(1)
    )
    return found is not None


async def _bookings(
    session: AsyncSession, now: datetime, result: demo.SeedResult
) -> None:
    owner = await demo._user(session, "studio")
    for booking in demo.BOOKINGS:
        key = booking[0]
        # The date keeps the key of every set apart, and a second run today finds it.
        dated: demo.BookingSpec = (f"{key} {now:%Y-%m-%d}", *booking[1:])
        try:
            await demo.seed_bookings(session, owner, now, result, [dated])
        except AppException as error:
            # Somebody tried the studio and took that hour, or closed it.
            await session.rollback()
            result.skipped.append(f"booking:{key}: {error}")
            owner = await demo._user(session, "studio")


async def _events(
    session: AsyncSession, now: datetime, result: demo.SeedResult
) -> None:
    users = {key: await demo._user(session, key) for key in demo.USERS}
    specs: list[demo.ListingSpec] = [
        (f"{spec[0]}, {demo.at(now, spec[4], 18):%d %B %Y}", *spec[1:])
        for spec in demo.LISTINGS
    ]
    await demo.seed_events(
        session,
        users["organiser"],
        users,
        result,
        now,
        specs,
    )
    await session.commit()
