"""wxproducts' step in account deletion (``Domain.account_deletion``, #3423).

The weather database is separate from the main one, so this step cannot share the
deletion's transaction. It clears what the weather tables still hold of the person
in plain text once their access has ended (a weather database failure is logged, not raised, so it
cannot block the deletion): the name stored on their aviation drafts
(before migration 0008 every save copied it). The revision trails are append-only by
trigger and cannot be edited by the application; they hold the user id, and a name
that older rows keep is never shown, because history looks the name up in the main
database, where the deleted account reads as anonymous.
"""

import logging

from sqlalchemy import update
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.account_deletion import AccountDeletion, AfterAccessEnds

from . import database
from .models import AviationDraft

logger = logging.getLogger(__name__)


async def on_account_deleted(
    _session: AsyncSession, deletion: AccountDeletion
) -> AfterAccessEnds:
    async def clear() -> None:
        weather = database.create_session()
        if weather is None:  # no weather database configured: nothing stored
            return
        try:
            async with weather, weather.begin():
                await weather.execute(
                    update(AviationDraft)
                    .where(AviationDraft.actor_id == str(deletion.user_id))
                    .values(actor_name=None)
                )
        except SQLAlchemyError, OSError, TimeoutError:
            # A weather outage must not block the person's deletion. The name is
            # already hidden (reads resolve names from the anonymised account); the
            # clean-up is repeated by re-running the step for that id.
            logger.error("Weather draft name clean-up failed after account deletion")

    return clear
