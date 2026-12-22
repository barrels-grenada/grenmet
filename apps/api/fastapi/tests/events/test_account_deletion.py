"""Account deletion clears the person's Events data (#1318, ADR-0058 section 7).

Events registers a step in account deletion (``Domain.account_deletion``). Purely
personal rows go; rows other people depend on (their conversations, a group's
announcements, a moderated suggestion) keep the row but lose the person's words and
profile. Organisers' events are untouched.
"""

from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import ColumnElement, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import service as auth_service
from src.auth.account_deletion import AccountDeletion
from src.auth.models import User
from src.events import account_deletion
from src.events.models import (
    Announcement,
    Block,
    Connection,
    Follow,
    GroupMember,
    Listing,
    MemberProfile,
    Message,
    OrganiserMember,
    Report,
    Rsvp,
    SavedListing,
    Suggestion,
    Thread,
    ThreadParticipant,
)
from tests.events.support import SessionFactory, client_as, seed
from tests.factories import make_user

BASE = "/api/v1/events"


def _profile(user: User, handle: str) -> MemberProfile:
    return MemberProfile(
        user_id=user.id,
        handle=handle,
        display_name=f"{handle} name",
        headline=f"{handle} headline",
        bio=f"{handle} bio",
        parish="st-andrew",
        interests=["tech"],
        intents=[],
    )


async def _world(
    db: AsyncSession, factory: SessionFactory, gone: User, stay: User, other: User
) -> dict[str, UUID]:
    """Events data for ``gone`` and for two people who keep their accounts."""
    ids = await seed(factory)
    listing = await db.scalar(select(Listing.id).where(Listing.slug == "tech-meetup"))
    assert listing is not None
    organiser, group = ids["organiser"], ids["group"]
    db.add_all([_profile(gone, "gone"), _profile(stay, "stay"), _profile(other, "x")])
    db.add_all(
        [
            OrganiserMember(organiser_id=organiser, user_id=gone.id),
            Rsvp(listing_id=listing, user_id=gone.id),
            Rsvp(listing_id=listing, user_id=stay.id),
            SavedListing(listing_id=listing, user_id=gone.id),
            SavedListing(listing_id=listing, user_id=stay.id),
            Follow(organiser_id=organiser, user_id=gone.id),
            Follow(organiser_id=organiser, user_id=stay.id),
            Connection(requester_id=gone.id, addressee_id=stay.id, status="accepted"),
            Connection(requester_id=other.id, addressee_id=gone.id),
            Connection(requester_id=stay.id, addressee_id=other.id, status="accepted"),
            Block(blocker_id=gone.id, blocked_id=other.id),
            Block(blocker_id=other.id, blocked_id=gone.id),
            GroupMember(group_id=group, user_id=gone.id, role="host"),
            GroupMember(group_id=group, user_id=stay.id),
            Announcement(group_id=group, author_id=gone.id, body="Run at six"),
            Announcement(group_id=group, author_id=stay.id, body="Bring water"),
            Report(
                reporter_id=gone.id,
                subject_type="listing",
                subject_id=str(listing),
                reason="Looks wrong",
            ),
        ]
    )
    group_thread = Thread(kind="group", group_id=group)
    shared = Thread(kind="direct", direct_key=f"{gone.id}:{stay.id}")
    alone = Thread(kind="direct", direct_key=f"{gone.id}:nobody")
    db.add_all([group_thread, shared, alone])
    await db.flush()
    db.add_all(
        [
            ThreadParticipant(thread_id=group_thread.id, user_id=gone.id),
            ThreadParticipant(thread_id=group_thread.id, user_id=stay.id),
            ThreadParticipant(thread_id=shared.id, user_id=gone.id),
            ThreadParticipant(thread_id=shared.id, user_id=stay.id),
            ThreadParticipant(thread_id=alone.id, user_id=gone.id),
            Message(thread_id=group_thread.id, author_id=gone.id, body="gone in group"),
            Message(thread_id=group_thread.id, author_id=stay.id, body="stay in group"),
            Message(thread_id=shared.id, author_id=gone.id, body="gone to stay"),
            Message(thread_id=shared.id, author_id=stay.id, body="stay to gone"),
            Message(thread_id=alone.id, author_id=gone.id, body="note to self"),
        ]
    )
    suggestion = Suggestion(
        submitted_by=gone.id,
        title="Beach clean",
        event_date=datetime(2027, 1, 9, tzinfo=UTC).date(),
        venue="Grand Anse",
        category="tech",
        parish="st-george",
    )
    db.add(suggestion)
    await db.commit()
    return {
        "listing": listing,
        "group": group,
        "shared": shared.id,
        "alone": alone.id,
        "group_thread": group_thread.id,
        "suggestion": suggestion.id,
    }


async def _people(db: AsyncSession) -> tuple[User, User, User]:
    """The person who deletes their account and two who keep theirs."""
    return await make_user(db), await make_user(db), await make_user(db)


