"""Listings, organisers and groups: what members can browse."""

import uuid
from collections import defaultdict
from collections.abc import Sequence
from datetime import datetime
from typing import Any, Literal

from pydantic import TypeAdapter
from sqlalchemy import Select, delete, func, or_, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.organisations import verification
from src.utils.datetime import utc_now

from .. import member_names, schemas
from .. import refund_policy as rp
from ..exceptions import EventsNotFound
from ..models import (
    Announcement,
    Category,
    Follow,
    Group,
    GroupMember,
    Listing,
    MemberProfile,
    Organiser,
    Rsvp,
    SavedListing,
    Thread,
    ThreadParticipant,
    Ticket,
    TicketTier,
)
from ..transitions import GroupMemberStatus, ListingStatus, TicketStatus
from . import holds, taxonomy
from .common import GOING_PREVIEW, _pairs, when_window
from .people import _chips, blocked_ids, get_or_create_profile

_CATEGORY = TypeAdapter(schemas.Category)
_PARISH = TypeAdapter(schemas.Parish)
_ADMISSION = TypeAdapter(schemas.Admission)
_LISTING_TYPE = TypeAdapter(schemas.ListingType)
_ACCESS_TYPE = TypeAdapter(schemas.AccessType)
_PRICING_TYPE = TypeAdapter(schemas.PricingType)
_BOOKING_MODE = TypeAdapter(schemas.BookingMode)
_JOIN_POLICY = TypeAdapter(Literal["open", "approval"])
_VIEWER_STATUS = TypeAdapter(Literal["host", "member", "pending"])


# --- Listings -----------------------------------------------------------------------


def _public_listings() -> Select[tuple[Listing, str]]:
    return (
        select(Listing, Organiser.slug)
        .join(Organiser, Organiser.id == Listing.organiser_id)
        .where(Listing.status == ListingStatus.PUBLISHED.value)
    )


async def _cards(
    db: AsyncSession,
    rows: Sequence[tuple[Listing, str]],
    viewer_id: uuid.UUID | None,
) -> list[schemas.ListingCard]:
    """Decorate listings with prices, going counts/previews and viewer flags."""
    if not rows:
        return []
    ids = [listing.id for listing, _ in rows]
    hidden = await blocked_ids(db, viewer_id)

    prices: dict[uuid.UUID, Any] = _pairs(
        (
            await db.execute(
                select(TicketTier.listing_id, func.min(TicketTier.price_minor))
                .where(TicketTier.listing_id.in_(ids), TicketTier.price_minor > 0)
                .group_by(TicketTier.listing_id)
            )
        ).all()
    )
    counts: dict[uuid.UUID, Any] = _pairs(
        (
            await db.execute(
                select(Rsvp.listing_id, func.count())
                .where(Rsvp.listing_id.in_(ids), member_names.is_shown(Rsvp.user_id))
                .group_by(Rsvp.listing_id)
            )
        ).all()
    )
    preview_rows = (
        await db.execute(
            select(Rsvp.listing_id, Rsvp.user_id)
            .join(MemberProfile, MemberProfile.user_id == Rsvp.user_id)
            .where(Rsvp.listing_id.in_(ids), member_names.is_shown(Rsvp.user_id))
            .order_by(Rsvp.created_at)
        )
    ).all()
    preview_ids: dict[uuid.UUID, list[uuid.UUID]] = defaultdict(list)
    for listing_id, user_id in preview_rows:
        if user_id in hidden or len(preview_ids[listing_id]) >= GOING_PREVIEW:
            continue
        preview_ids[listing_id].append(user_id)
    chips = await _chips(db, [id_ for shown in preview_ids.values() for id_ in shown])
    previews = {
        listing_id: [chips[user_id] for user_id in shown]
        for listing_id, shown in preview_ids.items()
    }

    going: set[uuid.UUID] = set()
    saved: set[uuid.UUID] = set()
    if viewer_id is not None:
        going = set(
            (
                await db.scalars(
                    select(Rsvp.listing_id).where(
                        Rsvp.user_id == viewer_id, Rsvp.listing_id.in_(ids)
                    )
                )
            ).all()
        )
        saved = set(
            (
                await db.scalars(
                    select(SavedListing.listing_id).where(
                        SavedListing.user_id == viewer_id,
                        SavedListing.listing_id.in_(ids),
                    )
                )
            ).all()
        )

    category_slugs = await taxonomy.slugs_by_id(
        db,
        {
            value
            for listing, _ in rows
            for value in (listing.category_id, listing.subcategory_id)
            if value is not None
        },
    )

    cards = []
    for listing, organiser_slug in rows:
        price = prices.get(listing.id) if listing.admission == "ticketed" else None
        currency: Literal["XCD", "USD"] = "XCD"
        cards.append(
            schemas.ListingCard(
                id=listing.id,
                slug=listing.slug,
                title=listing.title,
                summary=listing.summary,
                category=(
                    _CATEGORY.validate_python(listing.category)
                    if listing.category is not None
                    else None
                ),
                parish=_PARISH.validate_python(listing.parish),
                venue=listing.venue,
                starts_at=listing.starts_at,
                ends_at=listing.ends_at,
                admission=_ADMISSION.validate_python(listing.admission),
                price_from_minor=price,
                currency=currency,
                recurrence=listing.recurrence,
                tags=list(listing.tags or []),
                featured=listing.featured,
                image_file_id=listing.image_file_id,
                organiser_slug=organiser_slug,
                going_count=int(counts.get(listing.id, 0)),
                going_preview=previews.get(listing.id, []),
                viewer_going=(listing.id in going) if viewer_id else None,
                viewer_saved=(listing.id in saved) if viewer_id else None,
                listing_type=_LISTING_TYPE.validate_python(listing.listing_type),
                access_type=_ACCESS_TYPE.validate_python(listing.access_type),
                pricing_type=_PRICING_TYPE.validate_python(listing.pricing_type),
                booking_mode=_BOOKING_MODE.validate_python(listing.booking_mode),
                category_slug=category_slugs.get(listing.category_id)
                if listing.category_id
                else None,
                subcategory_slug=category_slugs.get(listing.subcategory_id)
                if listing.subcategory_id
                else None,
                external_ticket_url=listing.external_ticket_url,
            )
        )
    return cards


