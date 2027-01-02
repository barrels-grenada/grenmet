"""Admin-zone roles, role grants and people (ADR-0070 steps 1 and 6, issue #2274).

Legacy ``/auth/roles``, ``/auth/role-assignments`` and ``/auth/users`` stay as they
are. Role grants need a superuser with an authenticator and a recent step-up
(``StepUpAdminUser``, ADR-0070 section 3). Role definition writes and the access
governance reads need one global key each (#3424); the people list admits ``user.read.all`` holders while the
``admin-console-roles`` flag is on and superusers only while it is off.
"""

import uuid
from datetime import timedelta
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Query, Request, Response, status

from src.auth import admin_service, dob, service, step_up, usernames
from src.auth.admin_schemas import (
    AdminOrganisationOption,
    AdminPersonDetail,
    AdminPersonPublic,
    AdminRoleHolder,
    AdminRoleHolderGrant,
    AdminRolePublic,
    FirstHrAdmin,
    PersonStatus,
)
from src.auth.constants import ERROR_INSUFFICIENT_PRIVILEGES
from src.auth.models import User
from src.auth.policy import require_permission
from src.auth.schemas import (
    AdminUsernameChange,
    AdminUsernameResult,
    DateOfBirthStaffSet,
    DateOfBirthStaffView,
    RoleCreate,
    RoleUpdate,
    UserRoleAssignmentCreate,
    UserRoleAssignmentPublic,
    UserRoleAssignmentsPublic,
)
from src.dependencies import (
    CurrentUser,
    RateLimitedAccountUser,
    SessionDep,
    StepUpAdminUser,
    TokenDep,
    require_global_permission,
    require_global_permission_step_up,
)
from src.exceptions import AuthorizationError, NotFoundError
from src.models import ApiError
from src.openapi_responses import AUTHENTICATED, RateLimitedBody
from src.pagination import PaginatedResponse, PaginationDep
from src.rate_limit import account_address, limiter
from src.utils.datetime import utc_now

router = APIRouter(prefix="/auth/admin", tags=["admin-roles"])

# Role definition writes: one global key per action, held by a superuser implicitly
# (#3424 B3). A holder who is not a superuser needs a second factor; every caller needs a
# fresh step-up, as StepUpAdminUser demanded.
RoleCreator = Annotated[
    User, Depends(require_global_permission_step_up("auth.roles.create"))
]
RoleUpdater = Annotated[
    User, Depends(require_global_permission_step_up("auth.roles.update"))
]
RoleDeleter = Annotated[
    User, Depends(require_global_permission_step_up("auth.roles.delete"))
]
# Access governance reads: were superuser-only, now one global key each, held by a
# superuser implicitly and by no default role (#3424 slice 3). The organisation picker
# reuses the key that already lists every organisation in the console.
RoleDefinitionReader = Annotated[
    User, Depends(require_global_permission("auth.role_definitions.read"))
]
RoleHolderReader = Annotated[
    User, Depends(require_global_permission(admin_service.ROLE_HOLDERS_READ_PERMISSION))
]
RoleAssignmentReader = Annotated[
    User,
    Depends(require_global_permission(admin_service.ROLE_ASSIGNMENTS_READ_PERMISSION)),
]
OrganisationReader = Annotated[
    User, Depends(require_global_permission("organisations.platform.read"))
]

_KEY_REQUIRED: dict[int | str, dict[str, Any]] = {
    status.HTTP_403_FORBIDDEN: {
        "model": ApiError,
        "description": "The permission key is missing, or the session has not passed two-step sign-in (key holders who are not superusers)",
    }
}
_NOT_SUPERUSER: dict[int | str, dict[str, Any]] = {
    status.HTTP_403_FORBIDDEN: {
        "model": ApiError,
        "description": "Not a superuser, or no authenticator enrolled",
    }
}


