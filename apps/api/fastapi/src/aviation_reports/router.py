from typing import Annotated

from fastapi import APIRouter, Query, Response

from src.alert_sources import WeatherSessionDep
from src.iwxxm import aviation_rules
from src.models import AuthoringError
from src.utils.query_types import SqlDatetime, SqlText

from .dependencies import AviationAuthorDep, ProductAuthorDep
from .observation_service import list_observations
from .observations import ObservationKind, ObservationList
from .schemas import AviationValidationRequest, AviationValidationResponse

router = APIRouter()
# Mounted before the rest of the wxproducts routes, where this route used to be
# first, so the OpenAPI path order stays as it was (#3001).
observations_router = APIRouter()
NO_STORE = {"Cache-Control": "no-store"}


@observations_router.get(
    "/wxproducts/observations",
    response_model=ObservationList,
    summary="List time-aligned meteorological observations",
    description=(
        "Read-only compatibility view for SYNOP, METAR and SPECI. "
        "Original payloads and representation provenance are preserved."
    ),
    tags=["wxproducts"],
    responses={401: {"model": AuthoringError}, 403: {"model": AuthoringError}},
)
async def load_observations(
    *,
    _author: ProductAuthorDep,
    session: WeatherSessionDep,
    response: Response,
    kind: ObservationKind,
    station: Annotated[SqlText | None, Query(min_length=1, max_length=32)] = None,
    start: SqlDatetime | None = None,
    end: SqlDatetime | None = None,
    limit: Annotated[int, Query(ge=1, le=500)] = 100,
) -> ObservationList:
    response.headers.update(NO_STORE)
    # ProductAuthorDep authenticates staff access; observation ownership remains in SURFACE.
    rows = await list_observations(
        session, kind=kind, station=station, start=start, end=end, limit=limit
    )
    return ObservationList(observations=rows)


@router.post(
    "/wxproducts/aviation/drafts/validate",
    response_model=AviationValidationResponse,
    tags=["wxproducts"],
    responses={403: {"model": AuthoringError}},
    summary="Validate a coded METAR, SPECI or TAF",
    description=(
        "Checks the coded text against WMO-No. 306 FM 15/16/51 and ICAO Annex 3 "
        "coding rules. Findings are advisory: errors are code violations, warnings "
        "are reporting practice. Nothing is saved, issued or transmitted."
    ),
)
async def validate_aviation_message(
    *,
    _author: AviationAuthorDep,
    response: Response,
    body: AviationValidationRequest,
) -> AviationValidationResponse:
    response.headers.update(NO_STORE)
    issues = aviation_rules.validate_aviation(
        body.kind,
        body.station,
        body.message,
        observed_at=body.observed_at,
        issued_at=body.issued_at,
        valid_from=body.valid_from,
        valid_to=body.valid_to,
        previous_message=body.previous_message,
    )
    return AviationValidationResponse(
        valid=not any(issue.severity == "error" for issue in issues), issues=issues
    )