async def list_listings(
    db: AsyncSession,
    *,
    viewer_id: uuid.UUID | None,
    when: schemas.When | None = None,
    category: schemas.Category | None = None,
    parish: schemas.Parish | None = None,
    price: str | None = None,
    tag: str | None = None,
    query: str | None = None,
    organiser_slug: str | None = None,
    group_id: uuid.UUID | None = None,
    listing_type: schemas.ListingType | None = None,
    category_slug: str | None = None,
    subcategory_slug: str | None = None,
    pricing: schemas.PricingType | None = None,
    access: schemas.AccessType | None = None,
    booking_mode: schemas.BookingMode | None = None,
    include_past: bool = False,
    limit: int = 100,
    offset: int = 0,
    now: datetime | None = None,
) -> tuple[list[schemas.ListingCard], int]:
    current = now or utc_now()
    # Discovery shows public-access, public-visibility listings only.
    stmt = _public_listings().where(
        Listing.visibility == "public", Listing.access_type == "public"
    )
    if listing_type:
        stmt = stmt.where(Listing.listing_type == listing_type)
    if category_slug:
        stmt = stmt.where(
            Listing.category_id.in_(
                select(Category.id).where(Category.slug == category_slug)
            )
        )
    if subcategory_slug:
        stmt = stmt.where(
            Listing.subcategory_id.in_(
                select(Category.id).where(Category.slug == subcategory_slug)
            )
        )
    if access:
        stmt = stmt.where(Listing.access_type == access)
    if pricing:
        stmt = stmt.where(Listing.pricing_type == pricing)
    if booking_mode:
        stmt = stmt.where(Listing.booking_mode == booking_mode)
    if not include_past:
        stmt = stmt.where(Listing.ends_at > current)
    if when is not None:
        start, end = when_window(when, current)
        stmt = stmt.where(Listing.starts_at >= start, Listing.starts_at < end)
    if category:
        stmt = stmt.where(Listing.category == category)
    if parish:
        stmt = stmt.where(Listing.parish == parish)
    if price == "free":
        stmt = stmt.where(Listing.admission != "ticketed")
    elif price == "paid":
        stmt = stmt.where(Listing.admission == "ticketed")
    if tag:
        stmt = stmt.where(Listing.tags.contains([tag]))
    if query:
        term = query.strip()[:100]
        stmt = stmt.where(
            or_(
                Listing.title.icontains(term, autoescape=True),
                Listing.summary.icontains(term, autoescape=True),
                Listing.venue.icontains(term, autoescape=True),
            )
        )
    if organiser_slug:
        stmt = stmt.where(Organiser.slug == organiser_slug)
    if group_id:
        stmt = stmt.where(Listing.group_id == group_id)
    total = await db.scalar(select(func.count()).select_from(stmt.subquery())) or 0
    rows = (
        await db.execute(stmt.order_by(Listing.starts_at).limit(limit).offset(offset))
    ).all()
    return await _cards(db, [(row[0], row[1]) for row in rows], viewer_id), int(total)


