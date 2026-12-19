"""Public aerodrome weather for TGPY with an optional AI summary (ADR-0025 zone ``public``).

No authentication: the reports are public aeronautical products and the summary is
written for the public, never for flight planning. The route is rate limited per IP;
a summary costs one billed call at most once per distinct report pair, however many
visitors ask (``summary.py``).
"""

from typing import Any

from fastapi import APIRouter, Request, Response

from src.dependencies import SessionDep
from src.openapi_responses import RateLimitedBody
from src.rate_limit import limiter

from . import summary
from .schemas_summary import AerodromeWeatherPublic

router = APIRouter()


@router.get(
    "/public/aerodrome-weather",
    response_model=AerodromeWeatherPublic,
    summary="Current TAF and METAR for Maurice Bishop International (TGPY)",
    description=(
        "No authentication. The current issued TAF and the current METAR as issued, "
        "and, when the feature is switched on, a plain-language summary written by AI "
        "from those two reports (`summary` is null when it is off, a report is "
        "missing or expired, or the model's answer failed a check). The summary is not "
        "for flight planning; the official reports are authoritative."
    ),
    operation_id="aviationmetPublicAerodromeWeather",
    responses={429: {"model": RateLimitedBody, "description": "Rate limit exceeded"}},
)
@limiter.limit("600/minute")
async def public_aerodrome_weather(
    *, request: Request, response: Response, session: SessionDep
) -> Any:
    del request  # slowapi reads it from the signature to key the limit
    body = await summary.public_weather(session)
    response.headers["Cache-Control"] = "public, max-age=60"
    return body
