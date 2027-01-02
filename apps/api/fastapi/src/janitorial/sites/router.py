from typing import Any
from uuid import UUID

from fastapi import APIRouter, Depends

from src.auth.browser import BrowserUser
from src.dependencies import SessionDep
from src.janitorial.dependencies import JanitorialSession, require_access_step_up
from src.janitorial.ids import RowId
from src.janitorial.responses import (
    ACCESS_WRITE,
    FORBIDDEN,
    NOT_FOUND,
    UNAVAILABLE,
)

from . import schemas, service

router = APIRouter(tags=["janitorial"])


@router.get(
    "/sites/{site_id}/links",
    response_model=schemas.JanitorialSiteLinks,
    summary="Get a site's client and serving contractors",
    description="Returns the organisation that is the site's client and the contractors that serve it, with their dates. Superusers and janitorial.scope.manage holders only (403).",
    responses={**FORBIDDEN, **NOT_FOUND, **UNAVAILABLE},
)
async def get_site_links(
    *, user: BrowserUser, session: JanitorialSession, main: SessionDep, site_id: RowId
) -> Any:
    return await service.get_links(session, main, user, site_id)


@router.put(
    "/sites/{site_id}/client",
    response_model=schemas.JanitorialSiteLinks,
    summary="Set a site's client organisation",
    description="Sets (or, with a null slug, clears) the organisation that is the client of the site, which decides whose members may read its records. Superusers and janitorial.scope.manage holders only (403). Send the revision you last read; an unknown or inactive slug is 422. A superuser needs a fresh step-up on the console, GMS portal or Operations session (403 `step_up_required`; nothing is saved).",
    responses=ACCESS_WRITE,
    dependencies=[Depends(require_access_step_up)],
)
async def set_site_client(
    *,
    user: BrowserUser,
    session: JanitorialSession,
    main: SessionDep,
    site_id: RowId,
    payload: schemas.SiteClientSet,
) -> Any:
    return await service.set_client(session, main, user, site_id, payload)


@router.put(
    "/sites/{site_id}/contractors/{contractor_id}",
    response_model=schemas.JanitorialSiteLinks,
    summary="Link a contractor to a site it serves",
    description="Records that the contractor serves the site from startsOn until endsOn (open-ended when null). Repeating the call changes the dates and needs expectedRevision (the link's revision as last read; stale or missing is 409). Superusers and janitorial.scope.manage holders only (403); an unknown site or inactive contractor is 404. A superuser needs a fresh step-up on the console, GMS portal or Operations session (403 `step_up_required`; nothing is saved).",
    responses=ACCESS_WRITE,
    dependencies=[Depends(require_access_step_up)],
)
async def set_site_contractor(
    *,
    user: BrowserUser,
    session: JanitorialSession,
    main: SessionDep,
    site_id: RowId,
    contractor_id: UUID,
    payload: schemas.SiteContractorSet,
) -> Any:
    return await service.set_contractor(
        session, main, user, site_id, contractor_id, payload
    )
