"""Outbox topic owned by wxproducts (ADR-0026): clear a deleted person's draft names.

Queued by ``account_deletion.on_account_deleted``. Idempotent (a repeat clears
nothing). It touches the weather database, which has no shared transaction with the
outbox row, so a failure raises: the outbox retries with backoff and dead-letters
after its attempts. Only the account id is in the payload.

Import this module (the worker does, via the manifest) to register the handler.
"""

import logging

from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from src import outbox
from src.worker import cron_monitor

from . import database
from .account_deletion import CLEAR_DRAFT_NAMES
from .models import AviationDraft

logger = logging.getLogger(__name__)


@outbox.handler(CLEAR_DRAFT_NAMES)
async def clear_draft_names(
    _session: AsyncSession, message: outbox.OutboxMessage
) -> None:
    user_id = str(message.payload["user_id"])
    weather = database.create_session()
    if weather is None:
        await cron_monitor.missing_database(
            "clear_draft_names", "WXPRODUCTS_DATABASE_URL"
        )
        return
    try:
        async with weather, weather.begin():
            await weather.execute(
                update(AviationDraft)
                .where(AviationDraft.actor_id == user_id)
                .values(actor_name=None)
            )
    except Exception:
        logger.error(
            "Weather draft name clean-up failed after account deletion",
            extra={"user_id": user_id},
        )
        raise
