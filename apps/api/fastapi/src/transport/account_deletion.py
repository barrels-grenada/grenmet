"""transport's step in account deletion (``Domain.account_deletion``).

The staff bus database is separate from the main one, so the deletion's transaction
cannot clear it. The step queues an outbox row (payload the account id only) in that
transaction; the worker's handler (``outbox_handlers``) deletes the person's saved
stop and check-ins. A driver's marks stay: they are the record of the run and hold
the account id, which reads as a former member of staff, until the nightly
``jobs.remove_people`` takes the people out of old runs.
"""

from sqlalchemy.ext.asyncio import AsyncSession

from src import outbox
from src.auth.account_deletion import AccountDeletion, AfterAccessEnds

CLEAR_RIDER = "transport.clear_rider"


async def on_account_deleted(
    session: AsyncSession, deletion: AccountDeletion
) -> AfterAccessEnds:
    async def queue() -> None:
        await outbox.enqueue(
            session,
            topic=CLEAR_RIDER,
            payload={"user_id": str(deletion.user_id)},
            dedupe_key=str(deletion.user_id),
        )

    return queue
