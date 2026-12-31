"""Printix organiser routes (ADR-0060 organiser amendment, ADR-0025 zone ``org``).

Acts for the organisation named in ``X-Barrels-Organisation``. Every route needs an
organisation member signed in to the ``printix`` app, with an enrolled authenticator and
a session that passed it, holding the one key the route names (decision 3):

- ``ticketing.events.manage``: create and close an event, import the ticket list, list
  tickets, void and restore a ticket;
- ``ticketing.gates.manage``: create, list and revoke gate pairings (the QR code);
- either key: list the events and read an event's summary.

Every event, ticket and pairing is looked up through its event's organisation in SQL,
so another organisation's record, or one with no organisation, is 404. No superuser
bypass. Writes record the organiser as the actor. Each route has a per-user limit.
"""

import uuid
from typing import Annotated, Any

from fastapi import APIRouter, File, Query, Response, UploadFile, status
from fastapi.responses import StreamingResponse

from src.auth.constants import SCANNER_APP_NAME
from src.dependencies import SessionDep
from src.models import ApiError
from src.openapi_responses import AUTHENTICATED, BAD_REQUEST, CONFLICT, NOT_FOUND
from src.organisations import grants as organisation_grants
from src.pagination import MAX_PAGE, PaginationDep
from src.streaming import release_before_streaming

from . import analytics, constants, export_slots, scan_exports, service
from .constants import TicketingTicketStatus
from .dependencies import (
    TicketingOrgEventExporter,
    TicketingOrgEventReader,
    TicketingOrgEventsReadAccess,
    TicketingOrgEventsWriteAccess,
    TicketingOrgGatesReadAccess,
    TicketingOrgGatesWriteAccess,
)
from .exceptions import TicketingTypedNumbersNotAllowed
from .legacy_routes import add_retired_aliases
from .schemas import (
    TicketingEventAnalytics,
    TicketingEventPage,
    TicketingEventPublic,
    TicketingEventSummary,
    TicketingImportReport,
    TicketingOrgEventCreate,
    TicketingPairingCreate,
    TicketingPairingCreated,
    TicketingPairingPublic,
    TicketingScanExportPublic,
    TicketingScanPage,
    TicketingTicketPage,
    TicketingTicketPublic,
)

router = APIRouter(prefix="/ticketing/org", tags=["ticketing-org"])

# Each route documents only the errors it can return. A missing header is 400, a
# non-member or another organisation's record 404, a missing key or authenticator 403,
# a conflict (closed event, admitted ticket) 409, and the per-user limit 429.
_ORGANISER = {**AUTHENTICATED, **BAD_REQUEST}
_FIND = {**AUTHENTICATED, **BAD_REQUEST, **NOT_FOUND}
_FIND_OR_CONFLICT = {**_FIND, **CONFLICT}
_IMPORT = {
    **_FIND_OR_CONFLICT,
    413: {"model": ApiError, "description": "The file is larger than the import limit"},
}


# --- Reads ------------------------------------------------------------------


@router.get(
    "/events",
    response_model=TicketingEventPage,
    summary=f"List my organisation's {SCANNER_APP_NAME} events",
    description=(
        "The events of the organisation named in X-Barrels-Organisation, newest date "
        "first. Needs ticketing.events.manage or ticketing.gates.manage, the printix app "
        "and an authenticator session. Events with no organisation are not listed."
    ),
    responses=_ORGANISER,
)
async def list_org_events_endpoint(
    *,
    session: SessionDep,
    context: TicketingOrgEventReader,
    pagination: PaginationDep,
) -> Any:
    return await service.list_events(
        session,
        organisation_id=context.organisation_id,
        page=pagination.page,
        size=pagination.size,
    )


@router.get(
    "/events/{event_id}/summary",
    response_model=TicketingEventSummary,
    summary=f"{SCANNER_APP_NAME} event summary for my organisation",
    description=(
        "The same summary as the administrator route, for an event of the organisation "
        "named in X-Barrels-Organisation. Needs ticketing.events.manage or "
        "ticketing.gates.manage. Another organisation's event, or one with none, is 404."
    ),
    responses=_FIND,
)
async def org_event_summary_endpoint(
    *,
    session: SessionDep,
    context: TicketingOrgEventReader,
    event_id: uuid.UUID,
) -> Any:
    return await service.event_summary(
        session, event_id, organisation_id=context.organisation_id
    )


