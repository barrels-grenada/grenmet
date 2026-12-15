"""Door admission (E2): scan a ticket in, once, and print who is expected.

A scan carries the QR token or a typed code. The ticket row is locked
(``FOR UPDATE``) and ``admissions.ticket_id`` is unique, so two devices scanning
the same ticket cannot both succeed. A scan that repeats an earlier success with
the same ``idempotency_key`` replays that success; any other second scan is
refused with who admitted the ticket and when. Every admission also writes an
activity row on the listing, so the History panel shows door activity.
"""

import uuid
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.utils.datetime import utc_now

from .. import activity, buyer_contacts, rewards_hook, schemas, tickets, transitions
from ..exceptions import EventsConflict, EventsNotFound
from ..models import Admission, Listing, MemberProfile, Order, Ticket, TicketTier
from ..transitions import TicketStatus
from .common import GRENADA
from .organiser_admin import _my_organiser


async def _door_listing(
    db: AsyncSession,
    user: User,
    listing_id: uuid.UUID,
    org_ids: list[str],
    slug: str | None,
) -> Listing:
    organiser = await _my_organiser(db, user, org_ids, slug)
    listing = await db.get(Listing, listing_id)
    if listing is None or listing.organiser_id != organiser.id:
        raise EventsNotFound("Event not found")
    return listing


async def profile_names(
    db: AsyncSession, user_ids: set[uuid.UUID | None]
) -> dict[uuid.UUID, str]:
    user_ids = {value for value in user_ids if value is not None}
    if not user_ids:
        return {}
    rows = await db.execute(
        select(MemberProfile.user_id, MemberProfile.display_name).where(
            MemberProfile.user_id.in_(user_ids)
        )
    )
    return {row[0]: row[1] for row in rows.all()}


def _grenada_clock(moment: datetime) -> str:
    return moment.replace(tzinfo=UTC).astimezone(GRENADA).strftime("%H:%M")


def holder_name(
    ticket: Ticket,
    view: buyer_contacts.BuyerView,
    names: dict[uuid.UUID, str],
    erased: set[uuid.UUID],
) -> str | None:
    """The name the door shows for a ticket. An erased buyer shows nothing, nor does
    an account whose email is an erased contact (#2103); a linked order shows its
    contact; otherwise the ticket holder's account name, else the order's own copy."""
    if view.erased or ticket.user_id in erased:
        return None
    if view.linked and view.name is not None:
        return view.name
    if ticket.user_id is not None:
        return names.get(ticket.user_id)
    return view.name


def _result(
    ticket: Ticket,
    tier_name: str,
    admission: Admission,
    names: dict[uuid.UUID, str],
    *,
    holder: str | None,
    repeat: bool,
) -> schemas.AdmissionPublic:
    return schemas.AdmissionPublic(
        ticket_id=ticket.id,
        code=tickets.display_code(ticket.code),
        tier_name=tier_name,
        holder_name=holder,
        admitted_at=admission.admitted_at,
        admitted_by_name=names.get(admission.admitted_by),
        repeat=repeat,
    )


