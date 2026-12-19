"""wxproducts' part of the outlook hooks (#3001): the current published outlook.

Installed by ``register()`` from the wxproducts manifest's ``registrations``, so
the ``tropical_systems`` module imports no wxproducts code (see
``src/outlook_hooks.py``).
"""

from sqlalchemy.ext.asyncio import AsyncSession

from src import outlook_hooks
from src.outlook_hooks import CurrentOutlook


async def current_outlook(session: AsyncSession) -> CurrentOutlook | None:
    # Imported when called: registration runs while ``src.database`` is loading.
    from . import service

    current = await service.latest_current_outlook(session)
    if current is None:
        return None
    return CurrentOutlook(product_id=current.id, revision=current.revision)


def register() -> None:
    outlook_hooks.register_current_outlook(current_outlook)
