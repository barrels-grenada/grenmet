"""A business waits while its only owner's account is closed (#5140)."""

import uuid

import httpx
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import closures
from src.bookings.models import Booking, BookingStatus
from src.organisations.models import Membership, MembershipRole, MembershipStatus
from tests.bookings.test_owner_leaves import _owner, _profile, _self_created
from tests.factories import make_user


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


async def test_an_owner_who_is_switched_off_does_not_keep_it_open(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    studio, _pending, _confirmed = await _self_created(db_async, async_client)
    owner_id = (await _owner(db_async, studio.org_id)).id
    other = await make_user(db_async)
    other.is_active = False
    db_async.add(
        Membership(
            id=f"mem_{uuid.uuid4().hex[:16]}",
            organisation_id=studio.org_id,
            user_id=other.id,
            role=MembershipRole.OWNER.value,
            status=MembershipStatus.ACTIVE.value,
        )
    )
    await db_async.commit()

    await closures.close(db_async, user_id=owner_id, erase_business_contacts=False)
    await db_async.commit()

    profile = await _profile(db_async, studio.org_id)
    assert (profile.enabled, profile.listed) == (False, False)
