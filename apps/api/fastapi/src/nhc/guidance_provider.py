"""The NHC source check, registered for the authoring desk (ADR-0077)."""

from sqlalchemy.ext.asyncio import AsyncSession

from src import guidance_sources
from src.guidance_schemas import ProductGuidance


async def validate_sources(
    session: AsyncSession, guidance: ProductGuidance
) -> ProductGuidance:
    # Imported when called: registration runs while ``src.database`` is loading.
    from . import service

    return await service.validate_sources(session, guidance)


def register() -> None:
    guidance_sources.register(validate_sources)
