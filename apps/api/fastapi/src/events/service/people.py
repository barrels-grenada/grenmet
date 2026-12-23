"""Profiles, blocks, connections and the direct-message permission check."""

import secrets
import uuid
from collections.abc import Sequence
from datetime import datetime, timedelta
from math import ceil

from sqlalchemy import and_, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.utils import timezones
from src.utils.datetime import utc_now

from .. import member_names, schemas
from ..exceptions import (
    EventsConflict,
    EventsInvalid,
    EventsNotFound,
    HandleChangeLimited,
)
from ..models import (
    Block,
    Connection,
    GroupMember,
    MemberProfile,
)
from ..transitions import ConnectionStatus, GroupMemberStatus

# --- Profiles and people ----------------------------------------------------------


async def _claim_handle(db: AsyncSession, handle: str) -> bool:
    # Profiles from before the reservation table still own their saved address.
    taken = await db.scalar(
        select(MemberProfile.user_id).where(MemberProfile.handle == handle)
    )
    return taken is None and await member_names.reserve_handle(db, handle)


async def _unique_handle(db: AsyncSession, seed: str | None) -> str:
    if seed:
        base = member_names.handle_base(seed)
        candidate = base
        for _ in range(6):
            if await _claim_handle(db, candidate):
                return candidate
            candidate = f"{base}-{secrets.token_hex(2)}"
    for _ in range(6):
        candidate = member_names.random_handle()
        if await _claim_handle(db, candidate):
            return candidate
    raise EventsConflict("Could not choose a free handle. Try again")


async def _load_profile(
    db: AsyncSession, user_id: uuid.UUID, *, for_update: bool
) -> MemberProfile | None:
    profile = await db.get(
        MemberProfile, user_id, with_for_update=for_update, populate_existing=for_update
    )
    if profile is not None:
        return profile
    # No row to lock yet. Serialise first claims and recheck after the wait.
    key = f"events:member-profile:{user_id}"
    await db.execute(select(func.pg_advisory_xact_lock(func.hashtextextended(key, 0))))
    return await db.get(MemberProfile, user_id, with_for_update=for_update)


async def _new_profile(
    db: AsyncSession, user: User, handle: str | None = None
) -> MemberProfile:
    seed, name = member_names.new_names(user)
    return MemberProfile(
        user_id=user.id,
        handle=handle or await _unique_handle(db, seed),
        display_name=name,
        interests=[],
        intents=[],
    )


async def get_or_create_profile(db: AsyncSession, user: User) -> MemberProfile:
    profile = await _load_profile(db, user.id, for_update=False)
    if profile is not None:
        return profile
    profile = await _new_profile(db, user)
    db.add(profile)
    await db.commit()
    return profile


async def _profile_by_handle(db: AsyncSession, handle: str) -> MemberProfile:
    """Finds a member by the address saved on the profile or by the neutral one."""
    profile = await db.scalar(
        select(MemberProfile).where(MemberProfile.handle == handle)
    )
    owner = member_names.neutral_handle_owner(handle) if profile is None else None
    if owner is not None:
        shown = (await member_names.shown_members(db, [owner])).get(owner)
        if shown is not None and shown.handle == handle:
            profile = await db.get(MemberProfile, owner)
    if profile is None:
        raise EventsNotFound("Member not found")
    return profile


async def blocked_ids(db: AsyncSession, viewer_id: uuid.UUID | None) -> set[uuid.UUID]:
    """Everyone the viewer blocked or who blocked the viewer."""
    if viewer_id is None:
        return set()
    rows = await db.execute(
        select(Block.blocker_id, Block.blocked_id).where(
            or_(Block.blocker_id == viewer_id, Block.blocked_id == viewer_id)
        )
    )
    return {
        blocked if blocker == viewer_id else blocker for blocker, blocked in rows.all()
    }


async def _connection_between(
    db: AsyncSession, a: uuid.UUID, b: uuid.UUID
) -> Connection | None:
    link: Connection | None = await db.scalar(
        select(Connection).where(
            or_(
                and_(Connection.requester_id == a, Connection.addressee_id == b),
                and_(Connection.requester_id == b, Connection.addressee_id == a),
            )
        )
    )
    return link


async def connection_state(
    db: AsyncSession, viewer_id: uuid.UUID, other_id: uuid.UUID
) -> schemas.ConnectionState:
    if viewer_id == other_id:
        return "self"
    if other_id in await blocked_ids(db, viewer_id):
        return "blocked"
    link = await _connection_between(db, viewer_id, other_id)
    if link is None:
        return "none"
    if link.status == ConnectionStatus.ACCEPTED.value:
        return "connected"
    return "sent" if link.requester_id == viewer_id else "received"


