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
from .service import scan_volunteers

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
    if not invite or not device or not 16 <= len(device) <= 128:
        raise MissingVolunteerCredential()
    return await scan_volunteers.open_session(session, token=invite, device_id=device)
