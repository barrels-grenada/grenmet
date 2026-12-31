"""Organisation-scoped uploads and file reads (F8). See ``uploads.py``."""

import uuid

from fastapi import APIRouter, Request, status
from fastapi.responses import RedirectResponse

from src.dependencies import SessionDep
from src.openapi_responses import (
    AUTHENTICATED,
    CONFLICT,
    NOT_FOUND,
    RateLimitedBody,
    ResponseMap,
)
from src.rate_limit import account_address, limiter
from src.storage import service as storage
from src.storage import uploads
from src.storage.dependencies import RateLimitedUploadMember
from src.storage.models import OrgUpload
from src.storage.schemas import FileAccess, StoredFile, UploadRequest, UploadTicket

router = APIRouter(prefix="/storage", tags=["storage"])

_UNAVAILABLE: ResponseMap = {503: {"description": "Uploads are not configured"}}
_REJECTED: ResponseMap = {422: {"description": "Type, size or purpose not allowed"}}

# Per signed-in account, not per address (#2346): web hosts call the API server-side,
# so every visitor of a host shares its address. Starting an upload signs a PUT and
# reserves bytes (``budget.py``), completing one copies the object, and a file link
# signs a GET. Each names a fixed scope: slowapi otherwise counts per request path,
# so every file id would get a bucket of its own.
UPLOAD_START_LIMIT = "30/minute"
UPLOAD_COMPLETE_LIMIT = "30/minute"
FILE_LINK_LIMIT = "120/minute"
_LIMITED: ResponseMap = {
    429: {
        "model": RateLimitedBody,
        "description": "Too many requests from this account, or its daily upload "
        "bytes are used up",
    }
}
_LINKS_LIMITED: ResponseMap = {
    429: {
        "model": RateLimitedBody,
        "description": "Too many requests from this account",
    }
}


def _stored(row: OrgUpload) -> StoredFile:
    return StoredFile(
        id=row.id,
        organisation_id=row.organisation_id,
        app=row.app,
        purpose=row.purpose,
        content_type=row.content_type,
        size_bytes=row.size_bytes,
        status="complete" if row.status == "complete" else "pending",
        public_path=uploads.public_path(row),
        created_at=row.created_at,
        completed_at=row.completed_at,
    )


@router.post(
    "/uploads",
    response_model=UploadTicket,
    status_code=status.HTTP_201_CREATED,
    summary="Start an organisation upload",
    description=(
        "Returns a short-lived presigned PUT for "
        "`org/{organisation}/{app}/{purpose}/{id}.{ext}`. The signature covers the "
        "content type and exact size. Send the bytes, then call `complete`. At most "
        "30 a minute per account, and the declared sizes count against a daily byte "
        "budget per account (429 after either)."
    ),
    responses={**AUTHENTICATED, **NOT_FOUND, **_REJECTED, **_UNAVAILABLE, **_LIMITED},
)
@limiter.limit(
    UPLOAD_START_LIMIT, key_func=account_address, scope="storage-upload-start"
)
async def create_upload(
    request: Request,
    session: SessionDep,
    context: RateLimitedUploadMember,
    body: UploadRequest,
) -> UploadTicket:
    _ = request
    row, url = await uploads.create_upload(session, context, body)
    await session.commit()
    return UploadTicket(
        id=row.id,
        url=url,
        headers={"Content-Type": row.content_type},
        expires_at=row.expires_at,
        max_bytes=uploads.PURPOSES[row.purpose].max_bytes,
    )


@router.post(
    "/uploads/{upload_id}/complete",
    response_model=StoredFile,
    summary="Confirm an organisation upload",
    description=(
        "Checks the object exists with the declared type and size, then marks it "
        "complete. At most 30 a minute per account (429 after that)."
    ),
    responses={
        **AUTHENTICATED,
        **NOT_FOUND,
        **CONFLICT,
        **_REJECTED,
        **_UNAVAILABLE,
        **_LINKS_LIMITED,
    },
)
@limiter.limit(
    UPLOAD_COMPLETE_LIMIT, key_func=account_address, scope="storage-upload-complete"
)
async def complete_upload(
    request: Request,
    session: SessionDep,
    context: RateLimitedUploadMember,
    upload_id: uuid.UUID,
) -> StoredFile:
    _ = request
    try:
        row, superseded_key = await uploads.complete_upload(session, context, upload_id)
    except uploads.UploadRejectedError:
        # The mismatching object was deleted; keep the pending row for audit.
        await session.commit()
        raise
    await session.commit()
    if superseded_key is not None:
        # Only after the commit: if it failed, the row still points at this key.
        await uploads.discard_superseded_object(superseded_key)
    return _stored(row)


@router.get(
    "/files/{file_id}",
    response_model=FileAccess,
    summary="Get a short-lived link to a file",
    description=(
        "Presigned GET for a completed file of the caller's organisation. A file a "
        "platform product owns also needs that product's read key, including "
        "`tenancies.documents.read` for tenancy documents. "
        "without it the answer is the same 404 as for a file that does not exist. "
        "At most 120 a minute per account (429 after that)."
    ),
    responses={**AUTHENTICATED, **NOT_FOUND, **_UNAVAILABLE, **_LINKS_LIMITED},
)
@limiter.limit(FILE_LINK_LIMIT, key_func=account_address, scope="storage-file-link")
async def get_file(
    request: Request,
    session: SessionDep,
    context: RateLimitedUploadMember,
    file_id: uuid.UUID,
) -> FileAccess:
    _ = request
    row = await uploads.private_read_url(session, context, file_id)
    if not storage.storage_service.is_configured:
        raise uploads.UploadsNotConfiguredError()
    url = storage.storage_service.presigned_download_url(
        row.object_key, expires_in=uploads.PRIVATE_READ_SECONDS
    )
    return FileAccess(url=url, expires_in=uploads.PRIVATE_READ_SECONDS)


@router.get(
    "/public/{file_id}",
    response_class=RedirectResponse,
    status_code=307,
    summary="Public image redirect",
    description=(
        "Unauthenticated, cached redirect for completed files of public purposes "
        "(organiser logos, listing images). Other files are 404."
    ),
    responses={**NOT_FOUND, **_UNAVAILABLE},
)
async def public_file(session: SessionDep, file_id: uuid.UUID) -> RedirectResponse:
    if not storage.storage_service.is_configured:
        raise uploads.UploadsNotConfiguredError()
    url = await uploads.public_read_url(session, file_id)
    return RedirectResponse(
        url,
        status_code=307,
        headers={"Cache-Control": f"public, max-age={uploads.PUBLIC_CACHE_SECONDS}"},
    )