async def admit_ticket(
    db: AsyncSession,
    user: User,
    listing_id: uuid.UUID,
    body: schemas.AdmissionCreate,
    org_ids: list[str],
    slug: str | None = None,
) -> schemas.AdmissionPublic:
    listing = await _door_listing(db, user, listing_id, org_ids, slug)
    scanned_token = body.code.strip().startswith("BT1.")
    code = tickets.code_from_scan(body.code)
    ticket = await db.scalar(
        select(Ticket).where(Ticket.code == code).with_for_update()
    )
    if ticket is None:
        raise EventsNotFound("No ticket has that code")
    if ticket.listing_id != listing.id:
        raise EventsConflict("This ticket is for a different event")
    if ticket.status != TicketStatus.VALID.value:
        raise EventsConflict(
            "This ticket was refunded"
            if ticket.status == TicketStatus.REFUNDED.value
            else "This ticket was cancelled"
        )
    tier = await db.get(TicketTier, ticket.tier_id)
    order = await db.get(Order, ticket.order_id)
    assert tier is not None
    assert order is not None
    organisation_id = await buyer_contacts.organisation_for_listing(db, listing.id)
    erased_buyers = await buyer_contacts.erased_accounts(
        db, organisation_id, [ticket.user_id, order.user_id]
    )
    view = buyer_contacts.buyer_view(
        order,
        await buyer_contacts.load_buyer_contacts(db, organisation_id, [order]),
        erased_buyers,
    )
    existing = await db.scalar(
        select(Admission).where(Admission.ticket_id == ticket.id)
    )
    if existing is not None:
        names = await profile_names(db, {ticket.user_id, existing.admitted_by})
        erased = await buyer_contacts.erased_accounts(
            db, organisation_id, [ticket.user_id]
        )
        if (
            body.idempotency_key is not None
            and existing.idempotency_key == body.idempotency_key
        ):
            return _result(
                ticket,
                tier.name,
                existing,
                names,
                holder=holder_name(ticket, view, names, erased),
                repeat=True,
            )
        who = names.get(existing.admitted_by, "door staff")
        raise EventsConflict(
            f"Already admitted at {_grenada_clock(existing.admitted_at)} by {who}"
        )
    admission = Admission(
        ticket_id=ticket.id,
        listing_id=listing.id,
        admitted_by=user.id,
        method="qr" if scanned_token else "code",
        idempotency_key=body.idempotency_key,
    )
    db.add(admission)
    try:
        await db.flush()
    except IntegrityError:
        await db.rollback()
        raise EventsConflict(
            "This ticket was just admitted on another device"
        ) from None
    # The stamp saves with the admission: both commit or neither does.
    await rewards_hook.credit_admission(
        db, admission=admission, ticket=ticket, listing=listing
    )
    await activity.record(
        db,
        actor_id=user.id,
        action="ticket.admitted",
        entity_type="listing",
        entity_id=str(listing.id),
        organiser_id=listing.organiser_id,
        summary={
            "ticket_id": str(ticket.id),
            "tier": tier.name,
            "method": admission.method,
        },
    )
    await db.commit()
    names = await profile_names(db, {ticket.user_id, user.id})
    erased = await buyer_contacts.erased_accounts(db, organisation_id, [ticket.user_id])
    return _result(
        ticket,
        tier.name,
        admission,
        names,
        holder=holder_name(ticket, view, names, erased),
        repeat=False,
    )


async def manifest(
    db: AsyncSession,
    user: User,
    listing_id: uuid.UUID,
    org_ids: list[str],
    slug: str | None = None,
) -> schemas.Manifest:
    listing = await _door_listing(db, user, listing_id, org_ids, slug)
    rows: list[Any] = list(
        (
            await db.execute(
                select(
                    Ticket,
                    TicketTier.name,
                    Admission.admitted_at,
                    Order,
                    Order.channel,
                )
                .join(TicketTier, TicketTier.id == Ticket.tier_id)
                .join(Order, Order.id == Ticket.order_id)
                .outerjoin(Admission, Admission.ticket_id == Ticket.id)
                .where(
                    Ticket.listing_id == listing.id,
                    Ticket.status == TicketStatus.VALID.value,
                )
            )
        ).all()
    )
    cancelled = int(
        await db.scalar(
            select(func.count())
            .select_from(Ticket)
            .where(
                Ticket.listing_id == listing.id,
                Ticket.status.in_(transitions.values_of(transitions.TICKET_ENDED)),
            )
        )
        or 0
    )
    names = await profile_names(db, {row[0].user_id for row in rows})
    organisation_id = await buyer_contacts.organisation_for_listing(db, listing.id)
    contacts = await buyer_contacts.load_buyer_contacts(
        db, organisation_id, [row[3] for row in rows]
    )
    erased = await buyer_contacts.erased_accounts(
        db,
        organisation_id,
        [row[0].user_id for row in rows] + [row[3].user_id for row in rows],
    )
    entries = sorted(
        (
            schemas.ManifestRow(
                ticket_id=row[0].id,
                code=tickets.display_code(row[0].code),
                holder_name=holder_name(
                    row[0],
                    buyer_contacts.buyer_view(row[3], contacts, erased),
                    names,
                    erased,
                ),
                tier_name=row[1],
                admitted_at=row[2],
                channel=row[4],
            )
            for row in rows
        ),
        key=lambda entry: ((entry.holder_name or "~").lower(), entry.code),
    )
    admitted = sum(1 for entry in entries if entry.admitted_at is not None)
    return schemas.Manifest(
        listing_id=listing.id,
        title=listing.title,
        starts_at=listing.starts_at,
        generated_at=utc_now(),
        issued=len(entries),
        admitted=admitted,
        waiting=len(entries) - admitted,
        cancelled=cancelled,
        rows=entries,
    )
