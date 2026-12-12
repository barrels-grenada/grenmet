"""Organiser-side listing management."""

import re
import secrets
import uuid
from typing import Any, Literal

from pydantic import TypeAdapter
from sqlalchemy import ColumnElement, and_, exists, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import service as audit_service
from src.auth.email_verification import require_verified_email
from src.auth.models import User
from src.exceptions import AppException
from src.organisations import service as organisations
from src.organisations import verification
from src.organisations.models import (
    MembershipRole,
    OrganisationApp,
    OrganisationKind,
    PlatformOrganisation,
    VerificationStatus,
)
from src.storage import uploads as org_uploads
from src.utils.datetime import utc_now
from src.utils.reserved_names import is_reserved

from .. import activity, outbox, schemas
from .. import refund_policy as rp
from ..exceptions import EventsConflict, EventsForbidden, EventsInvalid, EventsNotFound
from ..models import (
    Group,
    Listing,
    Order,
    OrderItem,
    Organiser,
    OrganiserMember,
    Ticket,
    TicketTier,
)
from ..transitions import (
    ListingAction,
    ListingStatus,
    OrderStatus,
    TicketStatus,
    move_listing,
)
from . import event_cancel, holds, organiser_verification, taxonomy
from .common import _naive_utc, _pairs
from .discover import (
    _cards,
    _group,
    _group_summaries,
    _organiser_public,
    _organiser_verified,
    _tiers,
)

_STATUS = TypeAdapter(Literal["draft", "published", "cancelled"])
_VISIBILITY = TypeAdapter(Literal["public", "unlisted"])
_REFUND_POLICY = TypeAdapter(rp.RefundPolicy)
_FEE_TYPE = TypeAdapter(rp.FeeType)

# --- Organiser management -------------------------------------------------------------------


def _events_entitled(org_ids: list[str]) -> Any:
    """SQL condition: the organiser's organisation is one of ``org_ids`` and holds
    an enabled ``events`` entitlement (the legacy kill switch, ADR-0044 S5)."""
    return and_(
        Organiser.organisation_id.in_(org_ids),
        exists().where(
            OrganisationApp.organisation_id == Organiser.organisation_id,
            OrganisationApp.app_key == "events",
            OrganisationApp.enabled.is_(True),
        ),
    )


async def my_organisers(
    db: AsyncSession, user: User, org_ids: list[str]
) -> list[Organiser]:
    """Organisers the user can manage: a platform admin/owner membership whose
    organisation holds the ``events`` entitlement, or (for organisers not yet linked
    to an organisation) a legacy ``organiser_members`` row. Once linked, the platform
    membership is authoritative and the entitlement is a kill switch; an unlinked
    legacy organiser has no organisation to switch off."""
    return list(
        (
            await db.scalars(
                select(Organiser)
                .outerjoin(
                    OrganiserMember,
                    and_(
                        OrganiserMember.organiser_id == Organiser.id,
                        OrganiserMember.user_id == user.id,
                    ),
                )
                .where(
                    or_(
                        and_(
                            Organiser.organisation_id.is_(None),
                            OrganiserMember.user_id.is_not(None),
                        ),
                        _events_entitled(org_ids),
                    )
                )
                .order_by(Organiser.name, Organiser.id)
            )
        ).all()
    )


async def _my_organiser(
    db: AsyncSession, user: User, org_ids: list[str], slug: str | None = None
) -> Organiser:
    candidates = await my_organisers(db, user, org_ids)
    organiser = next(
        (row for row in candidates if slug is None or row.slug == slug), None
    )
    if organiser is None:
        linked: list[ColumnElement[bool]] = [Organiser.organisation_id.in_(org_ids)]
        if slug is not None:
            linked.append(Organiser.slug == slug)
        if org_ids and await db.scalar(select(exists().where(*linked))):
            raise EventsForbidden(
                "Barrels Events isn't enabled for this organisation",
                code="EVENTS_NOT_ENABLED",
            )
        raise EventsForbidden("You're not a member of an organiser yet")
    return organiser