async def _shares_group(db: AsyncSession, a: uuid.UUID, b: uuid.UUID) -> bool:
    mine = select(GroupMember.group_id).where(
        GroupMember.user_id == a, GroupMember.status == GroupMemberStatus.ACTIVE.value
    )
    shared = await db.scalar(
        select(func.count())
        .select_from(GroupMember)
        .where(
            GroupMember.user_id == b,
            GroupMember.status == GroupMemberStatus.ACTIVE.value,
            GroupMember.group_id.in_(mine),
        )
    )
    return bool(shared)


async def can_message(
    db: AsyncSession, viewer_id: uuid.UUID, other_id: uuid.UUID
) -> bool:
    """Accepted connection or a shared group, and no block either way."""
    state = await connection_state(db, viewer_id, other_id)
    if state in {"self", "blocked"}:
        return False
    return state == "connected" or await _shares_group(db, viewer_id, other_id)


async def _chips(
    db: AsyncSession, ids: Sequence[uuid.UUID]
) -> dict[uuid.UUID, schemas.PersonChip]:
    shown = await member_names.shown_members(db, ids)
    return {user_id: member.chip for user_id, member in shown.items()}


def _next_handle_changes(profile: MemberProfile, now: datetime) -> list[datetime]:
    window = timedelta(days=30)
    recent = [at for at in profile.handle_changes if at > now - window]
    if len(recent) >= 3:
        retry_at = min(recent) + window
        local = timezones.utc_to_local(retry_at, timezones.GRENADA)
        if local.second or local.microsecond:
            local += timedelta(minutes=1)
        raise HandleChangeLimited(
            local.strftime("%d %B %Y at %I:%M %p").lstrip("0"),
            ceil((retry_at - now).total_seconds()),
        )
    return [*recent, now]


async def update_profile(
    db: AsyncSession, user: User, body: schemas.ProfileUpdate
) -> MemberProfile:
    profile = await _load_profile(db, user.id, for_update=True)
    changes = body.model_dump(exclude_unset=True, exclude_none=True)
    if "display_name" in changes:
        changes["display_name"] = changes["display_name"].strip()
    before = None
    if profile is None:
        profile = await _new_profile(db, user, body.handle)
    else:
        before = (await _chips(db, [user.id]))[user.id]
        # A form sends back what it was shown; that is not a change.
        for field in ("handle", "display_name"):
            if changes.get(field) in {getattr(before, field), getattr(profile, field)}:
                del changes[field]
    after = member_names.shown_member(
        user.id,
        changes.get("handle", profile.handle),
        changes.get("display_name", profile.display_name),
        first=user.first_name,
        last=user.last_name,
        email=user.email,
    ).chip
    if after.display_name != changes.get("display_name", after.display_name):
        raise EventsInvalid(
            "Choose a name that starts with a capital letter and isn't part of your "
            "email address"
        )
    now = utc_now()
    if "handle" in changes:
        history = _next_handle_changes(profile, now) if before else []
        await _require_free_handle(db, changes["handle"], shown=after.handle)
        if before is not None:
            await member_names.reserve_handle(db, profile.handle)
        profile.handle_changes = history
    elif before and "display_name" in changes and before.handle != profile.handle:
        # The saved name says why the saved address isn't shown.
        raise EventsInvalid(
            "Choose a new handle as well. Your old address will stay reserved, "
            "but links to it will no longer open your page."
        )
    for key, value in changes.items():
        setattr(profile, key, value)
    profile.updated_at = now
    db.add(profile)
    await db.commit()
    return profile


async def _require_free_handle(db: AsyncSession, handle: str, *, shown: str) -> None:
    if member_names.is_reserved_handle(handle):
        raise EventsInvalid("That handle is reserved. Choose another")
    if shown != handle:
        raise EventsInvalid(
            "Choose a handle that isn't taken from your email address or sign-in name"
        )
    if not await _claim_handle(db, handle):
        raise EventsConflict("That handle is taken or no longer available")


async def my_profile(db: AsyncSession, profile: MemberProfile) -> schemas.MyProfile:
    """The member's own profile, with the name and address others see."""
    chip = (await _chips(db, [profile.user_id]))[profile.user_id]
    mine = schemas.MyProfile.model_validate(profile, from_attributes=True)
    return mine.model_copy(update=chip.model_dump())
