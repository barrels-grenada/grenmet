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
from src.auth.models import User
from src.bookings.models import Booking, BookingStatus
from src.events.models import Listing, Organiser
from src.events.transitions import ListingStatus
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
        email = demo.email_for(key)
        held = await session.scalar(select(User.username).where(User.email == email))
        new, old = demo.usernames_for(key)
        await own_account(session, email, old if held == old else new, names)
    own = (demo.STUDIO_ID, demo.STUDIO_SLUG, demo.STUDIO_NAME)
    for business in await session.scalars(
        select(PlatformOrganisation).where(
            (PlatformOrganisation.id == demo.STUDIO_ID)
            | (PlatformOrganisation.slug == demo.STUDIO_SLUG)
        )
    ):
        if (business.id, business.slug, business.name) != own:
            raise _taken(business.name)
    try:
        await demo.check_organisers(session)
    except demo.DemoSeedRefusedError as error:
        raise SampleSeedRefusedError(str(error)) from error


def _taken(name: str) -> SampleSeedRefusedError:
    return SampleSeedRefusedError(
        f"'{name}' has the id or the address of the demo studio: "
        "the demo did not make it, or somebody has changed it"
    )


async def seed(session: AsyncSession, result: SeedResult) -> None:
    done = demo.SeedResult()
    now = done.started
    async with demo.quiet_run(session) as whole:
        async with whole() as own:
            await demo.seed_businesses(own, done)
        async with whole() as own:
            await demo.seed_activity(own, done)
            events_open = not any(line.startswith("events:") for line in done.skipped)
            if not await _booking_ahead(own, now):
                await _bookings(own, now, done)
            if events_open and not await _event_ahead(own, now):
                await _events(own, now, done)
    result.created += done.created
    result.skipped += done.skipped


async def _booking_ahead(session: AsyncSession, now: datetime) -> bool:
    found = await session.scalar(
        demo.own_bookings()
        .where(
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
            Listing.status == ListingStatus.PUBLISHED.value,
            Listing.starts_at > now,
        )
        .limit(1)
    )
    return found is not None


async def _bookings(
    session: AsyncSession, now: datetime, result: demo.SeedResult
) -> None:
    # The date keeps the keys of every set apart, and a second run today finds them.
    dated: list[demo.BookingSpec] = [
        (f"{spec[0]} {now:%Y-%m-%d}", *spec[1:]) for spec in demo.BOOKINGS
    ]
    await demo.seed_booking_set(session, now, result, dated)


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
