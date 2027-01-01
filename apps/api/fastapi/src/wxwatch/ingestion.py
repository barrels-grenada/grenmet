"""Worker-only archive writes with expiring per-source leases and idempotency."""

import hmac
import json
import logging
from typing import Annotated, Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, Header
from pydantic import Field, JsonValue, SecretStr, field_validator
from sqlalchemy import text
from starlette.concurrency import run_in_threadpool

from src.dependencies import SessionDep
from src.exceptions import AppException, AppValidationError, AuthenticationError
from src.models import BaseModel, UtcDateTime
from src.openapi_responses import CONFLICT, UNAUTHENTICATED

from . import alerts, catalogue, derivations
from .config import wxwatch_settings
from .dependencies import ImageSession


def _check_bearer(
    token: SecretStr | None, authorization: str | None, *, what: str, message: str
) -> None:
    if token is None or len(token.get_secret_value()) < 32:
        raise AppException(f"{what} is not configured", 503)
    expected = f"Bearer {token.get_secret_value()}".encode()
    if not authorization or not hmac.compare_digest(authorization.encode(), expected):
        raise AuthenticationError(message)


def authenticate_worker(authorization: Annotated[str | None, Header()] = None) -> None:
    _check_bearer(
        wxwatch_settings.INGEST_TOKEN,
        authorization,
        what="Archive ingestion",
        message="Invalid collector credentials",
    )


_logger = logging.getLogger(__name__)
_fallback_warned = False


def authenticate_receiver(
    authorization: Annotated[str | None, Header()] = None,
) -> None:
    """The receiver check has its own token; INGEST_TOKEN is the rollout fallback."""
    global _fallback_warned
    token = wxwatch_settings.RECEIVER_TOKEN
    if token is None:
        token = wxwatch_settings.INGEST_TOKEN
        if not _fallback_warned:
            _fallback_warned = True
            _logger.warning(
                "WXWATCH_RECEIVER_TOKEN is not set: receiver-alerts accepts the "
                "ingest token. Set a separate receiver token."
            )
    _check_bearer(
        token,
        authorization,
        what="Receiver alerts",
        message="Invalid receiver credentials",
    )


router = APIRouter(
    prefix="/wxwatch", tags=["wxwatch"], dependencies=[Depends(authenticate_worker)]
)
receiver_router = APIRouter(
    prefix="/wxwatch", tags=["wxwatch"], dependencies=[Depends(authenticate_receiver)]
)
Source = Literal[
    "goes19",
    "sfcana",
    "cimss",
    "trackthetropics",
    "uwyo",
    "gnca",
    "ecmwf_charts",
    "model_monitoring",
]


class RunInput(BaseModel):
    source: Source


class RunResult(BaseModel):
    id: UUID


class RunFinish(BaseModel):
    status: Literal["finished", "failed"]


class ReceiverAlert(BaseModel):
    source: Literal["gnca"]
    detail: Annotated[str, Field(min_length=1, max_length=500)]

    @field_validator("detail")
    @classmethod
    def single_line(cls, value: str) -> str:
        return " ".join(value.split())


class ReceiverAlertResult(BaseModel):
    notified: int


class ImageInput(BaseModel):
    time_basis: Literal[
        "filename",
        "source_observation",
        "estimated_analysis",
        "rounded_source_modified",
        "source_modified",
        "unknown",
        "legacy_unknown",
        "sheet_date",
    ] = "legacy_unknown"
    raw_metadata: dict[str, JsonValue] = Field(default_factory=dict)
    run_id: UUID
    storage_path: str = Field(min_length=1, max_length=1500)
    name: str = Field(min_length=1, max_length=500)
    image_url: str = Field(min_length=1, max_length=3000)
    checksum: str = Field(min_length=1, max_length=128)
    fetched_at: UtcDateTime
    observation_time: UtcDateTime | None = None
    source_modified: UtcDateTime | None = None
    width: int | None = Field(default=None, gt=0)
    height: int | None = Field(default=None, gt=0)
    file_size_bytes: int | None = Field(default=None, gt=0)
    frame_count: int | None = Field(default=None, gt=0)
    file_format: str | None = None
    is_animated: bool | None = None
    parent_url: str | None = None
    page_title: str | None = None
    etag: str | None = None
    mode: str | None = None
    download_status: str | None = None

    @field_validator("storage_path")
    @classmethod
    def safe_path(cls, value: str) -> str:
        if "\\" in value or any(p in {"", ".", ".."} for p in value.split("/")):
            raise ValueError("Expected a relative archive path")
        return value


class ImageResult(BaseModel):
    id: int
    created: bool


@router.post(
    "/runs",
    response_model=RunResult,
    summary="Start an archive ingestion run",
    description="Opens an authenticated worker ingestion run for a configured weather-image source.",
)
async def start_run(body: RunInput, session: ImageSession) -> RunResult:
    await session.execute(
        text("SELECT pg_advisory_xact_lock(hashtextextended(:source, 0))"),
        {"source": "wxwatch-run:" + body.source},
    )
    await session.execute(
        text(
            "UPDATE collection_runs SET status='expired', finished_at=now() WHERE source=:source AND status='running' AND expires_at <= now()"
        ),
        {"source": body.source},
    )
    active = await session.scalar(
        text(
            "SELECT id FROM collection_runs WHERE source=:source AND status='running'"
        ),
        {"source": body.source},
    )
    if active:
        raise AppException("This source already has an active collection run", 409)
    identifier = uuid4()
    await session.execute(
        text("INSERT INTO collection_runs(id,source) VALUES (:id,:source)"),
        {"id": identifier, "source": body.source},
    )
    await session.commit()
    return RunResult(id=identifier)