async def _managed(
    db: AsyncSession, listing: Listing, user: User
) -> schemas.ManagedListing:
    organiser = await db.get(Organiser, listing.organiser_id)
    assert organiser is not None
    card = (await _cards(db, [(listing, organiser.slug)], user.id))[0]
    group = await db.get(Group, listing.group_id) if listing.group_id else None
    return schemas.ManagedListing(
        **card.model_dump(),
        description=listing.description,
        capacity=listing.capacity,
        organiser=await _organiser_public(db, organiser, user.id),
        group=(await _group_summaries(db, [group], user.id))[0] if group else None,
        tiers=await _tiers(db, listing.id, user.id),
        refund_policy=_REFUND_POLICY.validate_python(listing.refund_policy),
        refund_cutoff_hours=listing.refund_cutoff_hours,
        refund_cutoff_hours_effective=rp.effective_cutoff_hours(
            listing.refund_cutoff_hours
        ),
        cancellation_fee_type=_FEE_TYPE.validate_python(listing.cancellation_fee_type),
        cancellation_fee_value=listing.cancellation_fee_value,
        status=_STATUS.validate_python(listing.status),
        visibility=_VISIBILITY.validate_python(listing.visibility),
    )


async def managed_organiser(
    db: AsyncSession, user: User, org_ids: list[str], slug: str | None = None
) -> schemas.ManagedOrganiser:
    organiser = await _my_organiser(db, user, org_ids, slug)
    listings = (
        await db.scalars(
            select(Listing)
            .where(Listing.organiser_id == organiser.id)
            .order_by(Listing.starts_at)
        )
    ).all()
    public = await _organiser_public(db, organiser, user.id)
    return schemas.ManagedOrganiser(
        **public.model_dump(),
        organisers=[
            schemas.OrganiserOption(
                id=row.id,
                slug=row.slug,
                name=row.name,
                organisation_id=row.organisation_id,
                verified=row.verified,
            )
            for row in await my_organisers(db, user, org_ids)
        ],
        listings=[await _managed(db, row, user) for row in listings],
    )


_SLUG_STRIP = re.compile(r"[^a-z0-9]+")


async def _unique_slug(db: AsyncSession, title: str) -> str:
    base = _SLUG_STRIP.sub("-", title.lower()).strip("-")[:60] or "event"
    candidate = base
    while (
        await db.scalar(select(Listing.id).where(Listing.slug == candidate)) is not None
    ):
        candidate = f"{base}-{secrets.token_hex(2)}"
    return candidate


async def _require_file(
    file_id: uuid.UUID | None, organiser: Organiser, purpose: str
) -> None:
    """A stored file must be a completed upload of this organiser's organisation.

    Only checked when the id changes, so existing references stay valid.
    """
    if file_id is None:
        return
    if organiser.organisation_id is None:
        raise EventsConflict("Link this organiser to an organisation before uploading")
    if not await org_uploads.file_is_usable(
        file_id, organisation_id=organiser.organisation_id, purpose=purpose
    ):
        raise EventsConflict("That upload is not available for this organiser")


def _validate_listing(body: schemas.ListingUpsert) -> None:
    if body.ends_at <= body.starts_at:
        raise EventsConflict("End time must be after the start time")
    if body.admission == "ticketed":
        if not body.tiers:
            raise EventsConflict("Ticketed events need at least one ticket tier")
        if sum(tier.allocation for tier in body.tiers) > body.capacity:
            raise EventsConflict("Tier allocations exceed capacity")


#: An organiser's save sets the status it carries (src/events/transitions.py).
_SAVE_ACTION: dict[str, ListingAction] = {
    "draft": "save_draft",
    "published": "save_published",
    "cancelled": "save_cancelled",
}


async def _apply_listing(
    db: AsyncSession,
    listing: Listing,
    body: schemas.ListingUpsert,
    organiser: Organiser,
) -> None:
    _validate_listing(body)
    group_id = None
    if body.group_slug:
        group = await _group(db, body.group_slug)
        group_id = group.id
    for key in (
        "title",
        "summary",
        "description",
        "parish",
        "venue",
        "admission",
        "capacity",
        "recurrence",
        "visibility",
    ):
        setattr(listing, key, getattr(body, key))
    if "category" in body.model_fields_set:
        # An explicit null clears it (#810); leaving it out keeps the current one.
        listing.category = body.category
    move_listing(listing, _SAVE_ACTION[body.status])
    listing.starts_at = _naive_utc(body.starts_at)
    listing.ends_at = _naive_utc(body.ends_at)
    listing.tags = [tag.strip().lower()[:30] for tag in body.tags if tag.strip()]
    listing.group_id = group_id
    listing.organiser_id = organiser.id
    if body.image_file_id != listing.image_file_id:
        await _require_file(body.image_file_id, organiser, "listing-image")
        listing.image_file_id = body.image_file_id
    await taxonomy.apply_classification(db, listing, body)
    _apply_refund_terms(listing, body)
    listing.updated_at = utc_now()
    db.add(listing)
    await db.flush()
    await _sync_tiers(db, listing, body.tiers if body.admission == "ticketed" else [])
    await _check_fixed_fee_within_tiers(db, listing)


