"""Redeem a Scan grant link: /api/v1/events/me/scan-grants (ADR-0025 me zone).

The caller is a signed-in Barrels account (ADR-0086); the link only selects the
job. The account must hold the door key in the job's organisation."""

from typing import Any

from fastapi import APIRouter

from src.dependencies import OwnAccountAnyUser, SessionDep
from src.models import ApiError
from src.openapi_responses import AUTHENTICATED, BAD_REQUEST, ResponseMap

from . import scan_schemas
from .service import scan_jobs

router = APIRouter(prefix="/events/me", tags=["events"])

GONE: ResponseMap = {
    410: {
        "model": ApiError,
        "description": "The link is unknown, expired or already used",
    }
}


@router.post(
    "/scan-grants/redeem",
    response_model=scan_schemas.ScanJobOpened,
    summary="Open a Scan job with a grant link",
    description=(
        "Redeems a single-use grant link and returns the job with its own "
        "verification key. A second redeem of the same link answers 410."
    ),
    operation_id="eventsRedeemScanGrant",
    responses={**AUTHENTICATED, **BAD_REQUEST, **GONE},
)
async def redeem_scan_grant(
    *,
    session: SessionDep,
    current_user: OwnAccountAnyUser,
    body: scan_schemas.ScanGrantRedeem,
) -> Any:
    return await scan_jobs.redeem_grant(
        session, token=body.token, user_id=current_user.id
    )
