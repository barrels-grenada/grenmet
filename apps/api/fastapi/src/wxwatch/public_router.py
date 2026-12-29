"""Unauthenticated, cache-friendly weather pictures for the public weather site.

Only the sources in ``SOURCES`` are exposed, by ingested row id: NOAA/NESDIS GOES
images (public domain) and ECMWF open charts (CC BY 4.0).
Bytes are never served from a raw bucket URL: a local archive file, or a
60-second presigned redirect for private object storage.
"""

import re
from collections import Counter
from typing import Annotated, Any

from fastapi import APIRouter, Query, Response
from fastapi.responses import FileResponse, RedirectResponse
from sqlalchemy import text

from src.config import settings
from src.openapi_responses import BAD_REQUEST, NOT_FOUND
from src.storage import service as storage
from src.storage.exceptions import (
    InvalidImagePathError,
    ObjectStorageNotConfiguredError,
)
from src.streaming import release_before_streaming
from src.wxwatch.exceptions import ImageNotFoundError

from .config import wxwatch_settings
from .dependencies import ImageSession
from .schemas import PublicSatelliteImage, PublicSatelliteLatest

router = APIRouter(prefix="/wxwatch/public", tags=["wxwatch"])

# Each public source: its name, and the credit its licence asks for (owner decision
# 2026-12-23 added ECMWF's open charts).
SOURCES = {
    "goes19": (
        "NOAA/NESDIS GOES-19",
        "NOAA/NESDIS GOES-19. Public domain; not a GMS product.",
    ),
    "ecmwf_charts": (
        "ECMWF",
        "ECMWF, CC BY 4.0. Computer model, not an official GMS forecast.",
    ),
}
# Cloudflare keeps these for about a minute and can keep serving them when the
# origin is down (owner decision 2026-11-15, docs/operations/cloudflare-storm-cache.md).
LATEST_CACHE = (
    "public, max-age=60, s-maxage=60, stale-while-revalidate=60, stale-if-error=86400"
)
# An image id never changes its bytes, so browsers may keep it for an hour.
IMAGE_CACHE = "public, max-age=3600, s-maxage=60, stale-if-error=86400"
MAX_PRODUCTS = 20
# Places each source keeps, however many newer pictures another one has.
KEPT_PER_SOURCE = 2
_PREFIX = re.compile(r"^\d+_")
_SAFE_PATH = re.compile(
    r"[A-Za-z0-9_./() +%-]+\.(?:png|jpg|jpeg|gif|webp)", re.IGNORECASE
)
_MEDIA = {
    "png": "image/png",
    "jpg": "image/jpeg",
    "jpeg": "image/jpeg",
    "gif": "image/gif",
    "webp": "image/webp",
}


def _media_type(path: str) -> str:
    return _MEDIA.get(path.rsplit(".", 1)[-1].lower(), "application/octet-stream")


def _image(row: Any) -> PublicSatelliteImage:
    source = row["spider_name"]
    label, attribution = SOURCES[source]
    name = _PREFIX.sub("", row["name"] or row["product_key"] or "")
    product = (row["product_key"] or f"{source}:{name}").removeprefix(f"{source}:")
    return PublicSatelliteImage(
        id=row["id"],
        product=product,
        title=name.rsplit(".", 1)[0].replace("_", " ").strip() or product,
        observed_at=row["observation_time"],
        image_url=f"{settings.API_V1_STR}/wxwatch/public/images/{row['id']}",
        media_type=_media_type(row["storage_path"]),
        width=row["width"],
        height=row["height"],
        source=label,
        attribution=attribution,
    )


def _within_limit(images: list[PublicSatelliteImage]) -> list[PublicSatelliteImage]:
    """The newest ``MAX_PRODUCTS``, with ``KEPT_PER_SOURCE`` of every source among them.

    ``images`` is newest first, and so is the answer."""
    seen: Counter[str] = Counter()
    kept: set[int] = set()
    for image in images:
        if seen[image.source] < KEPT_PER_SOURCE:
            kept.add(image.id)
        seen[image.source] += 1
    for image in images:
        if len(kept) >= MAX_PRODUCTS:
            break
        kept.add(image.id)
    return [image for image in images if image.id in kept]


