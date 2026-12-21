import uuid

from fastapi import APIRouter

from src.cap import profile_draft
from src.cap.schemas import CapAlertPublic
from src.dependencies import CurrentUser, SessionDep
from src.hazard_library.schemas import CapProfileDraftRequest
from src.openapi_responses import AUTHENTICATED, NOT_FOUND

# Same prefix and tag as the profile routes in src/hazard_profiles/router.py, so
# the path stays /api/v1/cap/hazard-profiles/{profile_id}/draft.
router = APIRouter(prefix="/hazard-profiles", tags=["cap"])


@router.post(
    "/{profile_id}/draft",
    response_model=CapAlertPublic,
    status_code=201,
    summary="Draft an alert from a CAP hazard profile",
    description="Creates a new CAP alert draft using the selected hazard profile and supplied event details.",
    responses={**AUTHENTICATED, **NOT_FOUND},
)
async def draft_from_hazard_profile(
    session: SessionDep,
    current_user: CurrentUser,
    profile_id: uuid.UUID,
    payload: CapProfileDraftRequest,
) -> CapAlertPublic:
    return await profile_draft.create_draft(session, current_user, profile_id, payload)
