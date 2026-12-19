"""Approvals inbox route (issue #4445, ADR-0025 zone org).

Acts for the organisation named in X-Barrels-Organisation. The caller needs one
of aviationmet.tafs.check, aviationmet.warnings.check (organisation keys) or
cap.alert.approve with cap.alert.read (staff keys), else 403; each source then
lists only the kinds the caller holds.
"""

from typing import Annotated

from fastapi import APIRouter, Depends, Query

from src.auth.policy import has_permission
from src.dependencies import SessionDep
from src.openapi_responses import AUTHENTICATED
from src.organisations import grants
from src.organisations.dependencies import OrgContext, get_org_context
from src.organisations.exceptions import OrganisationPermissionError

from . import service
from .schemas import PendingApprovalList

router = APIRouter(prefix="/approvals", tags=["approvals"])

#: The keys that admit a caller; each source still filters to the kinds the caller holds.
TAF_CHECK = "aviationmet.tafs.check"
WARNING_CHECK = "aviationmet.warnings.check"
CAP_APPROVE = "cap.alert.approve"
CAP_READ = "cap.alert.read"


async def require_approver(
    session: SessionDep, org: Annotated[OrgContext, Depends(get_org_context)]
) -> OrgContext:
    """403 unless the caller may approve at least one kind in this organisation."""
    for key in (TAF_CHECK, WARNING_CHECK):
        if await grants.has_org_permission(
            session, membership=org.membership, permission_key=key
        ):
            return org
    if has_permission(current_user=org.user, permission_key=CAP_APPROVE) and (
        has_permission(current_user=org.user, permission_key=CAP_READ)
    ):
        return org
    raise OrganisationPermissionError


Member = Annotated[OrgContext, Depends(require_approver)]


@router.get(
    "/org/pending",
    response_model=PendingApprovalList,
    summary="Drafts awaiting my approval",
    description=(
        "Drafts that wait for a second forecaster and that the caller may approve: "
        "TAF and aerodrome or wind-shear warning drafts, and CAP alerts submitted "
        "for approval. The caller's own drafts are left out. Each kind appears "
        "only when the caller holds its approval key. A caller holding none of "
        "aviationmet.tafs.check, aviationmet.warnings.check or cap.alert.approve "
        "with cap.alert.read gets 403. Newest first."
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
