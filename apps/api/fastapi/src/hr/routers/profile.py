import uuid
from collections.abc import Sequence
from typing import Annotated, Any

from fastapi import APIRouter, Depends, status

from src.auth import step_up
from src.auth.models import User
from src.dependencies import (
    CurrentUser,
    OwnAccountAnyUser,
    SessionDep,
    TokenDep,
    require_global_permission,
)
from src.hr import organisations
from src.hr.schemas import (
    HrMeEmploymentPublic,
    HrMeOrganisationPublic,
    HrMyWorkPublic,
    OrganisationCreate,
    OrganisationPublic,
    OrganisationUpdate,
)
from src.models import ApiError
from src.openapi_responses import AUTHENTICATED

from .. import service
from ..schemas import (
    DepartmentCreate,
    DepartmentMemberPublic,
    DepartmentMembersPublic,
    DepartmentPublic,
    DepartmentsPublic,
    DepartmentUpdate,
    EmploymentAdminUpdate,
    EmploymentCreate,
    EmploymentRecordPublic,
    GradePublic,
    UserProfilePublic,
    UserProfileUpdateMe,
)

router = APIRouter(prefix="/hr", tags=["hr"])


@router.get(
    "/organisations",
    response_model=list[OrganisationPublic],
    summary="List accessible organisations",
    description="Returns the organisations that the authenticated user can access.",
    responses={**AUTHENTICATED},
)
async def read_organisations(
    session: SessionDep, current_user: CurrentUser
) -> list[OrganisationPublic]:
    choices = await organisations.organisation_choices(session, current_user)
    return await organisations.public_organisations(session, choices)


@router.get(
    "/me/organisations",
    response_model=list[HrMeOrganisationPublic],
    status_code=status.HTTP_200_OK,
    summary="List my HR organisations",
    description=(
        "Returns the signed-in staff member's organisations and effective scope "
        "from live employment and role assignments."
    ),
    responses={**AUTHENTICATED},
)
async def read_my_organisations(
    *, session: SessionDep, current_user: CurrentUser
) -> list[HrMeOrganisationPublic]:
    return await organisations.my_organisations(session, current_user)


@router.get(
    "/me/employment",
    response_model=HrMeEmploymentPublic,
    status_code=status.HTTP_200_OK,
    summary="Get my employment in an organisation",
    description=(
        "Returns the signed-in staff member's own live employment in one "
        "organisation, with their leave balances. No permission is needed: only "
        "the caller's own record is read, and no user ID is accepted."
    ),
    responses={
        **AUTHENTICATED,
        404: {
            "model": ApiError,
            "description": "No live employment for the caller in this organisation",
        },
    },
)
async def read_my_employment(
    *, session: SessionDep, current_user: CurrentUser, organisation_id: str
) -> HrMeEmploymentPublic:
    return await service.my_employment(
        session=session, current_user=current_user, organisation_id=organisation_id
    )


@router.get(
    "/me/work",
    response_model=list[HrMyWorkPublic],
    status_code=status.HTTP_200_OK,
    summary="Say where I work",
    description=(
        "Returns the caller's own live employment as names: organisation, "
        "department, job and active supervisor. The account app may call it. "
        "No user ID is accepted; no leave, dates or contact details are returned."
    ),
    responses={**AUTHENTICATED},
)
async def read_my_work(
    *, session: SessionDep, current_user: OwnAccountAnyUser
) -> list[HrMyWorkPublic]:
    return await service.my_work(session=session, current_user=current_user)


@router.post(
    "/organisations",
    response_model=OrganisationPublic,
    status_code=201,
    summary="Register an HR organisation",
    description="Registration of an employer identity; needs `hr.organisations.create` (superusers hold it). Does not grant membership, app access or enable other modules.",
    responses={
        403: {"model": ApiError, "description": "`hr.organisations.create` required"},
        409: {"model": ApiError, "description": "ID or code exists"},
    },
)
async def create_organisation(
    *,
    session: SessionDep,
    current_user: Annotated[
        User, Depends(require_global_permission("hr.organisations.create"))
    ],
    body: OrganisationCreate,
) -> OrganisationPublic:
    organisation = await organisations.create_organisation(
        session, current_user, organisation_id=body.id, code=body.code, name=body.name
    )
    return (await organisations.public_organisations(session, [organisation]))[0]


