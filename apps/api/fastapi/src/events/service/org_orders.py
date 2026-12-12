"""Organiser order desk (org zone): read orders and attendees, record a manual
payment, refund and cancel an order.

Every function takes the resolved ``organisation_id`` (from ``OrgContext``) and
reaches an event or order only through the organiser linked to that
organisation; anything else is a 404. Money moves through the payments core
(``order_payments``, ``order_refunds``); each change writes one activity row with
ids, amounts and method (never the reference, names or emails) in the same
transaction. The caller commits.
"""

import uuid
from collections.abc import AsyncIterator, Awaitable, Callable, Mapping, Set
from contextlib import asynccontextmanager
from typing import Any, Literal

from sqlalchemy import func, select, update
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from src import outbox
from src.auth.models import User
from src.pagination import PaginatedResponse
from src.payments import schemas as payment_schemas
from src.payments import service as payments_service
from src.utils.datetime import utc_now

from .. import (
    activity,
    buyer_contacts,
    order_fulfilment,
    order_payments,
    order_refunds,
    schemas,
    transitions,
)
from .. import refund_policy as rp
from ..exceptions import EventsConflict, EventsInvalid, EventsNotFound
from ..models import (
    Admission,
    Listing,
    MemberProfile,
    Order,
    OrderItem,
    Organiser,
    Ticket,
    TicketTier,
)
from ..transitions import ListingStatus, OrderStatus, TicketStatus, move_order
from . import ticketing


@asynccontextmanager
async def conflict_on_deadlock(db: AsyncSession) -> AsyncIterator[None]:
    """Postgres resolved a lock cycle by aborting this request: tell the caller to
    retry (409) instead of answering 500. The same rule as ticket claims."""
    try:
        yield
    except DBAPIError as error:
        if not ticketing.is_deadlock(error):
            raise
        await db.rollback()
        raise EventsConflict("That just changed; please try again") from None


def _is_online_paid(order: Order) -> bool:
    return order.channel == "online" and order.payment_method == "online"


async def _listing(
    db: AsyncSession, organisation_id: str, listing_id: uuid.UUID
) -> Listing:
    listing = await db.scalar(
        select(Listing)
        .join(Organiser, Organiser.id == Listing.organiser_id)
        .where(Listing.id == listing_id, Organiser.organisation_id == organisation_id)
    )
    if listing is None:
        raise EventsNotFound("Event not found")
    return listing


async def _order(
    db: AsyncSession,
    organisation_id: str,
    order_id: uuid.UUID,
    *,
    lock: bool = False,
) -> tuple[Order, Listing]:
    """The organisation's order and event. ``lock`` takes the Events money lock
    order: the listing (shared) first, then the order."""
    row = (
        await db.execute(
            select(Order.listing_id)
            .join(Listing, Listing.id == Order.listing_id)
            .join(Organiser, Organiser.id == Listing.organiser_id)
            .where(Order.id == order_id, Organiser.organisation_id == organisation_id)
        )
    ).first()
    if row is None:
        raise EventsNotFound("Order not found")
    if lock:
        order = await order_fulfilment.lock_order(db, order_id)
    else:
        order = await db.get(Order, order_id)
    listing = await db.get(Listing, row[0])
    if order is None or listing is None:
        raise EventsNotFound("Order not found")
    return order, listing


async def _buyer_names(
    db: AsyncSession, organisation_id: str, orders: list[Order]
) -> dict[uuid.UUID, str | None]:
    user_ids = {order.user_id for order in orders if order.user_id is not None}
    user_ids -= await buyer_contacts.erased_accounts(db, organisation_id, user_ids)
    if not user_ids:
        return {}
    rows = await db.execute(
        select(MemberProfile.user_id, MemberProfile.display_name).where(
            MemberProfile.user_id.in_(user_ids)
        )
    )
    return {row[0]: row[1] for row in rows.all()}