@router.get(
    "/events/{event_id}/analytics",
    response_model=TicketingEventAnalytics,
    summary="Live analytics and report for my organisation's event",
    description=(
        "Arrivals per five minutes, the entry rate over the last ten minutes, the "
        "busiest periods, each gate's admitted and refused scans, typed share and last "
        "scan time, refusals by reason, offline syncs and conflicts, totals and the "
        "no-show rate. Times follow America/Grenada. No barcode is ever returned. "
        "Needs ticketing.events.manage or ticketing.gates.manage. Another organisation's "
        "event, or one with none, is 404."
    ),
    responses=_FIND,
)
async def org_event_analytics_endpoint(
    *,
    session: SessionDep,
    context: TicketingOrgEventReader,
    event_id: uuid.UUID,
    response: Response,
) -> Any:
    response.headers["Cache-Control"] = "no-store"
    return await analytics.event_analytics(
        session, event_id, organisation_id=context.organisation_id
    )


@router.get(
    "/events/{event_id}/scans",
    response_model=TicketingScanPage,
    summary="Recent scans of my organisation's event",
    description=(
        "Scans of one event, newest first, 20 a page by default and at most 100. Each "
        "has the time, gate, printed number (empty when no ticket matched), outcome, "
        "whether it was typed and whether it was synced late. The scanned barcode is "
        "never returned. Needs ticketing.events.manage or ticketing.gates.manage."
    ),
    responses=_FIND,
)
async def list_org_scans_endpoint(
    *,
    session: SessionDep,
    context: TicketingOrgEventReader,
    event_id: uuid.UUID,
    response: Response,
    page: Annotated[
        int, Query(ge=1, le=MAX_PAGE, description="Page number (1-indexed)")
    ] = 1,
    size: Annotated[int, Query(ge=1, le=100, description="Scans per page")] = 20,
) -> Any:
    response.headers["Cache-Control"] = "no-store"
    return await analytics.list_scans(
        session,
        event_id,
        page=page,
        size=size,
        organisation_id=context.organisation_id,
    )


@router.get(
    "/events/{event_id}/scans/export",
    response_class=StreamingResponse,
    summary="Download the scan log of my organisation's event as CSV",
    description=(
        "Every scan, oldest first: time (Grenada clock), gate, printed number, outcome, "
        "entry (scanned or typed) and offline. Printed numbers only, never barcodes. "
        "Cells that start with =, +, - or @ (also after spaces) get a leading apostrophe. "
        "The last line is `# end,<rows> rows`: a file without it was cut short. Streamed, "
        "Cache-Control no-store, at most six downloads a minute. Needs "
        "ticketing.events.manage or ticketing.gates.manage."
    ),
    responses={
        **_FIND,
        413: {
            "model": ApiError,
            "description": "The event has more scans than one download holds",
        },
        200: {
            "description": "The scan log",
            "content": {"text/csv": {"schema": {"type": "string"}}},
        },
    },
)
async def export_org_scans_endpoint(
    *,
    session: SessionDep,
    context: TicketingOrgEventExporter,
    event_id: uuid.UUID,
) -> StreamingResponse:
    event = await service.get_event(
        session, event_id, organisation_id=context.organisation_id
    )
    await analytics.prepare_export(session, event.id)
    scans_of = event.id
    filename = analytics.export_filename(event.id, event.event_date)
    organiser = context.user.id
    # The export reads its batches on sessions of its own (#2700).
    await release_before_streaming(session)
    place = await export_slots.take(organiser)
    try:
        return export_slots.ScansExport(
            analytics.stream_scans_csv(scans_of),
            event_id=scans_of,
            user_id=organiser,
            place=place,
            media_type="text/csv; charset=utf-8",
            headers={
                "Cache-Control": "no-store",
                "X-Content-Type-Options": "nosniff",
                "Content-Disposition": f'attachment; filename="{filename}"',
            },
        )
    except BaseException:
        # Nothing will send this download, so its place is free again at once.
        await export_slots.give_back(organiser, place)
        raise


_EXPORT_JOB = {
    **_FIND,
    413: {
        "model": ApiError,
        "description": "The event has more scans than one export holds",
    },
    429: {"model": ApiError, "description": "Too many exports waiting at once"},
    503: {"model": ApiError, "description": "Large exports are not configured"},
}


