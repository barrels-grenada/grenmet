"""Approvals inbox route (issue #4445, ADR-0025 zone org).

Acts for the organisation named in X-Barrels-Organisation; the caller must be
an active member. The route holds no key of its own: each source applies the
key of its product (aviationmet.tafs.check, aviationmet.warnings.check,
cap.alert.approve), so a caller sees only the kinds they may approve.
"""

from typing import Annotated

from fastapi import APIRouter, Depends, Query

from src.dependencies import SessionDep
from src.openapi_responses import AUTHENTICATED
from src.organisations.dependencies import OrgContext, get_org_context

from . import service
from .schemas import PendingApprovalList

router = APIRouter(prefix="/approvals", tags=["approvals"])

Member = Annotated[OrgContext, Depends(get_org_context)]


@router.get(
    "/org/pending",
    response_model=PendingApprovalList,
    summary="Drafts awaiting my approval",
    description=(
        "Drafts that wait for a second forecaster and that the caller may approve: "
        "TAF and aerodrome or wind-shear warning drafts, and CAP alerts submitted "
        "for approval. The caller's own drafts are left out. Each kind appears "
        "only when the caller holds its approval key. Newest first."
    ),
    operation_id="approvalsListPending",
    responses={**AUTHENTICATED},
)
async def list_pending(
    *,
    session: SessionDep,
    org: Member,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
) -> PendingApprovalList:
    return await service.list_pending(session, org, limit=limit)
