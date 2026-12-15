"""Barrels Events organiser desk: /api/v1/events/org/... (ADR-0025 org zone).

Acts for the organisation in ``X-Barrels-Organisation``. Each route needs an
organisation-bound Events key (ADR-0044) held through the member's role or a live
grant (owners and admins hold them all), the ``events`` entitlement, and an
account or Events app session (ADR-0016 amendment). Keys are resolved only through
``require_org_permission_or_staff``, never ``has_permission``. An event or order of
another organisation answers 404.

Barrels staff may use the same routes through an explicit staff path (ADR-0050):
each route names one (organisation key, staff key) pair in ``ROUTE_KEYS``, a staff
caller holds the staff key through a role (never implied for a superuser), and its
history rows record ``actor_capacity = 'staff'``. Staff reads of orders are logged
at INFO with ids only.

Money moves through the payments core. The two money writes a client may retry
(manual payment, refund) need an ``Idempotency-Key``; cancelling is protected by
the order's state (a repeat is a 409).
"""

import logging
import uuid
from collections.abc import Awaitable, Callable
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Query, Response, status
from pydantic import BaseModel as PydanticModel

from src import idempotency
from src.dependencies import SessionDep
from src.models import ApiError
from src.openapi_responses import AUTHENTICATED, BAD_REQUEST, CONFLICT, NOT_FOUND
from src.organisations import grants
from src.organisations.dependencies import (
    EventsActor,
    has_staff_access,
    require_org_permission_or_staff,
)
from src.organisations.exceptions import OrganisationPermissionError
from src.organisations.models import MembershipRole
from src.pagination import PaginatedResponse, PaginationDep

from . import scan_schemas, schemas, service
from .service import org_orders, scan_jobs, scan_sync, scan_volunteers

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/events/org", tags=["events"])

CANCEL_REFUND_KEY = "events.listings.cancel_refund"
ORDER_REFUND_KEY = "events.refunds.issue"
STAFF_REFUND_KEY = "events.ops.refunds"


def _refund_gate(
    session: SessionDep,
    org: EventsActor,
    member_key: str,
    extra: dict[str, str],
) -> Callable[[], Awaitable[None]]:
    """A check that refuses (403) a caller without the key that moves money:
    staff need ``events.ops.refunds``, members ``member_key``."""

    async def gate() -> None:
        key = STAFF_REFUND_KEY if org.is_staff else member_key
        if org.is_staff:
            allowed = await has_staff_access(session, org.user, key)
        else:
            allowed = org.membership is not None and await grants.has_org_permission(
                session, membership=org.membership, permission_key=key
            )
        if not allowed:
            logger.warning(
                "Organisation permission denied",
                extra={
                    "user_id": str(org.user.id),
                    "organisation_id": org.organisation_id,
                    "permission_key": key,
                    **extra,
                },
            )
            raise OrganisationPermissionError()

    return gate


STAFF_WRITE_LIMIT_MONEY = "20/minute"
STAFF_WRITE_LIMIT_TILL = "120/minute"
STAFF_READ_LIMIT = "120/minute"

#: Every org-zone route -> exactly one (organisation key, staff key) pair. The
#: registry test checks this against the router's real dependencies.
ROUTE_KEYS: dict[str, tuple[str, str]] = {
    "eventsOrgListOrders": ("events.settlement.view", "events.ops.settlement"),
    "eventsOrgGetOrder": ("events.settlement.view", "events.ops.settlement"),
    "eventsOrgListAttendees": ("events.door.scan", "events.ops.door"),
    "eventsOrgRecordManualPayment": ("events.tickets.sell", "events.ops.till"),
    "eventsOrgRefundOrder": ("events.refunds.issue", "events.ops.refunds"),
    "eventsOrgCancelOrder": ("events.orders.cancel", "events.ops.cancel"),
    "eventsOrgCancelEvent": ("events.listings.cancel", "events.ops.listings"),
    "eventsOrgCreateScanJob": ("events.door.scan", "events.ops.door"),
    "eventsOrgCreateScanVolunteerInvite": ("events.door.scan", "events.ops.door"),
    "eventsOrgRevokeScanVolunteerInvite": ("events.door.scan", "events.ops.door"),
    "eventsOrgListScanVolunteerInvites": ("events.door.scan", "events.ops.door"),
    "eventsOrgEndScanJob": ("events.door.scan", "events.ops.door"),
    "eventsOrgScanLog": ("events.scans.audit", "events.ops.door"),
}