@router.patch(
    "/organisations/{organisation_id}",
    response_model=OrganisationPublic,
    status_code=200,
    summary="Rename an HR organisation",
    description="Display-name change; needs `hr.organisations.update` (superusers hold it, and a holder needs a two-step session). Stable IDs, ownership and access remain unchanged.",
    responses={
        403: {"model": ApiError, "description": "`hr.organisations.update` required"},
        404: {"model": ApiError, "description": "Organisation not found"},
    },
)
async def rename_organisation(
    *,
    session: SessionDep,
    current_user: Annotated[
        User, Depends(require_global_permission("hr.organisations.update"))
    ],
    organisation_id: str,
    body: OrganisationUpdate,
) -> OrganisationPublic:
    organisation = await organisations.rename_organisation(
        session, current_user, organisation_id, body.name
    )
    return (await organisations.public_organisations(session, [organisation]))[0]


@router.get(
    "/departments",
    response_model=DepartmentsPublic,
    summary="List departments",
    description="Return all departments, ordered by name. Requires roster.view permission.",
    responses={
        status.HTTP_200_OK: {"description": "Departments returned"},
        status.HTTP_403_FORBIDDEN: {
            "model": ApiError,
            "description": "Insufficient permission",
        },
    },
)
async def list_departments_endpoint(
    session: SessionDep, current_user: CurrentUser, organisation_id: str | None = None
) -> Any:
    departments = await service.list_departments(
        session=session, current_user=current_user, organisation_id=organisation_id
    )
    return DepartmentsPublic(
        data=[
            DepartmentPublic.model_validate(department, from_attributes=True)
            for department in departments
        ],
        count=len(departments),
    )


@router.post(
    "/departments",
    response_model=DepartmentPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Create department",
    description="Create a department. Requires hr.departments.manage permission.",
    responses={
        status.HTTP_201_CREATED: {"description": "Department created"},
        status.HTTP_400_BAD_REQUEST: {
            "model": ApiError,
            "description": "Department already exists",
        },
        status.HTTP_403_FORBIDDEN: {
            "model": ApiError,
            "description": "Insufficient permission",
        },
    },
)
async def create_department_endpoint(
    *, session: SessionDep, current_user: CurrentUser, payload: DepartmentCreate
) -> Any:
    return await service.create_department(
        session=session, current_user=current_user, payload=payload
    )


@router.patch(
    "/departments/{department_id}",
    response_model=DepartmentPublic,
    summary="Rename department",
    description="Update a department's name. Requires hr.departments.manage permission.",
    responses={
        status.HTTP_200_OK: {"description": "Department updated"},
        status.HTTP_400_BAD_REQUEST: {
            "model": ApiError,
            "description": "Department name already taken",
        },
        status.HTTP_403_FORBIDDEN: {
            "model": ApiError,
            "description": "Insufficient permission",
        },
        status.HTTP_404_NOT_FOUND: {
            "model": ApiError,
            "description": "Department not found",
        },
    },
)
async def update_department_endpoint(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    department_id: str,
    payload: DepartmentUpdate,
) -> Any:
    return await service.update_department(
        session=session,
        current_user=current_user,
        department_id=department_id,
        payload=payload,
    )


@router.post(
    "/employment/{user_id}",
    response_model=EmploymentRecordPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Create employment record",
    description="Create a user's employment record (department, employee number, position). Supervisor or admin only.",
    responses={
        status.HTTP_201_CREATED: {"description": "Employment record created"},
        status.HTTP_400_BAD_REQUEST: {
            "model": ApiError,
            "description": "Employment record already exists",
        },
        status.HTTP_403_FORBIDDEN: {
            "model": ApiError,
            "description": "Insufficient permission",
        },
        status.HTTP_404_NOT_FOUND: {
            "model": ApiError,
            "description": "User or department not found",
        },
    },
)
async def create_hr_employment(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    user_id: uuid.UUID,
    payload: EmploymentCreate,
) -> Any:
    return await service.create_employment_for_user(
        session=session,
        current_user=current_user,
        target_user_id=user_id,
        payload=payload,
    )


@router.get(
    "/employment/{user_id}",
    response_model=EmploymentRecordPublic,
    summary="Get employment record (admin)",
    description="Return a user's employment record (department, status, position) so an admin can review or edit it. Supervisor or admin only.",
    responses={
        status.HTTP_200_OK: {"description": "Employment record returned"},
        status.HTTP_403_FORBIDDEN: {
            "model": ApiError,
            "description": "Insufficient permission",
        },
        status.HTTP_404_NOT_FOUND: {
            "model": ApiError,
            "description": "User has no employment record, or user not found",
        },
    },
)
async def read_hr_employment(
    session: SessionDep, current_user: CurrentUser, user_id: uuid.UUID
) -> Any:
    return await service.get_employment_for_user(
        session=session,
        current_user=current_user,
        target_user_id=user_id,
    )