async def _check_fixed_fee_within_tiers(db: AsyncSession, listing: Listing) -> None:
    """A fixed cancellation fee is per paid ticket, so it may not exceed the cheapest
    paid tier, checked against the tiers as they are after this save (so a tier-only
    save that lowers a price is refused too). A save that leaves the event cancelled
    is never refused here: a cancelled event has nothing left to price, so it must
    always be cancellable."""
    if listing.status == ListingStatus.CANCELLED.value:
        return
    if listing.cancellation_fee_type != "fixed" or not listing.cancellation_fee_value:
        return
    lowest = await db.scalar(
        select(func.min(TicketTier.price_minor)).where(
            TicketTier.listing_id == listing.id, TicketTier.price_minor > 0
        )
    )
    if lowest is not None and listing.cancellation_fee_value > lowest:
        raise EventsInvalid(
            "The fixed cancellation fee is more than the lowest paid ticket price. "
            "Lower the fee or raise the ticket price."
        )


def _apply_refund_terms(listing: Listing, body: schemas.ListingUpsert) -> None:
    """Omitted terms keep the stored value (new listings take the column defaults).
    A fee type travels with its value; a none fee is stored as 0."""
    if body.refund_policy is not None:
        listing.refund_policy = body.refund_policy
    if "refund_cutoff_hours" in body.model_fields_set:
        listing.refund_cutoff_hours = body.refund_cutoff_hours
    if body.cancellation_fee_type is not None:
        listing.cancellation_fee_type = body.cancellation_fee_type
        listing.cancellation_fee_value = (
            0
            if body.cancellation_fee_type == "none"
            else body.cancellation_fee_value or 0
        )


async def _sync_tiers(
    db: AsyncSession, listing: Listing, wanted: list[schemas.TierInput]
) -> None:
    """Update tiers in place so issued tickets keep their tier.

    A tier with any ticket cannot be removed, and its allocation cannot drop
    below the tickets already valid.
    """
    existing = {
        row.id: row
        for row in await db.scalars(
            select(TicketTier)
            .where(TicketTier.listing_id == listing.id)
            .with_for_update()
        )
    }
    issued = _pairs(
        await db.execute(
            select(Ticket.tier_id, func.count())
            .where(Ticket.listing_id == listing.id)
            .group_by(Ticket.tier_id)
        )
    )
    valid = _pairs(
        await db.execute(
            select(Ticket.tier_id, func.count())
            .where(
                Ticket.listing_id == listing.id,
                Ticket.status == TicketStatus.VALID.value,
            )
            .group_by(Ticket.tier_id)
        )
    )
    unpaid = await holds.held_by_tier(db, list(existing))
    # Unpaid and expired online orders reference a tier without having tickets.
    ordered = set(
        await db.scalars(
            select(OrderItem.tier_id).where(OrderItem.tier_id.in_(list(existing)))
        )
    )
    keep: set[uuid.UUID] = set()
    for index, tier in enumerate(wanted):
        row = None
        if tier.id is not None:
            row = existing.get(tier.id)
            if row is None or tier.id in keep:
                raise EventsConflict("Unknown ticket tier")
        values = tier.model_dump(exclude={"id"})
        if row is None:
            db.add(TicketTier(listing_id=listing.id, sort_order=index, **values))
            continue
        taken = valid.get(row.id, 0) + unpaid.get(row.id, 0)
        if tier.allocation < taken:
            raise EventsConflict(
                f"{row.name} already has {taken} tickets; "
                "allocation can't go below that"
            )
        keep.add(row.id)
        row.sort_order = index
        for key, value in values.items():
            setattr(row, key, value)
    for tier_id, row in existing.items():
        if tier_id in keep:
            continue
        if issued.get(tier_id, 0) or tier_id in ordered:
            raise EventsConflict(f"{row.name} has tickets issued and can't be removed")
        await db.delete(row)
    await db.flush()


