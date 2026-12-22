"""Access governance routes: effective access, access reviews and role permissions.

Moved from baseline (#2873). Paths, tags, responses and function names are
unchanged, so the operation ids and the OpenAPI document stay the same. Each
router mounts where its routes used to sit (``MOUNT_ORDER`` in
``src/domains.py``): ``roles_router`` between baseline's organisation and
registration setup routers, ``router`` just before baseline's governance router.
"""

import uuid
from typing import Annotated, Any

from fastapi import APIRouter, Depends

from src.auth import access, role_configuration, step_up
from src.auth.models import User
from src.auth.schemas import RoleConfiguration, RolePermissionsInput
from src.dependencies import (
    AdminUser,
    ConsoleStepUp,
    OwnAccountAnyUser,
    SessionDep,
    TokenDep,
    require_global_permission,
)
from src.models import ApiError

RESPONSES: dict[int | str, dict[str, Any]] = {
    401: {"model": ApiError, "description": "Authentication required"},
    403: {"model": ApiError, "description": "Insufficient access"},
    409: {"model": ApiError, "description": "Configuration conflict"},
}

# The HR Setup screen's error responses. Baseline's staff setup routers and HR's
# leave balance routes use this same dict (through ``src.baseline.router.RESPONSES``).
SETUP_RESPONSES: dict[int | str, dict[str, Any]] = {
    403: {
        "model": ApiError,
        "description": "HR setup access required (hr.setup.manage for the organisation; superuser for role bundles and product access)",
    },
    404: {
        "model": ApiError,
        "description": "Record not found, or outside the organisation you administer",
    },
    409: {"model": ApiError, "description": "Setup conflict"},
}

# Reading the review list and deciding a review each need their own global key; a
# superuser holds both (#3424 B3 and slice 3).
ReviewReader = Annotated[
    User, Depends(require_global_permission("auth.access_reviews.read"))
]
ReviewDecider = Annotated[
    User, Depends(require_global_permission("auth.access_reviews.decide"))
]

router = APIRouter(tags=["governance"], responses=RESPONSES)


@router.get(
    "/auth/access/me",
    response_model=access.EffectiveAccess,
    status_code=200,
    summary="Read effective access",
    description="Read current role permissions. Superuser bypass is explicit; roles are evaluated using current assignment dates.",
)
async def read_effective_access(
    *, session: SessionDep, current_user: OwnAccountAnyUser
) -> access.EffectiveAccess:
    return await access.current(session, current_user)


@router.get(
    "/auth/access-reviews",
    response_model=access.AccessReviewData,
    status_code=200,
    summary="Review staff access",
    description="Assignments, permission bundles and historical decisions in every organisation. Needs the auth.access_reviews.read key (a superuser holds it) and, for a key holder who is not a superuser, a two-step session. Every read is audited as people_read.",
)
async def read_access_reviews(
    *, session: SessionDep, current_user: ReviewReader
) -> access.AccessReviewData:
    return await access.read_reviews(session, current_user)


@router.post(
    "/auth/access-reviews/{assignment_id}",
    response_model=access.ReviewPublic,
    status_code=201,
    responses={
        403: {
            "model": ApiError,
            "description": "Another administrator must review, or `step_up_required` for a revoke",
        }
    },
    summary="Record access review",
    description="Retain or revoke one assignment with a reason and immutable snapshot. Needs the auth.access_reviews.decide key (a superuser holds it). Self-review is prohibited. Revoking needs a recent step-up (403 `step_up_required`; admin console session only, a GMS portal session is refused); retaining does not.",
)
async def record_access_review(
    *,
    session: SessionDep,
    current_user: ReviewDecider,
    token: TokenDep,
    assignment_id: uuid.UUID,
    body: access.ReviewInput,
) -> access.ReviewPublic:
    return await access.review(session, current_user, assignment_id, body, token=token)


roles_router = APIRouter(prefix="/hr", tags=["staff-setup"], responses=SETUP_RESPONSES)


@roles_router.get(
    "/setup/roles",
    response_model=list[RoleConfiguration],
    summary="Review modular role permissions",
    status_code=200,
    description="Review modular role permissions.",
)
async def read_role_configuration(
    *, session: SessionDep, current_user: AdminUser
) -> list[RoleConfiguration]:
    return await role_configuration.read_role_configuration(
        session=session, current_user=current_user
    )


@roles_router.put(
    "/setup/roles/{role_id}",
    response_model=RoleConfiguration,
    summary="Edit a role permission bundle",
    status_code=200,
    description="Replace the permission keys of a role (a superuser on the admin console or the GMS portal, with a recent step-up on that session; a role that opens the admin console needs the console). 403 `step_up_required` without it.",
)
async def update_role_configuration(
    *,
    session: SessionDep,
    current_user: AdminUser,
    _step_up: ConsoleStepUp,
    role_id: uuid.UUID,
    body: RolePermissionsInput,
    token: TokenDep,
) -> RoleConfiguration:
    await step_up.require_step_up_for_console_roles(
        session,
        current_user,
        token,
        role_ids=[role_id],
        permission_keys=body.permission_keys,
    )
    return await role_configuration.update_role_configuration(
        session=session, current_user=current_user, role_id=role_id, body=body
    )
