"""The tropical_systems side of the outlook hooks (#3001).

``register()`` runs once at start-up from the manifest's ``registrations``:
wxproducts then records tracked-system entries with every outlook revision it
saves, without importing this module (see ``src/outlook_hooks.py``).
"""

from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from src import outlook_hooks


async def record_revision(
    session: AsyncSession,
    *,
    kind: str,
    product_id: UUID,
    revision: int,
    action: str,
    content: dict[str, Any],
    created_at: datetime,
) -> None:
    # Imported when called: registration runs while ``src.database`` is loading.
    from . import service

    await service.record_revision(
        session,
        kind=kind,
        product_id=product_id,
        revision=revision,
        action=action,
        content=content,
        created_at=created_at,
    )


def register() -> None:
    outlook_hooks.register_revision_recorder(record_revision)