async def _snapshot(db: AsyncSession, listing: Listing) -> dict[str, Any]:
    """The listing's comparable state, for the activity diff."""
    tiers = (
        await db.execute(
            select(TicketTier.name, TicketTier.price_minor, TicketTier.allocation)
            .where(TicketTier.listing_id == listing.id)
            .order_by(TicketTier.sort_order)
        )
    ).all()
    return {
        "title": listing.title,
        "summary": listing.summary,
        "description": listing.description,
        "category": listing.category,
        "parish": listing.parish,
        "venue": listing.venue,
        "admission": listing.admission,
        "capacity": listing.capacity,
        "recurrence": listing.recurrence,
        "visibility": listing.visibility,
        "status": listing.status,
        "starts_at": listing.starts_at.isoformat(),
        "ends_at": listing.ends_at.isoformat(),
        "tags": list(listing.tags),
        "group_id": str(listing.group_id) if listing.group_id else None,
        "image_file_id": str(listing.image_file_id) if listing.image_file_id else None,
        "listing_type": listing.listing_type,
        "access_type": listing.access_type,
        "pricing_type": listing.pricing_type,
        "booking_mode": listing.booking_mode,
        "category_id": str(listing.category_id) if listing.category_id else None,
        "subcategory_id": (
            str(listing.subcategory_id) if listing.subcategory_id else None
        ),
        "external_ticket_url": listing.external_ticket_url,
        "refund_policy": listing.refund_policy,
        "refund_cutoff_hours": listing.refund_cutoff_hours,
        "cancellation_fee_type": listing.cancellation_fee_type,
        "cancellation_fee_value": listing.cancellation_fee_value,
        "tiers": [[row.name, row.price_minor, row.allocation] for row in tiers],
    }


async def _record_listing_change(
    db: AsyncSession,
    listing: Listing,
    actor: User,
    *,
    before: dict[str, Any] | None,
) -> None:
    """One activity row, plus outbox rows for effects other people care about,
    both in the caller's transaction. ``before`` is None for a new listing."""
    after = await _snapshot(db, listing)
    before_status = before["status"] if before else None
    before_starts = before["starts_at"] if before else None
    key = str(listing.id)
    payload = {"actor_id": str(actor.id), "starts_at": listing.starts_at.isoformat()}
    kind: str | None = None
    dedupe = ""
    if (
        listing.status == ListingStatus.PUBLISHED.value
        and before_status != ListingStatus.PUBLISHED.value
    ):
        kind, action, dedupe = (
            outbox.PUBLISHED,
            "listing.published",
            f"listing.published:{key}",
        )
    elif (
        listing.status == ListingStatus.CANCELLED.value
        and before_status != ListingStatus.CANCELLED.value
    ):
        kind, action, dedupe = (
            outbox.CANCELLED,
            "listing.cancelled",
            f"listing.cancelled:{key}",
        )
    elif (
        listing.status == ListingStatus.PUBLISHED.value
        and before_status == ListingStatus.PUBLISHED.value
        and before_starts != after["starts_at"]
    ):
        kind, action = outbox.POSTPONED, "listing.rescheduled"
        dedupe = f"listing.postponed:{key}:{after['starts_at']}"
    elif before is None:
        action = "listing.created"
    else:
        action = "listing.updated"
    if kind is not None:
        await outbox.enqueue(
            db,
            kind=kind,
            entity_type="listing",
            entity_id=key,
            dedupe_key=dedupe,
            payload=payload,
        )
    summary = activity.diff(before or {}, after)
    summary["created"] = before is None
    await activity.record(
        db,
        actor_id=actor.id,
        action=action,
        entity_type="listing",
        entity_id=key,
        organiser_id=listing.organiser_id,
        summary=summary,
    )


UNVERIFIED_PUBLISH = (
    "Only verified organisers can publish events. Save this one as a draft; "
    "it can go live once Barrels verifies your organiser account."
)


async def _require_verified_to_publish(
    organiser: Organiser, status: str, before_status: str | None
) -> None:
    """Publishing is for verified organisers; drafts are open to everyone."""
    if (
        status == ListingStatus.PUBLISHED.value
        and before_status != ListingStatus.PUBLISHED.value
    ) and not await _organiser_verified(organiser):
        raise EventsForbidden(UNVERIFIED_PUBLISH)