def _row(
    order: Order,
    ticket_count: int,
    active_ticket_count: int,
    names: dict[uuid.UUID, str | None],
    contacts: Mapping[str, buyer_contacts.BuyerContact],
    erased: Set[uuid.UUID],
) -> dict[str, Any]:
    view = buyer_contacts.buyer_view(order, contacts, erased)
    name = view.name
    # An erased contact has no name to fall back to; a live one with no name shows
    # the account's own name (the contact of an online buyer is created without one).
    if name is None and not view.erased and order.user_id is not None:
        name = names.get(order.user_id)
    return {
        "id": order.id,
        "listing_id": order.listing_id,
        "status": order.status,
        "channel": order.channel,
        "payment_method": order.payment_method,
        "buyer_name": name,
        "total_minor": order.total_minor,
        "currency": order.currency,
        "collected_minor": order.collected_minor,
        "refunded_minor": order.refunded_minor,
        "ticket_count": ticket_count,
        "active_ticket_count": active_ticket_count,
        "created_at": order.created_at,
        "paid_at": order.paid_at,
    }


async def list_orders(
    db: AsyncSession,
    organisation_id: str,
    listing_id: uuid.UUID,
    *,
    status: schemas.OrgOrderStatus | None,
    page: int,
    size: int,
) -> PaginatedResponse[schemas.OrgOrderRow]:
    listing = await _listing(db, organisation_id, listing_id)
    conditions = [Order.listing_id == listing.id]
    if status is not None:
        conditions.append(Order.status == status)
    count = await db.scalar(select(func.count()).select_from(Order).where(*conditions))
    tickets = (
        select(
            Ticket.order_id,
            func.count().label("n"),
            func.count()
            .filter(Ticket.status == TicketStatus.VALID.value)
            .label("valid"),
        )
        .where(Ticket.listing_id == listing.id)
        .group_by(Ticket.order_id)
        .subquery()
    )
    rows = (
        await db.execute(
            select(
                Order,
                func.coalesce(tickets.c.n, 0),
                func.coalesce(tickets.c.valid, 0),
            )
            .outerjoin(tickets, tickets.c.order_id == Order.id)
            .where(*conditions)
            .order_by(Order.created_at.desc(), Order.id)
            .limit(size)
            .offset((page - 1) * size)
        )
    ).all()
    orders = [row[0] for row in rows]
    names = await _buyer_names(db, organisation_id, orders)
    contacts = await buyer_contacts.load_buyer_contacts(db, organisation_id, orders)
    erased = await buyer_contacts.erased_accounts(
        db, organisation_id, [order.user_id for order in orders]
    )
    return PaginatedResponse(
        data=[
            schemas.OrgOrderRow(
                **_row(order, int(n), int(valid), names, contacts, erased)
            )
            for order, n, valid in rows
        ],
        count=int(count or 0),
        page=page,
        size=size,
    )