@router.get(
    "/latest",
    response_model=PublicSatelliteLatest,
    summary="Latest public satellite images",
    description=(
        "The newest ingested picture for each product (or one product): GOES satellite "
        "images and ECMWF model maps, each with its credit. For a model map, "
        "`observed_at` is the time the map is valid for. No authentication. An empty "
        "list means nothing has been ingested, never that the sky is clear."
    ),
)
async def latest(
    session: ImageSession,
    response: Response,
    product: Annotated[
        str | None, Query(max_length=100, pattern=r"^[A-Za-z0-9_. :-]+$")
    ] = None,
) -> PublicSatelliteLatest:
    response.headers["Cache-Control"] = LATEST_CACHE
    rows = (
        (
            await session.execute(
                text("""SELECT DISTINCT ON (coalesce(product_key, name))
                id, name, product_key, spider_name, storage_path, width, height, observation_time
                FROM weather_images
                WHERE spider_name = ANY(:sources) AND observation_time IS NOT NULL
                  AND observation_time <= now() + interval '10 minutes'
                  AND storage_path IS NOT NULL
                  AND (CAST(:product AS text) IS NULL
                       OR product_key = :product OR product_key = ANY(:qualified))
                ORDER BY coalesce(product_key, name), observation_time DESC,
                    CASE WHEN spider_name = 'ecmwf_charts'
                        AND raw_metadata->>'base_time' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$'
                    THEN raw_metadata->>'base_time' END COLLATE "C" DESC NULLS LAST,
                    id DESC"""),
                {
                    "sources": list(SOURCES),
                    "product": product,
                    "qualified": [f"{source}:{product}" for source in SOURCES],
                },
            )
        )
        .mappings()
        .all()
    )
    images = sorted(
        (_image(row) for row in rows if _SAFE_PATH.fullmatch(row["storage_path"])),
        key=lambda image: image.observed_at,
        reverse=True,
    )
    return PublicSatelliteLatest(images=_within_limit(images))


@router.get(
    "/images/{image_id}",
    response_class=RedirectResponse,
    status_code=307,
    summary="Download a public satellite image",
    description=(
        "Image bytes for one picture listed by the latest endpoint: the "
        "archive file, or a 60-second signed redirect."
    ),
    responses={**BAD_REQUEST, **NOT_FOUND},
)
async def image(image_id: int, session: ImageSession) -> Response:
    path = await session.scalar(
        text(
            "SELECT storage_path FROM weather_images "
            "WHERE id = :id AND spider_name = ANY(:sources)"
        ),
        {"id": image_id, "sources": list(SOURCES)},
    )
    # The lookup is done; the archive connection does not wait for the download (#2599).
    await release_before_streaming(session)
    if not path:
        raise ImageNotFoundError()
    if not _SAFE_PATH.fullmatch(path) or any(
        part in {"", ".", ".."} for part in path.split("/")
    ):
        raise InvalidImagePathError()
    if wxwatch_settings.LOCAL_IMAGES_DIR is not None:
        root = wxwatch_settings.LOCAL_IMAGES_DIR.resolve()
        file = (root / path).resolve()
        if not file.is_relative_to(root) or not file.is_file():
            raise ImageNotFoundError()
        return FileResponse(
            file, media_type=_media_type(path), headers={"Cache-Control": IMAGE_CACHE}
        )
    try:
        url = storage.storage_service.presigned_download_url(
            f"wxwatch/{path}", expires_in=60
        )
    except storage.StorageNotConfiguredError:
        raise ObjectStorageNotConfiguredError() from None
    # The signed link lives 60 s, so the redirect itself is never cached.
    return RedirectResponse(url, status_code=307, headers={"Cache-Control": "no-store"})
