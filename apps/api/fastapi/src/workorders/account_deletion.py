"""Work that can still go on does not stay with a deleted account."""

from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.account_deletion import AccountDeletion

from .models import WorkOrder


async def on_account_deleted(session: AsyncSession, deletion: AccountDeletion) -> None:
    # Done work can be sent back, so it is given up too. Closed work keeps who had it.
    await session.execute(
        update(WorkOrder)
        .where(
            WorkOrder.assigned_to == deletion.user_id,
            WorkOrder.status.not_in(("closed", "cancelled")),
        )
        .values(assigned_to=None, version=WorkOrder.version + 1)
        .execution_options(synchronize_session=False)
    )
