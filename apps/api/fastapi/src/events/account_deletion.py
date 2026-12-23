"""Events' step in account deletion (``Domain.account_deletion``, #1318).

Auth imports no Events code (ADR-0077); this step is listed in the Events manifest.
It runs after the account's access and memberships end, inside the deletion's
transaction (flushes, never commits), and is safe to run again.

- Deleted: the member profile (so the handle, name, headline, bio, parish and
  interests are no longer found by handle, in suggestions, member lists or "going"
  previews), RSVPs, saved events, organiser follows, legacy organiser membership,
  connections in either direction, blocks the person made, group membership and
  thread membership, and direct conversations nobody is left in.
- Kept without the person's words: messages in conversations other people are
  still in and group announcements read the placeholder ``REMOVED_MESSAGE``; their
  author id stays the anonymous account id, which resolves to no profile, so the
  author shows as nobody. Suggestions keep the event details and lose the submitter.
- Untouched: organisers' events, orders, tickets, admissions, refunds and Scan
  records (financial and door records, cleared through buyer contacts), blocks other
  people made, moderation reports, and the append-only history and audit rows
  (they hold ids only).
"""

from sqlalchemy import delete, exists, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.account_deletion import AccountDeletion, AfterAccessEnds

from . import member_names
from .models import (
    Announcement,
    Block,
    Connection,
    Follow,
    GroupMember,
    MemberProfile,
    Message,
    OrganiserMember,
    Rsvp,
    SavedListing,
    Suggestion,
    Thread,
    ThreadParticipant,
)

#: What a deleted account's messages and announcements read.
REMOVED_MESSAGE = "Removed: the author deleted their account."


async def on_account_deleted(
    session: AsyncSession, deletion: AccountDeletion
) -> AfterAccessEnds:
    """Clear the person's Events data once their access has ended."""

    async def clear() -> None:
        await clear_member_data(session, deletion)

    return clear


async def clear_member_data(session: AsyncSession, deletion: AccountDeletion) -> None:
    user_id = deletion.user_id
    for model, column in (
        (Rsvp, Rsvp.user_id),
        (SavedListing, SavedListing.user_id),
        (Follow, Follow.user_id),
        (OrganiserMember, OrganiserMember.user_id),
        (GroupMember, GroupMember.user_id),
        (ThreadParticipant, ThreadParticipant.user_id),
        (Block, Block.blocker_id),
    ):
        await session.execute(delete(model).where(column == user_id))
    handle = await session.scalar(
        delete(MemberProfile)
        .where(MemberProfile.user_id == user_id)
        .returning(MemberProfile.handle)
    )
    if handle is not None:
        await member_names.reserve_handle(session, handle)
    await session.execute(
        delete(Connection).where(
            or_(Connection.requester_id == user_id, Connection.addressee_id == user_id)
        )
    )
    # A direct conversation nobody is left in goes with its messages; group chats
    # belong to their group and stay.
    empty = list(
        await session.scalars(
            select(Thread.id).where(
                Thread.kind == "direct",
                Thread.direct_key.contains(str(user_id)),
                ~exists().where(ThreadParticipant.thread_id == Thread.id),
            )
        )
    )
    if empty:
        await session.execute(delete(Message).where(Message.thread_id.in_(empty)))
        await session.execute(delete(Thread).where(Thread.id.in_(empty)))
    await session.execute(
        update(Message)
        .where(Message.author_id == user_id, Message.body != REMOVED_MESSAGE)
        .values(body=REMOVED_MESSAGE)
    )
    await session.execute(
        update(Announcement)
        .where(Announcement.author_id == user_id, Announcement.body != REMOVED_MESSAGE)
        .values(body=REMOVED_MESSAGE)
    )
    await session.execute(
        update(Suggestion)
        .where(Suggestion.submitted_by == user_id)
        .values(submitted_by=None)
    )
    await session.flush()