async def create_listing(
    db: AsyncSession,
    user: User,
    body: schemas.ListingUpsert,
    org_ids: list[str],
    slug: str | None = None,
) -> schemas.ManagedListing:
    organiser = await _my_organiser(db, user, org_ids, slug)
    await _require_verified_to_publish(organiser, body.status, None)
    listing = Listing(
        slug=await _unique_slug(db, body.title), status=ListingStatus.DRAFT.value
    )
    await _apply_listing(db, listing, body, organiser)
    await _record_listing_change(db, listing, user, before=None)
    await db.commit()
    return await _managed(db, listing, user)


async def enforce_paid_terms(
    db: AsyncSession, listing: Listing, body: schemas.ListingUpsert
) -> None:
    """Once a paid order exists, the refund terms may only become more generous.

    A paid order is one that is waiting for payment (its money is not in yet, but
    the buyer has been shown the terms) or has any money collected. Free and expired
    orders do not count. Buyers see the terms before they buy, so a stricter change
    is refused (409 with what is allowed). Loosening always passes. Omitted fields
    keep the stored value; a fee type travels with its value, and a none fee is
    stored as 0. The caller holds the listing's row lock."""
    paid = await db.scalar(
        select(Order.id)
        .where(
            Order.listing_id == listing.id,
            or_(
                Order.status == OrderStatus.PENDING_PAYMENT.value,
                Order.collected_minor > 0,
            ),
        )
        .limit(1)
    )
    if paid is None:
        return
    old = rp.Terms(
        policy=listing.refund_policy,
        cutoff_hours=listing.refund_cutoff_hours,
        fee_type=listing.cancellation_fee_type,
        fee_value=listing.cancellation_fee_value,
    )
    if body.cancellation_fee_type is None:
        fee_type, fee_value = old.fee_type, old.fee_value
    elif body.cancellation_fee_type == "none":
        fee_type, fee_value = "none", 0
    else:
        fee_type, fee_value = (
            body.cancellation_fee_type,
            body.cancellation_fee_value or 0,
        )
    new = rp.Terms(
        policy=body.refund_policy or old.policy,
        cutoff_hours=(
            body.refund_cutoff_hours
            if "refund_cutoff_hours" in body.model_fields_set
            else old.cutoff_hours
        ),
        fee_type=fee_type,
        fee_value=fee_value,
    )
    message = rp.paid_terms_conflict(old, new)
    if message is not None:
        raise EventsConflict(message)


async def update_listing(
    db: AsyncSession,
    user: User,
    listing_id: uuid.UUID,
    body: schemas.ListingUpsert,
    org_ids: list[str],
    slug: str | None = None,
) -> schemas.ManagedListing:
    organiser = await _my_organiser(db, user, org_ids, slug)
    listing = await db.get(Listing, listing_id)
    if listing is None or listing.organiser_id != organiser.id:
        raise EventsNotFound("Event not found")
    # The exclusive listing lock first, for every save: a concurrent confirm or
    # checkout waits for it, so the paid-order guard below sees every order.
    await db.refresh(listing, with_for_update=True)
    await enforce_paid_terms(db, listing, body)
    before = await _snapshot(db, listing)
    await _require_verified_to_publish(organiser, body.status, before["status"])
    await _apply_listing(db, listing, body, organiser)
    if (
        before["status"] != ListingStatus.CANCELLED.value
        and listing.status == ListingStatus.CANCELLED.value
    ):
        # Saving as cancelled cancels the event: every buyer is refunded in full,
        # whatever the terms say (the organiser cancelled; no fee).
        await event_cancel.cancel_event_orders(db, user, listing, "full", utc_now())
    await _record_listing_change(db, listing, user, before=before)
    await db.commit()
    return await _managed(db, listing, user)


async def listing_activity(
    db: AsyncSession,
    user: User,
    listing_id: uuid.UUID,
    org_ids: list[str],
    slug: str | None = None,
    limit: int = 50,
) -> list[schemas.ActivityEntry]:
    organiser = await _my_organiser(db, user, org_ids, slug)
    listing = await db.get(Listing, listing_id)
    if listing is None or listing.organiser_id != organiser.id:
        raise EventsNotFound("Event not found")
    return await activity.entries(
        db, entity_type="listing", entity_id=str(listing.id), limit=limit
    )


