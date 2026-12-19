"""Routes of the public forecast and the sector outlook (#3001, moved from wxproducts).

URLs, tag, schemas and operation ids are unchanged. The weather database session
is the neutral one in ``src/published_products.py`` (installed by wxproducts); the
CAP session is the main database.
"""

import logging
from datetime import UTC, datetime
from typing import Annotated

from fastapi import APIRouter, Query, Response
from fastapi.responses import JSONResponse
from pydantic import ValidationError
from sqlalchemy.exc import SQLAlchemyError

from src.models import ProductFeedError
from src.published_products import WeatherSessionDep

from . import advisories, service
from .dependencies import AdvisorySessionDep
from .schemas import PublicForecast, SectorOutlook

router = APIRouter()
logger = logging.getLogger(__name__)
NO_STORE = {"Cache-Control": "no-store"}


@router.get(
    "/wxproducts/public/sector-outlook",
    response_model=SectorOutlook,
    status_code=200,
    summary="Alerts and warnings for the coming days, by sector",
    description=(
        "GMS alerts and CAP warnings in force from today for the requested number of "
        "days, each with the sectors it affects. An item with no sectors affects "
        "everyone. `complete` is false when a source could not be read."
    ),
    tags=["wxproducts"],
)
async def public_sector_outlook(
    *,
    cap_session: AdvisorySessionDep,
    weather_session: WeatherSessionDep,
    response: Response,
    days: Annotated[int, Query(ge=1, le=14)] = 7,
) -> SectorOutlook:
    response.headers.update(NO_STORE)
    return await advisories.sector_outlook(
        cap_session, weather_session, now=datetime.now(UTC), days=days
    )


@router.get(
    "/wxproducts/public/forecast",
    response_model=PublicForecast,
    status_code=200,
    summary="Select the public forecast periods",
    description="Five forecast periods selected using the server clock, with source revisions and explicit UTC validity times.",
    tags=["wxproducts"],
    responses={503: {"model": ProductFeedError}},
)
async def public_forecast(
    *, session: WeatherSessionDep, response: Response
) -> PublicForecast | JSONResponse:
    response.headers.update(NO_STORE)
    if session is not None:
        try:
            return await service.load_forecast(session, datetime.now(UTC))
        except SQLAlchemyError, OSError, TimeoutError, ValidationError:
            logger.warning("Public forecast unavailable")
    return JSONResponse(
        {"error": "Forecast information is unavailable"},
        status_code=503,
        headers=NO_STORE,
    )
