"""Read and set the automatic-check limits (#1310, ``observations.qc_limits``).

The checks themselves are ``obs_qc.py``; ``store.py`` reads these rows when a value
is stored. A station row overrides the default row (NULL station) of the same
element. Setting replaces all seven thresholds; null switches a check off. Every
write is audited in the application database with the values before and after.
"""

from typing import Any, Final

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import service as audit_service
from src.auth.models import User
from src.exceptions import AppException

from . import obs_qc
from .schemas import QcFlaggedObservation, QcLimitsRead, QcLimitsUpdate

AUDIT_ENTITY: Final = "eregister_qc_limits"
FIELDS: Final = (
    "range_min",
    "range_max",
    "max_step",
    "step_window_minutes",
    "stuck_count",
    "spike_window",
    "spike_sigma",
)
_LIST = text(
    "SELECT station_id, element, range_min, range_max, max_step,"
    " step_window_minutes, stuck_count, spike_window, spike_sigma, updated_at"
    " FROM observations.qc_limits WHERE (CAST(:station AS text) IS NULL OR station_id IS NULL"
    " OR station_id = :station) ORDER BY element, station_id NULLS FIRST"
)
_BEFORE = text(
    "SELECT station_id, element, range_min, range_max, max_step,"
    " step_window_minutes, stuck_count, spike_window, spike_sigma, updated_at"
    " FROM observations.qc_limits WHERE element = :element AND coalesce(station_id, '') = :station FOR UPDATE"
)
_STATION = text("SELECT 1 FROM observations.stations WHERE station_id = :station")
_UPSERT = text(
    "INSERT INTO observations.qc_limits (station_id, element, range_min, range_max,"
    " max_step, step_window_minutes, stuck_count, spike_window, spike_sigma)"
    " VALUES (:station_id, :element, :range_min, :range_max, :max_step,"
    " :step_window_minutes, :stuck_count, :spike_window, :spike_sigma)"
    " ON CONFLICT (coalesce(station_id, ''), element) DO UPDATE SET"
    " range_min = EXCLUDED.range_min, range_max = EXCLUDED.range_max,"
    " max_step = EXCLUDED.max_step,"
    " step_window_minutes = EXCLUDED.step_window_minutes,"
    " stuck_count = EXCLUDED.stuck_count, spike_window = EXCLUDED.spike_window,"
    " spike_sigma = EXCLUDED.spike_sigma, updated_at = now()"
    " RETURNING station_id, element, range_min, range_max, max_step,"
    " step_window_minutes, stuck_count, spike_window, spike_sigma, updated_at"
)
_FLAGGED = text(
    "SELECT station_id, element, valid_time_utc, source, value, unit, qc_flags"
    " FROM observations.observations WHERE cardinality(qc_flags) > 0"
    " AND (CAST(:station AS text) IS NULL OR station_id = :station)"
    " AND (CAST(:element AS text) IS NULL OR element = :element)"
    " ORDER BY valid_time_utc DESC, station_id, element LIMIT :limit"
)


async def list_limits(
    register: AsyncSession, *, station_id: str | None
) -> list[QcLimitsRead]:
    rows = (await register.execute(_LIST, {"station": station_id})).mappings().all()
    return [QcLimitsRead.model_validate(dict(row)) for row in rows]


async def station_exists(register: AsyncSession, station_id: str) -> bool:
    return (
        await register.execute(_STATION, {"station": station_id})
    ).first() is not None


def refuse_unsuited(element: str, data: QcLimitsUpdate) -> None:
    """422 when a limit is given for a check that does not suit the element."""
    names = obs_qc.unsuited_checks(
        element,
        step=data.max_step is not None,
        stuck=data.stuck_count is not None,
        spike=data.spike_window is not None,
    )
    if not names:
        return
    listed = " and ".join([", ".join(names[:-1]), names[-1]] if names[1:] else names)
    verb = "checks do" if names[1:] else "check does"
    raise AppException(
        f"The {listed} {verb} not suit {element}. Leave those limits blank.", 422
    )


async def set_limits(
    register: AsyncSession, element: str, data: QcLimitsUpdate
) -> tuple[QcLimitsRead | None, QcLimitsRead]:
    """Upsert one element's limits. Returns (before, after); before is None on create."""
    before_row = (
        (
            await register.execute(
                _BEFORE, {"element": element, "station": data.station_id or ""}
            )
        )
        .mappings()
        .first()
    )
    params: dict[str, Any] = {**data.model_dump(), "element": element}
    after_row = (await register.execute(_UPSERT, params)).mappings().one()
    await register.commit()
    before = (
        None if before_row is None else QcLimitsRead.model_validate(dict(before_row))
    )
    return before, QcLimitsRead.model_validate(dict(after_row))


async def record_change(
    app_session: AsyncSession,
    *,
    user: User,
    before: QcLimitsRead | None,
    after: QcLimitsRead,
) -> None:
    """Audit entry (application database) with the thresholds before and after."""
    key = f"{after.station_id or '*'}:{after.element}"
    audit_service.set_actor(app_session, user.id)
    await audit_service.record_change(
        app_session,
        entity_type=AUDIT_ENTITY,
        entity_id=key,
        record_type=AUDIT_ENTITY,
        record_id=key,
        action="create" if before is None else "update",
        changes={
            name: (
                None if before is None else getattr(before, name),
                getattr(after, name),
            )
            for name in FIELDS
        },
    )
    await app_session.commit()


async def flagged(
    register: AsyncSession,
    *,
    station_id: str | None,
    element: str | None,
    limit: int,
) -> list[QcFlaggedObservation]:
    """Newest stored values that carry at least one automatic-check flag."""
    rows = (
        (
            await register.execute(
                _FLAGGED, {"station": station_id, "element": element, "limit": limit}
            )
        )
        .mappings()
        .all()
    )
    return [QcFlaggedObservation.model_validate(dict(row)) for row in rows]