async def _organiser_verified(organiser: Organiser) -> bool:
    """Linked organisers take verification from the platform organisation (F5, C2);
    legacy unlinked ones keep their own flag. A lookup failure falls back to it."""
    if organiser.organisation_id is None:
        return organiser.verified
    try:
        return await verification.organisation_is_verified(organiser.organisation_id)
    except SQLAlchemyError, OSError, TimeoutError:
        return organiser.verified


async def _organiser_public(
    db: AsyncSession, organiser: Organiser, viewer_id: uuid.UUID | None
) -> schemas.OrganiserPublic:
    followers = await db.scalar(
        select(func.count())
        .select_from(Follow)
        .where(Follow.organiser_id == organiser.id)
    )
    following = None
    if viewer_id is not None:
        following = (await db.get(Follow, (organiser.id, viewer_id))) is not None
    return schemas.OrganiserPublic(
        id=organiser.id,
        slug=organiser.slug,
        name=organiser.name,
        bio=organiser.bio,
        verified=await _organiser_verified(organiser),
        organisation_id=organiser.organisation_id,
        logo_file_id=organiser.logo_file_id,
        brand_color=organiser.brand_color,
        website_url=organiser.website_url,
        public_email=organiser.public_email,
        public_phone=organiser.public_phone,
        whatsapp=organiser.whatsapp,
        instagram=organiser.instagram,
        facebook=organiser.facebook,
        tiktok=organiser.tiktok,
        follower_count=int(followers or 0),
        viewer_following=following,
    )


async def _tiers(
    db: AsyncSession, listing_id: uuid.UUID, viewer_id: uuid.UUID | None = None
) -> list[schemas.TierPublic]:
    rows = (
        await db.scalars(
            select(TicketTier)
            .where(TicketTier.listing_id == listing_id)
            .order_by(TicketTier.sort_order)
        )
    ).all()
    valid = Ticket.status == TicketStatus.VALID.value
    sold = _pairs(
        await db.execute(
            select(Ticket.tier_id, func.count())
            .where(Ticket.listing_id == listing_id, valid)
            .group_by(Ticket.tier_id)
        )
    )
    # Stock held by unpaid online orders is not for sale either.
    for tier_id, unpaid in (
        await holds.held_by_tier(db, [row.id for row in rows])
    ).items():
        sold[tier_id] = sold.get(tier_id, 0) + unpaid
    held: dict[uuid.UUID, int] = {}
    if viewer_id is not None:
        held = _pairs(
            await db.execute(
                select(Ticket.tier_id, func.count())
                .where(
                    Ticket.listing_id == listing_id, Ticket.user_id == viewer_id, valid
                )
                .group_by(Ticket.tier_id)
            )
        )
    return [
        schemas.TierPublic.model_validate(row, from_attributes=True).model_copy(
            update={
                "remaining": max(row.allocation - sold.get(row.id, 0), 0),
                "held": held.get(row.id, 0),
            }
        )
        for row in rows
    ]


async def get_listing(
    db: AsyncSession, slug: str, viewer_id: uuid.UUID | None
) -> schemas.ListingDetail:
    row = (await db.execute(_public_listings().where(Listing.slug == slug))).first()
    if row is None:
        raise EventsNotFound("Event not found")
    listing, organiser_slug = row[0], row[1]
    card = (await _cards(db, [(listing, organiser_slug)], viewer_id))[0]
    organiser = await db.get(Organiser, listing.organiser_id)
    assert organiser is not None
    group = await db.get(Group, listing.group_id) if listing.group_id else None
    return schemas.ListingDetail(
        **card.model_dump(),
        description=listing.description,
        capacity=listing.capacity,
        organiser=await _organiser_public(db, organiser, viewer_id),
        group=(await _group_summaries(db, [group], viewer_id))[0] if group else None,
        tiers=await _tiers(db, listing.id, viewer_id),
        refund_policy=listing.refund_policy,
        refund_cutoff_hours=listing.refund_cutoff_hours,
        refund_cutoff_hours_effective=rp.effective_cutoff_hours(
            listing.refund_cutoff_hours
        ),
        cancellation_fee_type=listing.cancellation_fee_type,
        cancellation_fee_value=listing.cancellation_fee_value,
    )