@router.post(
    "/runs/{run_id}/finish",
    status_code=204,
    summary="Finish an archive ingestion run",
    description="Closes an active ingestion run with a finished or failed status.",
    responses={**UNAUTHENTICATED, **CONFLICT},
)
async def finish_run(run_id: UUID, body: RunFinish, session: ImageSession) -> None:
    result = await session.execute(
        text(
            "UPDATE collection_runs SET status=:status, finished_at=now() WHERE id=:id AND status='running' RETURNING id"
        ),
        {"id": run_id, "status": body.status},
    )
    if result.scalar_one_or_none() is None:
        raise AppException("Run is not active", 409)
    await session.commit()


@receiver_router.post(
    "/receiver-alerts",
    response_model=ReceiverAlertResult,
    summary="Report a stalled satellite receiver",
    description="Authenticated receiver check: tells the configured roles that the receiver stopped delivering files. Repeats inside six hours are not sent again.",
    responses=UNAUTHENTICATED,
)
async def receiver_alert(
    body: ReceiverAlert, session: SessionDep
) -> ReceiverAlertResult:
    notified = await alerts.notify_receiver_stalled(
        session, source=body.source, detail=body.detail
    )
    return ReceiverAlertResult(notified=notified)


@router.post(
    "/ingest",
    response_model=ImageResult,
    summary="Ingest a weather image",
    description="Stores or updates one weather image and its source metadata as part of an authenticated ingestion run.",
)
async def ingest(body: ImageInput, session: ImageSession) -> ImageResult:
    source = await session.scalar(
        text(
            "SELECT source FROM collection_runs WHERE id=:id AND status='running' AND expires_at>now() FOR UPDATE"
        ),
        {"id": body.run_id},
    )
    if source is None:
        raise AppException("Collection lease expired or closed", 409)
    if not body.storage_path.startswith(source + "/"):
        raise AppValidationError("Archive path does not match collection source")
    # Model Monitoring pictures were pasted into dated sheets. That date is when
    # someone looked, never an observation or model time, and no other source has one.
    dated = body.observation_time is not None
    if source == "model_monitoring":
        if dated and body.time_basis != "sheet_date":
            raise AppValidationError("Model Monitoring pictures take a sheet date only")
    elif body.time_basis == "sheet_date":
        raise AppValidationError("Sheet dates belong to Model Monitoring pictures")
    values = body.model_dump()
    values.update(
        spider_name=source,
        time_basis=body.time_basis if body.observation_time else "unknown",
    )
    # Hashing and image decoding are blocking work, outside the event loop.
    verification = None
    if wxwatch_settings.LOCAL_IMAGES_DIR is not None:
        verification = await run_in_threadpool(
            catalogue.inspect_file,
            wxwatch_settings.LOCAL_IMAGES_DIR,
            body.storage_path,
            body.checksum,
        )
        if verification["status"] != "verified":
            raise AppValidationError("Archive file could not be verified")
    # Coordinate with the operator backfill until legacy reads are retired.
    await session.execute(text("SELECT pg_advisory_xact_lock(73190507)"))
    await session.execute(
        text("SELECT pg_advisory_xact_lock(hashtextextended(:identity,0))"),
        {"identity": body.image_url + "\x1f" + body.checksum},
    )
    base_time = body.raw_metadata.get("base_time") if source == "ecmwf_charts" else None
    existing = await session.scalar(
        text(
            """SELECT id FROM weather_images WHERE spider_name=:source AND name=:name
            AND image_url=:url AND checksum=:checksum
            AND observation_time IS NOT DISTINCT FROM :observed
            AND source_modified IS NOT DISTINCT FROM :modified
            AND time_basis=:basis
            AND (CAST(:base_time AS text) IS NULL OR raw_metadata->>'base_time' = :base_time)
            ORDER BY id LIMIT 1"""
        ),
        {
            "url": body.image_url,
            "checksum": body.checksum,
            "source": source,
            "name": body.name,
            "observed": body.observation_time,
            "modified": body.source_modified,
            "basis": values["time_basis"],
            "base_time": base_time if isinstance(base_time, str) else None,
        },
    )
    values.update(
        product_key=catalogue.product_identity(values)[0],
        raw_metadata=json.dumps(body.raw_metadata),
    )
    # Keys originate exclusively from the validated model and constants above.
    columns = ",".join(values)
    placeholders = ",".join(":" + key for key in values)
    identifier = existing
    if identifier is None:
        identifier = await session.scalar(
            text(
                f"INSERT INTO weather_images ({columns}) VALUES ({placeholders}) RETURNING id"  # noqa: S608 -- fixed model keys
            ),
            values,
        )
    row = dict(
        (
            await session.execute(
                text("SELECT * FROM weather_images WHERE id=:id"), {"id": identifier}
            )
        )
        .mappings()
        .one()
    )
    connection = await session.connection()
    try:
        await connection.run_sync(
            lambda sync: catalogue.record_ingestion(
                sync, row, body.model_dump(mode="json"), verification
            )
        )
    except ValueError as exc:
        raise AppException(
            "Archive path already identifies different file bytes", 409
        ) from exc
    await session.commit()
    return ImageResult(id=identifier, created=existing is None)


@router.post(
    "/derivations",
    response_model=derivations.DerivationResult,
    summary="Register a derived weather image",
    description="Records a derived image relationship and provenance for an ingested weather asset.",
)
async def register_derivation(
    body: derivations.DerivationInput, session: ImageSession
) -> derivations.DerivationResult:
    return await derivations.register(session, body)
