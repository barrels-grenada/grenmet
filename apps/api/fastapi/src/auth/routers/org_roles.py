"""Organisation zone: the roles an administrator may assign (ADR-0025, #3424)."""

from typing import Annotated

from fastapi import APIRouter, Query, status

from src.auth import org_roles
from src.auth.schemas import RolePublic, RolesPublic
from src.dependencies import CurrentUser, SessionDep
from src.openapi_responses import AUTHENTICATED

router = APIRouter(prefix="/auth/org/roles", tags=["roles"])


@router.get(
    "",
    response_model=RolesPublic,
    summary="List the roles you may assign in an organisation",
    description=(
        "Needs `auth.roles.read` for the organisation (403 otherwise). Lists only "
        "ordinary roles within the caller's own delegation ceiling there, the same "
        "rule a role assignment is checked against, so it never shows a role the "
        "caller could not grant. Superusers see every ordinary role."
    ),
    responses={**AUTHENTICATED, status.HTTP_200_OK: {"description": "Roles returned"}},
)
async def list_assignable_roles(
    session: SessionDep,
    current_user: CurrentUser,
    organisation_id: Annotated[str, Query(min_length=1, max_length=64)],
) -> RolesPublic:
    roles = await org_roles.assignable_roles(session, current_user, organisation_id)
    return RolesPublic(
        data=[RolePublic.model_validate(role, from_attributes=True) for role in roles],
        count=len(roles),
    )
