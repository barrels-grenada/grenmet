"""Ops picture route (ADR-0079 decision 4, ADR-0025 zone ``org``).

Acts for the organisation named in ``X-Barrels-Organisation``; the organisation
needs the ``opspicture`` entitlement and the caller ``opspicture.read``. No
superuser bypass. Read only: the picture changes through events.
"""

from typing import Annotated

from fastapi import APIRouter, Depends

from src.dependencies import SessionDep
from src.openapi_responses import AUTHENTICATED
from src.organisations.dependencies import OrgContext, require_org_permission

from . import service
from .schemas import OpsPicture

router = APIRouter(prefix="/opspicture", tags=["opspicture"])

Reader = Annotated[OrgContext, Depends(require_org_permission("opspicture.read"))]


@router.get(
    "/org/picture",
    response_model=OpsPicture,
    summary="Current operations picture",
    description=(
        "Every section of the organisation's operations picture in one call: "
        "the active aerodrome and wind-shear warnings, open incidents and the "
        "ops log. A section whose product the organisation has not switched on, "
        "or whose source module's read permission the caller lacks (the ops "
        "log), is returned empty with enabled false."
    ),
    operation_id="opspictureGetPicture",
    responses={**AUTHENTICATED},
)
async def get_picture(*, session: SessionDep, context: Reader) -> OpsPicture:
    return await service.read_picture(
        session, context.organisation_id, context.membership
    )
