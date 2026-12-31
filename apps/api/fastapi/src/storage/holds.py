"""Which finished files a module holds back from ``uploads.private_read_url``.

A module that owns a purpose says so for its own files (its ``register()`` hook), so
storage imports no product. Imports nothing of storage: the hooks run at start."""

import uuid
from collections.abc import Awaitable, Callable

from sqlalchemy.ext.asyncio import AsyncSession

from src.organisations.models import Membership

#: ``(session, reader, file_id)`` to whether the file is held back from this member.
Hold = Callable[[AsyncSession, Membership, uuid.UUID], Awaitable[bool]]

_HOLDS: dict[str, Hold] = {}


def register(purpose: str, hold: Hold) -> None:
    known = _HOLDS.get(purpose)
    if known is not None and known is not hold:
        raise ValueError(f"The purpose already has a hold: {purpose}")
    _HOLDS[purpose] = hold


async def is_held(
    session: AsyncSession, purpose: str, reader: Membership, file_id: uuid.UUID
) -> bool:
    hold = _HOLDS.get(purpose)
    return hold is not None and await hold(session, reader, file_id)
