"""The weather archive as another module sees it (ADR-0077).

``wxwatch`` owns the archive: its database, storage settings and Alembic
history, including the ``archive_nhc_*`` tables. It registers itself here from
its manifest's ``registrations``, so ``nhc`` and ``wxproducts`` use the archive
without importing it. With no archive registered there is none: the same answer
as an unconfigured one.
"""

from collections.abc import AsyncGenerator, Awaitable, Callable
from dataclasses import dataclass
from pathlib import Path
from tempfile import SpooledTemporaryFile
from typing import Annotated
from uuid import UUID

from fastapi import Depends, status
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from src.exceptions import AppException

#: ``(session, edition_id, asset_id)`` to the verified bytes and their media type.
GraphicOpener = Callable[
    [AsyncSession, UUID, UUID],
    Awaitable[tuple[SpooledTemporaryFile[bytes], str] | None],
]


@dataclass(frozen=True)
class WeatherArchive:
    """What the owner provides. Each is read when called, not when registered."""

    create_session: Callable[[], AsyncSession | None]
    database_url: Callable[[], str | None]
    nhc_root: Callable[[], Path | None]
    open_graphic: GraphicOpener


_archive: WeatherArchive | None = None


def register(archive: WeatherArchive) -> None:
    """Install the one archive; a second, different one is an error."""
    global _archive
    if _archive is not None and _archive != archive:
        raise ValueError("A weather archive is already registered")
    _archive = archive


class ImageMetadataUnavailableError(AppException):
    def __init__(self) -> None:
        super().__init__(
            "Weather image metadata is unavailable",
            status.HTTP_503_SERVICE_UNAVAILABLE,
        )


def create_session() -> AsyncSession | None:
    return None if _archive is None else _archive.create_session()


def database_url() -> str | None:
    return None if _archive is None else _archive.database_url()


def nhc_root() -> Path | None:
    return None if _archive is None else _archive.nhc_root()


async def open_graphic(
    session: AsyncSession, edition_id: UUID, asset_id: UUID
) -> tuple[SpooledTemporaryFile[bytes], str] | None:
    """An edition's verified graphic, or ``None`` when no replica can serve it."""
    if _archive is None:
        return None
    return await _archive.open_graphic(session, edition_id, asset_id)


async def get_session() -> AsyncGenerator[AsyncSession]:
    session = create_session()
    if session is None:
        raise ImageMetadataUnavailableError()
    try:
        async with session:
            yield session
    except SQLAlchemyError, OSError, TimeoutError:
        raise ImageMetadataUnavailableError() from None


ImageSession = Annotated[AsyncSession, Depends(get_session)]
