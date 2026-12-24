"""The wxwatch archive, registered for the modules that use it (ADR-0077)."""

from pathlib import Path
from tempfile import SpooledTemporaryFile
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

from src import weather_archive

from . import database
from .assets import snapshot
from .config import wxwatch_settings


def _create_session() -> AsyncSession | None:
    return database.create_session()


def _database_url() -> str | None:
    return wxwatch_settings.DATABASE_URL


def _nhc_root() -> Path | None:
    return wxwatch_settings.NHC_ROOT


async def open_graphic(
    session: AsyncSession, edition_id: UUID, asset_id: UUID
) -> tuple[SpooledTemporaryFile[bytes], str] | None:
    rows = (
        await session.execute(
            text("""SELECT r.backend_key,r.object_key,a.sha256,a.byte_size
        FROM archive_edition_assets ea JOIN archive_assets a ON a.id=ea.asset_id
        JOIN archive_replicas r ON r.asset_id=a.id WHERE ea.edition_id=:edition AND a.id=:asset
        AND r.state='verified' AND r.verified_sha256=a.sha256"""),
            {"edition": edition_id, "asset": asset_id},
        )
    ).mappings()
    for row in rows:
        root = wxwatch_settings.LOCAL_ASSET_ROOTS.get(row["backend_key"])
        if root is None:
            continue
        stream, media = await run_in_threadpool(
            snapshot, root, row["object_key"], row["sha256"], row["byte_size"]
        )
        return stream, media
    return None


def register() -> None:
    weather_archive.register(
        weather_archive.WeatherArchive(
            create_session=_create_session,
            database_url=_database_url,
            nhc_root=_nhc_root,
            open_graphic=open_graphic,
        )
    )
