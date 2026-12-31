"""Canonical observation store (ADR-0032): idempotent upsert by natural key."""

import logging
from datetime import UTC, datetime

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from .obs_qc import Limits, Reading, check_value, fitted

logger = logging.getLogger(__name__)


def is_top_of_hour(moment: datetime) -> bool:
    utc = moment.astimezone(UTC)
    return utc.minute == 0 and utc.second == 0 and utc.microsecond == 0


async def _qc_flags(
    register: AsyncSession,
    *,
    station_id: str,
    element: str,
    valid_time_utc: datetime,
    source: str,
    value: float | None,
) -> list[str]:
    """Automatic-check flags for a value (#1310); warn only, never raises.

    Limits come from ``observations.qc_limits``: the station's own row, else the
    default row (NULL station). No row means no check, and a stored limit for a
    check that does not suit the element is ignored. A failure to read them is
    logged and the value is stored unflagged, inside a savepoint so the caller's
    transaction survives.
    """
    if value is None:
        return []
    try:
        async with register.begin_nested():
            row = (
                (
                    await register.execute(
                        text(
                            "SELECT range_min, range_max, max_step,"
                            " step_window_minutes, stuck_count, spike_window,"
                            " spike_sigma FROM observations.qc_limits"
                            " WHERE element = :element"
                            " AND (station_id = :station OR station_id IS NULL)"
                            " ORDER BY station_id IS NULL LIMIT 1"
                        ),
                        {"element": element, "station": station_id},
                    )
                )
                .mappings()
                .first()
            )
            if row is None:
                return []
            limits = fitted(element, Limits(**row))
            history: list[Reading] = []
            if limits.history_needed():
                rows = (
                    await register.execute(
                        text(
                            "SELECT valid_time_utc, value FROM observations.observations"
                            " WHERE station_id = :station AND element = :element"
                            " AND source = :source AND valid_time_utc < :time"
                            " AND value IS NOT NULL"
                            " ORDER BY valid_time_utc DESC LIMIT :n"
                        ),
                        {
                            "station": station_id,
                            "element": element,
                            "source": source,
                            "time": valid_time_utc,
                            "n": limits.history_needed(),
                        },
                    )
                ).all()
                history = [Reading(r[0], r[1]) for r in rows]
            return check_value(valid_time_utc, value, history, limits)
    except Exception:
        logger.exception("Automatic checks failed for %s %s", station_id, element)
        return []


async def upsert_observation(
    register: AsyncSession,
    *,
    station_id: str,
    element: str,
    valid_time_utc: datetime,
    source: str,
    value: float | None,
    unit: str | None = None,
    commit: bool = True,
) -> None:
    """Insert or update by ``(station, element, valid_time_utc, source)``.

    ``commit=False`` leaves the write in the caller's transaction (the reject
    restore, #4282), so it commits or rolls back together with the caller's work.

    The automatic checks (``obs_qc``) run first and their flags are stored in
    ``qc_flags``; they never block the write.

    Rows that are not top-of-hour are stored with ``is_hourly`` false and are
    never mapped to hourly products. Raises ``ValueError`` for a naive time.
    """
    if valid_time_utc.tzinfo is None:
        raise ValueError("valid_time_utc must be timezone-aware")
    flags = await _qc_flags(
        register,
        station_id=station_id,
        element=element,
        valid_time_utc=valid_time_utc.astimezone(UTC),
        source=source,
        value=value,
    )
    await register.execute(
        text(
            "INSERT INTO observations.observations (station_id, element,"
            " valid_time_utc, source, value, unit, is_hourly, qc_flags)"
            " VALUES (:station, :element, :time, :source, :value, :unit, :hourly,"
            " :flags) ON CONFLICT ON CONSTRAINT observations_natural_key DO UPDATE"
            " SET value = EXCLUDED.value, unit = EXCLUDED.unit,"
            " qc_flags = EXCLUDED.qc_flags, updated_at = now()"
        ),
        {
            "station": station_id,
            "element": element,
            "time": valid_time_utc.astimezone(UTC),
            "source": source,
            "value": value,
            "unit": unit,
            "hourly": is_top_of_hour(valid_time_utc),
            "flags": flags,
        },
    )
    if commit:
        await register.commit()