@router.post(
    "/events/{event_id}/scans/exports",
    status_code=status.HTTP_202_ACCEPTED,
    response_model=TicketingScanExportPublic,
    summary="Start a background export of my organisation's event scans",
    description=(
        "For events too large to download in one request (the edge cuts a response "
        "after about two minutes). Queues a job in the worker that builds the same CSV "
        "as the download route, then answer with the export. Poll "
        "`GET /events/{event_id}/scans/exports/{export_id}` until it is ready, then "
        "use its short-lived link. An export already waiting for this event is "
        "returned instead of a second. At most two waiting per organiser (429). Needs "
        "ticketing.events.manage or ticketing.gates.manage."
    ),
    responses=_EXPORT_JOB,
)
async def request_org_scans_export_endpoint(
    *,
    session: SessionDep,
    context: TicketingOrgEventExporter,
    event_id: uuid.UUID,
    response: Response,
) -> TicketingScanExportPublic:
    event = await service.get_event(
        session, event_id, organisation_id=context.organisation_id
    )
    export = await scan_exports.request_export(
        session,
        event=event,
        organisation_id=context.organisation_id,
        user_id=context.user.id,
    )
    response.headers["Cache-Control"] = "no-store"
    return scan_exports.export_view(export, event)


@router.get(
    "/events/{event_id}/scans/exports/{export_id}",
    response_model=TicketingScanExportPublic,
    summary="Read a background scans export and get its download link",
    description=(
        "The status of an export started for my organisation's event. When it is "
        "ready, `download_url` is a link that works for `download_url_expires_in` "
        "seconds (at most five minutes); each call makes a new one. The file is "
        "deleted an hour after it is built, then the status is `expired`. Another "
        "organisation's export is 404. Cache-Control no-store."
    ),
    responses=_FIND,
)
async def read_org_scans_export_endpoint(
    *,
    session: SessionDep,
    context: TicketingOrgEventExporter,
    event_id: uuid.UUID,
    export_id: uuid.UUID,
    response: Response,
) -> TicketingScanExportPublic:
    event = await service.get_event(
        session, event_id, organisation_id=context.organisation_id
    )
    export = await scan_exports.get_export(
        session,
        export_id=export_id,
        event_id=event.id,
        organisation_id=context.organisation_id,
    )
    response.headers["Cache-Control"] = "no-store"
    return scan_exports.export_view(export, event)


@router.get(
    "/events/{event_id}/tickets",
    response_model=TicketingTicketPage,
    summary="List tickets of my organisation's event",
    description=(
        "Tickets of one event in printed-number order, with the same filters as the "
        "administrator route. Barcode values are never returned. Needs ticketing.events.manage."
    ),
    responses=_FIND,
)
async def list_org_tickets_endpoint(
    *,
    session: SessionDep,
    context: TicketingOrgEventsReadAccess,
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
        organisation_id=context.organisation_id,
    )


@router.get(
    "/events/{event_id}/pairings",
    response_model=list[TicketingPairingPublic],
    summary="List gate QR codes of my organisation's event",
    description=(
        "Every gate pairing of one event, newest first. Secrets are never returned here; "
        "the secret is shown once, when the code is made. Needs ticketing.gates.manage."
    ),
    responses=_FIND,
)
async def list_org_pairings_endpoint(
    *,
    session: SessionDep,
    context: TicketingOrgGatesReadAccess,
    event_id: uuid.UUID,
) -> Any:
    return await service.list_pairings(
        session, event_id, organisation_id=context.organisation_id
    )


# --- Event writes (ticketing.events.manage) ------------------------------------


@router.post(
    "/events",
    response_model=TicketingEventPublic,
    status_code=status.HTTP_201_CREATED,
    summary=f"Create a {SCANNER_APP_NAME} event for my organisation",
    description=(
        "Creates an open event owned by the organisation named in X-Barrels-Organisation "
        "(never taken from the body). The close time must be in the future and not before "
        "the event date. Needs ticketing.events.manage."
    ),
    responses=_ORGANISER,
)
async def create_org_event_endpoint(
    *,
    session: SessionDep,
    context: TicketingOrgEventsWriteAccess,
    body: TicketingOrgEventCreate,
) -> Any:
    event = await service.create_event(
        session,
        name=body.name,
        event_date=body.event_date,
        closes_at=service.to_naive_utc(body.closes_at),
        actor_id=context.user.id,
        organisation_id=context.organisation_id,
    )
    return service.event_public(event)


@router.post(
    "/events/{event_id}/close",
    response_model=TicketingEventPublic,
    summary=f"Close my organisation's {SCANNER_APP_NAME} event",
    description=(
        "Closes the event: every scan answers event_closed and no ticket is voided, restored "
        "or imported. Revoking a pairing stays allowed. Needs ticketing.events.manage."
    ),
    responses=_FIND,
)
async def close_org_event_endpoint(
    *, session: SessionDep, context: TicketingOrgEventsWriteAccess, event_id: uuid.UUID
) -> Any:
    event = await service.close_event(
        session,
        event_id,
        actor_id=context.user.id,
        organisation_id=context.organisation_id,
    )
    return service.event_public(event)


