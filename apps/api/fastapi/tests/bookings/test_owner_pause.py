"""A business waits while its only owner's account is closed (#5140)."""

import uuid

import httpx
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import closures
from src.bookings.models import Booking, BookingStatus
from tests.bookings.test_owner_leaves import _owner, _profile, _self_created


async def test_it_stops_taking_bookings_and_starts_again(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    studio, pending, _confirmed = await _self_created(db_async, async_client)
    owner_id = (await _owner(db_async, studio.org_id)).id

    await closures.close(db_async, user_id=owner_id, erase_business_contacts=False)
    await db_async.commit()

    profile = await _profile(db_async, studio.org_id)
    assert (profile.enabled, profile.listed) == (False, False)
    assert profile.owner_left_at is None
    # Nothing is declined: the owner may come back.
    booking = await db_async.get_one(Booking, uuid.UUID(pending))
    assert booking.status == BookingStatus.PENDING.value

    await closures.restore(db_async, user_id=owner_id)
    await db_async.commit()
    profile = await _profile(db_async, studio.org_id)
    assert (profile.enabled, profile.listed) == (True, True)
