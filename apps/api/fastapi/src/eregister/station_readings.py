"""Raw device readings, independent of the manual register and its send paths."""

import logging
from datetime import UTC, datetime

import sqlalchemy as sa
from fastapi import Request
from fastapi.exceptions import RequestValidationError
from pydantic import ValidationError
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from src.organisations.push_agents_router import UploadDevice

from .exceptions import ReadingBatchTooLargeError, StationOutOfUseError
from .schemas import StationReadingBatch, StationReadingReceipt

logger = logging.getLogger(__name__)
MAX_BYTES = 256 * 1024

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


async def read_batch(request: Request) -> StationReadingBatch:
    declared = request.headers.get("content-length", "").lstrip("0")
    if declared.isdecimal() and (
        len(declared) > len(str(MAX_BYTES)) or int(declared) > MAX_BYTES
    ):
        raise ReadingBatchTooLargeError()
    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > MAX_BYTES:
            raise ReadingBatchTooLargeError()
        body.extend(chunk)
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
    received_at = datetime.now(UTC).replace(microsecond=0)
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
    inserted = await register.execute(
        insert(_readings).values(rows).on_conflict_do_nothing().returning(columns.tag)
    )
    stored = len(inserted.all())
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
        for r in readings:
            if content[r.observed_at, r.tag] != (r.value, r.status, r.raw):
                conflicts += 1
                logger.warning(
                    "Station reading conflict tag=%s observed_at=%s device_id=%s",
                    r.tag,
                    r.observed_at.isoformat(),
                    device.id,
                )
    return StationReadingReceipt(
        received_at=received_at,
        stored=stored,
        duplicates=len(rows) - stored - conflicts,
        conflicts=conflicts,
    )
