"""Latest accepted METAR for GMS Pro (#4449, epic #4459).

Outside the ``org`` zone like the aviationmet TAF read: gated by
``src.gmspro.access.GmsProReader`` (entitled ``gmsdash`` organisation member, or GMS
staff with ``gmsdash.guidance.view``), no ``eregister.*`` key. Reads the one aerodrome,
TGPY, from its register station; nothing about who observed or reviewed it leaves.
"""

from datetime import UTC, datetime, timedelta
from typing import Any

from fastapi import APIRouter, Response
from sqlalchemy import text

from src.gmspro.access import GmsProReader
from src.openapi_responses import AUTHENTICATED

from . import awc, metar_decode
from .dependencies import RegisterSession
from .metar import ICAO
from .schemas_gmspro import GmsProLatestMetar, GmsProMetar, GmsProMetarWind

router = APIRouter()

# The newest accepted observation that carries a METAR: a SYNOP entry's typed
# ``metar_text``, or the TAC of a METAR or SPECI row. A corrected original is skipped;
# a time in the future is a typo and never shown as current (as ``public.latest``), and
# a stored ``metar_text`` that is not text is no METAR (``value_types``). The text comes
# from the workbook the checks read (``encode.workbook_from_body``), flat or nested.
_LATEST_METAR = text(
    """
    SELECT o.observed_at, m.metar_text
    FROM register_observations o
    CROSS JOIN LATERAL (
      SELECT CASE WHEN jsonb_typeof(o.body -> 'workbook') = 'object'
                  THEN o.body -> 'workbook' ELSE o.body END AS wb
    ) b
    CROSS JOIN LATERAL (
      SELECT CASE WHEN o.kind <> 'SYNOP' THEN o.raw_tac
                  WHEN jsonb_typeof(b.wb -> 'metar_text') = 'string'
                  THEN b.wb ->> 'metar_text' END AS metar_text
    ) m
    WHERE o.station_id = :station
      AND o.state = 'accepted'
      AND o.observed_at <= :latest
      AND btrim(coalesce(m.metar_text, '')) <> ''
      AND NOT EXISTS (
        SELECT 1 FROM register_observations newer
        WHERE newer.supersedes_id = o.id AND newer.state <> 'rejected'
      )
    ORDER BY o.observed_at DESC, o.created_at DESC
    LIMIT 1
    """
)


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
    row = (
        (
            await session.execute(
                _LATEST_METAR,
                {
                    "station": awc.REGISTER_STATION_FOR[ICAO],
                    "latest": datetime.now(UTC) + timedelta(minutes=15),
                },
            )
        )
        .mappings()
        .first()
    )
    if row is None:
        return GmsProLatestMetar()
    raw = " ".join(row["metar_text"].replace("=", " ").split())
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
            observed_at=row["observed_at"],
            wind=wind,
            visibility_m=decoded.visibility_m,
            ceiling_ft=decoded.ceiling_ft,
            ceiling_unknown=decoded.ceiling_unknown,
            flight_category=decoded.flight_category,
        )
    )
