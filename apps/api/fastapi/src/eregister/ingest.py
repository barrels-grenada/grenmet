"""Write an accepted register SYNOP into the observation store (#1310, ADR-0032).

Acceptance is the one production path that writes ``observations.observations``
today. Every value goes through ``store.upsert_observation``, so the automatic
checks run and ``qc_flags`` are stored. Source is ``gate.SOURCE_MANUAL``, the same
name the publish gate uses for eRegister. Element names and units are fixed here
(°C, hPa, m/s, mm, m, %), and ``observations.qc_limits`` rows are set in them.

Best effort, like the send hand-off: a failure is logged and never undoes the
acceptance. A correction that is accepted has the same observation time, so it
replaces the stored value (and recomputes its flags).
"""

import logging
from collections.abc import Callable
from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from . import encode, rules, store
from .gate import SOURCE_MANUAL
from .schemas import SynopDecoded

logger = logging.getLogger(__name__)

KELVIN = 273.15
PA_PER_HPA = 100.0

# element -> (SynopDecoded field, unit, conversion from the decoded SI value)
ELEMENTS: dict[str, tuple[str, str, Callable[[float], float]]] = {
    "air_temperature": ("air_temperature_k", "degC", lambda v: v - KELVIN),
    "wet_bulb_temperature": ("wet_bulb_k", "degC", lambda v: v - KELVIN),
    "dew_point": ("dew_point_k", "degC", lambda v: v - KELVIN),
    "max_temperature": ("max_temperature_k", "degC", lambda v: v - KELVIN),
    "min_temperature": ("min_temperature_k", "degC", lambda v: v - KELVIN),
    "station_pressure": ("station_pressure_pa", "hPa", lambda v: v / PA_PER_HPA),
    "mean_sea_level_pressure": (
        "mean_sea_level_pressure_pa",
        "hPa",
        lambda v: v / PA_PER_HPA,
    ),
    "wind_direction": ("wind_direction_deg", "deg", float),
    "wind_speed": ("wind_speed_ms", "m/s", float),
    "wind_gust": ("wind_gust_ms", "m/s", float),
    "relative_humidity": ("relative_humidity_percent", "%", float),
    "visibility": ("visibility_m", "m", float),
    "total_cloud": ("total_cloud_percent", "%", float),
    "precipitation": ("precipitation_kg_m2", "mm", float),
    "rainfall_24h": ("rainfall_24h_kg_m2", "mm", float),
}


def station_values(decoded: SynopDecoded) -> list[tuple[str, str, float]]:
    """``(element, unit, value)`` for each decoded value that was reported."""
    if decoded.is_nil_report:
        return []
    found: list[tuple[str, str, float]] = []
    for element, (field, unit, convert) in ELEMENTS.items():
        raw = getattr(decoded, field)
        if raw is not None:
            found.append((element, unit, round(convert(float(raw)), 4)))
    return found


async def record_accepted(register: AsyncSession, observation_id: UUID) -> int:
    """Store the observation's values with their flags; returns how many rows.

    Never raises: a failure rolls back the register session and returns 0.
    """
    try:
        row: Any = (
            (
                await register.execute(
                    text(
                        "SELECT station_id, kind, observed_at, state, body"
                        " FROM register_observations WHERE id = :id"
                    ),
                    {"id": str(observation_id)},
                )
            )
            .mappings()
            .first()
        )
        if row is None or row["kind"] != "SYNOP" or row["state"] != "accepted":
            return 0
        observed_at: datetime = row["observed_at"]
        workbook = encode.workbook_from_body(row["body"] or {})
        _, decoded = rules.validate_synop(workbook, recompute=False)
        values = station_values(decoded)
        for element, unit, value in values:
            await store.upsert_observation(
                register,
                station_id=row["station_id"],
                element=element,
                valid_time_utc=observed_at,
                source=SOURCE_MANUAL,
                value=value,
                unit=unit,
            )
        return len(values)
    except Exception:
        logger.exception("Storing accepted observation %s failed", observation_id)
        await register.rollback()
        return 0
