"""Open actions do not stay with a deleted account."""

from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.account_deletion import AccountDeletion

from .models import OpsLogEntry


async def on_account_deleted(session: AsyncSession, deletion: AccountDeletion) -> None:
    await session.execute(
        update(OpsLogEntry)
        .where(
            OpsLogEntry.follow_up_owner_id == deletion.user_id,
            OpsLogEntry.follow_up_closed_at.is_(None),
        )
        .values(follow_up_owner_id=None)
        .execution_options(synchronize_session=False)
    )