@router.get(
    "/departments/{department_id}/members",
    response_model=DepartmentMembersPublic,
    summary="List department members",
    description="Return active members of a department with their employment details, for roster rows. Requires roster.view permission.",
    responses={
        status.HTTP_200_OK: {"description": "Department members returned"},
        status.HTTP_403_FORBIDDEN: {
            "model": ApiError,
            "description": "Insufficient permission",
        },
        status.HTTP_404_NOT_FOUND: {
            "model": ApiError,
            "description": "Department not found",
        },
    },
)
async def list_department_members_endpoint(
    session: SessionDep, current_user: CurrentUser, department_id: str
) -> Any:
    members = await service.list_department_members(
        session=session, current_user=current_user, department_id=department_id
    )
    return DepartmentMembersPublic(
        data=[
            DepartmentMemberPublic(
                user_id=user.id,
                username=user.username,
                first_name=user.first_name,
                last_name=user.last_name,
                full_name=user.full_name,
                roster_name=employment.roster_name,
                employee_number=employment.employee_number,
                position=employment.position,
                grade=(
                    GradePublic.model_validate(grade, from_attributes=True)
                    if grade
                    else None
                ),
                employment_status=employment.status,
            )
            for employment, user, grade in members
        ],
        count=len(members),
    )


@router.get(
    "/profile/me",
    response_model=UserProfilePublic,
    summary="Get my HR profile",
    description="Return the current user's HR profile (identity, employment, address, preferences).",
    responses={
        status.HTTP_200_OK: {"description": "HR profile returned"},
        status.HTTP_404_NOT_FOUND: {
            "model": ApiError,
            "description": "HR profile not found for this user",
        },
    },
)
async def read_hr_profile_me(session: SessionDep, current_user: CurrentUser) -> Any:
    return await service.read_profile_for_user(
        session=session, current_user=current_user
    )


@router.patch(
    "/profile/me",
    response_model=UserProfilePublic,
    summary="Update my HR profile",
    description=(
        "Update the current user's HR profile (identity, address, preferences). "
        "`profile.phone`: a Grenadian local form (for example 440 1234 or "
        "+1 473 440 1234) or a valid E.164 number is saved to the person's Barrels "
        "account number, the one Account shows, and is normalised to E.164. Any other "
        "text is accepted and kept as typed, not refused, and is shown only while the "
        "account has no number. Blank removes the number. "
        "`identity.phone` shows that value. #2732."
    ),
    responses={
        status.HTTP_200_OK: {"description": "Profile updated"},
        status.HTTP_404_NOT_FOUND: {
            "model": ApiError,
            "description": "HR profile not found for this user",
        },
        status.HTTP_409_CONFLICT: {
            "model": ApiError,
            "description": "The account has been deleted",
        },
    },
)
async def update_hr_profile_me(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    payload: UserProfileUpdateMe,
) -> Any:
    update_payload = payload.model_dump(exclude_unset=True)
    return await service.update_profile_for_current_user(
        session=session,
        current_user=current_user,
        payload=update_payload,
    )


@router.patch(
    "/employment/{user_id}",
    response_model=EmploymentRecordPublic,
    summary="Update employment (admin)",
    description="Update employment, approval authority and verified service/probation facts with their HR source, and return the employment record. Scoped supervisor or admin only; no inferred eligibility. A department transfer, a status change, or setting an end date (any day) stops the person's roles; for a superuser, stopping a console role needs a fresh console step-up (403); a delegated HR administrator is never asked. Making the record live again (clearing or moving a past end date forward, or status back to ACTIVE) needs the same step-up from a superuser when a console role would come back into effect.",
    responses={
        status.HTTP_200_OK: {"description": "Employment updated"},
        status.HTTP_400_BAD_REQUEST: {
            "model": ApiError,
            "description": "Invalid supervisor or recorded service facts",
        },
        status.HTTP_403_FORBIDDEN: {
            "model": ApiError,
            "description": "Insufficient permission",
        },
        status.HTTP_404_NOT_FOUND: {
            "model": ApiError,
            "description": "User or employment record not found",
        },
    },
)
async def update_hr_employment(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    token: TokenDep,
    user_id: uuid.UUID,
    payload: EmploymentAdminUpdate,
) -> Any:
    async def console_guard(role_ids: Sequence[uuid.UUID]) -> None:
        # Ending a console role is a console change: real step-up, no GMS portal
        # exception (#3344).
        await step_up.require_step_up_for_console_roles(
            session, current_user, token, role_ids=role_ids
        )

    return await service.update_employment_for_user(
        session=session,
        current_user=current_user,
        target_user_id=user_id,
        employment_update=payload.employment,
        console_guard=console_guard,
    )
