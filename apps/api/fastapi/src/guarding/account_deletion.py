"""An account that goes ends what it still has open. The record keeps the bare id, which
then belongs to nobody, so posts and rounds do not look manned by a person who left."""

import uuid

from sqlalchemy import case, delete, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.account_deletion import AccountDeletion
from src.utils.datetime import utc_now

from .models import Duty, Round, Workplace


async def on_account_deleted(session: AsyncSession, deletion: AccountDeletion) -> None:
    await session.execute(
        delete(Workplace).where(Workplace.user_id == deletion.user_id)
    )
    await _end_work(session, deletion.user_id)


async def pause(session: AsyncSession, user_id: uuid.UUID) -> dict[str, object]:
    await _end_work(session, user_id)
    return {}


async def resume(
    session: AsyncSession, user_id: uuid.UUID, state: dict[str, object]
) -> None:
    """Ended duties and rounds stay on record. There is nothing to resume."""


async def _end_work(session: AsyncSession, user_id: uuid.UUID) -> None:
    now = utc_now()
    await session.execute(
        update(Duty)
        .where(Duty.officer_id == user_id, Duty.ended_at.is_(None))
        .values(ended_at=now)
    )
    await session.execute(
        update(Round)
        .where(Round.officer_id == user_id, Round.finished_at.is_(None))
        .values(
            finished_at=now,
            stopped_reason=case(
                (Round.has_unchecked_points(), "The account was closed.")
            ),
        )
    )