def _sees_email(org: EventsActor) -> bool:
    """Buyer account emails go to the organisation's admins and owners, and to
    Barrels staff acting through the staff path (owner decision, ADR-0050), not to
    members holding a grant. Staff reads are logged (``_log_staff_read``)."""
    return org.is_staff or org.role in (MembershipRole.ADMIN, MembershipRole.OWNER)


def _log_staff_read(org: EventsActor, what: str, listing_id: uuid.UUID) -> None:
    if org.is_staff:
        logger.info(
            "Staff read of organiser data",
            extra={
                "what": what,
                "user_id": str(org.user.id),
                "organisation_id": org.organisation_id,
                "listing_id": str(listing_id),
            },
        )


def _key(permission_key: str, *, staff_limit: str | None = None) -> Any:
    staff_key = next(
        staff for org_key, staff in ROUTE_KEYS.values() if org_key == permission_key
    )
    return Depends(
        require_org_permission_or_staff(
            permission_key, staff_key, session_app="events", staff_limit=staff_limit
        )
    )


OrgCanSeeOrders = Annotated[
    EventsActor, _key("events.settlement.view", staff_limit=STAFF_READ_LIMIT)
]
OrgCanSeeAttendees = Annotated[
    EventsActor, _key("events.door.scan", staff_limit=STAFF_READ_LIMIT)
]
OrgCanCreateScanJob = Annotated[
    EventsActor, _key("events.door.scan", staff_limit=STAFF_WRITE_LIMIT_TILL)
]
OrgCanEndScanJob = Annotated[
    EventsActor, _key("events.door.scan", staff_limit=STAFF_WRITE_LIMIT_TILL)
]
OrgCanAuditScans = Annotated[
    EventsActor, _key("events.scans.audit", staff_limit=STAFF_READ_LIMIT)
]
OrgCanTakePayment = Annotated[
    EventsActor, _key("events.tickets.sell", staff_limit=STAFF_WRITE_LIMIT_TILL)
]
OrgCanRefund = Annotated[
    EventsActor, _key("events.refunds.issue", staff_limit=STAFF_WRITE_LIMIT_MONEY)
]
OrgCanCancelOrders = Annotated[
    EventsActor, _key("events.orders.cancel", staff_limit=STAFF_WRITE_LIMIT_MONEY)
]
OrgCanCancelEvents = Annotated[
    EventsActor, _key("events.listings.cancel", staff_limit=STAFF_WRITE_LIMIT_MONEY)
]

READ_ERRORS = {**AUTHENTICATED, **NOT_FOUND}
WRITE_ERRORS = {**AUTHENTICATED, **BAD_REQUEST, **NOT_FOUND, **CONFLICT}


@router.get(
    "/events/{listing_id}/orders",
    response_model=PaginatedResponse[schemas.OrgOrderRow],
    summary="List an event's orders",
    description="Orders for one of the organisation's events, newest first, optionally by status.",
    operation_id="eventsOrgListOrders",
    responses=READ_ERRORS,
)
async def list_orders(
    *,
    session: SessionDep,
    org: OrgCanSeeOrders,
    pagination: PaginationDep,
    listing_id: uuid.UUID,
    order_status: Annotated[
        schemas.OrgOrderStatus | None, Query(alias="status")
    ] = None,
) -> Any:
    _log_staff_read(org, "orders.list", listing_id)
    return await org_orders.list_orders(
        session,
        org.organisation_id,
        listing_id,
        status=order_status,
        page=pagination.page,
        size=pagination.size,
    )


@router.get(
    "/events/{listing_id}/attendees",
    response_model=PaginatedResponse[schemas.OrgAttendee],
    summary="List an event's attendees",
    description="Tickets for one of the organisation's events with holder, tier and door admission time.",
    operation_id="eventsOrgListAttendees",
    responses=READ_ERRORS,
)
async def list_attendees(
    *,
    session: SessionDep,
    org: OrgCanSeeAttendees,
    pagination: PaginationDep,
    listing_id: uuid.UUID,
    ticket_status: Annotated[
        schemas.OrgTicketStatus | None, Query(alias="status")
    ] = None,
    tier_id: uuid.UUID | None = None,
) -> Any:
    _log_staff_read(org, "attendees.list", listing_id)
    return await org_orders.list_attendees(
        session,
        org.organisation_id,
        listing_id,
        status=ticket_status,
        tier_id=tier_id,
        page=pagination.page,
        size=pagination.size,
    )


