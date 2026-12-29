"""Aviation met organisation settings (#4115, ADR-0025 zone ``org``).

Reading needs ``aviationmet.warnings.read``; changing needs its own key,
``aviationmet.settings.manage``. No superuser bypass.
"""

from typing import Annotated, Any

from fastapi import APIRouter, Depends

from src.dependencies import SessionDep
from src.openapi_responses import AUTHENTICATED, BAD_REQUEST, CONFLICT, NOT_FOUND
from src.organisations.dependencies import OrgContext, require_org_permission

from . import service
from .schemas import AviationSettingsPublic, AviationSettingsUpdate

router = APIRouter()

Reader = Annotated[
    OrgContext, Depends(require_org_permission("aviationmet.warnings.read"))
]
SettingsManager = Annotated[
    OrgContext, Depends(require_org_permission("aviationmet.settings.manage"))
]
ERRORS = {**AUTHENTICATED, **BAD_REQUEST, **NOT_FOUND}


@router.get(
    "/org/settings",
    response_model=AviationSettingsPublic,
    summary="Aviation met settings",
    description=(
        "`require_second_person` is off by default: a forecaster may check and "
        "issue their own work, and the record still names who did each step. "
        "`taf_issue_time` says when a routine TAF goes out: two hours before its "
        "validity, one hour, or `undecided`, when both are accepted. `shift_duties` "
        "are the forecasts each Met Office shift owes; null means the usual ones."
    ),
    operation_id="aviationmetGetSettings",
    responses=ERRORS,
)
async def get_settings(*, session: SessionDep, org: Reader) -> Any:
    return await service.get_settings(session, org.organisation_id)


@router.put(
    "/org/settings",
    response_model=AviationSettingsPublic,
    summary="Change aviation met settings",
    description=(
        "Turn the second-person rule on (the drafter never checks and the checker "
        "never issues, for warnings and TAFs) or off, or set when routine TAFs go "
        "out or which forecasts each shift owes. What is left out stays as it is. Needs "
        "`aviationmet.settings.manage`; the change is in the organisation history."
    ),
    operation_id="aviationmetUpdateSettings",
    responses={**ERRORS, **CONFLICT},
)
async def update_settings(
    *, session: SessionDep, org: SettingsManager, payload: AviationSettingsUpdate
) -> Any:
    row = await service.update_settings(
        session,
        organisation_id=org.organisation_id,
        changes=payload,
        actor=org.user,
    )
    await session.commit()
    return row