async def ensure_events_entitlement(
    db: AsyncSession, actor: User, organisation_id: str
) -> None:
    """Give an organisation behind an organiser the ``events`` product (ADR-0044 S2).

    Only a missing row is created (audited like other entitlement writes); an
    existing row, including one staff switched off, is left as it is. Call it
    wherever an organiser is linked to an organisation."""
    if await db.get(OrganisationApp, (organisation_id, "events")) is None:
        audit_service.set_actor(db, actor.id)
        await organisations.set_app_enabled(
            db, organisation_id=organisation_id, app_key="events", enabled=True
        )


async def create_organiser(
    db: AsyncSession,
    user: User,
    *,
    name: str,
    slug: str | None = None,
    bio: str = "",
) -> Organiser:
    """Create an organiser backed by a new platform organisation, with the creator
    as its owner, in one transaction."""
    clean = name.strip()
    wanted = _SLUG_STRIP.sub("-", (slug or clean).lower()).strip("-")[:60]
    if not clean or not wanted:
        raise EventsConflict("An organiser needs a name")
    if is_reserved(wanted):
        # The organiser's platform organisation takes the same slug (ADR-0043).
        raise EventsConflict("That organiser address is reserved")
    if await db.scalar(select(Organiser.id).where(Organiser.slug == wanted)):
        raise EventsConflict("That organiser address is taken")
    organisation = await organisations.create_organisation(
        db, name=clean, kind=OrganisationKind.BUSINESS, slug=wanted
    )
    await organisations.add_member(
        db,
        organisation_id=organisation.id,
        user_id=user.id,
        role=MembershipRole.OWNER,
        # administrator-created / seed / backfill: ADR-0018 exempts administrator-mediated grants
        skip_email_check=True,
    )
    await ensure_events_entitlement(db, user, organisation.id)
    organiser = Organiser(
        id=uuid.uuid4(),
        slug=wanted,
        name=clean,
        bio=bio,
        organisation_id=organisation.id,
    )
    db.add(organiser)
    await activity.record(
        db,
        actor_id=user.id,
        action="organiser.created",
        entity_type="organiser",
        entity_id=str(organiser.id),
        organiser_id=organiser.id,
        summary={"slug": wanted},
    )
    await db.commit()
    return organiser


async def set_organiser_logo(
    db: AsyncSession,
    user: User,
    file_id: uuid.UUID | None,
    org_ids: list[str],
    slug: str | None = None,
) -> schemas.OrganiserPublic:
    """Set or clear the organiser's logo (a completed `organiser-logo` upload)."""
    organiser = await _my_organiser(db, user, org_ids, slug)
    if file_id != organiser.logo_file_id:
        await _require_file(file_id, organiser, "organiser-logo")
        organiser.logo_file_id = file_id
        await activity.record(
            db,
            actor_id=user.id,
            action="organiser.logo_changed",
            entity_type="organiser",
            entity_id=str(organiser.id),
            organiser_id=organiser.id,
            summary={"changed": ["logo_file_id"]},
        )
        await db.commit()
    return await _organiser_public(db, organiser, user.id)


async def request_organiser(
    db: AsyncSession,
    user: User,
    body: schemas.OrganiserCreate,
) -> schemas.OrganiserPublic:
    """Self-service organiser account: created unverified (pending) with the member
    as owner. One pending request per member; a moderator verifies it."""
    require_verified_email(
        user, "request an organiser account"
    )  # self-service stays gated
    owned = await organisations.list_managed_organisation_ids(db, user.id)
    if owned and await db.scalar(
        select(Organiser.id)
        .join(
            PlatformOrganisation, PlatformOrganisation.id == Organiser.organisation_id
        )
        .where(
            Organiser.organisation_id.in_(owned),
            PlatformOrganisation.verified_at.is_(None),
        )
    ):
        rejected = await db.scalar(
            select(PlatformOrganisation.id)
            .join(Organiser, Organiser.organisation_id == PlatformOrganisation.id)
            .where(
                Organiser.organisation_id.in_(owned),
                PlatformOrganisation.verified_at.is_(None),
                PlatformOrganisation.verification_status
                == VerificationStatus.REJECTED.value,
            )
        )
        raise EventsConflict(
            "Your organiser request was rejected; resubmit it for review"
            if rejected
            else "Your organiser request is awaiting review"
        )
    organiser = await create_organiser(
        db, user, name=body.name, slug=body.slug, bio=body.bio
    )
    return await _organiser_public(db, organiser, user.id)


