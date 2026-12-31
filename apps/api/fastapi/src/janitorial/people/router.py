from typing import Any
from uuid import UUID

from fastapi import APIRouter, Depends, status

from src.auth.browser import BrowserUser
from src.dependencies import SessionDep
from src.janitorial.dependencies import (
    AccessCheckDep,
    JanitorialSession,
    require_access_step_up,
    require_contractor_step_up,
)
from src.janitorial.responses import ACCESS_WRITE, FORBIDDEN, UNAVAILABLE

from . import schemas, service

router = APIRouter(tags=["janitorial"])


@router.get(
    "/staff",
    response_model=schemas.JanitorialStaffList,
    summary="List the contractor and cleaning staff",
    description="Returns the cleaning contractors and staff, with names from Barrels Login. Superusers and holders of janitorial.scope.manage or janitorial.staff.manage get everybody, with email and badge number. Others get the people rostered in their granted buildings, and with janitorial.shifts.manage also those they may roster at their sites; email and badge number are then null.",
    responses={**FORBIDDEN, **UNAVAILABLE},
)
async def list_staff(
    *, user: BrowserUser, session: JanitorialSession, main: SessionDep
) -> Any:
    return await service.staff_list(session, main, user)


@router.post(
    "/contractors",
    response_model=schemas.JanitorialContractor,
    status_code=status.HTTP_201_CREATED,
    summary="Add a cleaning contractor",
    description="Registers the company that supplies cleaning staff. An optional organisationSlug links it to the organisation that owns its uploads (superusers and janitorial.scope.manage holders only; unknown or inactive slug, or an organisation that does not use Barrels Janitor, 422; one contractor per organisation, 409). A superuser who sends one needs a fresh step-up on the console, GMS portal or Operations session (403 `step_up_required`; nothing is saved).",
    responses=ACCESS_WRITE,
    dependencies=[Depends(require_contractor_step_up)],
)
async def create_contractor(
    *,
    user: BrowserUser,
    session: JanitorialSession,
    main: SessionDep,
    payload: schemas.ContractorCreate,
) -> Any:
    return await service.create_contractor(session, main, user, payload)


@router.patch(
    "/contractors/{contractor_id}",
    response_model=schemas.JanitorialContractor,
    summary="Update a cleaning contractor",
    description="Renames or (de)activates a contractor. Send the revision you last read. Switching one on or off decides whether its staff can use the cleaner screens, so a superuser needs a fresh step-up on the console, GMS portal or Operations session for it (403 `step_up_required`; nothing is saved). A new name needs none.",
    responses=ACCESS_WRITE,
)
async def update_contractor(
    *,
    user: BrowserUser,
    session: JanitorialSession,
    main: SessionDep,
    contractor_id: UUID,
    payload: schemas.ContractorUpdate,
    access_check: AccessCheckDep,
) -> Any:
    return await service.update_contractor(
        session, main, user, contractor_id, payload, access_check=access_check
    )


@router.put(
    "/contractors/{contractor_id}/organisation",
    response_model=schemas.JanitorialContractor,
    summary="Link a cleaning contractor to its organisation",
    description="Sets the organisation that owns the contractor's uploads, which decides whose members can read its proof photos. Superusers and janitorial.scope.manage holders only (403). Send the revision you last read. An unknown or inactive slug, or an organisation that does not have the Barrels Janitor app switched on, is 422; an organisation another contractor already uses is 409; once the contractor has any photo the organisation cannot change (409). A superuser needs a fresh step-up on the console, GMS portal or Operations session (403 `step_up_required`; nothing is saved).",
    responses=ACCESS_WRITE,
    dependencies=[Depends(require_access_step_up)],
)
async def set_contractor_organisation(
    *,
    user: BrowserUser,
    session: JanitorialSession,
    main: SessionDep,
    contractor_id: UUID,
    payload: schemas.ContractorOrganisationSet,
) -> Any:
    return await service.set_contractor_organisation(
        session, main, user, contractor_id, payload
    )


@router.post(
    "/staff",
    response_model=schemas.JanitorialStaffMember,
    status_code=status.HTTP_201_CREATED,
    summary="Add a staff member",
    description="Adds a cleaner or contractor supervisor by their Barrels Login email. The account must already exist; grant the janitor app role separately. For somebody who has that role this opens the cleaner screens, so a superuser needs a fresh step-up on the console, GMS portal or Operations session (403 `step_up_required`; nothing is saved).",
    responses=ACCESS_WRITE,
    dependencies=[Depends(require_access_step_up)],
)
async def create_staff(
    *,
    user: BrowserUser,
    session: JanitorialSession,
    main: SessionDep,
    payload: schemas.StaffCreate,
) -> Any:
    return await service.create_staff(session, main, user, payload)


@router.patch(
    "/staff/{staff_id}",
    response_model=schemas.JanitorialStaffMember,
    summary="Update a staff member",
    description="Changes a staff member's contractor, role, badge number or active state. Send the revision you last read. Switching somebody on or off, or moving them to another contractor, decides whether they can use the cleaner screens, so a superuser needs a fresh step-up on the console, GMS portal or Operations session for it (403 `step_up_required`; nothing is saved). A new role or badge number needs none.",
    responses=ACCESS_WRITE,
)
async def update_staff(
    *,
    user: BrowserUser,
    session: JanitorialSession,
    main: SessionDep,
    staff_id: UUID,
    payload: schemas.StaffUpdate,
    access_check: AccessCheckDep,
) -> Any:
    return await service.update_staff(
        session, main, user, staff_id, payload, access_check=access_check
    )


@router.get(
    "/grants",
    response_model=list[schemas.JanitorialGrant],
    summary="List building grants",
    description="Active building grants that scope what GAA supervisors and managers may see and manage.",
    responses={**FORBIDDEN, **UNAVAILABLE},
)
async def list_grants(
    *, user: BrowserUser, session: JanitorialSession, main: SessionDep
) -> Any:
    return await service.grants(session, main, user)


@router.post(
    "/grants",
    response_model=list[schemas.JanitorialGrant],
    status_code=status.HTTP_201_CREATED,
    summary="Grant buildings to a person",
    description="Grants each listed building to a Barrels Login user. Buildings already granted are skipped; the new grants are returned. A superuser needs a fresh step-up on the console, GMS portal or Operations session (403 `step_up_required`; nothing is saved).",
    responses=ACCESS_WRITE,
    dependencies=[Depends(require_access_step_up)],
)
async def create_grants(
    *,
    user: BrowserUser,
    session: JanitorialSession,
    main: SessionDep,
    payload: schemas.GrantCreate,
) -> Any:
    return await service.create_grants(session, main, user, payload)


@router.post(
    "/grants/{grant_id}/revoke",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Revoke a building grant",
    description="Ends a building grant. The grant is kept in history. A superuser needs a fresh step-up on the console, GMS portal or Operations session (403 `step_up_required`; nothing is saved).",
    responses=ACCESS_WRITE,
    dependencies=[Depends(require_access_step_up)],
)
async def revoke_grant(
    *, user: BrowserUser, session: JanitorialSession, grant_id: UUID
) -> None:
    await service.revoke_grant(session, user, grant_id)