@router.post(
    "/events/{listing_id}/cancel",
    response_model=schemas.CancelResult,
    summary="Cancel an event",
    description=(
        "Cancels a published event: every valid ticket is cancelled and members are "
        "notified. `refund` decides the money already paid online: `full`, `none` or "
        "`follow_policy` (default; an organiser-cancelled event is refunded in full). "
        "An event with paid online sales is refunded whatever `refund` says, so the "
        "caller also needs `events.listings.cancel_refund` (staff: `events.ops.refunds`). "
        "A refund that fails is counted in `refunds_failed` and can be retried from "
        "the order; it never undoes the cancel. An order whose earlier refund is "
        "still waiting for the payment provider is counted in `orders_pending`."
    ),
    operation_id="eventsOrgCancelEvent",
    responses=WRITE_ERRORS,
)
async def cancel_event(
    *,
    session: SessionDep,
    org: OrgCanCancelEvents,
    listing_id: uuid.UUID,
    body: schemas.OrgEventCancel,
) -> Any:
    # A cancelled event is refunded in full whatever `refund` says, so the key
    # check follows the event's money, not the body. It runs under the listing
    # lock (service), so a payment landing while the cancel waits is covered.
    # Staff need events.ops.refunds (events.ops.listings alone must not move
    # money); members need events.listings.cancel_refund (#3505).
    refund_gate = _refund_gate(
        session, org, CANCEL_REFUND_KEY, {"event_id": str(listing_id)}
    )

    async with org_orders.conflict_on_deadlock(session):
        return await service.cancel_event_for_organisation(
            session,
            org.user,
            org.organisation_id,
            listing_id,
            body.refund,
            refund_gate=refund_gate,
        )


@router.get(
    "/orders/{order_id}",
    response_model=schemas.OrgOrderDetail,
    summary="Get an order",
    description="One order with items, tickets, buyer contact and the payment ledger totals.",
    operation_id="eventsOrgGetOrder",
    responses=READ_ERRORS,
)
async def get_order(
    *, session: SessionDep, org: OrgCanSeeOrders, order_id: uuid.UUID
) -> Any:
    detail = await org_orders.get_order(
        session, org.organisation_id, order_id, _sees_email(org)
    )
    _log_staff_read(org, "orders.get", detail.listing_id)
    return detail


@router.post(
    "/orders/{order_id}/manual-payments",
    response_model=schemas.OrgOrderDetail,
    status_code=status.HTTP_201_CREATED,
    summary="Record a cash or bank payment for an order",
    description=(
        "Staff received the money outside the card rail. The order must be "
        "`pending_payment`; it becomes `confirmed` and its tickets are issued now. "
        "Requires an `Idempotency-Key` header (same key and body replays the first "
        "answer with `Idempotency-Replayed: true`). Recorded in the event's history."
    ),
    operation_id="eventsOrgRecordManualPayment",
    responses=WRITE_ERRORS,
)
async def record_manual_payment(
    *,
    response: Response,
    session: SessionDep,
    org: OrgCanTakePayment,
    order_id: uuid.UUID,
    body: schemas.OrgManualPaymentCreate,
    idempotency_key: idempotency.RequiredIdempotencyKey,
) -> Any:
    async def once() -> tuple[int, dict[str, Any]]:
        detail = await org_orders.record_payment(
            session, org.organisation_id, org.user, order_id, body, _sees_email(org)
        )
        return 201, detail.model_dump(mode="json")

    return await _run(
        response, session, org, order_id, idempotency_key, body, once, "payment"
    )


@router.post(
    "/orders/{order_id}/refunds",
    response_model=schemas.OrgOrderDetail,
    status_code=status.HTTP_201_CREATED,
    summary="Refund an order",
    description=(
        "Hands back money for a paid online order: all of it, or `amount_minor`. A "
        "full refund cancels the tickets and marks the order `refunded`. "
        "A card refund is queued for the payment provider (see `refund_status`); a second "
        "refund for the same order is 409 while one is waiting. Requires an "
        "`Idempotency-Key` header (replays the first answer with "
        "`Idempotency-Replayed: true`)."
    ),
    operation_id="eventsOrgRefundOrder",
    responses=WRITE_ERRORS,
)
async def refund_order(
    *,
    response: Response,
    session: SessionDep,
    org: OrgCanRefund,
    order_id: uuid.UUID,
    body: schemas.OrgOrderRefundCreate,
    idempotency_key: idempotency.RequiredIdempotencyKey,
) -> Any:
    async def once() -> tuple[int, dict[str, Any]]:
        detail = await org_orders.refund_order(
            session,
            org.organisation_id,
            org.user,
            order_id,
            body,
            idempotency_key,
            _sees_email(org),
        )
        return 201, detail.model_dump(mode="json")

    return await _run(
        response, session, org, order_id, idempotency_key, body, once, "refund"
    )


