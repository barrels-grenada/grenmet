"""Role management endpoints.

Role definitions require superuser privileges; managers may list ordinary roles.
"""

import uuid
from typing import Annotated, Any

from fastapi import APIRouter, Depends, status

from src.auth import admin_service, service, step_up
from src.auth.constants import ERROR_ROLE_NOT_FOUND
from src.auth.dependencies import get_current_active_superuser
from src.auth.schemas import RoleCreate, RolePublic, RoleUpdate
from src.dependencies import (
    CurrentUser,
    SessionDep,
    StepUpTokenDep,
    get_current_user_manager,
    require_console_step_up,
)
from src.exceptions import NotFoundError
from src.models import ApiError
from src.openapi_responses import AUTHENTICATED
from src.pagination import PaginatedResponse, PaginationParams, get_pagination_params

router = APIRouter(
    prefix="/auth/roles",
    tags=["roles"],
)


@router.get(
    "",
    dependencies=[Depends(get_current_user_manager)],
    response_model=PaginatedResponse[RolePublic],
    summary="List roles",
    description="Superusers list all role definitions. Scoped user managers list only ordinary roles eligible for bounded delegation.",
    responses={**AUTHENTICATED, status.HTTP_200_OK: {"description": "Roles returned"}},
)
async def read_roles(
    session: SessionDep,
    current_user: CurrentUser,
    pagination: Annotated[PaginationParams, Depends(get_pagination_params)],
) -> Any:
    roles, count = await service.get_roles_with_count(
        session=session,
        skip=pagination.skip,
        limit=pagination.limit,
        current_user=current_user,
    )
    return PaginatedResponse(
        data=[RolePublic.model_validate(role, from_attributes=True) for role in roles],
        count=count,
        page=pagination.page,
        size=pagination.size,
    )


@router.get(
    "/{role_id}",
    dependencies=[Depends(get_current_active_superuser)],
    response_model=RolePublic,
    summary="Get role by ID",
    description="Return a role by ID (superuser only).",
    responses={
        status.HTTP_200_OK: {"description": "Role returned"},
        status.HTTP_404_NOT_FOUND: {"model": ApiError, "description": "Role not found"},
    },
)
async def read_role(session: SessionDep, role_id: uuid.UUID) -> Any:
    role = await service.get_role(session=session, role_id=role_id)
    if not role:
        raise NotFoundError(ERROR_ROLE_NOT_FOUND)
    return role


@router.post(
    "",
    dependencies=[
        Depends(get_current_active_superuser),
        Depends(require_console_step_up),
    ],
    response_model=RolePublic,
    status_code=status.HTTP_201_CREATED,
    summary="Create role",
    description="Create a role (a superuser on the admin console or the GMS portal, with a recent step-up on that session; a role that opens the admin console needs the console).",
    responses={
        **AUTHENTICATED,
        status.HTTP_201_CREATED: {"description": "Role created"},
        status.HTTP_400_BAD_REQUEST: {
            "model": ApiError,
            "description": "The role name is reserved",
        },
    },
)
async def create_role(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    token: StepUpTokenDep,
    role_in: RoleCreate,
) -> Any:
    await step_up.require_step_up_for_console_roles(
        session, current_user, token, role_names=[role_in.name]
    )
    # The admin service writes the role_create audit entry in the same transaction
    # (#2580), so this route is audited like ``/auth/admin/roles``.
    role_id = await admin_service.create_role(session, current_user, role_in)
    return await service.get_role(session=session, role_id=role_id)


@router.patch(
    "/{role_id}",
    dependencies=[
        Depends(get_current_active_superuser),
        Depends(require_console_step_up),
    ],
    response_model=RolePublic,
    summary="Update role",
    description="Update a role's name or description (a superuser on the admin console or the GMS portal, with a recent step-up on that session; a role that opens the admin console needs the console).",
    responses={
        status.HTTP_200_OK: {"description": "Role updated"},
        status.HTTP_400_BAD_REQUEST: {
            "model": ApiError,
            "description": "The role name is reserved",
        },
        status.HTTP_404_NOT_FOUND: {"model": ApiError, "description": "Role not found"},
    },
)
async def update_role(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    token: StepUpTokenDep,
    role_id: uuid.UUID,
    role_in: RoleUpdate,
) -> Any:
    await step_up.require_step_up_for_console_roles(
        session,
        current_user,
        token,
        role_ids=[role_id],
        role_names=[role_in.name],
    )
    # 404 for an unknown id and the role_update audit entry come from the admin
    # service, in one transaction with the change (#2580).
    await admin_service.update_role(session, current_user, role_id, role_in)
    return await service.get_role(session=session, role_id=role_id)


@router.delete(
    "/{role_id}",
    dependencies=[
        Depends(get_current_active_superuser),
        Depends(require_console_step_up),
    ],
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Delete role",
    description="Delete a role (a superuser on the admin console or the GMS portal, with a recent step-up on that session; a role that opens the admin console needs the console). Fails while any user still holds the role.",
    responses={
        status.HTTP_204_NO_CONTENT: {"description": "Role deleted"},
        status.HTTP_400_BAD_REQUEST: {
            "model": ApiError,
            "description": "Role is still assigned",
        },
        status.HTTP_404_NOT_FOUND: {"model": ApiError, "description": "Role not found"},
    },
)
async def delete_role(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    token: StepUpTokenDep,
    role_id: uuid.UUID,
) -> None:
    await step_up.require_step_up_for_console_roles(
        session, current_user, token, role_ids=[role_id]
    )
    # Same guard (#2512) and same role_delete audit entry as the admin route, in
    # one transaction with the delete (#2580).
    await admin_service.delete_role(session, current_user, role_id)
