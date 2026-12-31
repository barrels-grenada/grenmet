"""Latest accepted METAR for GMS Pro (#4449, epic #4459).

Outside the ``org`` zone like the aviationmet TAF read: gated by
``src.gmspro.access.GmsProReader`` (entitled ``gmsdash`` organisation member, or GMS
staff with ``gmsdash.guidance.view``), no ``eregister.*`` key. Reads the one aerodrome,
TGPY, from its register station; nothing about who observed or reviewed it leaves.
"""

from typing import Any

from fastapi import APIRouter, Response

from src.gmspro.access import GmsProReader
from src.openapi_responses import AUTHENTICATED

from . import latest_metar as latest_metar_source
from . import metar_decode
from .dependencies import RegisterSession
from .metar import ICAO
from .schemas_gmspro import GmsProLatestMetar, GmsProMetar, GmsProMetarWind

router = APIRouter()


@router.get(
    "/gmspro/metar/latest",
    response_model=GmsProLatestMetar,
    summary="Latest accepted METAR at TGPY (GMS Pro)",
    description=(
        "The newest accepted METAR of Maurice Bishop International (TGPY): the text, "
        "the observation time and the decoded wind, visibility, ceiling and flight "
        "category. `ceiling_unknown` is true when the report does not give the height "
        "of a ceiling or says nothing about the cloud: `ceiling_ft` null is then not a "
        "sky without a ceiling. `metar` is null when none is accepted. Requires GMS Pro access "
        "(`X-Barrels-Organisation` of an entitled organisation, or GMS staff with "
        "`gmsdash.guidance.view`)."
    ),
    operation_id="eregisterGmsProLatestMetar",
    responses={**AUTHENTICATED},
)
async def latest_metar(
    *, caller: GmsProReader, session: RegisterSession, response: Response
) -> Any:
    del caller
    response.headers["Cache-Control"] = "private, no-store"
    found = await latest_metar_source.newest_accepted(session)
    if found is None:
        return GmsProLatestMetar()
    observed_at, raw = found
    decoded = metar_decode.decode(raw)
    wind = (
        None
        if decoded.wind_speed_kt is None
        else GmsProMetarWind(
            direction_deg=decoded.wind_direction_deg,
            variable=decoded.wind_variable,
            speed_kt=decoded.wind_speed_kt,
            gust_kt=decoded.wind_gust_kt,
        )
    )
    return GmsProLatestMetar(
        metar=GmsProMetar(
            icao=ICAO,
            raw_text=raw,
            observed_at=observed_at,
            wind=wind,
            visibility_m=decoded.visibility_m,
            ceiling_ft=decoded.ceiling_ft,
            ceiling_unknown=decoded.ceiling_unknown,
            flight_category=decoded.flight_category,
        )
    )