async def _detail(
    db: AsyncSession,
    organisation_id: str,
    order: Order,
    listing: Listing,
    show_email: bool,
) -> schemas.OrgOrderDetail:
    items = (
        await db.execute(
            select(OrderItem, TicketTier.name)
            .join(TicketTier, TicketTier.id == OrderItem.tier_id)
            .where(OrderItem.order_id == order.id)
            .order_by(TicketTier.name, OrderItem.id)
        )
    ).all()
    tickets = (
        await db.execute(
            select(Ticket, TicketTier.name, Admission.admitted_at)
            .join(TicketTier, TicketTier.id == Ticket.tier_id)
            .outerjoin(Admission, Admission.ticket_id == Ticket.id)
            .where(Ticket.order_id == order.id)
            .order_by(Ticket.created_at, Ticket.id)
            .execution_options(populate_existing=True)
        )
    ).all()
    names = await _buyer_names(db, organisation_id, [order])
    contacts = await buyer_contacts.load_buyer_contacts(db, organisation_id, [order])
    erased = await buyer_contacts.erased_accounts(db, organisation_id, [order.user_id])
    view = buyer_contacts.buyer_view(order, contacts, erased)
    if view.linked:
        email = view.email if show_email else None
    else:
        email = (
            await db.scalar(select(User.email).where(User.id == order.user_id))
            if order.user_id is not None and show_email and order.user_id not in erased
            else None
        )
    intent = (
        await order_payments.intent_for(
            db, organisation_id=organisation_id, order_id=order.id
        )
        if _is_online_paid(order)
        else None
    )
    payment = (
        schemas.OrgOrderPayment(
            intent_id=intent.id,
            provider=intent.provider,
            status=intent.status,
            captured_minor=intent.captured_minor,
            refunded_minor=intent.refunded_minor,
            refundable_minor=max(intent.captured_minor - intent.refunded_minor, 0),
        )
        if intent is not None
        else None
    )
    return schemas.OrgOrderDetail(
        **_row(
            order,
            len(tickets),
            sum(
                1
                for ticket, _, _ in tickets
                if ticket.status == TicketStatus.VALID.value
            ),
            names,
            contacts,
            erased,
        ),
        listing_title=listing.title,
        buyer_email=email,
        # The phone goes to the same roles as the email (`show_email`).
        buyer_phone=view.phone if show_email else None,
        payment_expires_at=order.payment_expires_at,
        cancellation_fee_kept_minor=order.cancellation_fee_kept_minor,
        items=[
            schemas.OrgOrderItem(
                tier_id=item.tier_id,
                tier_name=name,
                quantity=item.quantity,
                unit_price_minor=item.unit_price_minor,
            )
            for item, name in items
        ],
        tickets=[
            schemas.OrgOrderTicket(
                id=ticket.id,
                code=ticket.code,
                status=ticket.status,
                tier_name=tier,
                admitted_at=admitted,
            )
            for ticket, tier, admitted in tickets
        ],
        payment=payment,
        refund_status=await _refund_status(db, order),
    )


async def _refund_status(
    db: AsyncSession, order: Order
) -> Literal["none", "queued", "partial", "refunded", "failed"]:
    """Where the order's refund stands. A finished outbox row's payload is cleared,
    so only waiting and given-up requests are found by order id; the amounts on
    the order say the rest."""
    if order.collected_minor > 0 and order.refunded_minor >= order.collected_minor:
        return "refunded"
    states = set(
        await db.scalars(
            select(outbox.Outbox.status).where(
                outbox.Outbox.topic == order_refunds.REQUESTED_TOPIC,
                outbox.Outbox.payload["order_id"].as_string() == str(order.id),
            )
        )
    )
    if outbox.OutboxStatus.DEAD.value in states:
        return "failed"
    if outbox.OutboxStatus.PENDING.value in states:
        return "queued"
    return "partial" if order.refunded_minor > 0 else "none"


async def get_order(
    db: AsyncSession, organisation_id: str, order_id: uuid.UUID, show_email: bool
) -> schemas.OrgOrderDetail:
    order, listing = await _order(db, organisation_id, order_id)
    return await _detail(db, organisation_id, order, listing, show_email)


def _attendee_name(
    order: Order,
    display_name: str | None,
    contacts: Mapping[str, buyer_contacts.BuyerContact],
    erased: Set[uuid.UUID],
) -> str | None:
    """The holder shown for a ticket: the order's buyer, else the account name."""
    view = buyer_contacts.buyer_view(order, contacts, erased)
    if view.name is None and not view.erased:
        return display_name
    return view.name


