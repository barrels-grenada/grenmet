"""Work that can still go on does not stay with a deleted account."""

from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.account_deletion import AccountDeletion

from . import service
from .models import WorkOrder


async def on_account_deleted(session: AsyncSession, deletion: AccountDeletion) -> None:
    # Done work can be sent back, so it is given up too. Closed work keeps who had it.
    given_up = await session.scalars(
        update(WorkOrder)
        .where(
            WorkOrder.assigned_to == deletion.user_id,
            WorkOrder.status.not_in(("closed", "cancelled")),
        )
        .values(assigned_to=None, version=WorkOrder.version + 1)
        .returning(WorkOrder)
        .execution_options(synchronize_session=False, populate_existing=True)
    )
    # News still on its way names the account; this is newer.
    for order in given_up.all():
        await service.announce(session, order)
