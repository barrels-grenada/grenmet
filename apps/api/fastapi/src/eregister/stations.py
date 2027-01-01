"""Station pressure amounts (owner confirmed for 78958, 2026-10-24).

The register works the pressures out of the barometer as read with four fixed
amounts per station: the total barometer correction (station pressure), and the
QFE, mean sea level and QNH offsets. 78958 is seeded by migration
``eregister_0006``; any other station stays empty until staff enter its amounts.
Reading is open to register staff; changing them needs ``eregister.stations.manage``.
"""

import logging
from datetime import UTC, datetime
from enum import StrEnum
from typing import Any

from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import service as audit_service
from src.auth.models import User
from src.exceptions import AppException

from . import database, gate
from .derive import PressureSettings
from .schemas import PressureAmount, StationSettings, StationSettingsUpdate

logger = logging.getLogger(__name__)

AUDIT_ENTITY = "eregister_station_settings"
AMOUNTS: tuple[PressureAmount, ...] = (
    "total_correction_hpa",
    "qfe_offset_hpa",
    "sea_level_offset_hpa",
    "qnh_offset_hpa",
)
_SELECT = text(
    "SELECT station_id, total_correction_hpa, qfe_offset_hpa, sea_level_offset_hpa,"
    " qnh_offset_hpa, updated_at, settings_updated_by, sends_enabled, send_from"
    " FROM observations.stations WHERE station_id = :station"
)
# Fixed column names, written out so no SQL is built from strings.
_LOCK = text(
    "SELECT 1 FROM observations.stations WHERE station_id = :station FOR UPDATE"
)
_UPDATE = text(
    "UPDATE observations.stations SET total_correction_hpa = :total_correction_hpa,"
    " qfe_offset_hpa = :qfe_offset_hpa, sea_level_offset_hpa = :sea_level_offset_hpa,"
    " qnh_offset_hpa = :qnh_offset_hpa, settings_updated_by = :actor,"
    " updated_at = now() WHERE station_id = :station"
    " RETURNING station_id, total_correction_hpa, qfe_offset_hpa,"
    " sea_level_offset_hpa, qnh_offset_hpa, updated_at, settings_updated_by,"
    " sends_enabled, send_from"
)


def _number(value: Any) -> float | None:
    return None if value is None else float(value)


def _settings(row: dict[str, Any]) -> StationSettings:
    amounts = {name: _number(row[name]) for name in AMOUNTS}
    return StationSettings(
        station_id=row["station_id"],
        **amounts,
        pending=[name for name in AMOUNTS if amounts[name] is None],
        updated_at=row["updated_at"],
        updated_by=row["settings_updated_by"],
        sends_enabled=row["sends_enabled"],
        send_from=None
        if row["send_from"] is None
        else row["send_from"].astimezone(UTC),
    )


def pressure_settings(settings: StationSettings | None) -> PressureSettings | None:
    if settings is None:
        return None
    return PressureSettings(
        total_correction_hpa=settings.total_correction_hpa,
        qfe_offset_hpa=settings.qfe_offset_hpa,
        sea_level_offset_hpa=settings.sea_level_offset_hpa,
        qnh_offset_hpa=settings.qnh_offset_hpa,
    )


async def get(register: AsyncSession, station_id: str) -> StationSettings | None:
    result = await register.execute(_SELECT, {"station": station_id})
    row = result.mappings().first()
    return None if row is None else _settings(dict(row))


async def pressure_for(
    register: AsyncSession | None, station_id: str | None
) -> PressureSettings | None:
    """The station's pressure amounts, or None (unknown station or register down)."""
    if register is None or not (station_id or "").strip():
        return None
    try:
        return pressure_settings(await get(register, (station_id or "").strip()))
    except SQLAlchemyError, OSError:
        # A failed statement leaves the transaction aborted: clear it so the caller's
        # next statement (the save lock) does not fail on a dead transaction.
        await register.rollback()
        return None


async def update(
    register: AsyncSession,
    station_id: str,
    data: StationSettingsUpdate,
    *,
    actor: str,
) -> tuple[StationSettings | None, StationSettings | None]:
    """Replace the amounts. Returns (before, after); both None for an unknown station."""
    # Lock the row so the before values are the ones this update replaces.
    await register.execute(_LOCK, {"station": station_id})
    before = await get(register, station_id)
    result = await register.execute(
        _UPDATE, {"station": station_id, "actor": actor, **data.model_dump()}
    )
    row = result.mappings().first()
    # Not committed: the caller writes the audit row first, then commits (#4263).
    await register.flush()
    return before, None if row is None else _settings(dict(row))


async def record_change(
    app_session: AsyncSession,
    *,
    user: User,
    station_id: str,
    before: StationSettings,
    after: StationSettings,
) -> None:
    """Audit entry (application database) with the amounts before and after."""
    audit_service.set_actor(app_session, user.id)
    await audit_service.record_change(
        app_session,
        entity_type=AUDIT_ENTITY,
        entity_id=station_id,
        record_type=AUDIT_ENTITY,
        record_id=station_id,
        action="update",
        changes={
            name: (getattr(before, name), getattr(after, name)) for name in AMOUNTS
        },
    )
    await app_session.commit()


_SET_SENDING = text(
    "UPDATE observations.stations SET sends_enabled = :enabled,"
    " send_from = :send_from, settings_updated_by = :actor, updated_at = now()"
    " WHERE station_id = :station"
    " RETURNING station_id, total_correction_hpa, qfe_offset_hpa,"
    " sea_level_offset_hpa, qnh_offset_hpa, updated_at, settings_updated_by,"
    " sends_enabled, send_from"
)


