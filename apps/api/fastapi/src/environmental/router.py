from typing import Annotated

from fastapi import APIRouter, Query, Request, Response

from src.dependencies import SessionDep
from src.rate_limit import limiter

from . import service
from .points import PointId, get_point
from .schemas import (
    AirResponse,
    ClimateDailyResponse,
    EarthquakesResponse,
    MarineResponse,
    NaturalEventsResponse,
    SpaceWeatherResponse,
)

router = APIRouter(prefix="/environment", tags=["environment"])

# Forecasts refresh a few times a day: let Cloudflare hold them for 30 minutes
# and serve stale while it revalidates. Unavailable answers stay short-lived so
# a freshly configured fetch shows up quickly.
CACHE_AVAILABLE = "public, max-age=300, s-maxage=1800, stale-while-revalidate=3600"
CACHE_UNAVAILABLE = "public, max-age=60, s-maxage=120"


@router.get(
    "/marine",
    response_model=MarineResponse,
    summary="Marine forecast for a Grenada coastal point",
    description=(
        "Public. Significant wave height, primary swell height/period/direction "
        "and sea surface temperature from the Copernicus Marine global analysis "
        "and forecast. External data, not a GMS product. `available` is false "
        "when Copernicus credentials are unset or nothing has been fetched; "
        "clients must show an unavailable state, never sample data."
    ),
)
@limiter.limit("60/minute")
async def get_marine(
    *,
    request: Request,
    response: Response,
    session: SessionDep,
    point: Annotated[PointId, Query()] = "st-georges",
) -> MarineResponse:
    _ = request
    result = await service.get_marine(session, get_point(point))
    response.headers["Cache-Control"] = (
        CACHE_AVAILABLE if result.available else CACHE_UNAVAILABLE
    )
    return result


@router.get(
    "/air",
    response_model=AirResponse,
    summary="UV index and Saharan dust forecast for a Grenada point",
    description=(
        "Public. UV index (step-mean) and dust aerosol optical depth at 550 nm "
        "from the Copernicus Atmosphere Monitoring Service global forecast. "
        "External data, not a GMS product. `available` is false when CAMS "
        "credentials are unset or nothing has been fetched."
    ),
)
@limiter.limit("60/minute")
async def get_air(
    *,
    request: Request,
    response: Response,
    session: SessionDep,
    point: Annotated[PointId, Query()] = "st-georges",
) -> AirResponse:
    _ = request
    result = await service.get_air(session, get_point(point))
    response.headers["Cache-Control"] = (
        CACHE_AVAILABLE if result.available else CACHE_UNAVAILABLE
    )
    return result


@router.get(
    "/public/climate-daily",
    response_model=ClimateDailyResponse,
    summary="NASA POWER daily rainfall and solar series for a Grenada point",
    description=(
        "Public. Daily corrected precipitation (mm) and all-sky surface solar "
        "irradiance (kWh/m2) from NASA POWER, a satellite and model estimate for "
        "a grid cell, not a station record. Credit NASA POWER (see `attribution`); "
        "never a GMS product. The newest `days` stored days, oldest first. "
        "`available` is false when the fetch is switched off or nothing has been "
        "stored; clients must show an unavailable state, never sample data."
    ),
)
@limiter.limit("60/minute")
async def get_climate_daily(
    *,
    request: Request,
    response: Response,
    session: SessionDep,
    point: Annotated[PointId, Query()],
    days: Annotated[int, Query(ge=1, le=366)] = 30,
) -> ClimateDailyResponse:
    _ = request
    result = await service.get_climate_daily(session, get_point(point), days=days)
    # The series changes once a day: let Cloudflare hold it for 6 hours.
    response.headers["Cache-Control"] = (
        "public, max-age=900, s-maxage=21600, stale-while-revalidate=86400"
        if result.available
        else CACHE_UNAVAILABLE
    )
    return result