async def _assignments_public(
    session: SessionDep, assignments: list[Any]
) -> list[UserRoleAssignmentPublic]:
    """One query for the live set of every holder, not one per row."""
    active = await admin_service.active_assignment_ids(
        session, list({a.user_id for a in assignments})
    )
    return [
        UserRoleAssignmentPublic.model_validate(a, from_attributes=True).model_copy(
            update={"is_effective": a.id in active}
        )
        for a in assignments
    ]


# Roles ----------------------------------------------------------------------


@router.get(
    "/roles",
    response_model=PaginatedResponse[AdminRolePublic],
    summary="List role definitions",
    description="Every role with its permission keys and how many people hold it. Needs auth.role_definitions.read (a superuser holds it).",
    responses={**AUTHENTICATED, **_KEY_REQUIRED},
)
async def admin_list_roles(
    session: SessionDep, _admin: RoleDefinitionReader, pagination: PaginationDep
) -> Any:
    roles, count = await admin_service.list_roles(
        session, skip=pagination.skip, limit=pagination.limit
    )
    return PaginatedResponse(
        data=roles, count=count, page=pagination.page, size=pagination.size
    )


@router.get(
    "/roles/{role_id}",
    response_model=AdminRolePublic,
    summary="Get a role definition",
    description="One role with its permission keys and holder count. Needs auth.role_definitions.read (a superuser holds it).",
    responses={
        **AUTHENTICATED,
        **_KEY_REQUIRED,
        status.HTTP_404_NOT_FOUND: {"model": ApiError, "description": "Role not found"},
    },
)
async def admin_read_role(
    session: SessionDep, _admin: RoleDefinitionReader, role_id: uuid.UUID
) -> Any:
    return await admin_service.get_role(session, role_id)


@router.get(
    "/roles/{role_id}/holders",
    response_model=PaginatedResponse[AdminRoleHolder],
    summary="List the holders of a role",
    description=(
        "Plain links and live organisation assignments, name order. Needs "
        "auth.role_holders.read (a superuser holds it). Every read is audited as "
        "people_read."
    ),
    responses={
        **AUTHENTICATED,
        **_KEY_REQUIRED,
        status.HTTP_404_NOT_FOUND: {"model": ApiError, "description": "Role not found"},
    },
)
async def admin_list_role_holders(
    session: SessionDep,
    admin: RoleHolderReader,
    role_id: uuid.UUID,
    pagination: PaginationDep,
) -> Any:
    holders, count = await admin_service.list_role_holders(
        session, admin, role_id, skip=pagination.skip, limit=pagination.limit
    )
    return PaginatedResponse(
        data=holders, count=count, page=pagination.page, size=pagination.size
    )


@router.post(
    "/roles",
    response_model=AdminRolePublic,
    status_code=status.HTTP_201_CREATED,
    summary="Create a role definition",
    description="Needs auth.roles.create and a recent step-up (a superuser holds it). The names the audit log uses as labels (superuser, none) are refused. Audited as role_create.",
    responses={
        **AUTHENTICATED,
        **_NOT_SUPERUSER,
        status.HTTP_400_BAD_REQUEST: {
            "model": ApiError,
            "description": "The role name is reserved",
        },
    },
)
async def admin_create_role(
    *, session: SessionDep, admin: RoleCreator, role_in: RoleCreate
) -> Any:
    role_id = await admin_service.create_role(session, admin, role_in)
    return await admin_service.get_role(session, role_id)


@router.patch(
    "/roles/{role_id}",
    response_model=AdminRolePublic,
    summary="Update a role definition",
    description="Rename a role or change its description. Needs auth.roles.update and a recent step-up (a superuser holds it). The names the audit log uses as labels (superuser, none) are refused. Audited as role_update.",
    responses={
        **AUTHENTICATED,
        **_NOT_SUPERUSER,
        status.HTTP_400_BAD_REQUEST: {
            "model": ApiError,
            "description": "The role name is reserved",
        },
        status.HTTP_404_NOT_FOUND: {"model": ApiError, "description": "Role not found"},
    },
)
async def admin_update_role(
    *,
    session: SessionDep,
    admin: RoleUpdater,
    role_id: uuid.UUID,
    role_in: RoleUpdate,
) -> Any:
    await admin_service.update_role(session, admin, role_id, role_in)
    return await admin_service.get_role(session, role_id)


