"""Redeem a Scan grant link: /api/v1/events/me/scan-grants (ADR-0025 me zone).

The caller is a signed-in Barrels account (ADR-0086); the link only selects the
job. The account must hold the door key in the job's organisation."""

import uuid
from typing import Any

from fastapi import APIRouter

from src.dependencies import OwnAccountAnyUser, SessionDep
from src.models import ApiError
from src.openapi_responses import AUTHENTICATED, BAD_REQUEST, ResponseMap

from . import scan_schemas
from .service import scan_jobs, scan_sync

router = APIRouter(prefix="/events/me", tags=["events"])

GONE: ResponseMap = {
    410: {
        "model": ApiError,
        "description": "The link is unknown or expired (code SCAN_GRANT_GONE), or was already used (code SCAN_GRANT_USED)",
    }
}

ENDED: ResponseMap = {
    410: {
        "model": ApiError,
        "description": "The Scan job has ended; clear the list from the device",
    }
}


@router.post(
    "/scan-grants/redeem",
    response_model=scan_schemas.ScanJobOpened,
    summary="Open a Scan job with a grant link",
    description=(
        "Redeems a single-use grant link and returns the job with its own "
        "verification key. A second redeem of the same link answers 410 with code "
        "SCAN_GRANT_USED; an unknown or expired link answers 410 with code "
        "SCAN_GRANT_GONE. A refusal of the account answers 403 with code "
        "SCAN_WRONG_ORGANISATION, SCAN_NO_DOOR_ROLE or SCAN_ORGANISATION_UNAVAILABLE."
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


@router.post(
    "/scan-jobs/{job_id}/ticket-list",
    response_model=scan_schemas.ScanTicketList,
    summary="Download the signed ticket list for a Scan job",
    description=(
        "Codes and signed tokens of the event's valid tickets, with whether each "
        "is already admitted. No names or contact details. The caller must still "
        "hold the door key; an ended job answers 410 and the device clears its list. "
        "POST so the list is never cached by a proxy."
    ),
    operation_id="eventsScanTicketList",
    responses={**AUTHENTICATED, **ENDED},
)
async def scan_ticket_list(
    *, session: SessionDep, current_user: OwnAccountAnyUser, job_id: uuid.UUID
) -> Any:
    return await scan_sync.ticket_list(session, job_id=job_id, user_id=current_user.id)


@router.post(
    "/scan-jobs/{job_id}/scans",
    response_model=scan_schemas.ScanSyncResult,
    summary="Sync queued scans to the door ledger",
    description=(
        "Each scan is checked again on the server. The first to reach the ledger "
        "is admitted; another scan of the same ticket answers duplicate with the "
        "first admission time. Up to 500 scans per call; an ended job answers 410."
    ),
    operation_id="eventsScanSync",
    responses={**AUTHENTICATED, **ENDED},
)
async def sync_scans(
    *,
    session: SessionDep,
    current_user: OwnAccountAnyUser,
    job_id: uuid.UUID,
    body: scan_schemas.ScanSyncRequest,
) -> Any:
    return await scan_sync.sync_scans(
        session, job_id=job_id, user_id=current_user.id, body=body
    )
