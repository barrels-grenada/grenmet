"""The newest accepted METAR of the aerodrome in the register."""

from datetime import UTC, datetime, timedelta

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from . import awc
from .metar import ICAO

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


async def newest_accepted(register: AsyncSession) -> tuple[datetime, str] | None:
    """``(observed_at, text)``, or ``None`` when none is accepted."""
    result = await register.execute(
        _LATEST_METAR,
        {
            "station": awc.REGISTER_STATION_FOR[ICAO],
            "latest": datetime.now(UTC) + timedelta(minutes=15),
        },
    )
    row = result.first()
    if row is None:
        return None
    return row.observed_at, " ".join(row.metar_text.replace("=", " ").split())
