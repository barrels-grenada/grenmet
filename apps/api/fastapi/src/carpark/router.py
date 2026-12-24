"""Barrels Parking routes: ``/api/v1/carpark/me/...`` and ``/org/...`` (ADR-0025).

Both accept an account session or a Barrels Parking app session; any other app's token is
401. The ``org`` routes act for the organisation in ``X-Barrels-Organisation``.
"""

import uuid
from typing import Annotated, Any

from fastapi import APIRouter, Depends
from fastapi.security import HTTPAuthorizationCredentials

from src.dependencies import SessionDep, TokenDep
from src.openapi_responses import AUTHENTICATED, BAD_REQUEST, NOT_FOUND
from src.organisations import service as organisations_service
from src.organisations.dependencies import (
    OrgContext,
    require_org_permission,
    resolve_org_caller,
)
from src.organisations.models import MembershipRole

from . import schemas

APP_KEY = "carpark"

me_router = APIRouter(prefix="/carpark/me", tags=["carpark"])
org_router = APIRouter(prefix="/carpark/org", tags=["carpark"])


async def _caller_id(session: SessionDep, token: TokenDep) -> uuid.UUID:
    credentials = HTTPAuthorizationCredentials(scheme="Bearer", credentials=token)
    user, _ = await resolve_org_caller(session, credentials, APP_KEY)
    return user.id


CallerId = Annotated[uuid.UUID, Depends(_caller_id)]
Reader = Annotated[
    OrgContext,
    Depends(require_org_permission("carpark.records.read", session_app=APP_KEY)),
]


@me_router.get(
    "/organisations",
    response_model=list[schemas.CarparkMyOrganisation],
    status_code=200,
    summary="List my organisations with Barrels Parking",
    description=(
        "The caller's own active memberships in active organisations that have "
        "Barrels Parking, with the caller's role, by name."
    ),
    operation_id="carparkListMyOrganisations",
    responses=AUTHENTICATED,
)
async def list_my_organisations(*, session: SessionDep, user_id: CallerId) -> Any:
    rows = await organisations_service.list_entitled_organisations(
        session, user_id, app_key=APP_KEY
    )
    return [
        schemas.CarparkMyOrganisation(
            id=organisation.id, name=organisation.name, role=MembershipRole(role)
        )
        for organisation, role in rows
    ]


@org_router.get(
    "/overview",
    response_model=schemas.CarparkOverview,
    status_code=200,
    summary="Read the Barrels Parking overview",
    description="The first screen for the organisation the request acts for.",
    operation_id="carparkGetOverview",
    responses={**AUTHENTICATED, **BAD_REQUEST, **NOT_FOUND},
)
async def get_overview(*, org: Reader) -> Any:
    return schemas.CarparkOverview(
        organisation_id=org.organisation_id, organisation_name=org.organisation.name
    )
