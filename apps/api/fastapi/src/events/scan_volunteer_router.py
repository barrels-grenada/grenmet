"""Volunteer Scan session: /api/v1/events/scan-volunteer (#4003).

The volunteer has no Barrels account. The invite secret and a random device id travel
in headers (never a URL), and this is the only route that accepts them. Every call
re-reads the invite, so a revoke shows on the device's next call."""

from typing import Annotated, Any

from fastapi import APIRouter, Header, Request

from src.dependencies import SessionDep
from src.exceptions import AppException
from src.models import ApiError
from src.openapi_responses import UNAUTHENTICATED, RateLimitedBody
from src.rate_limit import limiter

from . import scan_schemas
from .service import scan_volunteer_sync, scan_volunteers

router = APIRouter(prefix="/events/scan-volunteer", tags=["events"])

RESPONSES = {
    **UNAUTHENTICATED,
    403: {"model": ApiError, "description": "The link is open on another device"},
    410: {
        "model": ApiError,
        "description": "The link is unknown, expired, revoked or its event ended",
    },
    429: {"model": RateLimitedBody, "description": "Rate limit exceeded"},
}


class MissingVolunteerCredential(AppException):
    def __init__(self) -> None:
        super().__init__("Open the invite link on this device.", 401)


@router.post(
    "/open",
    response_model=scan_schemas.VolunteerSession,
    summary="Open or re-open a volunteer's Scan job",
    description=(
        "Header X-Scan-Invite carries the link secret and X-Scan-Device a random id "
        "the phone made. The first device binds the link; another device is refused "
        "with 403. Call again to sync: a revoked or ended link answers 410. The Scan "
        "app calls it from the browser, so both headers are allowed by CORS."
    ),
    operation_id="eventsOpenScanVolunteer",
    responses=RESPONSES,
)
@limiter.limit("60/minute")
async def open_volunteer_session(
    *,
    request: Request,
    session: SessionDep,
    invite: Annotated[str | None, Header(alias="X-Scan-Invite")] = None,
    device: Annotated[str | None, Header(alias="X-Scan-Device")] = None,
) -> Any:
    _ = request
    invite, device = _credential(invite, device)
    return await scan_volunteers.open_session(session, token=invite, device_id=device)


def _credential(invite: str | None, device: str | None) -> tuple[str, str]:
    if not invite or not device or not 16 <= len(device) <= 128:
        raise MissingVolunteerCredential()
    return invite, device


@router.post(
    "/ticket-list",
    response_model=scan_schemas.ScanTicketList,
    summary="Download a volunteer's signed ticket list",
    description=(
        "Codes and tokens signed under the volunteer's own key, with whether each "
        "is admitted. No names. Needs the headers of /open and the device that "
        "opened the link; revoked or expired answers 410, another device 403."
    ),
    operation_id="eventsVolunteerTicketList",
    responses=RESPONSES,
)
@limiter.limit("60/minute")
async def volunteer_ticket_list(
    *,
    request: Request,
    session: SessionDep,
    invite: Annotated[str | None, Header(alias="X-Scan-Invite")] = None,
    device: Annotated[str | None, Header(alias="X-Scan-Device")] = None,
) -> Any:
    _ = request
    invite, device = _credential(invite, device)
    return await scan_volunteer_sync.ticket_list(
        session, token=invite, device_id=device
    )


@router.post(
    "/scans",
    response_model=scan_schemas.ScanSyncResult,
    summary="Sync a volunteer's queued scans to the door ledger",
    description=(
        "As the staff sync (same ledger and outcomes), authenticated by the invite "
        "headers. A revoked or expired link answers 410 and the device clears its "
        "list; a scan that meets a revoke mid-call is refused access_ended."
    ),
    operation_id="eventsVolunteerScanSync",
    responses=RESPONSES,
)
@limiter.limit("120/minute")
async def volunteer_sync_scans(
    *,
    request: Request,
    session: SessionDep,
    body: scan_schemas.ScanSyncRequest,
    invite: Annotated[str | None, Header(alias="X-Scan-Invite")] = None,
    device: Annotated[str | None, Header(alias="X-Scan-Device")] = None,
) -> Any:
    _ = request
    invite, device = _credential(invite, device)
    return await scan_volunteer_sync.sync_scans(
        session, token=invite, device_id=device, body=body
    )


@router.post(
    "/guest-search",
    response_model=scan_schemas.GuestSearchResponse,
    summary="Find a guest by name for a volunteer",
    description=(
        "Up to 10 valid tickets of the volunteer's event whose holder name contains "
        "the query (at least 3 characters). Each result is a short name, the code, "
        "a token and the admitted flag: no phone, email, tier or order. POST so the "
        "name is never in a URL or log."
    ),
    operation_id="eventsVolunteerGuestSearch",
    responses=RESPONSES,
)
@limiter.limit("30/minute")
async def volunteer_guest_search(
    *,
    request: Request,
    session: SessionDep,
    body: scan_schemas.GuestSearchRequest,
    invite: Annotated[str | None, Header(alias="X-Scan-Invite")] = None,
    device: Annotated[str | None, Header(alias="X-Scan-Device")] = None,
) -> Any:
    _ = request
    invite, device = _credential(invite, device)
    return await scan_volunteer_sync.search_guests(
        session, token=invite, device_id=device, query=body.query
    )