async def _count(db: AsyncSession, model: type, *where: ColumnElement[bool]) -> int:
    count = await db.scalar(select(func.count()).select_from(model).where(*where))
    return count or 0


async def _bodies(db: AsyncSession, author: UUID) -> list[str]:
    return list(
        await db.scalars(select(Message.body).where(Message.author_id == author))
    )


async def test_deletion_removes_profile_and_personal_rows(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    gone, stay, other = await _people(db_async)
    ids = await _world(db_async, events_db, gone, stay, other)

    await auth_service.delete_user(session=db_async, user=gone)

    async with events_db() as db:
        assert await db.get(MemberProfile, gone.id) is None
        for model, column in (
            (OrganiserMember, OrganiserMember.user_id),
            (Rsvp, Rsvp.user_id),
            (SavedListing, SavedListing.user_id),
            (Follow, Follow.user_id),
            (GroupMember, GroupMember.user_id),
            (ThreadParticipant, ThreadParticipant.user_id),
            (Block, Block.blocker_id),
        ):
            assert await _count(db, model, column == gone.id) == 0, model
        assert (
            await _count(
                db,
                Connection,
                (Connection.requester_id == gone.id)
                | (Connection.addressee_id == gone.id),
            )
            == 0
        )
        # The person's words are gone from every conversation others still have.
        assert await _bodies(db, gone.id) == [
            account_deletion.REMOVED_MESSAGE,
            account_deletion.REMOVED_MESSAGE,
        ]
        announcement = await db.scalar(
            select(Announcement.body).where(Announcement.author_id == gone.id)
        )
        assert announcement == account_deletion.REMOVED_MESSAGE
        # A conversation nobody is left in goes with its messages.
        assert await db.get(Thread, ids["alone"]) is None
        suggestion = await db.get(Suggestion, ids["suggestion"])
        assert suggestion is not None
        assert suggestion.submitted_by is None
        assert suggestion.title == "Beach clean"
        # Moderation records stay (open decision, see docs/security.md).
        assert await _count(db, Report, Report.reporter_id == gone.id) == 1
        # The organiser's event is untouched.
        listing = await db.get(Listing, ids["listing"])
        assert listing is not None
        assert listing.status == "published"


async def test_other_peoples_data_is_untouched(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    gone, stay, other = await _people(db_async)
    ids = await _world(db_async, events_db, gone, stay, other)

    await auth_service.delete_user(session=db_async, user=gone)

    async with events_db() as db:
        assert await db.get(MemberProfile, stay.id) is not None
        assert await db.get(MemberProfile, other.id) is not None
        assert await db.get(Rsvp, (ids["listing"], stay.id)) is not None
        assert await db.get(SavedListing, (ids["listing"], stay.id)) is not None
        assert await db.get(GroupMember, (ids["group"], stay.id)) is not None
        assert await db.get(ThreadParticipant, (ids["shared"], stay.id)) is not None
        # A block someone else made stays: it is their record.
        assert await db.get(Block, (other.id, gone.id)) is not None
        assert (
            await _count(
                db,
                Connection,
                Connection.requester_id == stay.id,
                Connection.addressee_id == other.id,
            )
            == 1
        )
        assert sorted(await _bodies(db, stay.id)) == ["stay in group", "stay to gone"]
        assert (
            await db.scalar(
                select(Announcement.body).where(Announcement.author_id == stay.id)
            )
            == "Bring water"
        )


async def test_deleted_member_cannot_be_found(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    gone, stay, other = await _people(db_async)
    ids = await _world(db_async, events_db, gone, stay, other)

    await auth_service.delete_user(session=db_async, user=gone)

    async with client_as(stay) as client:
        assert (await client.get(f"{BASE}/people/gone")).status_code == 404
        taken = await client.patch(f"{BASE}/me/profile", json={"handle": "gone"})
        assert taken.status_code == 409
        network = (await client.get(f"{BASE}/me/network")).json()
        handles = [row["handle"] for row in network["suggestions"]]
        handles += [row["person"]["handle"] for row in network["connections"]]
        assert "gone" not in handles
        thread = (await client.get(f"{BASE}/threads/{ids['shared']}")).json()
        from_gone = [m for m in thread["messages"] if not m["mine"]]
        assert [(m["author"], m["body"]) for m in from_gone] == [
            (None, account_deletion.REMOVED_MESSAGE)
        ]
        group = (await client.get(f"{BASE}/groups/anse-runners")).json()
        assert "gone" not in [row["handle"] for row in group["members"]]


async def test_the_step_is_idempotent(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    gone, stay, other = await _people(db_async)
    await _world(db_async, events_db, gone, stay, other)
    deletion = AccountDeletion(user_id=gone.id, now=datetime.now(UTC), organisations=())

    for _ in range(2):
        after = await account_deletion.on_account_deleted(db_async, deletion)
        assert after is not None
        await after()
        await db_async.commit()

    async with events_db() as db:
        assert await db.get(MemberProfile, gone.id) is None
        assert len(await _bodies(db, gone.id)) == 2
        assert await db.get(MemberProfile, stay.id) is not None