@router.post(
    "/orders/{order_id}/cancel",
    response_model=schemas.OrgOrderCancelResult,
    summary="Cancel an order",
    description=(
        "Cancels one order: its tickets stop working and the seats go back on sale. "
        "`refund` is `full`, `none` or `follow_policy` (default: refunded when the "
        "event starts at least the policy cutoff away). A refund that fails aborts "
        "the cancel. Outlet cash orders can only be cancelled with `none`."
    ),
    operation_id="eventsOrgCancelOrder",
    responses=WRITE_ERRORS,
)
async def cancel_order(
    *,
    session: SessionDep,
    org: OrgCanCancelOrders,
    order_id: uuid.UUID,
    body: schemas.OrgOrderCancel,
) -> Any:
    # A cancel that sends money back also needs the refund key: staff
    # events.ops.refunds, members events.refunds.issue (#3424). A cancel-only
    # holder may cancel an unpaid order, or a paid one with `refund` `none`.
    refund_gate = _refund_gate(
        session, org, ORDER_REFUND_KEY, {"order_id": str(order_id)}
    )
    async with org_orders.conflict_on_deadlock(session):
        result = await org_orders.cancel_order(
            session,
            org.organisation_id,
            org.user,
            order_id,
            body,
            _sees_email(org),
            refund_gate=refund_gate,
        )
        await session.commit()
    return result


async def _run(
    response: Response,
    session: SessionDep,
    org: EventsActor,
    order_id: uuid.UUID,
    key: str,
    body: PydanticModel,
    handler: Callable[[], Awaitable[tuple[int, dict[str, Any]]]],
    scope: str,
) -> dict[str, Any]:
    async with org_orders.conflict_on_deadlock(session):
        result = await idempotency.run_idempotent(
            session,
            scope=f"events.order-{scope}",
            organisation_id=org.organisation_id,
            key=key,
            request_body={
                "order_id": str(order_id),
                "show_email": _sees_email(org),
                **body.model_dump(mode="json"),
            },
            handler=handler,
        )
        await session.commit()
    response.status_code = result.status_code
    if result.replayed:
        response.headers["Idempotency-Replayed"] = "true"
        return await _with_current_buyer(session, org, order_id, result.body)
    return result.body


#: The buyer fields an order response carries (the detail and the cancel result's order).
_BUYER_FIELDS = ("buyer_name", "buyer_phone", "buyer_email")


async def _with_current_buyer(
    session: SessionDep,
    org: EventsActor,
    order_id: uuid.UUID,
    body: dict[str, Any],
) -> dict[str, Any]:
    """A replay returns the stored response, which holds the buyer as it was when first
    written. Read the buyer fields again, so an erasure or a corrected contact is seen
    and nothing erased comes back from the stored copy."""
    current = (
        await org_orders.get_order(
            session, org.organisation_id, order_id, _sees_email(org)
        )
    ).model_dump(mode="json")
    if isinstance(body.get("order"), dict):
        order = {**body["order"], **{key: current[key] for key in _BUYER_FIELDS}}
        return {**body, "order": order}
    return {**body, **{key: current[key] for key in _BUYER_FIELDS if key in body}}


@router.post(
    "/events/{listing_id}/scan-jobs",
    response_model=scan_schemas.ScanJobCreated,
    status_code=status.HTTP_201_CREATED,
    summary="Create a Scan job and its single-use grant link",
    description=(
        "Opens a door-check job for one of the organisation's events and returns "
        "a single-use grant link that expires in minutes. The token is shown once."
    ),
    operation_id="eventsOrgCreateScanJob",
    responses={
        **WRITE_ERRORS,
        503: {"model": ApiError, "description": "Scan jobs are not configured"},
    },
)
async def create_scan_job(
    *, session: SessionDep, org: OrgCanCreateScanJob, listing_id: uuid.UUID
) -> Any:
    return await scan_jobs.create_job(
        session,
        organisation_id=org.organisation_id,
        listing_id=listing_id,
        actor_id=org.user.id,
    )


