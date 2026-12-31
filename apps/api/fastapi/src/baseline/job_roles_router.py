"""Roles that a job suggests (ADR-0055). Behind the ``job-roles`` release switch: off,
every route answers 404. Superusers only: they are the only ones who may give these
roles today, and the plan shows which roles a person holds."""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends

from src.auth import step_up
from src.baseline import job_import, job_roles
from src.baseline.dependencies import AdminUser
from src.baseline.schemas import (
    JobImportApply,
    JobImportPreview,
    JobRolesConfirm,
    JobRolesConfirmed,
    JobRolesInput,
    JobRolesList,
    JobRolesPlan,
    JobRolesStarter,
)
from src.dependencies import SessionDep, TokenDep
from src.feature_flags.dependencies import require_flag
from src.feature_flags.releases import JOB_ROLES
from src.models import ApiError, Message
from src.openapi_responses import AUTHENTICATED, BAD_REQUEST, CONFLICT, ResponseMap

router = APIRouter(prefix="/hr/setup", tags=["staff-setup"])

# The last parameter of each route, so that the sign-in answers first.
JobRolesOn = Annotated[None, Depends(require_flag(JOB_ROLES.key))]

# These screens live in Barrels HR, so a fresh code on its session counts here too.
_SCREENS = (step_up.HR_APP_KEY,)

_NOT_FOUND: ResponseMap = {
    404: {
        "model": ApiError,
        "description": "Not found, or job roles are not switched on",
    }
}
_STEP_UP: ResponseMap = {
    403: {
        "model": ApiError,
        "description": "Not a superuser, your own access, or `step_up_required`",
    }
}


@router.get(
    "/job-roles",
    response_model=JobRolesList,
    status_code=200,
    summary="List the roles each job suggests",
    description="Every active job (a department's grade) of an organisation with the roles it suggests, and the roles a job may name. Superuser only.",
    responses={**AUTHENTICATED, **_NOT_FOUND},
)
async def read_job_roles(
    *,
    session: SessionDep,
    current_user: AdminUser,
    organisation_id: str,
    _on: JobRolesOn,
) -> JobRolesList:
    _ = current_user
    return await job_roles.read(session, organisation_id)


@router.get(
    "/job-roles/plan",
    response_model=JobRolesPlan,
    status_code=200,
    summary="Show what a job would add and take away",
    description="What a job suggests for a new person, or for `user_id` as they are now: roles to add, roles from an earlier job to take away, and roles that stay. The job may be one the person does not have yet. Changes nothing. Superuser only.",
    responses={**AUTHENTICATED, **BAD_REQUEST, **_NOT_FOUND},
)
async def read_job_roles_plan(
    *,
    session: SessionDep,
    current_user: AdminUser,
    grade_id: str,
    user_id: uuid.UUID | None = None,
    _on: JobRolesOn,
) -> JobRolesPlan:
    return await job_roles.plan(session, current_user, grade_id, user_id)


@router.put(
    "/job-roles/{grade_id}",
    response_model=Message,
    status_code=200,
    summary="Choose the roles a job suggests",
    description="Replace the list of one job. Nobody's access changes. Superuser with a fresh step-up on the session of Barrels HR, the GMS portal or the console; audited.",
    responses={**AUTHENTICATED, **BAD_REQUEST, **_STEP_UP, **_NOT_FOUND, **CONFLICT},
)
async def save_job_roles(
    *,
    session: SessionDep,
    current_user: AdminUser,
    token: TokenDep,
    grade_id: str,
    body: JobRolesInput,
    _on: JobRolesOn,
) -> Message:
    await step_up.require_step_up_on_console(
        session, current_user, token, also=_SCREENS
    )
    await job_roles.save(session, current_user, grade_id, body)
    await session.commit()
    return Message(message="Saved. Nobody's access has changed.")


@router.post(
    "/job-roles/starter",
    response_model=Message,
    status_code=200,
    summary="Use the ready-made list of a department",
    description="Fill the jobs of a department that have no roles yet from its ready-made list. Jobs with roles stay as they are, and nobody's access changes. Superuser with a fresh step-up on the session of Barrels HR, the GMS portal or the console; audited.",
    responses={**AUTHENTICATED, **_STEP_UP, **_NOT_FOUND, **CONFLICT},
)
async def use_job_roles_starter(
    *,
    session: SessionDep,
    current_user: AdminUser,
    token: TokenDep,
    body: JobRolesStarter,
    _on: JobRolesOn,
) -> Message:
    await step_up.require_step_up_on_console(
        session, current_user, token, also=_SCREENS
    )
    await job_roles.use_starter(session, current_user, body.department_id)
    await session.commit()
    return Message(message="Ready-made roles added. Nobody's access has changed.")


@router.post(
    "/staff/{user_id}/job-roles",
    response_model=JobRolesConfirmed,
    status_code=200,
    summary="Confirm the roles of a person's job",
    description="Give and end exactly the chosen roles in one transaction. Refused as a whole when the job or a role changed since the page was read (409). Nobody confirms their own roles, a superuser included. Superuser with a fresh step-up on the session of Barrels HR, the GMS portal or the console; audited.",
    responses={**AUTHENTICATED, **BAD_REQUEST, **_STEP_UP, **_NOT_FOUND, **CONFLICT},
)
async def confirm_job_roles(
    *,
    session: SessionDep,
    current_user: AdminUser,
    token: TokenDep,
    user_id: uuid.UUID,
    body: JobRolesConfirm,
    _on: JobRolesOn,
) -> JobRolesConfirmed:
    await step_up.require_step_up_on_console(
        session, current_user, token, also=_SCREENS
    )
    await step_up.require_step_up_for_console_roles(
        session,
        current_user,
        token,
        role_ids=[
            *body.add_role_ids,
            *await job_roles.role_ids_of(session, body.remove_assignment_ids),
        ],
    )
    result = await job_roles.confirm(session, current_user, user_id, body)
    await session.commit()
    return result


@router.get(
    "/job-import",
    response_model=JobImportPreview,
    status_code=200,
    summary="Show the jobs that an import would add",
    description="Compares each department with the airport structure: jobs that are missing, typed jobs that may be the same under another code, and jobs that an import leaves alone. No people, roles or post counts. Changes nothing. Superuser only.",
    responses={**AUTHENTICATED, **_NOT_FOUND, **CONFLICT},
)
async def preview_job_import(
    *,
    session: SessionDep,
    current_user: AdminUser,
    organisation_id: str,
    _on: JobRolesOn,
) -> JobImportPreview:
    _ = current_user
    return await job_import.preview(session, organisation_id)


@router.post(
    "/job-import",
    response_model=Message,
    status_code=200,
    summary="Add chosen jobs of the structure to a department",
    description="Adds the chosen jobs in one transaction. Refused as a whole when one of them exists by now (409). Never changes a job that is there, and gives nobody access. Superuser only; audited.",
    responses={**AUTHENTICATED, **BAD_REQUEST, **_NOT_FOUND, **CONFLICT},
)
async def import_jobs(
    *,
    session: SessionDep,
    current_user: AdminUser,
    body: JobImportApply,
    _on: JobRolesOn,
) -> Message:
    count = await job_import.apply(session, current_user, body)
    await session.commit()
    return Message(message=f"{count} {'job' if count == 1 else 'jobs'} added.")