async def list_attendees(
    db: AsyncSession,
    organisation_id: str,
    listing_id: uuid.UUID,
    *,
    status: schemas.OrgTicketStatus | None,
    tier_id: uuid.UUID | None,
    page: int,
    size: int,
) -> PaginatedResponse[schemas.OrgAttendee]:
    listing = await _listing(db, organisation_id, listing_id)
    conditions = [Ticket.listing_id == listing.id]
    if status is not None:
        conditions.append(Ticket.status == status)
    if tier_id is not None:
        conditions.append(Ticket.tier_id == tier_id)
    count = await db.scalar(select(func.count()).select_from(Ticket).where(*conditions))
    rows = (
        await db.execute(
            select(
                Ticket,
                TicketTier.name,
                Order,
                MemberProfile.display_name,
                Admission.admitted_at,
            )
            .join(TicketTier, TicketTier.id == Ticket.tier_id)
            .join(Order, Order.id == Ticket.order_id)
            .outerjoin(MemberProfile, MemberProfile.user_id == Ticket.user_id)
            .outerjoin(Admission, Admission.ticket_id == Ticket.id)
            .where(*conditions)
            .order_by(Ticket.created_at, Ticket.id)
            .limit(size)
            .offset((page - 1) * size)
        )
    ).all()
    contacts = await buyer_contacts.load_buyer_contacts(
        db, organisation_id, [row[2] for row in rows]
    )
    erased = await buyer_contacts.erased_accounts(
        db,
        organisation_id,
        [row[0].user_id for row in rows] + [row[2].user_id for row in rows],
    )
    return PaginatedResponse(
        data=[
            schemas.OrgAttendee(
                ticket_id=ticket.id,
                order_id=ticket.order_id,
                code=ticket.code,
                status=ticket.status,
                tier_id=ticket.tier_id,
                tier_name=tier,
                holder_name=_attendee_name(
                    order,
                    None if ticket.user_id in erased else display_name,
                    contacts,
                    erased,
                ),
                channel=order.channel,
                admitted_at=admitted,
            )
            for ticket, tier, order, display_name, admitted in rows
        ],
        count=int(count or 0),
        page=page,
        size=size,
    )


async def record_payment(
    db: AsyncSession,
    organisation_id: str,
    actor: User,
    order_id: uuid.UUID,
    body: schemas.OrgManualPaymentCreate,
    show_email: bool,
) -> schemas.OrgOrderDetail:
    """Staff received cash or a bank transfer for a ``pending_payment`` order.

    The payment succeeds now and the order is fulfilled in this transaction
    (tickets issued, receipt queued); the outbox reaction that follows is a no-op.
    """
    order, listing = await _order(db, organisation_id, order_id, lock=True)
    if not _is_online_paid(order):
        raise EventsConflict("Only an online order waits for a payment")
    if order.status == OrderStatus.CONFIRMED.value:
        raise EventsConflict("This order is already paid")
    if order.status != OrderStatus.PENDING_PAYMENT.value:
        raise EventsConflict(
            f"This order is {order.status}; a payment can't be recorded"
        )
    if listing.status != ListingStatus.PUBLISHED.value or listing.ends_at <= utc_now():
        raise EventsConflict("The event is no longer on sale")
    intent = await order_payments.intent_for(
        db, organisation_id=organisation_id, order_id=order.id
    )
    if intent is None:
        raise EventsConflict("This order has no payment to record against")
    await payments_service.record_manual_payment(
        db,
        organisation_id=organisation_id,
        intent_id=intent.id,
        actor=actor,
        payload=payment_schemas.ManualPaymentCreate(
            method=payment_schemas.ManualMethod(body.method),
            reference=body.reference,
        ),
    )
    await order_fulfilment.fulfil_paid(
        db,
        organisation_id=organisation_id,
        order_id=order.id,
        intent_id=intent.id,
    )
    await activity.record(
        db,
        actor_id=actor.id,
        action="order.payment_recorded",
        entity_type="listing",
        entity_id=str(listing.id),
        organiser_id=listing.organiser_id,
        summary={
            "order_id": str(order.id),
            "amount_minor": order.total_minor,
            "method": body.method,
        },
    )
    await db.flush()
    return await _detail(db, organisation_id, order, listing, show_email)


