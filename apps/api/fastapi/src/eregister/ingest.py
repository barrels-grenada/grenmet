"""Write an accepted register SYNOP into the observation store (#1310, ADR-0032).

Acceptance is the one production path that writes ``observations.observations``
today. Every value goes through ``store.upsert_observation``, so the automatic
checks run and ``qc_flags`` are stored. Source is ``gate.SOURCE_MANUAL``, the same
name the publish gate uses for eRegister. Element names and units are fixed here
(°C, hPa, m/s, mm, m, %), and ``observations.qc_limits`` rows are set in them.

Best effort, like the send hand-off: a failure is logged and never undoes the
acceptance. A correction that is accepted has the same observation time, so it
replaces the stored value (and recomputes its flags).

One commit: an observation's values are upserted, and the elements it lacks are
removed, in one transaction, so they are saved together or not at all.

One store at a time for a station-hour (``_lock_hour``, #2597): an observation and its
correction write the same rows, so the state that decides what to store is read under
the lock.
"""

import logging
from collections.abc import Callable
from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from . import rules, store
from .encoders import encode
from .gate import SOURCE_MANUAL, valid_hour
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


async def _rollback(register: AsyncSession) -> None:
    """Roll back without ever raising: the caller's hand-off must still run."""
    try:
        await register.rollback()
    except Exception:
        logger.exception("Rollback after a failed observation store also failed")


async def _lock_hour(
    register: AsyncSession, station_id: str, observed_at: datetime
) -> None:
    """One store at a time for a station-hour, held to the end of the transaction.

    Taken before any stored value is touched, so two stores cannot lock those rows in
    opposite order. A reject already holds its ``register_observations`` rows when it
    waits here; that is safe, because a store holding this lock only reads that table.
    """
    key = f"eregister-store:{station_id}:{valid_hour(observed_at).isoformat()}"
    await register.execute(
        select(func.pg_advisory_xact_lock(func.hashtextextended(key, 0)))
    )


async def _drop_other_elements(
    register: AsyncSession,
    station_id: str,
    observed_at: datetime,
    keep: list[str],
) -> None:
    """Remove stored values for the hour whose element is not in ``keep``."""
    await register.execute(
        text(
            "DELETE FROM observations.observations WHERE station_id = :station"
            " AND valid_time_utc = :time AND source = :source"
            " AND NOT (element = ANY(CAST(:keep AS text[])))"
        ),
        {
            "station": station_id,
            "time": observed_at,
            "source": SOURCE_MANUAL,
            "keep": keep,
        },
    )


async def _store_accepted(register: AsyncSession, observation_id: UUID) -> int:
    """Upsert the accepted SYNOP's values and drop the other elements; may raise.

    Never commits: every write stays in the caller's transaction. The state and the
    body are read under the hour's lock, so a store that waited for a correction (or a
    rejection) sees that decision. The station and time of a saved row never change.
    """
    hour = (
        await register.execute(
            text(
                "SELECT station_id, observed_at FROM register_observations"
                " WHERE id = :id"
            ),
            {"id": str(observation_id)},
        )
    ).first()
    if hour is None:
        return 0
    await _lock_hour(register, hour.station_id, hour.observed_at)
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
            commit=False,
        )
    await _drop_other_elements(
        register, row["station_id"], observed_at, [e for e, _, _ in values]
    )
    return len(values)


async def record_accepted(register: AsyncSession, observation_id: UUID) -> int:
    """Store the observation's values with their flags; returns how many rows.

    Elements the observation no longer reports (a correction that left one out)
    are removed. All of it is committed once, so a failure (the commit included)
    leaves the stored values as they were. Never raises: a failure rolls back the
    register session and returns 0.
    """
    try:
        stored = await _store_accepted(register, observation_id)
        await register.commit()
        return stored
    except Exception:
        logger.exception("Storing accepted observation %s failed", observation_id)
        await _rollback(register)
        return 0


async def restore_after_reject(register: AsyncSession, rejected_id: UUID) -> int:
    """After a correction is rejected, store the original's values again.

    Runs inside the caller's open transaction (``qc.transition``, before its commit,
    #4282): nothing here commits, the original row is locked (``FOR UPDATE``) so a
    concurrent decision on it waits, and the whole restore sits in a savepoint, so a
    failure part-way leaves the values exactly as they were (the reject itself still
    commits; the failure is logged). The original's values overwrite the correction's
    and the elements it lacks are dropped; when the original is not accepted again
    (a restored draft was never stored) the correction's values are dropped. Only a
    SYNOP correction acts: another kind never owns the stored SYNOP values.
    """
    try:
        async with register.begin_nested():
            row: Any = (
                (
                    await register.execute(
                        text(
                            "SELECT station_id, kind, observed_at, supersedes_id"
                            " FROM register_observations WHERE id = :id"
                        ),
                        {"id": str(rejected_id)},
                    )
                )
                .mappings()
                .first()
            )
            if row is None or row["kind"] != "SYNOP" or row["supersedes_id"] is None:
                return 0
            await _lock_hour(register, row["station_id"], row["observed_at"])
            original_id = UUID(str(row["supersedes_id"]))
            state = (
                await register.execute(
                    text(
                        "SELECT state FROM register_observations"
                        " WHERE id = :id FOR UPDATE"
                    ),
                    {"id": str(original_id)},
                )
            ).scalar_one_or_none()
            if state != "accepted":
                # A restored draft was never stored: the correction's values go.
                await _drop_other_elements(
                    register, row["station_id"], row["observed_at"], []
                )
                return 0
            # Upsert the original's values, then drop only the elements it lacks.
            return await _store_accepted(register, original_id)
    except Exception:
        logger.exception("Restoring values after rejecting %s failed", rejected_id)
        return 0