@router.post(
    "/events/{event_id}/tickets/import",
    response_model=TicketingImportReport,
    summary="Import the printer's ticket list for my organisation's event",
    description=(
        "Uploads the printer's CSV (a number column and an optional barcode column). With "
        "dry_run (the default) it writes nothing and reports every problem with its line, "
        "plus the number of barcodes shorter than 12 characters and of barcodes equal to "
        "their printed number (offline scanning stays off while either is above zero). "
        "Without dry_run it writes every row, or nothing when any row has a problem. "
        "Needs ticketing.events.manage."
    ),
    responses=_IMPORT,
)
async def import_org_tickets_endpoint(
    *,
    session: SessionDep,
    context: TicketingOrgEventsWriteAccess,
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
        actor_id=context.user.id,
        allow_number_as_barcode=allow_number_as_barcode,
        organisation_id=context.organisation_id,
    )


@router.post(
    "/tickets/{ticket_id}/void",
    response_model=TicketingTicketPublic,
    summary="Void a ticket of my organisation's event",
    description=(
        "A void ticket is refused at the gate. An admitted ticket cannot be voided, and "
        "nothing changes after the event closes. Needs ticketing.events.manage."
    ),
    responses=_FIND_OR_CONFLICT,
)
async def void_org_ticket_endpoint(
    *, session: SessionDep, context: TicketingOrgEventsWriteAccess, ticket_id: uuid.UUID
) -> Any:
    return await service.set_ticket_void(
        session,
        ticket_id,
        void=True,
        actor_id=context.user.id,
        organisation_id=context.organisation_id,
    )


@router.post(
    "/tickets/{ticket_id}/unvoid",
    response_model=TicketingTicketPublic,
    summary="Restore a void ticket of my organisation's event",
    description=(
        "Makes a void ticket valid again. Refused after the event closes. Needs "
        "ticketing.events.manage."
    ),
    responses=_FIND_OR_CONFLICT,
)
async def unvoid_org_ticket_endpoint(
    *, session: SessionDep, context: TicketingOrgEventsWriteAccess, ticket_id: uuid.UUID
) -> Any:
    return await service.set_ticket_void(
        session,
        ticket_id,
        void=False,
        actor_id=context.user.id,
        organisation_id=context.organisation_id,
    )


# --- Gate QR codes (ticketing.gates.manage) -------------------------------------


@router.post(
    "/events/{event_id}/pairings",
    response_model=TicketingPairingCreated,
    status_code=status.HTTP_201_CREATED,
    summary="Make a gate QR code for my organisation's event",
    description=(
        "Makes a pairing for one gate of the event. The response carries the secret once, "
        "for the QR code on the organiser's screen; it is never stored or returned again. "
        "Expiry defaults to six hours after the event closes and may be at most a day after "
        "close. Typed printed numbers are off unless allow_typed_numbers is set. Needs "
        "ticketing.gates.manage."
    ),
    responses=_FIND_OR_CONFLICT,
)
async def create_org_pairing_endpoint(
    *,
    session: SessionDep,
    context: TicketingOrgGatesWriteAccess,
    event_id: uuid.UUID,
    body: TicketingPairingCreate,
    response: Response,
) -> Any:
    # Typed printed numbers widen what a gate admits, so only an organiser may turn them on.
    if body.allow_typed_numbers and not await organisation_grants.has_org_permission(
        session,
        membership=context.membership,
        permission_key=constants.EVENTS_MANAGE_KEY,
    ):
        raise TicketingTypedNumbersNotAllowed()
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
        actor_id=context.user.id,
        allow_typed_numbers=body.allow_typed_numbers,
        organisation_id=context.organisation_id,
    )
    return service.pairing_created(pairing, secret)


@router.post(
    "/pairings/{pairing_id}/revoke",
    response_model=TicketingPairingPublic,
    summary="Cancel a gate QR code of my organisation",
    description=(
        "Ends a pairing at once. Its next scan is refused. Revoking a revoked pairing changes "
        "nothing. Needs ticketing.gates.manage."
    ),
    responses=_FIND,
)
async def revoke_org_pairing_endpoint(
    *, session: SessionDep, context: TicketingOrgGatesWriteAccess, pairing_id: uuid.UUID
) -> Any:
    return await service.revoke_pairing(
        session,
        pairing_id,
        actor_id=context.user.id,
        organisation_id=context.organisation_id,
    )


add_retired_aliases(router)
