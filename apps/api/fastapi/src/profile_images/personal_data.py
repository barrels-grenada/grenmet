"""The profile photo's part of "Download your data": the photo as a file, and its description."""

import base64
import logging

from botocore.exceptions import BotoCoreError, ClientError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

from src.auth.models import UserImage
from src.auth.personal_data import Person, Section, utc_text
from src.db_io import end_transaction
from src.profile_images import images
from src.storage import service as storage

logger = logging.getLogger(__name__)


def read_photo(key: str) -> bytes | None:
    """The stored bytes of the largest size, or ``None`` when storage cannot give them.

    Blocking network call: callers run it in the thread pool."""
    if not storage.storage_service.is_configured:
        return None
    try:
        return storage.storage_service.get_object(key)
    except BotoCoreError, ClientError:
        logger.warning("profile photo not readable for the export")
        return None


async def about(session: AsyncSession, person: Person) -> list[Section]:
    row = await session.scalar(
        select(UserImage).where(UserImage.user_id == person.user_id)
    )
    if row is None:
        return []
    key = f"{row.object_key}/{max(images.SIZES)}.webp"
    alt_text, set_at = row.alt_text, row.updated_at
    # Storage may be slow: release the database connection before the read (#2596).
    await end_transaction(session)
    data = await run_in_threadpool(read_photo, key)
    return [
        Section(
            "photo",
            "Your profile photo",
            [
                {
                    "alt_text": alt_text,
                    "set_at": utc_text(set_at),
                    "content_type": "image/webp",
                    "file_base64": base64.b64encode(data).decode() if data else None,
                    "file_note": None
                    if data
                    else "The photo file could not be read when this file was made. "
                    "Try again later, or download it from your profile.",
                }
            ],
        )
    ]
