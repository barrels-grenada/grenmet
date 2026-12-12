"""Register export (#2906): observations in a date range, as CSV or JSON.

Needs ``eregister.observations.export``. Only QC-accepted observations leave: not drafts,
awaiting ones, rejected, superseded or imported archive rows. Each row is one register observation: station, kind,
observation time, state, review time and the coded body. The recording user's id is
never exported; the body's ``observer_initials`` and the free-text entries (notes,
remarks, special phenomena, national text, METAR text) are removed, and so is anything email-shaped. Batches are
read by keyset on ``(observed_at, id)``, each on a session of its own.
"""

from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import AbstractAsyncContextManager, asynccontextmanager
from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from src.utils.export_stream import (
    BATCH_SIZE,
    ExportFormat,
    encode,
    scrub_personal,
)

from . import database
from .exceptions import RegisterDatabaseUnavailableError

COLUMNS = (
    "id",
    "station_id",
    "station_name",
    "kind",
    "observed_at",
    "state",
    "reviewed_at",
    "fields",
)
#: Personal and free-text entries of the coded body, never exported.
PERSONAL_ENTRIES = (
    "observer_initials",
    "notes",
    "s3_remarks",
    "s3_special_phenomena",
    "s5_national",
    "metar_text",
)

_RANGE = """
    FROM register_observations
    WHERE state = 'accepted'
      AND observed_at >= :start AND observed_at < :end
      AND (CAST(:station AS text) IS NULL OR station_id = :station)
"""


async def count(
    session: AsyncSession, start: datetime, end: datetime, station: str | None
) -> int:
    result = await session.scalar(
        text("SELECT count(*) " + _RANGE),
        {"start": start, "end": end, "station": station},
    )
    return int(result or 0)


@asynccontextmanager
async def _batch_session() -> AsyncIterator[AsyncSession]:
    session = database.create_session()
    if session is None:
        raise RegisterDatabaseUnavailableError()
    async with session:
        yield session


def batch_session() -> AbstractAsyncContextManager[AsyncSession]:
    """One session for one batch (tests replace this)."""
    return _batch_session()


def _squash(key: object) -> str:
    """A key without case or ``_``/``-`` separators, so observerInitials,
    OBSERVER_INITIALS and observer_initials compare equal."""
    return str(key).lower().replace("_", "").replace("-", "")


_PERSONAL_SQUASHED = frozenset(_squash(k) for k in PERSONAL_ENTRIES)


def _without_personal(value: Any) -> Any:
    """A copy with every personal entry removed at any depth: a body can nest the
    coded entries under ``workbook`` (derive, encode, public). Keys match ignoring
    case and ``_``/``-`` separators."""
    if isinstance(value, dict):
        return {
            k: _without_personal(v)
            for k, v in value.items()
            if _squash(k) not in _PERSONAL_SQUASHED
        }
    if isinstance(value, list):
        return [_without_personal(v) for v in value]
    return value


def _row(record: dict[str, Any]) -> dict[str, Any]:
    body = record["body"] if isinstance(record["body"], dict) else {}
    return {
        "id": str(record["id"]),
        "station_id": record["station_id"],
        "station_name": record["station_name"],
        "kind": record["kind"],
        "observed_at": record["observed_at"],
        "state": record["state"],
        "reviewed_at": record["reviewed_at"],
        "fields": scrub_personal(_without_personal(body)),
    }


async def _batches(
    start: datetime, end: datetime, station: str | None
) -> AsyncIterator[list[dict[str, Any]]]:
    after_at: datetime | None = None
    after_id: UUID | None = None
    while True:
        async with batch_session() as session:
            result = await session.execute(
                text(
                    "SELECT id, station_id, station_name, kind::text AS kind,"
                    " observed_at, state::text AS state, reviewed_at, body "
                    + _RANGE
                    + " AND (CAST(:after_at AS timestamptz) IS NULL"
                    " OR (observed_at, id) > (CAST(:after_at AS timestamptz), CAST(:after_id AS uuid)))"
                    " ORDER BY observed_at, id LIMIT :size"
                ),
                {
                    "start": start,
                    "end": end,
                    "station": station,
                    "after_at": after_at,
                    "after_id": after_id,
                    "size": BATCH_SIZE,
                },
            )
            rows = [dict(r) for r in result.mappings()]
        if not rows:
            return
        after_at, after_id = rows[-1]["observed_at"], rows[-1]["id"]
        yield [_row(r) for r in rows]


def stream(
    start: datetime,
    end: datetime,
    station: str | None,
    export_format: ExportFormat,
    on_complete: Callable[[int], Awaitable[None]] | None = None,
) -> AsyncIterator[bytes]:
    return encode(
        _batches(start, end, station),
        columns=COLUMNS,
        export_format=export_format,
        on_complete=on_complete,
    )
