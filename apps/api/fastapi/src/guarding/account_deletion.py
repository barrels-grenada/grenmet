"""An account that goes ends what it still has open. The record keeps the bare id, which
then belongs to nobody, so posts and rounds do not look manned by a person who left."""

from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.account_deletion import AccountDeletion
from src.utils.datetime import utc_now

from .models import Duty, Round


async def on_account_deleted(session: AsyncSession, deletion: AccountDeletion) -> None:
    now = utc_now()
    await session.execute(
        update(Duty)
        .where(Duty.officer_id == deletion.user_id, Duty.ended_at.is_(None))
        .values(ended_at=now)
    )
    await session.execute(
        update(Round)
        .where(Round.officer_id == deletion.user_id, Round.finished_at.is_(None))
        .values(finished_at=now, stopped_reason="The account was closed.")
    )
