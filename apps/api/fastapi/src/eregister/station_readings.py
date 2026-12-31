"""Raw device readings, independent of the manual register and its send paths."""

import logging
from datetime import UTC, date, datetime

import sqlalchemy as sa
from fastapi import Request
from fastapi.exceptions import RequestValidationError
from pydantic import ValidationError
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.requests import ClientDisconnect

from src.organisations.push_agents_router import UploadDevice

from .exceptions import (
    ReadingBatchTooLargeError,
    StationOutOfUseError,
    UploadAllowanceUsedError,
    UploadCutOffError,
)
from .schemas import StationReadingBatch, StationReadingReceipt

logger = logging.getLogger(__name__)
MAX_BYTES = 256 * 1024
#: What one device may store in a UTC day, in bytes of the stored rows: about 150,000
#: usual readings, so a station can also catch up on weeks without a connection.
DAILY_BYTES = 32 * 1024 * 1024

_readings = sa.table(
    "station_readings",
    sa.column("organisation_id", sa.Text),
    sa.column("binding_id", sa.Text),
    sa.column("observed_at", sa.DateTime(timezone=True)),
    sa.column("tag", sa.Text),
    sa.column("value", sa.Text),
    sa.column("status", sa.ARRAY(sa.Text)),
    sa.column("raw", sa.Text),
    sa.column("device_id", sa.Text),
    sa.column("received_at", sa.DateTime(timezone=True)),
)
_allowance = sa.table(
    "station_upload_allowance",
    sa.column("device_id", sa.Text),
    sa.column("day", sa.Date),
    sa.column("stored_bytes", sa.BigInteger),
)
_row_bytes = sa.literal_column("pg_column_size(station_readings.*)", sa.Integer)


async def read_batch(request: Request) -> StationReadingBatch:
    declared = request.headers.get("content-length", "").lstrip("0")
    if declared.isdecimal() and (
        len(declared) > len(str(MAX_BYTES)) or int(declared) > MAX_BYTES
    ):
        raise ReadingBatchTooLargeError()
    body = bytearray()
    try:
        async for chunk in request.stream():
            if len(body) + len(chunk) > MAX_BYTES:
                raise ReadingBatchTooLargeError()
            body.extend(chunk)
    except ClientDisconnect:
        # A lost link is no fault of the server. The station sends the batch again.
        raise UploadCutOffError() from None
    try:
        return StationReadingBatch.model_validate_json(body)
    except ValidationError as exc:
        raise RequestValidationError(
            [
                {**error, "loc": ("body", *error["loc"])}
                for error in exc.errors(
                    include_url=False, include_context=False, include_input=False
                )
            ]
        ) from None


async def _used_today(register: AsyncSession, device_id: str, day: date) -> int:
    """What the device has stored on ``day``. Locks its row until the commit, so
    uploads of one device that overlap are counted one after the other. An upload
    that waited past midnight counts on the newer day."""
    row = insert(_allowance).values(device_id=device_id, day=day, stored_bytes=0)
    counted = _allowance.c.day >= row.excluded.day
    used = await register.scalar(
        row.on_conflict_do_update(
            index_elements=[_allowance.c.device_id],
            set_={
                "day": sa.func.greatest(_allowance.c.day, row.excluded.day),
                "stored_bytes": sa.case(
                    (counted, _allowance.c.stored_bytes),
                    else_=row.excluded.stored_bytes,
                ),
            },
        ).returning(_allowance.c.stored_bytes)
    )
    return used or 0


async def require_in_use(register: AsyncSession, binding_id: str) -> None:
    """Refuse a station that the station register has out of use. The row stays locked
    until the commit, so the two cannot pass each other. A station that is not in the
    register is known by its pairing alone. The register has no organisation: an id in
    it means the same station for every organisation."""
    in_use = await register.scalar(
        sa.text(
            "SELECT active FROM observations.stations WHERE station_id = :station"
            " FOR SHARE"
        ),
        {"station": binding_id},
    )
    if in_use is False:
        raise StationOutOfUseError()


async def store(
    register: AsyncSession,
    device: UploadDevice,
    binding_id: str,
    batch: StationReadingBatch,
) -> StationReadingReceipt:
    """Store what is new. The daily allowance is looked at before the batch, so the
    batch that reaches it is still stored whole."""
    received_at = datetime.now(UTC).replace(microsecond=0)
    used = await _used_today(register, device.id, received_at.date())
    if used >= DAILY_BYTES:
        raise UploadAllowanceUsedError(received_at)
    # Take keys in a consistent order across overlapping batches. Stable sorting
    # preserves the first occurrence of each key within the request.
    readings = sorted(batch.readings, key=lambda r: (r.observed_at, r.tag))
    rows = [
        {
            **reading.model_dump(),
            "organisation_id": device.organisation_id,
            "binding_id": binding_id,
            "device_id": device.id,
            "received_at": received_at,
        }
        for reading in readings
    ]
    columns = _readings.c
    inserted = await register.scalars(
        insert(_readings).values(rows).on_conflict_do_nothing().returning(_row_bytes)
    )
    sizes = inserted.all()
    stored = len(sizes)
    if stored:
        await register.execute(
            sa.update(_allowance)
            .where(_allowance.c.device_id == device.id)
            .values(stored_bytes=used + sum(sizes))
        )
        if used + sum(sizes) >= DAILY_BYTES:
            logger.warning("Station upload allowance used device_id=%s", device.id)
    conflicts = 0
    if stored < len(rows):
        # Under READ COMMITTED a second statement sees a concurrent winner
        # even when it committed while the INSERT waited for its unique key.
        keys = {(r.observed_at, r.tag) for r in readings}
        saved = await register.execute(
            sa.select(
                columns.observed_at,
                columns.tag,
                columns.value,
                columns.status,
                columns.raw,
            ).where(
                columns.organisation_id == device.organisation_id,
                columns.binding_id == binding_id,
                sa.tuple_(columns.observed_at, columns.tag).in_(keys),
            )
        )
        content = {(r.observed_at, r.tag): (r.value, r.status, r.raw) for r in saved}
        changed = [
            r
            for r in readings
            if content[r.observed_at, r.tag] != (r.value, r.status, r.raw)
        ]
        conflicts = len(changed)
        if changed:
            logger.warning(
                "Station reading conflicts count=%d device_id=%s first tag=%s observed_at=%s",
                conflicts,
                device.id,
                changed[0].tag,
                changed[0].observed_at.isoformat(),
            )
    return StationReadingReceipt(
        received_at=received_at,
        stored=stored,
        duplicates=len(rows) - stored - conflicts,
        conflicts=conflicts,
    )
