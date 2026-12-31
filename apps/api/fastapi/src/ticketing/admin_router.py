"""Printix administration: events, ticket import, tickets, pairings (ADR-0060).

Every route needs a superuser with two-step sign-in (``TicketingAdmin``). The writes
that grant access also need a fresh step-up (``TicketingGrantAdmin``, ADR-0070): the
two member-access writes, setting an event's organisation and creating a pairing.
Responses never include a barcode value or a pairing secret, except the one creation
response that carries the secret. Each write records the acting administrator in
the audit log.
"""

import uuid
from typing import Annotated, Any

from fastapi import APIRouter, File, Query, Request, Response, UploadFile, status

from src.auth import step_up
from src.auth.constants import SCANNER_APP_NAME
from src.auth.models import User
from src.dependencies import SessionDep, TokenDep
from src.models import ApiError
from src.openapi_responses import AUTHENTICATED, CONFLICT, NOT_FOUND
from src.organisations import members as org_members
from src.organisations import team
from src.organisations.models import Membership, MembershipRole
from src.pagination import PaginationDep
from src.rate_limit import limiter

from . import constants, onboarding, service
from .constants import TicketingTicketStatus
from .dependencies import TicketingAdmin, TicketingGrantAdmin
from .legacy_routes import add_retired_aliases
from .schemas import (
    TicketingEventCreate,
    TicketingEventOrganisationUpdate,
    TicketingEventPage,
    TicketingEventPublic,
    TicketingEventSummary,
    TicketingImportReport,
    TicketingMemberAccess,
    TicketingMemberAccessPage,
    TicketingMemberAccessUpdate,
    TicketingMemberAdd,
    TicketingPairingCreate,
    TicketingPairingCreated,
    TicketingPairingPublic,
    TicketingTicketPage,
    TicketingTicketPublic,
)

router = APIRouter(prefix="/ticketing/admin", tags=["ticketing-admin"])

# Each route documents only the errors it can return.
_UNAUTHENTICATED = {**AUTHENTICATED}
_FIND = {**AUTHENTICATED, **NOT_FOUND}
_FIND_OR_CONFLICT = {**AUTHENTICATED, **NOT_FOUND, **CONFLICT}


@router.post(
    "/events",
    response_model=TicketingEventPublic,
    status_code=status.HTTP_201_CREATED,
    summary=f"Create a {SCANNER_APP_NAME} event",
    description=(
        "Creates an open event with a name, a date and the time it closes at the "
        "gate. The close time must be in the future and not before the event date. "
        "Sending an `organisation_id` (not null) gives that organisation's organisers "
        "the event, so it needs a fresh step-up (403 `step_up_required`); without one "
        "it does not."
    ),
    responses=_UNAUTHENTICATED,
)
async def create_event_endpoint(
    *,
    session: SessionDep,
    admin: TicketingAdmin,
    token: TokenDep,
    body: TicketingEventCreate,
) -> Any:
    if body.organisation_id is not None:
        # ADR-0070 access rule: assigning an organisation gives its organisers the
        # event, the same as POST /events/{id}/organisation.
        await step_up.require_step_up(session, admin, token)
    event = await service.create_event(
        session,
        name=body.name,
        event_date=body.event_date,
        closes_at=service.to_naive_utc(body.closes_at),
        actor_id=admin.id,
        organisation_id=body.organisation_id,
    )
    return service.event_public(event)


@router.get(
    "/events",
    response_model=TicketingEventPage,
    summary=f"List {SCANNER_APP_NAME} events",
    description=(
        f"Every {SCANNER_APP_NAME} event, newest date first, whatever its organisation (including "
        "events with none). Organisers use the organisation route instead."
    ),
    responses=_UNAUTHENTICATED,
)
async def list_events_endpoint(
    *, session: SessionDep, _admin: TicketingAdmin, pagination: PaginationDep
) -> Any:
    return await service.list_events(
        session, organisation_id=None, page=pagination.page, size=pagination.size
    )