async def refund_order(
    db: AsyncSession,
    organisation_id: str,
    actor: User,
    order_id: uuid.UUID,
    body: schemas.OrgOrderRefundCreate,
    key: str,
    show_email: bool,
) -> schemas.OrgOrderDetail:
    """Hand back money for a paid online order (all of it, or ``amount_minor``).

    The manual rail refunds now; a provider rail queues the refund on the outbox
    (see ``refund_status``). ``key`` (the request's idempotency key) derives the
    refund's id, so a retry can never refund twice. Only a full refund cancels the
    tickets and marks the order ``refunded``."""
    order, listing = await _order(db, organisation_id, order_id, lock=True)
    if not _is_online_paid(order):
        raise EventsConflict(
            "Only paid online orders are refunded here; an outlet cash ticket is"
            " refunded from the event's refund screen"
        )
    left = order.collected_minor - order.refunded_minor
    if order.collected_minor <= 0 or left <= 0:
        raise EventsConflict("There is nothing left to refund on this order")
    if body.amount_minor is not None and body.amount_minor > left:
        raise EventsConflict(f"Only {left} minor units can still be refunded")
    outcome, moved = await order_refunds.request_refund(
        db,
        organisation_id=organisation_id,
        order=order,
        actor=actor,
        reason=body.reason,
        key=f"refund:{key}",
        reason_code="organiser_refund",
        amount_minor=body.amount_minor,
    )
    await activity.record(
        db,
        actor_id=actor.id,
        action="order.refunded" if outcome == "refunded" else "order.refund_queued",
        entity_type="listing",
        entity_id=str(listing.id),
        organiser_id=listing.organiser_id,
        summary={
            "order_id": str(order.id),
            "amount_minor": moved
            if outcome == "refunded"
            else body.amount_minor or left,
        },
    )
    await db.flush()
    return await _detail(db, organisation_id, order, listing, show_email)


async def _paid_ticket_totals(db: AsyncSession, order_id: uuid.UUID) -> tuple[int, int]:
    """Valid tickets on the order that were paid for, and what they cost in total.

    Free tickets carry no cancellation fee. A ticket's price is the unit price of its
    order item (what was paid), not the tier's current price."""
    row = (
        await db.execute(
            select(
                func.count(Ticket.id),
                func.coalesce(func.sum(OrderItem.unit_price_minor), 0),
            )
            .select_from(Ticket)
            .join(
                OrderItem,
                (OrderItem.order_id == Ticket.order_id)
                & (OrderItem.tier_id == Ticket.tier_id),
            )
            .where(
                Ticket.order_id == order_id,
                Ticket.status == TicketStatus.VALID.value,
                OrderItem.unit_price_minor > 0,
            )
        )
    ).one()
    return int(row[0]), int(row[1])


def _has_reason(body: schemas.OrgOrderCancel) -> bool:
    return bool((body.reason or "").strip())