@router.delete(
    "/roles/{role_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Delete a role definition",
    description="Fails while anyone still holds the role. Needs auth.roles.delete and a recent step-up (a superuser holds it). Audited as role_delete.",
    responses={
        **AUTHENTICATED,
        **_NOT_SUPERUSER,
        status.HTTP_400_BAD_REQUEST: {
            "model": ApiError,
            "description": "Role is still held",
        },
        status.HTTP_404_NOT_FOUND: {"model": ApiError, "description": "Role not found"},
    },
)
async def admin_delete_role(
    *, session: SessionDep, admin: RoleDeleter, role_id: uuid.UUID
) -> Response:
    await admin_service.delete_role(session, admin, role_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# Role grants ------------------------------------------------------------------


@router.get(
    "/role-assignments",
    response_model=UserRoleAssignmentsPublic,
    summary="List role assignments of a person",
    description="Organisation role assignments held by one person, in every organisation. Needs auth.role_assignments.read (a superuser holds it). Every read is audited as people_read.",
    responses={**AUTHENTICATED, **_KEY_REQUIRED},
)
async def admin_list_role_assignments(
    session: SessionDep, admin: RoleAssignmentReader, user_id: uuid.UUID
) -> Any:
    assignments = await service.get_user_role_assignments(
        session=session, user_id=user_id
    )
    page = UserRoleAssignmentsPublic(
        data=await _assignments_public(session, assignments),
        count=len(assignments),
    )
    await admin_service.audit_people_read(
        session,
        admin,
        key=admin_service.ROLE_ASSIGNMENTS_READ_PERMISSION,
        entity_id=str(user_id),
        changes={"returned": (None, page.count), "role_assignments": (None, True)},
    )
    return page


@router.post(
    "/organisations/{organisation_id}/first-hr-admin",
    response_model=UserRoleAssignmentPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Appoint the first HR administrator",
    description="A superuser with fresh console proof may appoint another eligible account when no HR administrator remains.",
    responses={
        **AUTHENTICATED,
        **_NOT_SUPERUSER,
        400: {"model": ApiError, "description": "Unavailable organisation or account"},
        404: {
            "model": ApiError,
            "description": "Organisation, account or role not found",
        },
        409: {"model": ApiError, "description": "An HR administrator already exists"},
    },
)
async def admin_appoint_first_hr_admin(
    *,
    session: SessionDep,
    admin: StepUpAdminUser,
    organisation_id: str,
    body: FirstHrAdmin,
) -> Any:
    assignment = await admin_service.appoint_first_hr_admin(
        session, admin, organisation_id, body.user_id
    )
    return (await _assignments_public(session, [assignment]))[0]


@router.post(
    "/role-assignments",
    response_model=UserRoleAssignmentPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Grant an organisation role assignment",
    description="Grant a role in any organisation. Superuser with an authenticator only. Audited as role_grant.",
    responses={**AUTHENTICATED, **_NOT_SUPERUSER},
)
async def admin_grant_role_assignment(
    *,
    session: SessionDep,
    admin: StepUpAdminUser,
    assignment_in: UserRoleAssignmentCreate,
) -> Any:
    assignment = await admin_service.grant_assignment(session, admin, assignment_in)
    return (await _assignments_public(session, [assignment]))[0]


@router.delete(
    "/role-assignments/{assignment_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Revoke an organisation role assignment",
    description="Revoke any assignment. Superuser with an authenticator only. Audited as role_revoke.",
    responses={
        **AUTHENTICATED,
        **_NOT_SUPERUSER,
        status.HTTP_404_NOT_FOUND: {
            "model": ApiError,
            "description": "Role assignment not found",
        },
    },
)
async def admin_revoke_role_assignment(
    *, session: SessionDep, admin: StepUpAdminUser, assignment_id: uuid.UUID
) -> Response:
    await admin_service.revoke_assignment(session, admin, assignment_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.put(
    "/people/{user_id}/roles/{role_id}",
    response_model=AdminRoleHolderGrant,
    summary="Grant a role to a person without an organisation",
    description="Plain role link, the way console roles are granted (ADR-0070 section 1). Idempotent. Superuser with an authenticator only. Audited as role_grant.",
    responses={
        **AUTHENTICATED,
        **_NOT_SUPERUSER,
        status.HTTP_404_NOT_FOUND: {
            "model": ApiError,
            "description": "Person or role not found",
        },
    },
)
async def admin_grant_role_link(
    *,
    session: SessionDep,
    admin: StepUpAdminUser,
    user_id: uuid.UUID,
    role_id: uuid.UUID,
) -> Any:
    await admin_service.grant_role_link(
        session, admin, user_id=user_id, role_id=role_id
    )
    return AdminRoleHolderGrant(user_id=user_id, role_id=role_id, granted=True)


@router.delete(
    "/people/{user_id}/roles/{role_id}",
    response_model=AdminRoleHolderGrant,
    summary="Revoke a plain role link from a person",
    description="Idempotent. Superuser with an authenticator only. Audited as role_revoke.",
    responses={
        **AUTHENTICATED,
        **_NOT_SUPERUSER,
        status.HTTP_404_NOT_FOUND: {
            "model": ApiError,
            "description": "Person or role not found",
        },
    },
)
async def admin_revoke_role_link(
    *,
    session: SessionDep,
    admin: StepUpAdminUser,
    user_id: uuid.UUID,
    role_id: uuid.UUID,
) -> Any:
    await admin_service.revoke_role_link(
        session, admin, user_id=user_id, role_id=role_id
    )
    return AdminRoleHolderGrant(user_id=user_id, role_id=role_id, granted=False)


# People ---------------------------------------------------------------------


@router.get(
    "/people",
    response_model=PaginatedResponse[AdminPersonPublic],
    summary="List people across organisations",
    description=(
        "Every account with its organisations, roles and status, newest first. "
        "Search matches name, email and username; filter by status. Needs "
        "user.read.all while the admin-console-roles flag is on, a superuser while "
        "it is off. Returns no secrets. Every read is audited as people_read."
    ),
    responses={
        **AUTHENTICATED,
        status.HTTP_403_FORBIDDEN: {
            "model": ApiError,
            "description": "Not a superuser (flag off) or missing user.read.all (flag on)",
        },
    },
)
async def admin_list_people(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    pagination: PaginationDep,
    search: Annotated[str | None, Query(max_length=100)] = None,
    person_status: Annotated[PersonStatus | None, Query(alias="status")] = None,
) -> Any:
    await admin_service.require_people_reader(session, current_user)
    people, count = await admin_service.list_people(
        session,
        current_user,
        search=search,
        status=person_status,
        skip=pagination.skip,
        limit=pagination.limit,
    )
    return PaginatedResponse(
        data=people, count=count, page=pagination.page, size=pagination.size
    )


@router.get(
    "/people/{user_id}",
    response_model=AdminPersonDetail,
    summary="Get one person",
    description=(
        "The people-list fields plus plain role links and live assignments. Same "
        "admission as the list. Returns no secrets. Every read is audited as people_read."
    ),
    responses={
        **AUTHENTICATED,
        status.HTTP_403_FORBIDDEN: {
            "model": ApiError,
            "description": "Not a superuser (flag off) or missing user.read.all (flag on)",
        },
        status.HTTP_404_NOT_FOUND: {
            "model": ApiError,
            "description": "Person not found",
        },
    },
)
async def admin_read_person(
    *, session: SessionDep, current_user: CurrentUser, user_id: uuid.UUID
) -> Any:
    await admin_service.require_people_reader(session, current_user)
    return await admin_service.get_person(session, current_user, user_id)


@router.patch(
    "/people/{user_id}/username",
    response_model=AdminUsernameResult,
    summary="Change a person's username (support)",
    description=(
        "Barrels support changes a username once the person's own window has passed "
        "(or any time they need it). Needs the `user.username.change` permission and "
        "a fresh step-up sign-in. The new name follows the same rules as a self-serve "
        "choice and is unique ignoring case; the old name is held for 90 days. A "
        "reason (3 to 500 characters) is required and goes in the audit entry only."
    ),
    responses={
        **AUTHENTICATED,
        status.HTTP_403_FORBIDDEN: {
            "model": ApiError,
            "description": "Missing user.username.change, a fresh step-up is needed, the target is a superuser and the caller is not, or it is the caller's own account",
        },
        status.HTTP_429_TOO_MANY_REQUESTS: {
            "model": RateLimitedBody,
            "description": "Too many username changes; try again later",
        },
        status.HTTP_404_NOT_FOUND: {"model": ApiError, "description": "Not found"},
        status.HTTP_409_CONFLICT: {
            "model": ApiError,
            "description": "The name is taken or held, or unchanged",
        },
        status.HTTP_422_UNPROCESSABLE_CONTENT: {
            "model": ApiError,
            "description": "The name breaks the format or is reserved",
        },
    },
)
@limiter.limit("20/minute", key_func=account_address)
async def admin_change_username(
    *,
    request: Request,
    session: SessionDep,
    current_user: RateLimitedAccountUser,
    token: TokenDep,
    user_id: uuid.UUID,
    body: AdminUsernameChange,
) -> Any:
    _ = request  # the rate limiter reads it
    require_permission(current_user=current_user, permission_key="user.username.change")
    await step_up.require_step_up(session, current_user, token)
    if user_id == current_user.id:
        raise AuthorizationError("Change your own username on the account page.")
    target = await session.get(User, user_id)
    if target is None:
        raise NotFoundError("Person not found")
    if target.is_superuser and not current_user.is_superuser:
        raise AuthorizationError(ERROR_INSUFFICIENT_PRIVILEGES)
    previous = target.username
    changed = await usernames.admin_change(
        session=session,
        actor=current_user,
        user=target,
        raw=body.username,
        reason=body.reason,
    )
    return AdminUsernameResult(
        user_id=user_id,
        username=changed.username,
        previous_username=previous,
        previous_held_until=utc_now() + timedelta(days=usernames.HOLD_DAYS),
    )


def _dob_view(target: User) -> DateOfBirthStaffView:
    return DateOfBirthStaffView(
        user_id=target.id,
        date_of_birth=target.date_of_birth,
        kid_safe_defaults=dob.kid_safe_defaults(target),
        date_of_birth_ever_set=target.date_of_birth_ever_set,
    )


async def _dob_target(
    session: SessionDep, actor: User, user_id: uuid.UUID, *, lock: bool = False
) -> User:
    """The person whose date of birth staff handle. ``lock`` takes the account row lock
    account deletion takes and re-checks under it, so a deletion that committed after
    the first read cannot leave a date on the anonymised row (#3485). Lock order is the
    global one: active superusers in id order, then the account row. The audit insert
    needs the actor row, and a superuser actor or target is locked by a concurrent
    deletion or demotion, so taking the target first could deadlock with it."""
    if user_id == actor.id:
        raise AuthorizationError("Use your own profile for your own date of birth.")
    target = await session.get(User, user_id)
    if target is None or service.is_anonymised(target):
        raise NotFoundError("Person not found")
    if lock:
        from src.auth import superuser_invitation

        await superuser_invitation.lock_active_superusers(session)
        await session.refresh(target, with_for_update=True)
        if service.is_anonymised(target):
            raise NotFoundError("Person not found")
    if target.is_superuser and not actor.is_superuser:
        raise AuthorizationError(ERROR_INSUFFICIENT_PRIVILEGES)
    return target


@router.get(
    "/people/{user_id}/date-of-birth",
    response_model=DateOfBirthStaffView,
    summary="View a person's date of birth (support)",
    description=(
        "Needs the `user.date_of_birth.read` permission and a fresh step-up sign-in. "
        "Each view is audited, without the date. Not available for the caller's own "
        "account, an erased account or a superuser (unless the caller is one). "
        "At most 20 a minute (429)."
    ),
    responses={
        **AUTHENTICATED,
        status.HTTP_403_FORBIDDEN: {
            "model": ApiError,
            "description": "Missing user.date_of_birth.read, or the caller's own account",
        },
        status.HTTP_429_TOO_MANY_REQUESTS: {
            "model": RateLimitedBody,
            "description": "Too many requests",
        },
        status.HTTP_404_NOT_FOUND: {"model": ApiError, "description": "Not found"},
    },
)
@limiter.limit("20/minute", key_func=account_address)
async def admin_read_date_of_birth(
    *,
    request: Request,
    session: SessionDep,
    current_user: RateLimitedAccountUser,
    token: TokenDep,
    user_id: uuid.UUID,
) -> Any:
    _ = request  # the rate limiter reads it
    require_permission(
        current_user=current_user, permission_key="user.date_of_birth.read"
    )
    await step_up.require_step_up(session, current_user, token)
    target = await _dob_target(session, current_user, user_id)
    await dob.staff_viewed(session=session, actor=current_user, target=target)
    await session.commit()
    return _dob_view(target)


@router.put(
    "/people/{user_id}/date-of-birth",
    response_model=DateOfBirthStaffView,
    summary="Set a person's date of birth (support)",
    description=(
        "Sets any date of birth, including an earlier one or one added again after "
        "removal. Needs the `user.date_of_birth.override` permission and a fresh step-up sign-in. A reason "
        "(3 to 500 characters) is required and goes in the audit entry only; the "
        "date is never audited. Not available for the caller's own account."
    ),
    responses={
        **AUTHENTICATED,
        status.HTTP_403_FORBIDDEN: {
            "model": ApiError,
            "description": "Missing user.date_of_birth.override, or the caller's own account",
        },
        status.HTTP_429_TOO_MANY_REQUESTS: {
            "model": RateLimitedBody,
            "description": "Too many requests",
        },
        status.HTTP_404_NOT_FOUND: {"model": ApiError, "description": "Not found"},
        status.HTTP_422_UNPROCESSABLE_CONTENT: {
            "model": ApiError,
            "description": "Not a real date of birth, or no reason",
        },
    },
)
@limiter.limit("20/minute", key_func=account_address)
async def admin_set_date_of_birth(
    *,
    request: Request,
    session: SessionDep,
    current_user: RateLimitedAccountUser,
    token: TokenDep,
    user_id: uuid.UUID,
    body: DateOfBirthStaffSet,
) -> Any:
    _ = request  # the rate limiter reads it
    require_permission(
        current_user=current_user, permission_key="user.date_of_birth.override"
    )
    await step_up.require_step_up(session, current_user, token)
    target = await _dob_target(session, current_user, user_id, lock=True)
    await dob.staff_set(
        session=session,
        actor=current_user,
        target=target,
        new=body.date_of_birth,
        reason=body.reason,
    )
    await session.commit()
    return _dob_view(target)


# Organisations ----------------------------------------------------------------


@router.get(
    "/organisations",
    response_model=PaginatedResponse[AdminOrganisationOption],
    summary="List organisations for the grant picker",
    description="HR employers by name. Superusers see active employers with appointment availability. Needs organisations.platform.read (a superuser holds it).",
    responses={**AUTHENTICATED, **_KEY_REQUIRED},
)
async def admin_list_organisations(
    *,
    session: SessionDep,
    admin: OrganisationReader,
    pagination: PaginationDep,
    search: Annotated[str | None, Query(max_length=100)] = None,
) -> Any:
    options, count = await admin_service.list_organisation_options(
        session,
        search=search,
        skip=pagination.skip,
        limit=pagination.limit,
        appointment=admin.is_superuser,
    )
    return PaginatedResponse(
        data=options, count=count, page=pagination.page, size=pagination.size
    )