_SENDING = text(
    "SELECT sends_enabled, send_from FROM observations.stations"
    " WHERE station_id = :station"
)
_SENDING_SHARED = text(
    "SELECT sends_enabled, send_from FROM observations.stations"
    " WHERE station_id = :station FOR SHARE"
)

NO_FIRST_HOUR_MESSAGE = (
    "Set the first hour eRegister may send before you turn sending on"
)
CHANGE_WHILE_ON_MESSAGE = "Turn sending off before you change the first hour"
FIRST_HOUR_MOVED_MESSAGE = (
    "The first hour was changed after you read it. Check it and try again"
)


class RecordOnly(StrEnum):
    """Why an hour is recorded and not sent; the value goes into the audit log."""

    SWITCHED_OFF = "sends_enabled is off"
    BEFORE_SEND_FROM = "the hour is before send_from"


async def record_only(
    register: AsyncSession,
    station_id: str,
    observed_at: datetime,
    *,
    lock: bool = False,
) -> RecordOnly | None:
    """Why nothing may be sent for this hour; None when it may.

    Every send path asks this one question. The switch says whether eRegister sends at
    all; ``send_from`` says which hours are its own. An earlier hour belongs to the
    system that reported before, however and whenever it was recorded here. An unknown
    station is not held back: its sends are refused elsewhere. A station with no
    ``send_from`` has no earliest hour, which only one that was never switched off
    since ``eregister_0019`` can be, because switching on requires the value.

    ``lock`` reads under ``FOR SHARE``: ``set_sending`` takes ``FOR UPDATE`` on the
    same row, so a send that saw the switch on finishes before the switch changes
    and one that starts later sees it off (#4261).
    """
    query = _SENDING_SHARED if lock else _SENDING
    row = (await register.execute(query, {"station": station_id})).first()
    if row is None:
        return None
    if not row.sends_enabled:
        return RecordOnly.SWITCHED_OFF
    if row.send_from is not None and gate.valid_hour(observed_at) < row.send_from:
        return RecordOnly.BEFORE_SEND_FROM
    return None


async def send_from(register: AsyncSession, station_id: str) -> datetime | None:
    """The first hour eRegister may send for the station; None when not set."""
    found = await get(register, station_id)
    return None if found is None else found.send_from


async def send_from_if_readable(station_id: str) -> datetime | None:
    """``send_from`` for figures that do not need the register: None when unreadable."""
    register = database.create_session()
    if register is None:
        return None
    async with register:
        try:
            return await send_from(register, station_id)
        except SQLAlchemyError, OSError:
            # The figures then count earlier hours as missing, not as record only.
            logger.warning("eregister_send_from_unreadable", exc_info=True)
            return None


async def set_sending(
    register: AsyncSession,
    station_id: str,
    *,
    enabled: bool,
    actor: str,
    first_hour: datetime | None = None,
    check_read: bool = False,
    read_hour: datetime | None = None,
) -> tuple[StationSettings | None, StationSettings | None]:
    """Switch the sends on approval. Returns (before, after); None for no station.

    ``first_hour`` replaces ``send_from``; None keeps it, so a pause changes nothing.
    It is refused while sending stays on: moving it back would open hours that the
    other system reported, and moving it forward would leave queued ones behind.
    With ``check_read``, nothing changes unless ``read_hour`` is still the stored one.
    """
    await register.execute(_LOCK, {"station": station_id})
    before = await get(register, station_id)
    if before is None:
        return None, None
    # Under the station's row lock, so no other change can land before the write.
    if check_read and read_hour != before.send_from:
        await register.rollback()
        raise AppException(FIRST_HOUR_MOVED_MESSAGE, 409)
    new_first_hour = first_hour or before.send_from
    if enabled and before.sends_enabled and new_first_hour != before.send_from:
        await register.rollback()
        raise AppException(CHANGE_WHILE_ON_MESSAGE, 409)
    if enabled and new_first_hour is None:
        await register.rollback()
        raise AppException(NO_FIRST_HOUR_MESSAGE, 409)
    result = await register.execute(
        _SET_SENDING,
        {
            "station": station_id,
            "actor": actor,
            "enabled": enabled,
            "send_from": new_first_hour,
        },
    )
    row = result.mappings().first()
    # Not committed: the caller writes the audit row first, then commits (#4263).
    await register.flush()
    return before, None if row is None else _settings(dict(row))


def _iso(moment: datetime | None) -> str | None:
    return None if moment is None else moment.isoformat()


async def record_sending_change(
    app_session: AsyncSession,
    *,
    user: User,
    station_id: str,
    before: StationSettings,
    after: StationSettings,
) -> None:
    """Audit entry with the switch, and the first hour when it changed."""
    changes: dict[str, tuple[Any, Any]] = {
        "sends_enabled": (before.sends_enabled, after.sends_enabled)
    }
    if before.send_from != after.send_from:
        changes["send_from"] = (_iso(before.send_from), _iso(after.send_from))
    audit_service.set_actor(app_session, user.id)
    await audit_service.record_change(
        app_session,
        entity_type=AUDIT_ENTITY,
        entity_id=station_id,
        record_type=AUDIT_ENTITY,
        record_id=station_id,
        action="update",
        changes=changes,
    )
    await app_session.commit()