async def cancel_order(
    db: AsyncSession,
    organisation_id: str,
    actor: User,
    order_id: uuid.UUID,
    body: schemas.OrgOrderCancel,
    show_email: bool,
    refund_gate: Callable[[], Awaitable[None]] | None = None,
) -> schemas.OrgOrderCancelResult:
    """The organiser cancels one order: its tickets stop working, the seats go
    back on sale and the refund choice decides the money.

    ``refund_gate`` runs under the order lock, before anything changes, when the
    cancel would send money back; it raises to refuse (the cancel key alone does
    not move money, #3424).

    A refund that fails on the manual rail aborts the cancel (nothing is saved); a
    provider-rail refund is queued and followed on the order's ``refund_status``."""
    now = utc_now()
    order, listing = await _order(db, organisation_id, order_id, lock=True)
    if transitions.stored_state(OrderStatus, order.status) in transitions.ORDER_ENDED:
        raise EventsConflict(f"This order is already {order.status}")
    issued = await db.scalar(
        select(func.count()).select_from(Ticket).where(Ticket.order_id == order.id)
    )
    live = await db.scalar(
        select(func.count())
        .select_from(Ticket)
        .where(Ticket.order_id == order.id, Ticket.status == TicketStatus.VALID.value)
    )
    if order.status == OrderStatus.CONFIRMED.value and issued and not live:
        raise EventsConflict("This order is already cancelled")
    outcome: Literal["refunded", "queued", "kept", "not_due"] = "not_due"
    refund_minor = 0
    queued_minor = 0
    fee_minor = 0
    if order.status == OrderStatus.PENDING_PAYMENT.value:
        unpaid = await order_payments.stop_collecting(
            db, organisation_id=organisation_id, order_id=order.id
        )
        if not unpaid:
            raise EventsConflict("This order was just paid; try again")
        move_order(order, "expire")  # the hold is released; nothing was paid
    else:
        admitted = await db.scalar(
            select(func.count())
            .select_from(Admission)
            .join(Ticket, Ticket.id == Admission.ticket_id)
            .where(Ticket.order_id == order.id)
        )
        if admitted:
            raise EventsConflict("A ticket on this order was already used at the door")
        if (
            order.payment_method == "cash_outlet"
            and order.collected_minor > 0
            and body.refund != "none"
        ):
            raise EventsConflict(
                "Cash taken at the outlet is handed back by hand: refund each"
                " ticket from the event's refund screen, or cancel with refund"
                " set to none"
            )
        refundable = (
            order.collected_minor - order.refunded_minor
            if _is_online_paid(order)
            else 0
        )
        # Decided before anything changes: a 422 here must leave the order as it was.
        paid_tickets, paid_minor = await _paid_ticket_totals(db, order.id)
        due = 0
        if refundable > 0:
            due = rp.refund_due(
                body.refund,
                policy=listing.refund_policy,
                cutoff_hours=listing.refund_cutoff_hours,
                fee_type=listing.cancellation_fee_type,
                fee_value=listing.cancellation_fee_value,
                event_cancelled=listing.status == ListingStatus.CANCELLED.value,
                initiated_by=body.initiated_by,
                starts_at=listing.starts_at,
                now=now,
                refundable_minor=refundable,
                paid_ticket_count=paid_tickets,
                paid_minor=paid_minor,
            )
        if due > 0 and refund_gate is not None:
            await refund_gate()
        kept = refundable - due
        # Keeping money needs a reason whoever asked for the cancel: an explicit
        # `none`, or an organiser keeping money.
        keeps = body.refund == "none" or body.initiated_by == "organiser"
        if kept > 0 and keeps and not _has_reason(body):
            raise EventsInvalid(
                "Give a reason when you keep money on an order you cancel"
            )
        await db.execute(
            update(Ticket)
            .where(
                Ticket.order_id == order.id,
                Ticket.status.in_(
                    transitions.bulk_sources(transitions.TICKET_MOVES, "cancel")
                ),
            )
            .values(
                status=transitions.bulk_target(transitions.TICKET_MOVES, "cancel"),
                cancelled_at=now,
            )
        )
        if refundable > 0:
            if body.refund == "follow_policy":
                # What the policy kept (a cancellation fee, or the whole amount under
                # no_refunds or inside the cutoff). Set before the refund, so the
                # receipt of a partial refund can name the fee; the refund then lowers
                # it to what is still kept (apply_refund).
                order.cancellation_fee_kept_minor = kept
                fee_minor = kept
            if due > 0:
                # Everything left is refunded as None (the same request as before);
                # less than that is a partial refund under the same single cancel key.
                result, queued = await order_refunds.request_refund(
                    db,
                    organisation_id=organisation_id,
                    order=order,
                    actor=actor,
                    reason=(body.reason or "Order cancelled by the organiser")[:500],
                    key=order_refunds.CANCEL_KEY,
                    reason_code="order_cancelled",
                    amount_minor=None if due == refundable else due,
                )
                if result == "queued":
                    outcome = "queued"
                    # The amount the queued refund carries: one fixed by an earlier
                    # request under this key may differ from what is due now.
                    queued_minor = queued
                elif result == "refunded":
                    outcome = "refunded"
                else:
                    # Nothing is left to refund: no money moves for this cancel.
                    outcome = "not_due"
            else:
                outcome = "kept"
            if outcome == "refunded":
                refund_minor = due
            elif outcome == "queued":
                refund_minor = queued_minor
    await activity.record(
        db,
        actor_id=actor.id,
        action="order.cancelled",
        entity_type="listing",
        entity_id=str(listing.id),
        organiser_id=listing.organiser_id,
        summary={
            "order_id": str(order.id),
            "refund": outcome,
            "choice": body.refund,
            "initiated_by": body.initiated_by,
            "refund_minor": refund_minor,
            "fee_minor": fee_minor,
        },
    )
    await db.flush()
    detail = await _detail(db, organisation_id, order, listing, show_email)
    return schemas.OrgOrderCancelResult(order=detail, refund_outcome=outcome)
