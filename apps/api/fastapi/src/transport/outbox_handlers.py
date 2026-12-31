"""Outbox topic owned by transport (ADR-0026): clear a deleted rider's data.

Queued by ``account_deletion.on_account_deleted``. Idempotent. The bus database has
no shared transaction with the outbox row, so a failure raises and the outbox tries
again. Import this module (the worker does, via the manifest) to register the handler.
"""

import logging
from uuid import UUID

from sqlalchemy import delete
from sqlalchemy.ext.asyncio import AsyncSession

from src import outbox

from . import database
from .account_deletion import CLEAR_RIDER
from .models import CheckIn, CheckInUndo, RiderStop

logger = logging.getLogger(__name__)


@outbox.handler(CLEAR_RIDER)
async def clear_rider(_session: AsyncSession, message: outbox.OutboxMessage) -> None:
    user_id = UUID(str(message.payload["user_id"]))
    bus = database.create_session()
    if bus is None:  # no bus database configured: nothing stored
        return
    try:
        async with bus, bus.begin():
            await bus.execute(delete(CheckIn).where(CheckIn.rider_user_id == user_id))
            await bus.execute(
                delete(CheckInUndo).where(CheckInUndo.rider_user_id == user_id)
            )
            await bus.execute(
                delete(RiderStop).where(RiderStop.rider_user_id == user_id)
            )
    except Exception:
        logger.error(
            "Bus rider clean-up failed after account deletion",
            extra={"user_id": str(user_id)},
        )
        raise
