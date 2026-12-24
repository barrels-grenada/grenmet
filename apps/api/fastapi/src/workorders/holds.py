"""The photo of a hidden line: storage keeps the file and serves it to nobody."""

import uuid

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.organisations.models import Membership
from src.storage import holds

from .models import WorkOrderLine


async def is_held(
    session: AsyncSession, organisation_id: str, file_id: uuid.UUID
) -> bool:
    found = await session.scalar(
        select(WorkOrderLine.id)
        .where(
            WorkOrderLine.organisation_id == organisation_id,
            WorkOrderLine.hidden_file_id == file_id,
        )
        .limit(1)
    )
    return found is not None


async def _held_from(
    session: AsyncSession, reader: Membership, file_id: uuid.UUID
) -> bool:
    return await is_held(session, reader.organisation_id, file_id)


def register() -> None:
    holds.register("workorder-photo", _held_from)
