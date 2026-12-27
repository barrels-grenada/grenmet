"""Barrels Parking routes: ``/api/v1/carpark/me``, ``/org`` and ``/public`` (ADR-0025).

``me`` and ``org`` accept an account session or a Barrels Parking app session; any other app's token is
401. The ``org`` routes act for the organisation in ``X-Barrels-Organisation``.
"""

import uuid
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Path, Request, status
from fastapi.security import HTTPAuthorizationCredentials

from src.dependencies import SessionDep, TokenDep
from src.openapi_responses import (
    AUTHENTICATED,
    BAD_REQUEST,
    CONFLICT,
    NOT_FOUND,
    RateLimitedBody,
)
from src.organisations import grants
from src.organisations import service as organisations_service
from src.organisations.dependencies import (
    OrgContext,
    require_org_permission,
    resolve_org_caller,
)
from src.organisations.models import MembershipRole
from src.organisations.schemas import SITE_KEY_PATTERN
from src.rate_limit import account_address, limiter, remember_account

from . import schemas, service

APP_KEY = "carpark"

me_router = APIRouter(prefix="/carpark/me", tags=["carpark"])
org_router = APIRouter(prefix="/carpark/org", tags=["carpark"])
public_router = APIRouter(prefix="/carpark/public", tags=["carpark"])

READ_ERRORS = {**AUTHENTICATED, **BAD_REQUEST, **NOT_FOUND}
WRITE_ERRORS = {**READ_ERRORS, **CONFLICT}
LIMITED: dict[int | str, dict[str, Any]] = {
    429: {"model": RateLimitedBody, "description": "Too many tries"}
}
#: Per account, over all car parks: more than one person can walk past in a minute.
RECORD_LIMIT = "30/minute"
#: Per address, over all site keys, so guessing keys is counted too. The airport's own
#: Wi-Fi is one address, and each open page asks every two minutes.
PUBLIC_LIMIT = "300/minute"


async def _caller_id(session: SessionDep, token: TokenDep) -> uuid.UUID:
    credentials = HTTPAuthorizationCredentials(scheme="Bearer", credentials=token)
    user, _ = await resolve_org_caller(session, credentials, APP_KEY)
    return user.id


CallerId = Annotated[uuid.UUID, Depends(_caller_id)]
Reader = Annotated[
    OrgContext,
    Depends(require_org_permission("carpark.car_parks.read", session_app=APP_KEY)),
]
Creator = Annotated[
    OrgContext,
    Depends(require_org_permission("carpark.car_parks.create", session_app=APP_KEY)),
]
Editor = Annotated[
    OrgContext,
    Depends(require_org_permission("carpark.car_parks.update", session_app=APP_KEY)),
]
Recorder = Annotated[
    OrgContext,
    Depends(require_org_permission("carpark.fullness.record", session_app=APP_KEY)),
]


async def _limited_recorder(request: Request, org: Recorder) -> OrgContext:
    """``Recorder`` that also keys the route's rate limit on the account."""
    remember_account(request, org.user.id)
    return org


LimitedRecorder = Annotated[OrgContext, Depends(_limited_recorder)]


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
    "/car-parks",
    response_model=schemas.CarparkStaffList,
    status_code=status.HTTP_200_OK,
    summary="List the car parks",
    description=(
        "Every car park of the organisation with its last record, those in use first, "
        "and what the caller may do."
    ),
    operation_id="carparkListCarParks",
    responses=READ_ERRORS,
)
async def list_car_parks(*, session: SessionDep, org: Reader) -> Any:
    held = await grants.effective_keys(session, membership=org.membership)
    return schemas.CarparkStaffList(
        car_parks=await service.staff_list(session, org.organisation_id),
        can_record="carpark.fullness.record" in held,
        can_create="carpark.car_parks.create" in held,
        can_update="carpark.car_parks.update" in held,
    )


@org_router.post(
    "/car-parks",
    response_model=schemas.CarparkStaffView,
    status_code=status.HTTP_201_CREATED,
    summary="Add a car park",
    description="Not shown to the public unless `is_public` is true.",
    operation_id="carparkCreateCarPark",
    responses=WRITE_ERRORS,
)
async def create_car_park(
    *, session: SessionDep, org: Creator, payload: schemas.CarparkInput
) -> Any:
    view = await service.create(session, org.organisation_id, payload)
    await session.commit()
    return view


@org_router.put(
    "/car-parks/{car_park_id}",
    response_model=schemas.CarparkStaffView,
    status_code=status.HTTP_200_OK,
    summary="Change a car park",
    description=(
        "Replaces its details. Send the `revision` that was read: 409 when somebody "
        "else changed it since."
    ),
    operation_id="carparkUpdateCarPark",
    responses=WRITE_ERRORS,
)
async def update_car_park(
    *,
    session: SessionDep,
    org: Editor,
    car_park_id: uuid.UUID,
    payload: schemas.CarparkUpdate,
) -> Any:
    view = await service.update(session, org.organisation_id, car_park_id, payload)
    await session.commit()
    return view


@org_router.post(
    "/car-parks/{car_park_id}/fullness",
    response_model=schemas.CarparkStaffView,
    status_code=status.HTTP_201_CREATED,
    summary="Record how full a car park is",
    description=(
        "Adds a record with the server's time; earlier ones stay. 409 when the car "
        "park is not in use, or when `revision` is not the current one."
    ),
    operation_id="carparkRecordFullness",
    responses={**WRITE_ERRORS, **LIMITED},
)
@limiter.limit(RECORD_LIMIT, scope="carpark-record", key_func=account_address)
async def record_fullness(
    *,
    request: Request,
    session: SessionDep,
    org: LimitedRecorder,
    car_park_id: uuid.UUID,
    payload: schemas.CarparkFullnessInput,
) -> Any:
    del request  # slowapi reads it from the signature to key the limit
    view = await service.record_fullness(
        session, org.organisation_id, car_park_id, payload, org.user.id
    )
    await session.commit()
    return view


@public_router.get(
    "/{site_key}/car-parks",
    response_model=schemas.CarparkVisitorList,
    status_code=status.HTTP_200_OK,
    summary="How full a site's car parks are",
    description=(
        "The car parks the organisation shows to the public. `level` is null when "
        "there is no record from the last two hours. 404 when the site is unknown or "
        "its organisation does not have Barrels Parking."
    ),
    operation_id="carparkListPublicCarParks",
    responses={**NOT_FOUND, **LIMITED},
)
@limiter.limit(PUBLIC_LIMIT, scope="carpark-public")
async def list_public_car_parks(
    *,
    request: Request,
    session: SessionDep,
    site_key: Annotated[str, Path(max_length=40, pattern=SITE_KEY_PATTERN)],
) -> Any:
    del request  # slowapi reads it from the signature to key the limit
    return schemas.CarparkVisitorList(
        car_parks=await service.visitor_list(session, site_key)
    )
