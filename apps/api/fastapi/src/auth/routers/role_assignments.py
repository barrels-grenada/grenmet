"""User role assignment management endpoints."""

import uuid
from typing import Any

from fastapi import APIRouter, Depends, status

from src.auth import service, step_up
from src.auth.constants import ERROR_ROLE_ASSIGNMENT_NOT_FOUND
from src.auth.schemas import (
    UserRoleAssignmentCreate,
    UserRoleAssignmentPublic,
    UserRoleAssignmentsPublic,
    UserRoleAssignmentUpdate,
)
from src.dependencies import (
    CurrentUser,
    SessionDep,
    StepUpTokenDep,
    get_current_role_assigner,
    require_assignment_step_up,
)
from src.exceptions import NotFoundError
from src.models import ApiError
from src.openapi_responses import AUTHENTICATED

# Scoped user.roles.assign holders (split from user.manage, #3424) delegate ordinary
# staff only; explicit authority and special-duty appointments remain superuser-managed.
router = APIRouter(
    prefix="/auth/role-assignments",
    tags=["role-assignments"],
    dependencies=[Depends(get_current_role_assigner)],
)


@router.get(
    "",
    response_model=UserRoleAssignmentsPublic,
    summary="List role assignments",
    description="Return role assignments, optionally filtered by user_id (within active user.roles.assign scope).",
    responses={
        **AUTHENTICATED,
        status.HTTP_200_OK: {"description": "Role assignments returned"},
    },
)
async def read_role_assignments(
    session: SessionDep, current_user: CurrentUser, user_id: uuid.UUID | None = None
) -> Any:
    assignments = await service.get_user_role_assignments(
        session=session, user_id=user_id, current_user=current_user
    )
    from src.auth.policy import _active_assignments

    effective_ids: set[uuid.UUID] = set()
    for subject_id in {assignment.user_id for assignment in assignments}:
        effective_ids.update(
            a.id for a in await _active_assignments(session=session, user_id=subject_id)
        )
    return UserRoleAssignmentsPublic(
        data=[
            UserRoleAssignmentPublic.model_validate(a, from_attributes=True).model_copy(
                update={"is_effective": a.id in effective_ids}
            )
            for a in assignments
        ],
        count=len(assignments),
    )


@router.get(
    "/{assignment_id}",
    response_model=UserRoleAssignmentPublic,
    summary="Get role assignment by ID",
    description="Return a role assignment by ID (within active user.roles.assign scope).",
    responses={
        status.HTTP_200_OK: {"description": "Role assignment returned"},
        status.HTTP_404_NOT_FOUND: {
            "model": ApiError,
            "description": "Role assignment not found",
        },
    },
)
async def read_role_assignment(
    session: SessionDep, current_user: CurrentUser, assignment_id: uuid.UUID
) -> Any:
    assignment = await service.get_user_role_assignment(
        session=session, assignment_id=assignment_id
    )
    if not assignment:
        raise NotFoundError(ERROR_ROLE_ASSIGNMENT_NOT_FOUND)
    await service.require_assignment_management(session, current_user, assignment)
    from src.auth.policy import _active_assignments

    active_ids = {
        a.id
        for a in await _active_assignments(session=session, user_id=assignment.user_id)
    }
    return UserRoleAssignmentPublic.model_validate(
        assignment, from_attributes=True
    ).model_copy(update={"is_effective": assignment.id in active_ids})


@router.post(
    "",
    dependencies=[Depends(require_assignment_step_up)],
    response_model=UserRoleAssignmentPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Create role assignment",
    description="Superusers appoint explicit authority and special duties. Scoped managers delegate canonical staff self-service only, to another employee in their employer/department, bounded by their active authority.",
    responses={
        **AUTHENTICATED,
        status.HTTP_201_CREATED: {"description": "Role assignment created"},
    },
)
async def create_role_assignment(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    token: StepUpTokenDep,
    assignment_in: UserRoleAssignmentCreate,
) -> Any:
    await step_up.require_step_up_for_console_roles(
        session, current_user, token, role_ids=[assignment_in.role_id]
    )
    assignment = await service.create_user_role_assignment(
        session=session, assignment_in=assignment_in, current_user=current_user
    )
    from src.auth.policy import _active_assignments

    active_ids = {
        a.id
        for a in await _active_assignments(session=session, user_id=assignment.user_id)
    }
    return UserRoleAssignmentPublic.model_validate(
        assignment, from_attributes=True
    ).model_copy(update={"is_effective": assignment.id in active_ids})


@router.patch(
    "/{assignment_id}",
    dependencies=[Depends(require_assignment_step_up)],
    response_model=UserRoleAssignmentPublic,
    summary="Update role assignment",
    description="Update a user-role assignment (within active user.roles.assign scope).",
    responses={
        status.HTTP_200_OK: {"description": "Role assignment updated"},
        status.HTTP_404_NOT_FOUND: {
            "model": ApiError,
            "description": "Role assignment not found",
        },
    },
)
async def update_role_assignment(
    *,
    session: SessionDep,
    assignment_id: uuid.UUID,
    current_user: CurrentUser,
    token: StepUpTokenDep,
    assignment_in: UserRoleAssignmentUpdate,
) -> Any:
    db_assignment = await service.get_user_role_assignment(
        session=session, assignment_id=assignment_id
    )
    if not db_assignment:
        raise NotFoundError(ERROR_ROLE_ASSIGNMENT_NOT_FOUND)
    await step_up.require_step_up_for_console_roles(
        session, current_user, token, role_ids=[db_assignment.role_id]
    )
    assignment = await service.update_user_role_assignment(
        session=session,
        db_assignment=db_assignment,
        assignment_in=assignment_in,
        current_user=current_user,
    )
    from src.auth.policy import _active_assignments

    active_ids = {
        a.id
        for a in await _active_assignments(session=session, user_id=assignment.user_id)
    }
    return UserRoleAssignmentPublic.model_validate(
        assignment, from_attributes=True
    ).model_copy(update={"is_effective": assignment.id in active_ids})


@router.delete(
    "/{assignment_id}",
    dependencies=[Depends(require_assignment_step_up)],
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Revoke role assignment",
    description="Superusers revoke any assignment. Scoped managers revoke ordinary staff grants within active management scope. Revoking authority immediately disables grants issued through it.",
    responses={
        status.HTTP_204_NO_CONTENT: {"description": "Role assignment revoked"},
        status.HTTP_404_NOT_FOUND: {
            "model": ApiError,
            "description": "Role assignment not found",
        },
    },
)
async def delete_role_assignment(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    token: StepUpTokenDep,
    assignment_id: uuid.UUID,
) -> None:
    db_assignment = await service.get_user_role_assignment(
        session=session, assignment_id=assignment_id
    )
    if not db_assignment:
        raise NotFoundError(ERROR_ROLE_ASSIGNMENT_NOT_FOUND)
    await step_up.require_step_up_for_console_roles(
        session, current_user, token, role_ids=[db_assignment.role_id]
    )
    await service.require_assignment_management(session, current_user, db_assignment)
    await service.delete_user_role_assignment(
        session=session, db_assignment=db_assignment
    )
