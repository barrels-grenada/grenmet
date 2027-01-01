"""Profiles, blocks, connections and the direct-message permission check."""

import secrets
import uuid
from collections.abc import Sequence

from sqlalchemy import and_, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.utils.datetime import utc_now

from .. import member_names, schemas
from ..exceptions import EventsConflict, EventsInvalid, EventsNotFound
from ..models import (
    Block,
    Connection,
    GroupMember,
    MemberProfile,
)
from ..transitions import ConnectionStatus, GroupMemberStatus

# --- Profiles and people ----------------------------------------------------------


async def _unique_handle(db: AsyncSession, seed: str) -> str:
    base = member_names.handle_base(seed)
    candidate = base
    for _ in range(6):
        if (
            await db.scalar(
                select(MemberProfile.user_id).where(MemberProfile.handle == candidate)
            )
            is None
        ):
            return candidate
        candidate = f"{base}-{secrets.token_hex(2)}"
    return member_names.random_handle()


async def get_or_create_profile(db: AsyncSession, user: User) -> MemberProfile:
    profile = await db.get(MemberProfile, user.id)
    if profile is not None:
        return profile
    # A profile made while the account was deleted is refused, not created for somebody
    # who is gone. The profile is read again after the wait.
    from src.organisations import grants

    await grants.refuse_deleted_account(db, user.id)
    profile = await db.get(MemberProfile, user.id, populate_existing=True)
    if profile is not None:
        return profile
    seed, name = member_names.new_names(user)
    profile = MemberProfile(
        user_id=user.id,
        handle=await _unique_handle(db, seed) if seed else member_names.random_handle(),
        display_name=name,
        interests=[],
        intents=[],
    )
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
    if profile is None or await member_names.hidden_among(db, [profile.user_id]):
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
    """The people shown beside what they wrote. A closed account has no name there."""
    shown = await member_names.shown_members(db, ids)
    for user_id in await member_names.hidden_among(db, shown):
        shown[user_id] = member_names.ShownMember(
            member_names.neutral_handle(user_id), None
        )
    return {user_id: member.chip for user_id, member in shown.items()}


async def update_profile(
    db: AsyncSession, user: User, body: schemas.ProfileUpdate
) -> MemberProfile:
    profile = await get_or_create_profile(db, user)
    changes = body.model_dump(exclude_unset=True, exclude_none=True)
    before = (await _chips(db, [user.id]))[user.id]
    if "display_name" in changes:
        changes["display_name"] = changes["display_name"].strip()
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
    if "handle" in changes:
        await _require_free_handle(db, changes["handle"], shown=after.handle)
    elif "display_name" in changes and before.handle != profile.handle:
        # The saved name says why the saved address isn't shown, so the two change
        # together. Links to the old address stop working then, as the member asked.
        raise EventsInvalid(
            "Choose a handle for your page as well. Links to your old one will stop "
            "working"
        )
    for key, value in changes.items():
        setattr(profile, key, value)
    profile.updated_at = utc_now()
    db.add(profile)
    await db.commit()
    return profile


async def _require_free_handle(db: AsyncSession, handle: str, *, shown: str) -> None:
    if member_names.is_reserved_handle(handle):
        raise EventsInvalid("That handle is reserved. Choose another")
    taken = await db.scalar(
        select(MemberProfile.user_id).where(MemberProfile.handle == handle)
    )
    if taken is not None:
        raise EventsConflict("That handle is taken")
    if shown != handle:
        raise EventsInvalid(
            "Choose a handle that isn't taken from your email address or sign-in name"
        )


async def my_profile(db: AsyncSession, profile: MemberProfile) -> schemas.MyProfile:
    """The member's own profile, with the name and address others see."""
    chip = (await _chips(db, [profile.user_id]))[profile.user_id]
    mine = schemas.MyProfile.model_validate(profile, from_attributes=True)
    return mine.model_copy(update=chip.model_dump())