@router.post(
    "/events/{event_id}/organisation",
    response_model=TicketingEventPublic,
    summary=f"Set the organisation that owns a {SCANNER_APP_NAME} event",
    description=(
        "Sets or clears (null) the organisation that owns the event. Organisers of that "
        "organisation see the event at once; events with none are visible only here. "
        "Needs a fresh step-up (403 `step_up_required`)."
    ),
    responses=_FIND,
)
async def set_event_organisation_endpoint(
    *,
    session: SessionDep,
    admin: TicketingGrantAdmin,
    event_id: uuid.UUID,
    body: TicketingEventOrganisationUpdate,
) -> Any:
    event = await service.set_event_organisation(
        session,
        event_id,
        organisation_id=body.organisation_id,
        actor_id=admin.id,
    )
    return service.event_public(event)


@router.post(
    "/events/{event_id}/close",
    response_model=TicketingEventPublic,
    summary=f"Close a {SCANNER_APP_NAME} event",
    description=(
        "Closes the event: every scan answers event_closed, no new pairing is made, "
        "and no ticket is voided, restored or imported. Revoking a pairing stays "
        "allowed. Closing a closed event changes nothing."
    ),
    responses=_FIND,
)
async def close_event_endpoint(
    *, session: SessionDep, admin: TicketingAdmin, event_id: uuid.UUID
) -> Any:
    event = await service.close_event(session, event_id, actor_id=admin.id)
    return service.event_public(event)


@router.get(
    "/events/{event_id}/summary",
    response_model=TicketingEventSummary,
    summary=f"{SCANNER_APP_NAME} event summary",
    description=(
        "Issued, void, admitted and not-yet-in counts, duplicate scans refused, and "
        "admissions per gate."
    ),
    responses=_FIND,
)
async def event_summary_endpoint(
    *, session: SessionDep, _admin: TicketingAdmin, event_id: uuid.UUID
) -> Any:
    return await service.event_summary(session, event_id)


@router.post(
    "/events/{event_id}/tickets/import",
    response_model=TicketingImportReport,
    summary="Import the printer's ticket list",
    description=(
        "Uploads the printer's CSV (a number column and an optional barcode column). "
        "With dry_run (the default) it only checks the file and reports every problem "
        "with its line, plus warnings. Without dry_run it writes every row, or nothing "
        "when any row has a problem. Refused for a closed event."
    ),
    responses={
        **_FIND_OR_CONFLICT,
        413: {
            "model": ApiError,
            "description": "The file is larger than the import limit",
        },
    },
)
async def import_tickets_endpoint(
    *,
    session: SessionDep,
    admin: TicketingAdmin,
    event_id: uuid.UUID,
    file: Annotated[UploadFile, File(description="The printer's ticket list (CSV).")],
    dry_run: Annotated[
        bool, Query(description="Check only. Writes nothing when true.")
    ] = True,
    allow_number_as_barcode: Annotated[
        bool,
        Query(
            description=(
                "Accept rows with no barcode, whose barcode is then their three-digit "
                "printed number. Refused on a real import without this flag."
            )
        ),
    ] = False,
) -> Any:
    content = await file.read(constants.MAX_IMPORT_BYTES + 1)
    return await service.import_tickets(
        session,
        event_id,
        content,
        dry_run=dry_run,
        actor_id=admin.id,
        allow_number_as_barcode=allow_number_as_barcode,
    )


@router.get(
    "/events/{event_id}/tickets",
    response_model=TicketingTicketPage,
    summary=f"List {SCANNER_APP_NAME} tickets",
    description=(
        "Tickets of one event, in printed-number order (digits numerically), with "
        "optional filters. The total counts every ticket that matches. Barcode values "
        "are not returned."
    ),
    responses=_FIND,
)
async def list_tickets_endpoint(
    *,
    session: SessionDep,
    _admin: TicketingAdmin,
    event_id: uuid.UUID,
    pagination: PaginationDep,
    ticket_status: Annotated[
        TicketingTicketStatus | None,
        Query(alias="status", description="Only valid or only void tickets."),
    ] = None,
    admitted: Annotated[
        bool | None,
        Query(description="True for admitted tickets, false for those not yet in."),
    ] = None,
) -> Any:
    return await service.list_tickets(
        session,
        event_id,
        status=ticket_status,
        admitted=admitted,
        page=pagination.page,
        size=pagination.size,
    )