@router.post(
    "/events/{listing_id}/scan-jobs/{job_id}/volunteer-invites",
    response_model=scan_schemas.VolunteerInviteCreated,
    status_code=status.HTTP_201_CREATED,
    summary="Invite a volunteer to scan one event on one device",
    description=(
        "Returns a single-use link for a person without a Barrels account. It opens "
        "on the first device only, expires after the event ends and can be revoked. "
        "The secret is shown once and kept only as a hash."
    ),
    operation_id="eventsOrgCreateScanVolunteerInvite",
    responses={
        **WRITE_ERRORS,
        503: {"model": ApiError, "description": "Scan jobs are not configured"},
    },
)
async def create_scan_volunteer_invite(
    *,
    session: SessionDep,
    org: OrgCanCreateScanJob,
    listing_id: uuid.UUID,
    job_id: uuid.UUID,
) -> Any:
    return await scan_volunteers.create_invite(
        session,
        organisation_id=org.organisation_id,
        listing_id=listing_id,
        job_id=job_id,
        actor_id=org.user.id,
    )


@router.get(
    "/events/{listing_id}/scan-volunteer-invites",
    response_model=scan_schemas.VolunteerInviteList,
    summary="List an event's volunteer Scan links",
    description=(
        "Newest first, up to 100: id, job, created, bound yes or no, end times and "
        "revoked. Never the secret or its hash. Also names the event's open Scan "
        "job, so a new link reuses it instead of opening another."
    ),
    operation_id="eventsOrgListScanVolunteerInvites",
    responses=WRITE_ERRORS,
)
async def list_scan_volunteer_invites(
    *, session: SessionDep, org: OrgCanCreateScanJob, listing_id: uuid.UUID
) -> Any:
    return await scan_volunteers.list_invites(
        session, organisation_id=org.organisation_id, listing_id=listing_id
    )


@router.post(
    "/events/{listing_id}/scan-volunteer-invites/{invite_id}/revoke",
    response_model=scan_schemas.VolunteerInviteRevoked,
    summary="Revoke a volunteer's Scan link",
    description=(
        "Cuts the volunteer off. It takes effect on the device's next call; "
        "revoking twice is harmless."
    ),
    operation_id="eventsOrgRevokeScanVolunteerInvite",
    responses=WRITE_ERRORS,
)
async def revoke_scan_volunteer_invite(
    *,
    session: SessionDep,
    org: OrgCanCreateScanJob,
    listing_id: uuid.UUID,
    invite_id: uuid.UUID,
) -> Any:
    return await scan_volunteers.revoke_invite(
        session,
        organisation_id=org.organisation_id,
        listing_id=listing_id,
        invite_id=invite_id,
        actor_id=org.user.id,
    )


@router.post(
    "/events/{listing_id}/scan-jobs/{job_id}/end",
    response_model=scan_schemas.ScanJobEnded,
    summary="End a Scan job",
    description=(
        "Ends the job: its grant link and device key can no longer be used to open "
        "it again. Ending an ended job changes nothing."
    ),
    operation_id="eventsOrgEndScanJob",
    responses=WRITE_ERRORS,
)
async def end_scan_job(
    *,
    session: SessionDep,
    org: OrgCanEndScanJob,
    listing_id: uuid.UUID,
    job_id: uuid.UUID,
) -> Any:
    return await scan_jobs.end_job(
        session,
        organisation_id=org.organisation_id,
        listing_id=listing_id,
        job_id=job_id,
        actor_id=org.user.id,
    )


@router.get(
    "/events/{listing_id}/scan-log",
    response_model=PaginatedResponse[scan_schemas.ScanLogEntry],
    summary="Download an event's scan log",
    description=(
        "Every door admission of one of the organisation's events, oldest first: "
        "ticket code, server and device scan times, method, admitting account and "
        "Scan job. No names or contact details."
    ),
    operation_id="eventsOrgScanLog",
    responses=READ_ERRORS,
)
async def scan_log(
    *,
    session: SessionDep,
    org: OrgCanAuditScans,
    pagination: PaginationDep,
    listing_id: uuid.UUID,
) -> Any:
    _log_staff_read(org, "scan_log.list", listing_id)
    return await scan_sync.scan_log(
        session,
        organisation_id=org.organisation_id,
        listing_id=listing_id,
        page=pagination.page,
        size=pagination.size,
    )