async def _listing_id(db: AsyncSession, slug: str) -> uuid.UUID:
    listing_id = await db.scalar(
        select(Listing.id).where(
            Listing.slug == slug, Listing.status == ListingStatus.PUBLISHED.value
        )
    )
    if listing_id is None:
        raise EventsNotFound("Event not found")
    return listing_id


async def set_rsvp(db: AsyncSession, user: User, slug: str, going: bool) -> None:
    listing_id = await _listing_id(db, slug)
    await get_or_create_profile(db, user)
    existing = await db.get(Rsvp, (listing_id, user.id))
    if going and existing is None:
        db.add(Rsvp(listing_id=listing_id, user_id=user.id))
    elif not going and existing is not None:
        await db.delete(existing)
    await db.commit()


async def set_saved(db: AsyncSession, user: User, slug: str, saved: bool) -> None:
    listing_id = await _listing_id(db, slug)
    existing = await db.get(SavedListing, (listing_id, user.id))
    if saved and existing is None:
        db.add(SavedListing(listing_id=listing_id, user_id=user.id))
    elif not saved and existing is not None:
        await db.delete(existing)
    await db.commit()


# --- Organisers -----------------------------------------------------------------------


async def get_organiser(
    db: AsyncSession, slug: str, viewer_id: uuid.UUID | None
) -> schemas.OrganiserPublic:
    organiser = await db.scalar(select(Organiser).where(Organiser.slug == slug))
    if organiser is None:
        raise EventsNotFound("Organiser not found")
    return await _organiser_public(db, organiser, viewer_id)


async def set_follow(db: AsyncSession, user: User, slug: str, following: bool) -> None:
    organiser_id = await db.scalar(select(Organiser.id).where(Organiser.slug == slug))
    if organiser_id is None:
        raise EventsNotFound("Organiser not found")
    existing = await db.get(Follow, (organiser_id, user.id))
    if following and existing is None:
        db.add(Follow(organiser_id=organiser_id, user_id=user.id))
    elif not following and existing is not None:
        await db.delete(existing)
    await db.commit()


# --- Groups ------------------------------------------------------------------------------


async def _group_summaries(
    db: AsyncSession, groups: Sequence[Group], viewer_id: uuid.UUID | None
) -> list[schemas.GroupSummary]:
    if not groups:
        return []
    ids = [group.id for group in groups]
    counts: dict[uuid.UUID, Any] = _pairs(
        (
            await db.execute(
                select(GroupMember.group_id, func.count())
                .where(
                    GroupMember.group_id.in_(ids),
                    GroupMember.status == GroupMemberStatus.ACTIVE.value,
                    member_names.is_shown(GroupMember.user_id),
                )
                .group_by(GroupMember.group_id)
            )
        ).all()
    )
    nexts: dict[uuid.UUID, Any] = _pairs(
        (
            await db.execute(
                select(Listing.group_id, func.min(Listing.starts_at))
                .where(
                    Listing.group_id.in_(ids),
                    Listing.status == ListingStatus.PUBLISHED.value,
                    Listing.visibility == "public",
                    Listing.access_type == "public",
                    Listing.ends_at > utc_now(),
                )
                .group_by(Listing.group_id)
            )
        ).all()
    )
    statuses: dict[uuid.UUID, Literal["host", "member", "pending"]] = {}
    if viewer_id is not None:
        for group_id, role, status in (
            await db.execute(
                select(
                    GroupMember.group_id, GroupMember.role, GroupMember.status
                ).where(GroupMember.user_id == viewer_id, GroupMember.group_id.in_(ids))
            )
        ).all():
            statuses[group_id] = _VIEWER_STATUS.validate_python(
                GroupMemberStatus.PENDING.value
                if status == GroupMemberStatus.PENDING.value
                else role
            )
    return [
        schemas.GroupSummary(
            id=group.id,
            slug=group.slug,
            name=group.name,
            tagline=group.tagline,
            category=_CATEGORY.validate_python(group.category),
            parish=_PARISH.validate_python(group.parish),
            join_policy=_JOIN_POLICY.validate_python(group.join_policy),
            member_count=int(counts.get(group.id, 0)),
            next_listing_starts_at=nexts.get(group.id),
            viewer_status=statuses.get(group.id),
        )
        for group in groups
    ]


