"""The demo studio and the demo event organiser, with dates that are still to come.

``scripts/seed_staging_demo.py`` makes them, and this uses its functions, so local
development gets the same studio and events as staging. That script makes every booking
and event once, so its dates pass. When none is left in the future this adds a new set
beside the old one, which stays as history.

A new set is one transaction, so a run that breaks off leaves none of it and the next
run makes it whole. Those functions queue mail and close it again before each commit (``silence_outbox``),
and only for the demo's own addresses and records. The guard of the other areas would
stop them at the first row, so this area works in a session of its own.
"""

from __future__ import annotations

from typing import TYPE_CHECKING

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from scripts import seed_staging_demo as demo
from scripts.sample_data.common import SampleSeedRefusedError
from src.bookings.models import Booking, BookingStatus
from src.events.models import Listing, Organiser
from src.exceptions import AppException
from src.organisations.models import PlatformOrganisation

if TYPE_CHECKING:
    from datetime import datetime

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
    """Refuse the run when somebody else has the id or an address of the demo."""
    studio = (demo.STUDIO_ID, demo.STUDIO_SLUG, demo.STUDIO_NAME)
    for business in await session.scalars(
        select(PlatformOrganisation).where(
            (PlatformOrganisation.id == demo.STUDIO_ID)
            | (PlatformOrganisation.slug == demo.STUDIO_SLUG)
        )
    ):
        if (business.id, business.slug, business.name) != studio:
            raise _taken(business.name)
    names = {
        demo.ORGANISER_SLUG: demo.ORGANISER_NAME,
        demo.PENDING_ORGANISER_SLUG: demo.PENDING_ORGANISER_NAME,
    }
    for organiser in await session.scalars(
        select(Organiser).where(Organiser.slug.in_(names))
    ):
        if organiser.name != names[organiser.slug]:
            raise _taken(organiser.name)


def _taken(name: str) -> SampleSeedRefusedError:
    return SampleSeedRefusedError(
        f"'{name}' has the id or the address of the demo studio or of a demo "
        "organiser: the demo did not make it, or somebody has changed it"
    )


async def seed(session: AsyncSession, result: SeedResult) -> None:
    async with AsyncSession(session.bind, expire_on_commit=False) as own:
        done = await demo.seed_demo(own)
        result.created += done.created
    now = done.started
    fresh = demo.SeedResult(started=now)
    engine = session.bind
    assert isinstance(engine, AsyncEngine)
    # The demo's functions commit as they go. Here each commit only closes a
    # savepoint, and the set is kept when the last of them has worked.
    for ahead, add in ((_booking_ahead, _bookings), (_event_ahead, _events)):
        async with (
            engine.connect() as connection,
            connection.begin(),
            AsyncSession(
                connection,
                expire_on_commit=False,
                join_transaction_mode="create_savepoint",
            ) as whole,
        ):
            with demo.manual_rail_only():
                if not await ahead(whole, now):
                    await add(whole, now, fresh, result)
    result.created += fresh.created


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
    session: AsyncSession, now: datetime, fresh: demo.SeedResult, result: SeedResult
) -> None:
    owner = await demo._user(session, "studio")
    for booking in demo.BOOKINGS:
        key = booking[0]
        # The date keeps the key of every set apart, and a second run today finds it.
        dated: demo.BookingSpec = (f"{key} {now:%Y-%m-%d}", *booking[1:])
        try:
            await demo.seed_bookings(session, owner, now, fresh, [dated])
        except AppException as error:
            # Somebody tried the studio and took that hour, or closed it.
            await session.rollback()
            result.skipped.append(f"booking:{key}: {error}")
            owner = await demo._user(session, "studio")


async def _events(
    session: AsyncSession, now: datetime, fresh: demo.SeedResult, _result: SeedResult
) -> None:
    users = {key: await demo._user(session, key) for key in demo.USERS}
    specs: list[demo.ListingSpec] = [
        (f"{spec[0]}, {demo.at(now, spec[4], 18):%d %B %Y}", *spec[1:])
        for spec in demo.LISTINGS
    ]
    await demo.seed_events(
        session,
        users["organiser"],
        users["pending"],
        users["moderator"],
        users,
        None,
        fresh,
        now,
        specs,
    )
    await demo._commit(session, fresh)
