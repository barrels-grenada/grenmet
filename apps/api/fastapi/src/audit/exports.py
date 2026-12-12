"""Audit rows of a data export (#2906): one when it starts, one when it finishes.

A streamed download can stop half way (a dropped connection, a failed batch). The
start row (``export``) says who asked for what and how many rows the count found;
the finish row (``export_done``) is written only after the last byte was produced,
with the rows sent. A start row with no finish row marks a truncated file.
Both share one ``record_id``, the export's id. Neither holds a personal value.
"""

import uuid
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import service
from src.database import async_session_factory

ENTITY_TYPE = "gms_export"
START = "export"
DONE = "export_done"


def _changes(values: dict[str, Any]) -> dict[str, tuple[Any, Any]]:
    return {key: (None, value) for key, value in values.items()}


async def record_start(
    session: AsyncSession,
    *,
    scope: str,
    export_id: uuid.UUID,
    actor_id: uuid.UUID,
    values: dict[str, Any],
) -> None:
    """Stage the start row on the caller's session; the caller commits."""
    service.set_actor(session, actor_id)
    await service.record_change(
        session,
        entity_type=ENTITY_TYPE,
        entity_id=scope,
        record_type="export",
        record_id=str(export_id),
        action=START,
        changes=_changes(values),
    )


async def record_done(
    *, scope: str, export_id: uuid.UUID, actor_id: uuid.UUID, rows: int
) -> None:
    """Write the finish row on a session of its own (the request's is closed)."""
    async with async_session_factory() as session:
        service.set_actor(session, actor_id)
        await service.record_change(
            session,
            entity_type=ENTITY_TYPE,
            entity_id=scope,
            record_type="export",
            record_id=str(export_id),
            action=DONE,
            changes=_changes({"rows_sent": rows}),
        )
        await session.commit()