@router.get(
    "/public/earthquakes",
    response_model=EarthquakesResponse,
    summary="Recent earthquakes within 500 km of Grenada",
    description=(
        "Public. Earthquakes of magnitude 4 and above within 500 km of Grenada "
        "(12.1N, 61.7W) from the USGS Earthquake Hazards Program, newest first. "
        "Credit USGS (see `attribution`); never a GMS product and never a "
        "replacement for official warnings. `available` is false when the fetch "
        "is switched off or no fetch has succeeded yet; clients must show an unavailable "
        "state, never sample data."
    ),
)
@limiter.limit("60/minute")
async def get_earthquakes(
    *,
    request: Request,
    response: Response,
    session: SessionDep,
    days: Annotated[int, Query(ge=1, le=365)] = 30,
    min_magnitude: Annotated[float, Query(ge=0, le=10)] = 4.0,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
) -> EarthquakesResponse:
    _ = request
    result = await service.get_earthquakes(
        session, days=days, min_magnitude=min_magnitude, limit=limit
    )
    # The list changes a few times a day: let Cloudflare hold it for 5 minutes.
    response.headers["Cache-Control"] = (
        "public, max-age=60, s-maxage=300, stale-while-revalidate=900"
        if result.available
        else CACHE_UNAVAILABLE
    )
    return result


@router.get(
    "/public/space-weather",
    response_model=SpaceWeatherResponse,
    summary="Current NOAA space-weather scales and alerts",
    description=(
        "Public. The current NOAA scales for geomagnetic storms (G), solar "
        "radiation storms (S) and radio blackouts (R), each 0 to 5, and recent "
        "SWPC alerts, newest first. They matter for HF radio and GNSS. Credit "
        "NOAA SWPC (see `attribution`); never a GMS product and never a "
        "replacement for official warnings. `available` is false when the fetch "
        "is switched off or no fetch has succeeded yet; clients must show an "
        "unavailable state, never sample data."
    ),
)
@limiter.limit("60/minute")
async def get_space_weather(
    *,
    request: Request,
    response: Response,
    session: SessionDep,
    hours: Annotated[int, Query(ge=1, le=168)] = 24,
    limit: Annotated[int, Query(ge=1, le=100)] = 20,
) -> SpaceWeatherResponse:
    _ = request
    result = await service.get_space_weather(session, hours=hours, limit=limit)
    # SWPC updates every few minutes: let Cloudflare hold it for 2 minutes.
    response.headers["Cache-Control"] = (
        "public, max-age=60, s-maxage=120, stale-while-revalidate=600"
        if result.available
        else CACHE_UNAVAILABLE
    )
    return result


@router.get(
    "/public/natural-events",
    response_model=NaturalEventsResponse,
    summary="Recent natural events (volcanoes, wildfires, storms) near Grenada",
    description=(
        "Public. Open and recently closed natural events within 1000 km of Grenada "
        "(12.1N, 61.7W) from NASA EONET, newest first, optionally one `category` "
        "(for example `volcanoes`, `wildfires`, `severeStorms`). Credit NASA (see "
        "`attribution`); never a GMS product and never a replacement for official "
        "warnings. `available` is false when the fetch is switched off or no fetch "
        "has succeeded yet; clients must show an unavailable state, never sample "
        "data."
    ),
)
@limiter.limit("60/minute")
async def get_natural_events(
    *,
    request: Request,
    response: Response,
    session: SessionDep,
    days: Annotated[int, Query(ge=1, le=365)] = 30,
    category: Annotated[str | None, Query(max_length=40, pattern="^[A-Za-z]+$")] = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
) -> NaturalEventsResponse:
    _ = request
    result = await service.get_natural_events(
        session, days=days, category=category, limit=limit
    )
    # The list changes a few times a day: let Cloudflare hold it for 10 minutes.
    response.headers["Cache-Control"] = (
        "public, max-age=60, s-maxage=600, stale-while-revalidate=1800"
        if result.available
        else CACHE_UNAVAILABLE
    )
    return result
