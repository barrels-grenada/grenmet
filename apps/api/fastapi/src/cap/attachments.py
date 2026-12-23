"""Controlled URLs for generated CAP attachments in private object storage."""

from typing import Literal
from urllib.parse import quote

from sqlalchemy.ext.asyncio import AsyncSession

from src.config import settings
from src.exceptions import NotFoundError
from src.storage.service import storage_service

from . import service
from .models import CapStatus
from .publish import pictures

AttachmentKind = Literal["pdf", "social", "map"]
PICTURE_JOB_KINDS = {"social": "publish.social_image", "map": "publish.static_map"}
SUFFIXES = {"pdf": ".pdf", "social": "-social.png", "map": "-map.png"}


class _AttachmentNotFoundError(NotFoundError):
    """Keep every refusal alike. A redraw can make the same link work again."""

    def __init__(self) -> None:
        super().__init__()
        self.headers = {"Cache-Control": "no-store"}


def public_url(identifier: str, kind: AttachmentKind) -> str:
    base = str(settings.API_BASE_URL or "").rstrip("/")
    return f"{base}/api/cap/alerts/{quote(identifier, safe='')}/attachments/{kind}"


async def download_url(
    session: AsyncSession, identifier: str, kind: AttachmentKind
) -> str:
    try:
        alert = await service.public_alert_by_identifier(
            session=session, identifier=identifier
        )
    except NotFoundError as exc:
        raise _AttachmentNotFoundError() from exc
    if alert.status != CapStatus.ACTUAL or any(c in identifier for c in "/\\"):
        raise _AttachmentNotFoundError()
    # Once the warning is over, even a picture with no recorded state is refused.
    # The seven-day limit applies only to automatic redraws (#4738).
    job_kind = PICTURE_JOB_KINDS.get(kind)
    if job_kind is not None and await pictures.known_out_of_date(
        session=session, alert_id=alert.id, kind=job_kind
    ):
        raise _AttachmentNotFoundError()
    # Local signing only. Storage objects remain private; recheck visibility on
    # every request. A previously issued link remains usable for at most 60s.
    return storage_service.presigned_download_url(
        f"cap/{identifier}{SUFFIXES[kind]}", expires_in=60
    )