@router.post(
    "/tickets/{ticket_id}/void",
    response_model=TicketingTicketPublic,
    summary=f"Void a {SCANNER_APP_NAME} ticket",
    description=(
        "A void ticket is refused at the gate. An admitted ticket cannot be voided, "
        "and nothing changes after the event closes. Voiding a void ticket changes "
        "nothing."
    ),
    responses=_FIND_OR_CONFLICT,
)
async def void_ticket_endpoint(
    *, session: SessionDep, admin: TicketingAdmin, ticket_id: uuid.UUID
) -> Any:
    return await service.set_ticket_void(
        session, ticket_id, void=True, actor_id=admin.id
    )


@router.post(
    "/tickets/{ticket_id}/unvoid",
    response_model=TicketingTicketPublic,
    summary=f"Restore a void {SCANNER_APP_NAME} ticket",
    description=(
        "Makes a void ticket valid again. Refused after the event closes. A valid "
        "ticket changes nothing."
    ),
    responses=_FIND_OR_CONFLICT,
)
async def unvoid_ticket_endpoint(
    *, session: SessionDep, admin: TicketingAdmin, ticket_id: uuid.UUID
) -> Any:
    return await service.set_ticket_void(
        session, ticket_id, void=False, actor_id=admin.id
    )


@router.post(
    "/events/{event_id}/pairings",
    response_model=TicketingPairingCreated,
    status_code=status.HTTP_201_CREATED,
    summary="Create a gate pairing",
    description=(
        "Creates a pairing for one gate of one event. The response carries the secret "
        "once; it is not stored and never returned again. Expiry defaults to six hours "
        "after the event closes and may be at most a day after close. Typed printed "
        "numbers are off unless allow_typed_numbers is set. Needs a fresh step-up "
        "(403 `step_up_required`); revoking a pairing does not."
    ),
    responses=_FIND_OR_CONFLICT,
)
async def create_pairing_endpoint(
    *,
    session: SessionDep,
    admin: TicketingGrantAdmin,
    event_id: uuid.UUID,
    body: TicketingPairingCreate,
    response: Response,
) -> Any:
    response.headers["Cache-Control"] = "no-store"
    pairing, secret = await service.create_pairing(
        session,
        event_id,
        gate=body.gate,
        expires_at=(
            service.to_naive_utc(body.expires_at)
            if body.expires_at is not None
            else None
        ),
        actor_id=admin.id,
        allow_typed_numbers=body.allow_typed_numbers,
    )
    return service.pairing_created(pairing, secret)


@router.get(
    "/events/{event_id}/pairings",
    response_model=list[TicketingPairingPublic],
    summary="List gate pairings",
    description="Every pairing of one event, newest first. Secrets are never returned here.",
    responses=_FIND,
)
async def list_pairings_endpoint(
    *, session: SessionDep, _admin: TicketingAdmin, event_id: uuid.UUID
) -> Any:
    return await service.list_pairings(session, event_id)


@router.post(
    "/pairings/{pairing_id}/revoke",
    response_model=TicketingPairingPublic,
    summary="Revoke a gate pairing",
    description=(
        "Ends a pairing at once, for a lost or stolen phone. Its next scan is refused. "
        "Revoking a revoked pairing changes nothing."
    ),
    responses=_FIND,
)
async def revoke_pairing_endpoint(
    *, session: SessionDep, admin: TicketingAdmin, pairing_id: uuid.UUID
) -> Any:
    return await service.revoke_pairing(session, pairing_id, actor_id=admin.id)


# --- Organiser and gate-lead onboarding ----------------------------------------


def _member_access(
    membership: Membership,
    user: User,
    *,
    access: onboarding.TicketingAccess,
    can_sign_in: bool,
) -> TicketingMemberAccess:
    return TicketingMemberAccess(
        membership_id=membership.id,
        user_id=user.id,
        email=user.email,
        full_name=user.full_name,
        role=MembershipRole(membership.role),
        access=access,
        full_access=membership.role in onboarding.POWER_ROLES,
        can_sign_in=can_sign_in,
    )


