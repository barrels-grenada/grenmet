from typing import Annotated, Literal

from fastapi import APIRouter, Query, Request, Response

from src.rate_limit import limiter

from . import service
from .schemas import FlightBoardResponse

# The rows are batch-processed (a day old or more) and the poll runs every few
# minutes, so a browser may keep an answer this long and the edge (Cloudflare) a
# shorter time, then serve a stale one while it fetches a fresh one (#3259). The
# answer is public and the same for everyone.
BOARD_MAX_AGE_SECONDS = 300
BOARD_EDGE_MAX_AGE_SECONDS = 120
BOARD_STALE_SECONDS = 300
BOARD_CACHE_CONTROL = (
    f"public, max-age={BOARD_MAX_AGE_SECONDS}, "
    f"s-maxage={BOARD_EDGE_MAX_AGE_SECONDS}, "
    f"stale-while-revalidate={BOARD_STALE_SECONDS}"
)

router = APIRouter(prefix="/flights", tags=["flights"])


@router.get(
    "/board",
    response_model=FlightBoardResponse,
    summary="Recent flight movements for an airport",
    description=(
        "Public. Returns cached OpenSky movements (research use). The provider's "
        "arrival/departure data is batch-processed, so rows are from the previous "
        "day or earlier, not live. `available` is false when the feature flag "
        "FLIGHTS_OPENSKY_ENABLED is off or nothing is cached; clients must then "
        "show their own labelled sample."
    ),
)
@limiter.limit("60/minute")
async def get_flight_board(
    *,
    request: Request,
    response: Response,
    airport: Annotated[Literal["TGPY"], Query()] = "TGPY",
    board: Annotated[Literal["arrivals", "departures"], Query()] = "arrivals",
) -> FlightBoardResponse:
    _ = request
    response.headers["Cache-Control"] = BOARD_CACHE_CONTROL
    return await service.get_board(airport=airport, board=board)