async def list_groups(
    db: AsyncSession, viewer_id: uuid.UUID | None
) -> list[schemas.GroupSummary]:
    groups = (await db.scalars(select(Group).order_by(Group.name))).all()
    return await _group_summaries(db, groups, viewer_id)


async def _group(db: AsyncSession, slug: str) -> Group:
    group = await db.scalar(select(Group).where(Group.slug == slug))
    if group is None:
        raise EventsNotFound("Group not found")
    return group


async def get_group(
    db: AsyncSession, slug: str, viewer_id: uuid.UUID | None
) -> schemas.GroupDetail:
    group = await _group(db, slug)
    summary = (await _group_summaries(db, [group], viewer_id))[0]
    hidden = await blocked_ids(db, viewer_id)
    member_rows = (
        await db.execute(
            select(GroupMember.user_id, GroupMember.role, MemberProfile.headline)
            .join(MemberProfile, MemberProfile.user_id == GroupMember.user_id)
            .where(
                GroupMember.group_id == group.id,
                GroupMember.status == GroupMemberStatus.ACTIVE.value,
                member_names.is_shown(GroupMember.user_id),
            )
        )
    ).all()
    chips = await _chips(db, [row.user_id for row in member_rows])
    members = [
        schemas.GroupMemberPublic(
            handle=chips[user_id].handle,
            display_name=chips[user_id].display_name,
            headline=headline,
            role=role,
        )
        for user_id, role, headline in member_rows
        if user_id not in hidden
    ]
    # By role, then by the name shown (the saved one must not decide the order).
    members.sort(key=lambda member: (member.display_name.casefold(), member.handle))
    members.sort(key=lambda member: member.role, reverse=True)
    announcements = (
        await db.scalars(
            select(Announcement)
            .where(Announcement.group_id == group.id)
            .order_by(Announcement.posted_at.desc())
            .limit(20)
        )
    ).all()
    authors = await _chips(db, [row.author_id for row in announcements])
    upcoming, _ = await list_listings(
        db, viewer_id=viewer_id, group_id=group.id, limit=20
    )
    chat_id = None
    if summary.viewer_status in {"host", "member"}:
        chat_id = await db.scalar(select(Thread.id).where(Thread.group_id == group.id))
    return schemas.GroupDetail(
        **summary.model_dump(),
        about=group.about,
        announcements=[
            schemas.AnnouncementPublic(
                id=row.id,
                author=authors.get(row.author_id),
                body=row.body,
                posted_at=row.posted_at,
            )
            for row in announcements
        ],
        members=members,
        upcoming=upcoming,
        chat_thread_id=chat_id,
    )


async def set_membership(
    db: AsyncSession, user: User, slug: str, member: bool
) -> str | None:
    """Join (pending for approval groups) or leave. Returns the new status."""
    group = await _group(db, slug)
    await get_or_create_profile(db, user)
    existing = await db.get(GroupMember, (group.id, user.id))
    if not member:
        if existing is not None:
            await db.delete(existing)
            thread_id = await db.scalar(
                select(Thread.id).where(Thread.group_id == group.id)
            )
            if thread_id is not None:
                await db.execute(
                    delete(ThreadParticipant).where(
                        ThreadParticipant.thread_id == thread_id,
                        ThreadParticipant.user_id == user.id,
                    )
                )
        await db.commit()
        return None
    if existing is None:
        status = (
            GroupMemberStatus.PENDING
            if group.join_policy == "approval"
            else GroupMemberStatus.ACTIVE
        ).value
        existing = GroupMember(group_id=group.id, user_id=user.id, status=status)
        db.add(existing)
        if status == GroupMemberStatus.ACTIVE.value:
            await _join_group_chat(db, group.id, user.id)
    await db.commit()
    return existing.status


async def _join_group_chat(
    db: AsyncSession, group_id: uuid.UUID, user_id: uuid.UUID
) -> None:
    thread = await db.scalar(select(Thread).where(Thread.group_id == group_id))
    if thread is None:
        thread = Thread(kind="group", group_id=group_id)
        db.add(thread)
        await db.flush()
    if await db.get(ThreadParticipant, (thread.id, user_id)) is None:
        db.add(ThreadParticipant(thread_id=thread.id, user_id=user_id))