@router.get(
    "/organisations/{organisation_id}/members",
    response_model=TicketingMemberAccessPage,
    summary=f"List an organisation's members with their {SCANNER_APP_NAME} access",
    description=(
        f"Active members of any organisation, each with the {SCANNER_APP_NAME} bundle they hold "
        "(none, gate lead or organiser), whether they hold it through an owner or "
        f"admin role, and whether their account can sign in to {SCANNER_APP_NAME} now."
    ),
    responses=_FIND,
)
@limiter.limit("30/minute")
async def list_member_access_endpoint(
    *,
    request: Request,
    response: Response,
    session: SessionDep,
    _admin: TicketingAdmin,
    organisation_id: str,
    pagination: PaginationDep,
) -> Any:
    _ = request, response
    entitled = await onboarding.organisation_entitled(session, organisation_id)
    rows, total = await org_members.list_members_of(
        session, organisation_id, pagination
    )
    bundles = await onboarding.live_bundles(session, [m.id for m, _ in rows])
    ready = await onboarding.sign_in_ready_ids(session, [u for _, u in rows])
    data = [
        _member_access(
            m,
            u,
            access=onboarding.access_of(bundles.get(m.id, set())),
            can_sign_in=u.id in ready,
        )
        for m, u in rows
    ]
    return TicketingMemberAccessPage(
        data=data,
        count=total,
        page=pagination.page,
        size=pagination.size,
        entitled=entitled,
    )


@router.put(
    "/organisations/{organisation_id}/members/{membership_id}/access",
    response_model=TicketingMemberAccess,
    summary=f"Set a member's {SCANNER_APP_NAME} access (audited)",
    description=(
        f"Sets the member's {SCANNER_APP_NAME} access to none, gate_lead or organiser, replacing "
        f"any other {SCANNER_APP_NAME} bundle, and gives or removes the ticketing-member sign-in role "
        f"in the same step. The role is removed only when the person has no other {SCANNER_APP_NAME} "
        f"access, and their {SCANNER_APP_NAME} sessions end with it. Owners and admins hold every "
        f"{SCANNER_APP_NAME} permission already: any value but none only gives them the sign-in "
        f"role, and none is refused. The organisation needs {SCANNER_APP_NAME} turned on. A reason "
        "is required and recorded with the actor and target. Needs a fresh "
        "step-up (403 `step_up_required`)."
    ),
    responses=_FIND_OR_CONFLICT,
)
@limiter.limit("30/minute")
async def set_member_access_endpoint(
    *,
    request: Request,
    response: Response,
    session: SessionDep,
    admin: TicketingGrantAdmin,
    organisation_id: str,
    membership_id: str,
    body: TicketingMemberAccessUpdate,
) -> Any:
    _ = request, response

    async def work() -> TicketingMemberAccess:
        membership, user, access, _ = await onboarding.set_access(
            session,
            admin,
            organisation_id,
            membership_id,
            body.access,
            reason=body.reason,
        )
        return _member_access(
            membership,
            user,
            access=access,
            can_sign_in=await onboarding.sign_in_ready(session, user),
        )

    return await team.run_and_commit(session, work())


@router.post(
    "/organisations/{organisation_id}/members",
    response_model=TicketingMemberAccess,
    status_code=status.HTTP_201_CREATED,
    summary=f"Add a person to a {SCANNER_APP_NAME} organisation (audited)",
    description=(
        "Adds an existing account (by user id or email) to the organisation as a plain "
        "member and gives them gate_lead or organiser access plus the ticketing-member "
        "sign-in role, in one step. An email with no account is refused with 404: the "
        "person creates a Barrels account first. 409 when already a member (use the "
        f"access route) or when the organisation does not have {SCANNER_APP_NAME} turned on. "
        "Needs a fresh step-up (403 `step_up_required`)."
    ),
    responses=_FIND_OR_CONFLICT,
)
@limiter.limit("30/minute")
async def add_member_endpoint(
    *,
    request: Request,
    response: Response,
    session: SessionDep,
    admin: TicketingGrantAdmin,
    organisation_id: str,
    body: TicketingMemberAdd,
) -> Any:
    _ = request, response

    async def work() -> TicketingMemberAccess:
        membership, user, access, _ = await onboarding.add_member(
            session,
            admin,
            organisation_id,
            user_id=body.user_id,
            email=body.email,
            access=body.access,
            reason=body.reason,
        )
        return _member_access(
            membership,
            user,
            access=access,
            can_sign_in=await onboarding.sign_in_ready(session, user),
        )

    return await team.run_and_commit(session, work())


add_retired_aliases(router)
