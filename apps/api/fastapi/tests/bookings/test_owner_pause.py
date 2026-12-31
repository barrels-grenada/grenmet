"""A business waits while its only owner's account is closed (#5140)."""

import uuid

import httpx
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import closures, service
from src.auth.models import User
from src.bookings.models import Booking, BookingStatus
from src.organisations.models import Membership, MembershipRole, MembershipStatus
from src.utils.datetime import utc_now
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


async def _second_owner(db: AsyncSession, organisation_id: str) -> User:
    """Another owner, whose account an administrator switched off."""
    other = await make_user(db)
    other.is_active = False
    db.add(
        Membership(
            id=f"mem_{uuid.uuid4().hex[:16]}",
            organisation_id=organisation_id,
            user_id=other.id,
            role=MembershipRole.OWNER.value,
            status=MembershipStatus.ACTIVE.value,
        )
    )
    await db.commit()
    return other


async def test_an_owner_who_is_switched_off_does_not_keep_it_open(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    studio, _pending, _confirmed = await _self_created(db_async, async_client)
    owner_id = (await _owner(db_async, studio.org_id)).id
    await _second_owner(db_async, studio.org_id)

    await closures.close(db_async, user_id=owner_id, erase_business_contacts=False)
    await db_async.commit()

    profile = await _profile(db_async, studio.org_id)
    assert (profile.enabled, profile.listed) == (False, False)


async def test_deleting_the_other_owner_does_not_end_a_paused_business(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    studio, pending, _confirmed = await _self_created(db_async, async_client)
    owner_id = (await _owner(db_async, studio.org_id)).id
    other = await _second_owner(db_async, studio.org_id)
    await closures.close(db_async, user_id=owner_id, erase_business_contacts=False)
    await db_async.commit()

    await service.delete_user(session=db_async, user=other)

    profile = await _profile(db_async, studio.org_id)
    assert profile.owner_left_at is None
    booking = await db_async.get_one(Booking, uuid.UUID(pending))
    await db_async.refresh(booking)
    assert booking.status == BookingStatus.PENDING.value
    await closures.restore(db_async, user_id=owner_id)
    await db_async.commit()
    profile = await _profile(db_async, studio.org_id)
    assert (profile.enabled, profile.listed) == (True, True)


async def test_the_business_ends_when_the_closed_owner_is_wiped_too(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    studio, pending, _confirmed = await _self_created(db_async, async_client)
    owner = await _owner(db_async, studio.org_id)
    other = await _second_owner(db_async, studio.org_id)
    await closures.close(db_async, user_id=owner.id, erase_business_contacts=False)
    await db_async.commit()
    await service.delete_user(session=db_async, user=other)

    await service.delete_user(session=db_async, user=owner)

    assert (await _profile(db_async, studio.org_id)).owner_left_at is not None
    booking = await db_async.get_one(Booking, uuid.UUID(pending))
    await db_async.refresh(booking)
    assert booking.status != BookingStatus.PENDING.value


async def test_a_co_owner_who_is_switched_off_counts_as_before(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    """No account is closed here: the rule of before the switch."""
    studio, _pending, _confirmed = await _self_created(db_async, async_client)
    owner = await _owner(db_async, studio.org_id)
    await _second_owner(db_async, studio.org_id)

    await service.delete_user(session=db_async, user=owner)

    assert (await _profile(db_async, studio.org_id)).owner_left_at is None


async def test_it_starts_again_when_the_account_was_switched_on_without_a_restore(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    studio, _pending, _confirmed = await _self_created(db_async, async_client)
    owner = await _owner(db_async, studio.org_id)
    await closures.close(db_async, user_id=owner.id, erase_business_contacts=False)
    owner.is_active = True
    await db_async.commit()

    closure = await closures.lock_pending(db_async, owner.id)
    assert closure is not None
    assert await closures.end_if_active(db_async, owner, closure, utc_now())
    await db_async.commit()

    profile = await _profile(db_async, studio.org_id)
    assert (profile.enabled, profile.listed) == (True, True)
