"""Forecast verification routes (#4102, ADR-0025 zone ``org``).

Acts for the organisation named in ``X-Barrels-Organisation``; the organisation
needs the ``gaa-admin`` entitlement and the caller the key
``gaa-admin.forecast-verification.read``. No superuser bypass. Read only.
"""

from datetime import timedelta
from typing import Annotated

from fastapi import APIRouter, Depends, Query

from src.dependencies import SessionDep
from src.openapi_responses import AUTHENTICATED
from src.organisations.dependencies import OrgContext, require_org_permission

from . import service
from .schemas import ForecastVerification

router = APIRouter(prefix="/forecast-verification", tags=["forecast-verification"])

Reader = Annotated[
    OrgContext, Depends(require_org_permission("gaa-admin.forecast-verification.read"))
]


@router.get(
    "/org/mbia",
    response_model=ForecastVerification,
    summary="Forecast scores at MBIA",
    description=(
        "Daily scores of the published forecast against the approved eRegister "
        "record at MBIA (78958), newest day first, with a summary over the same "
        "days: mean absolute error of the maximum and minimum temperature, and "
        "the rain hit rate, false alarm ratio and critical success index. The "
        "window ends yesterday (Grenada). A rate is null when nothing was scored."
    ),
    operation_id="forecastVerificationOrgMbia",
    responses=AUTHENTICATED,
)
async def mbia_verification(
    *,
    session: SessionDep,
    _org: Reader,
    days: Annotated[
        int,
        Query(
            ge=1,
            le=service.MAX_DAYS,
            description="How many days to read, ending yesterday",
        ),
    ] = service.DEFAULT_DAYS,
) -> ForecastVerification:
    yesterday = service.grenada_today() - timedelta(days=1)
    return await service.verification(session, end=yesterday, days=days)
