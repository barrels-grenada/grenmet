"""Permission management endpoints.

Reads need the global key ``auth.permissions.read`` (a superuser holds it; #3424 slice 3).
Creating a permission defines a key that roles can
carry, so it is a role definition write (ADR-0070 section 3): it needs the global key
``auth.permissions.create`` (a superuser holds it) and the admin console's recent
step-up (#3424 B3). No other client creates permissions, so a GMS portal session is
refused here even with its own step-up, unlike on ``/auth/roles``.
"""

import uuid
from typing import Annotated, Any

from fastapi import APIRouter, Depends, status

from src.auth import admin_service, service
from src.auth.constants import ERROR_PERMISSION_NOT_FOUND
from src.auth.models import User
from src.auth.schemas import PermissionCreate, PermissionPublic
from src.dependencies import (
    SessionDep,
    require_global_permission,
    require_global_permission_step_up,
)
from src.exceptions import NotFoundError
from src.models import ApiError
from src.openapi_responses import AUTHENTICATED
from src.pagination import PaginatedResponse, PaginationParams, get_pagination_params

router = APIRouter(prefix="/auth/permissions", tags=["permissions"])

PermissionCreator = Annotated[
    User, Depends(require_global_permission_step_up("auth.permissions.create"))
]
_CATALOGUE_READER = [Depends(require_global_permission("auth.permissions.read"))]


@router.get(
    "",
    dependencies=_CATALOGUE_READER,
    response_model=PaginatedResponse[PermissionPublic],
    summary="List permissions",
    description="Return permissions. Needs auth.permissions.read (a superuser holds it); a key holder who is not a superuser also needs a two-step session.",
    responses={
        **AUTHENTICATED,
        status.HTTP_200_OK: {"description": "Permissions returned"},
    },
)
async def read_permissions(
    session: SessionDep,
    pagination: Annotated[PaginationParams, Depends(get_pagination_params)],
) -> Any:
    permissions, count = await service.get_permissions_with_count(
        session=session, skip=pagination.skip, limit=pagination.limit
    )
    return PaginatedResponse(
        data=[
            PermissionPublic.model_validate(p, from_attributes=True)
            for p in permissions
        ],
        count=count,
        page=pagination.page,
        size=pagination.size,
    )


@router.get(
    "/{permission_id}",
    dependencies=_CATALOGUE_READER,
    response_model=PermissionPublic,
    summary="Get permission by ID",
    description="Return a permission by ID. Needs auth.permissions.read (a superuser holds it); a key holder who is not a superuser also needs a two-step session.",
    responses={
        status.HTTP_200_OK: {"description": "Permission returned"},
        status.HTTP_404_NOT_FOUND: {
            "model": ApiError,
            "description": "Permission not found",
        },
    },
)
async def read_permission(session: SessionDep, permission_id: uuid.UUID) -> Any:
    permission = await service.get_permission(
        session=session, permission_id=permission_id
    )
    if not permission:
        raise NotFoundError(ERROR_PERMISSION_NOT_FOUND)
    return permission


@router.post(
    "",
    response_model=PermissionPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Create permission",
    description=(
        "Create a permission. Needs auth.permissions.create (a superuser holds it) "
        "on an admin console session that stepped up in the last few minutes; "
        "otherwise 403 `step_up_required`."
    ),
    responses={
        **AUTHENTICATED,
        status.HTTP_201_CREATED: {"description": "Permission created"},
    },
)
async def create_permission(
    *,
    session: SessionDep,
    admin: PermissionCreator,
    permission_in: PermissionCreate,
) -> Any:
    # The admin service writes the permission_create audit entry in the same
    # transaction as the insert (#2699).
    permission_id = await admin_service.create_permission(session, admin, permission_in)
    return await service.get_permission(session=session, permission_id=permission_id)
