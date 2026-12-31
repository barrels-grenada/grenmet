"""A business stops taking bookings while its only owner's account is closed (#5140).

The account can still be restored, so nothing is declined, renamed or flagged here:
``owner_leaves.py`` does that at the wipe. Bookings already made stay as they are.
"""

import uuid
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.organisations.models import Membership, MembershipRole, MembershipStatus

from .models import BookingProfile
from .owner_leaves import CAN_SIGN_IN, profiles_of_last_owner


async def pause(session: AsyncSession, user_id: uuid.UUID) -> dict[str, Any] | None:
    paused: dict[str, Any] = {}
    # An owner whose account is switched off runs no business meanwhile.
    for profile in await profiles_of_last_owner(
        session, user_id=user_id, counts=CAN_SIGN_IN
    ):
        if not (profile.enabled or profile.listed):
            continue
        paused[profile.organisation_id] = {
            "enabled": profile.enabled,
            "listed": profile.listed,
        }
        profile.enabled = False
        profile.listed = False
    await session.flush()
    return paused or None


async def resume(
    session: AsyncSession, user_id: uuid.UUID, paused: dict[str, Any]
) -> None:
    """Only what the pause switched off, and only where the person still owns it."""
    owned = select(Membership.organisation_id).where(
        Membership.user_id == user_id,
        Membership.role == MembershipRole.OWNER.value,
        Membership.status == MembershipStatus.ACTIVE.value,
    )
    profiles = await session.scalars(
        select(BookingProfile)
        .where(
            BookingProfile.organisation_id.in_(paused),
            BookingProfile.organisation_id.in_(owned),
            BookingProfile.owner_left_at.is_(None),
        )
        .order_by(BookingProfile.organisation_id)
        .with_for_update()
    )
    for profile in profiles.all():
        before = paused[profile.organisation_id]
        profile.enabled = profile.enabled or bool(before["enabled"])
        profile.listed = profile.listed or bool(before["listed"])
    await session.flush()
