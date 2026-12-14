"""wxproducts' step in account deletion (``Domain.account_deletion``, #3423).

The weather database is separate from the main one, so the deletion's transaction
cannot clear it. The step queues an outbox row (topic ``wxproducts.clear_draft_names``,
payload the account id only) in the deletion's own transaction, so it commits with
the deletion; the worker's handler (``outbox_handlers``) clears the name stored on
the person's aviation drafts (before migration 0008 every save copied it), retries
on a weather outage and dead-letters after the outbox's attempts. The revision
trails are append-only by trigger and cannot be edited by the application; they
hold the user id, and a name that older rows keep is never shown, because history
looks the name up in the main database, where the deleted account reads as
anonymous.
"""

from sqlalchemy.ext.asyncio import AsyncSession

from src import outbox
from src.auth.account_deletion import AccountDeletion, AfterAccessEnds

CLEAR_DRAFT_NAMES = "wxproducts.clear_draft_names"


async def on_account_deleted(
    session: AsyncSession, deletion: AccountDeletion
) -> AfterAccessEnds:
    async def queue() -> None:
        await outbox.enqueue(
            session,
            topic=CLEAR_DRAFT_NAMES,
            payload={"user_id": str(deletion.user_id)},
            dedupe_key=str(deletion.user_id),
        )

    return queue