async def resubmit_organiser(
    db: AsyncSession,
    user: User,
    org_ids: list[str],
    slug: str | None = None,
) -> schemas.OrganiserPublic:
    """A rejected organiser goes back to the moderation queue (pending)."""
    if slug is None and len(await my_organisers(db, user, org_ids)) > 1:
        raise AppException("Choose an organiser with ?organiser=<slug>", 422)
    organiser = await _my_organiser(db, user, org_ids, slug)
    await organiser_verification.resubmit(db, user, organiser)
    return await _organiser_public(db, organiser, user.id)


async def update_organiser_profile(
    db: AsyncSession,
    user: User,
    body: schemas.OrganiserProfileUpdate,
    org_ids: list[str],
    slug: str | None = None,
) -> schemas.OrganiserPublic:
    """Edit an approved organiser's public name and bio. The slug and the approval
    stay as they are (no return to review); each real change writes one activity row.
    Several organisers need ``?organiser=<slug>`` so an edit never lands on the wrong one."""
    if slug is None and len(await my_organisers(db, user, org_ids)) > 1:
        raise AppException("Choose an organiser with ?organiser=<slug>", 422)
    organiser = await _my_organiser(db, user, org_ids, slug)
    if not await _organiser_verified(organiser):
        raise EventsForbidden("Only approved organisers can edit their profile")
    changed = sorted(
        field
        for field in body.model_fields_set
        if getattr(body, field) != getattr(organiser, field)
    )
    if changed:
        for field in changed:
            setattr(organiser, field, getattr(body, field))
        await activity.record(
            db,
            actor_id=user.id,
            action="organiser.profile_updated",
            entity_type="organiser",
            entity_id=str(organiser.id),
            organiser_id=organiser.id,
            summary={"changed": changed},
        )
        await db.commit()
    return await _organiser_public(db, organiser, user.id)


async def organiser_public(
    db: AsyncSession, organiser: Organiser, viewer_id: uuid.UUID
) -> schemas.OrganiserPublic:
    return await _organiser_public(db, organiser, viewer_id)


async def pending_organisers(db: AsyncSession) -> list[Organiser]:
    return list(
        (
            await db.scalars(
                select(Organiser)
                .join(
                    PlatformOrganisation,
                    PlatformOrganisation.id == Organiser.organisation_id,
                )
                .where(
                    PlatformOrganisation.verification_status
                    == VerificationStatus.PENDING.value
                )
                .order_by(Organiser.created_at, Organiser.id)
            )
        ).all()
    )


async def review_organiser(
    db: AsyncSession, organiser_id: uuid.UUID, verified: bool, actor: User
) -> Organiser:
    """Legacy review (MFA superuser). Linked organisers share the admin queue's
    path, and a rejected one must be resubmitted first; unlinked legacy
    organisers only have their own flag."""
    organiser = await db.get(Organiser, organiser_id)
    if organiser is None:
        raise EventsNotFound("Organiser not found")
    if organiser.organisation_id is not None:
        organisation = await db.get(
            PlatformOrganisation, organiser.organisation_id, populate_existing=True
        )
        if organisation is None:
            raise EventsNotFound("Organiser not found")
        if (organisation.verified_at is not None) != verified or (
            organisation.verification_status == VerificationStatus.REJECTED.value
        ):
            await organiser_verification.apply_decision(
                db,
                actor,
                organisation.id,
                verified=verified,
                refuse_rejected=True,  # re-checked under the row lock
                reason="Events moderation review",
            )
            await db.commit()
            verification.clear_cache(organisation.id)
        return organiser
    was_verified = organiser.verified
    organiser.verified = verified
    db.add(organiser)
    if verified != was_verified:
        await activity.record(
            db,
            actor_id=actor.id,
            action="organiser.verified" if verified else "organiser.unverified",
            entity_type="organiser",
            entity_id=str(organiser.id),
            organiser_id=organiser.id,
            summary={"verified": verified},
        )
    if verified and not was_verified:
        await outbox.enqueue(
            db,
            kind=outbox.ORGANISER_APPROVED,
            entity_type="organiser",
            entity_id=str(organiser.id),
            dedupe_key=f"organiser.approved:{organiser.id}",
            payload={"actor_id": str(actor.id)},
        )
    await db.commit()
    return organiser
