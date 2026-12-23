"""Forecast and TAF verification routes (#4102, ADR-0025 zone ``org``).

Acts for the organisation named in ``X-Barrels-Organisation``; the organisation
needs the ``gaa-admin`` entitlement and the caller the key
``gaa-admin.forecast-verification.read``. No superuser bypass. Read only.
"""

from datetime import date, timedelta
from enum import IntEnum
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Request, status

from src.dependencies import SessionDep
from src.models import ApiError
from src.openapi_responses import AUTHENTICATED, RateLimitedBody
from src.organisations.dependencies import OrgContext, require_org_permission
from src.rate_limit import account_address, limiter, remember_account

from . import service, taf_service
from .schemas import ForecastVerification
from .schemas_taf import TafVerification

router = APIRouter(prefix="/forecast-verification", tags=["forecast-verification"])

Reader = Annotated[
    OrgContext, Depends(require_org_permission("gaa-admin.forecast-verification.read"))
]


@router.get(
    "/org/mbia",
    response_model=ForecastVerification,
    summary="Forecast scores at MBIA",
    description=(
        "Daily scores of the published forecast against the approved eRegister "
        "record at MBIA (78958), newest day first, with a summary over the same "
        "days: mean absolute error of the maximum and minimum temperature, and "
        "the rain hit rate, false alarm ratio and critical success index. The "
        "window ends yesterday (Grenada). A rate is null when nothing was scored."
    ),
    operation_id="forecastVerificationOrgMbia",
    responses=AUTHENTICATED,
)
async def mbia_verification(
    *,
    session: SessionDep,
    _org: Reader,
    days: Annotated[
        int,
        Query(
            ge=1,
            le=service.MAX_DAYS,
            description="How many days to read, ending yesterday",
        ),
    ] = service.DEFAULT_DAYS,
) -> ForecastVerification:
    yesterday = service.grenada_today() - timedelta(days=1)
    return await service.verification(session, end=yesterday, days=days)


#: Days outside these are refused, so no date can overflow.
EARLIEST_DAY = date(2000, 1, 1)
LATEST_DAY = date(2100, 1, 1)


#: Per account. A score takes up to a few seconds of processor time.
TAF_LIMIT = "10/minute"


async def _limited_reader(request: Request, org: Reader) -> OrgContext:
    """``Reader`` that also keys the route's rate limit on the account."""
    remember_account(request, org.user.id)
    return org


LimitedReader = Annotated[OrgContext, Depends(_limited_reader)]


class TafStartHour(IntEnum):
    """UTC hour a routine TAF is valid from."""

    H00 = 0
    H06 = 6
    H12 = 12
    H18 = 18


@router.get(
    "/org/tafs",
    response_model=TafVerification,
    summary="TAF scores at an aerodrome",
    description=(
        "The organisation's issued TAFs scored against the METARs and SPECIs that "
        "followed, in five minute steps: ceiling, visibility and flight category, "
        "wind, gusts and weather, over the whole TAF and by hours after validity "
        "began, with how the TEMPO and PROB groups fared. The period is one whole calendar "
        "month by the UTC day on which validity began, by default the last whose TAFs "
        "have all ended. Amendments are not scored. A rate is null when there was "
        "nothing to count. The scores describe a month and not a single TAF: a month "
        "with fewer than 10 TAFs that a report can be held against is refused (422), "
        "one start hour is given only in a month with at least 10 TAFs of every start "
        "hour that was used, and an element with fewer than 10 TAFs behind it counts "
        "as nothing to count, whichever filter is used. More than 1000 TAFs, 20,000 METARs or 20,000 SPECIs are "
        "refused too."
    ),
    operation_id="forecastVerificationOrgTafs",
    responses={
        **AUTHENTICATED,
        status.HTTP_429_TOO_MANY_REQUESTS: {
            "model": RateLimitedBody,
            "description": "Too many requests, or the last score this account asked "
            "for is still being worked out; try again later",
        },
        503: {
            "model": ApiError,
            "description": "The weather database is unavailable, or other scores are "
            "still being worked out (with `Retry-After`)",
        },
    },
)
@limiter.limit(TAF_LIMIT, key_func=account_address)
async def taf_verification(
    *,
    request: Request,
    session: SessionDep,
    org: LimitedReader,
    aerodrome: Annotated[
        str, Query(pattern=r"^[A-Z]{4}$", description="ICAO location indicator")
    ] = "TGPY",
    start: Annotated[
        date | None,
        Query(
            ge=EARLIEST_DAY,
            le=LATEST_DAY,
            description="First day of the month; may be left out",
        ),
    ] = None,
    end: Annotated[
        date | None,
        Query(
            ge=EARLIEST_DAY,
            le=LATEST_DAY,
            description="Last day of the month; may be left out",
        ),
    ] = None,
    start_hour: Annotated[
        TafStartHour | None, Query(description="Only TAFs valid from this UTC hour")
    ] = None,
    include_groups: Annotated[
        bool,
        Query(description="Off scores the prevailing forecast without TEMPO and PROB"),
    ] = True,
) -> TafVerification:
    _ = request  # the rate limiter reads it
    first, last = taf_service.period(start, end)
    return await taf_service.taf_verification(
        session,
        account=str(org.user.id),
        organisation_id=org.organisation_id,
        aerodrome=aerodrome,
        start=first,
        end=last,
        start_hour=None if start_hour is None else int(start_hour),
        use_groups=include_groups,
    )
