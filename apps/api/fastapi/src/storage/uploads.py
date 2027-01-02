"""Organisation-scoped uploads (F8): presign, confirm, and read.

Flow: ``create_upload`` records a pending row and returns a presigned PUT whose
signature covers Content-Type and Content-Length, so storage itself rejects a
different type or size. ``complete_upload`` HEADs the object and only then marks
it complete. Reads never expose bucket URLs: members get a short presigned GET,
and purposes flagged public are served through a cached redirect by file id.

Completion copies the bytes to a new key that the server picks. No presigned URL is
ever issued for that key, so a presigned PUT (valid for 15 minutes) can still overwrite
the original key but never the served object (#1679). The row is pointed at the copy,
and the router deletes the original on a best-effort basis after the commit, so a failed
commit leaves the row pointing at an object that still exists. Completion holds no
transaction or row lock while storage works (#2842): it reads the row and checks rights,
state and expiry, ends the transaction, does the HEAD, GET, decoding and PUT, then locks
the row again and settles only when it is still pending and still names the original key
it was read with. Only the bytes read and validated at completion are copied, so a swap
between the HEAD and the GET, or after the GET, is never served. Two completions at the
same moment may both write a copy, but only the one that settles keeps it and deletes
the original; the other deletes its own copy and answers with the finished row. Before
any refusal (object gone, wrong size or type, not an image) the row is read again under
its lock, because the other request may have finished and removed the original: a
finished row wins. A row removed meanwhile (the sweep) answers as an unknown file and
the copy is removed.

Service functions flush, and the router commits. The one exception is
``end_transaction`` before storage is asked; nothing of the upload has changed there.
Pixel limits apply only where a purpose sets ``strip_metadata``: those images are
decoded by Pillow at completion (``image_metadata.py``) and refused above the purpose's
``max_pixels`` (per purpose), re-encoded without their metadata, and refused when the
bytes are not the image type they declared. Any failure there deletes the object and
answers 422.
"""

import functools
import logging
import uuid
from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass
from datetime import timedelta

import anyio.to_thread
from botocore.exceptions import BotoCoreError, ClientError
from fastapi import status
from fastapi.concurrency import run_in_threadpool
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import service as audit_service
from src.auth import apps as auth_apps
from src.database import async_session_factory
from src.db_io import end_transaction
from src.exceptions import AppException, NotFoundError
from src.organisations import entitlements, grants
from src.organisations import service as org_service
from src.storage import budget, holds, image_metadata, transitions
from src.storage import service as storage
from src.storage.dependencies import UploadContext
from src.storage.models import OrgUpload, UploadStatus
from src.storage.schemas import UploadRequest
from src.utils.datetime import utc_now

#: Accepted image types and the extension each is stored under.
IMAGE_TYPES: dict[str, str] = {
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
}
logger = logging.getLogger(__name__)
UPLOAD_TTL = timedelta(minutes=15)
PRIVATE_READ_SECONDS = 300
PUBLIC_REDIRECT_SECONDS = 300
#: Browsers/CDNs may reuse the public redirect for less than the signed URL lives.
PUBLIC_CACHE_SECONDS = 120
#: A booking upload nothing points at is still served this long after it completed,
#: so Studio can preview a new logo, cover or photograph before it is saved (#2014).
BOOKING_PREVIEW_GRACE = timedelta(hours=1)


#: Decoded-size caps (width times height, in pixels) for the metadata step. A booking
#: logo is shown at 40 to 64 pixels, so 4 megapixels is generous. Organiser logos keep
#: the 16 megapixels they had before the metadata step (phone photos of 3000 by 2000
#: pixels and more are accepted). Pillow's decompression-bomb guard stays on in both.
BOOKING_LOGO_MAX_PIXELS = 4_000_000
#: A home page cover is a wide photo shown across a card; 8 megapixels is generous.
BOOKING_COVER_MAX_PIXELS = 8_000_000
#: A gallery photograph of the business's work is shown in a strip on its booking
#: page, no larger than a cover, so it keeps the cover's cap.
BOOKING_GALLERY_MAX_PIXELS = BOOKING_COVER_MAX_PIXELS
ORGANISER_LOGO_MAX_PIXELS = 16_000_000
#: Operational photos (log entries, incidents) are phone photos: 12 megapixels is the
#: usual size, 24 leaves room for larger sensors without unbounded decoding.
OPS_PHOTO_MAX_PIXELS = 24_000_000


@dataclass(frozen=True)
class Purpose:
    app: str
    max_bytes: int
    #: Public purposes are served unauthenticated by file id (marketing images).
    public: bool
    #: Re-encode the image without its metadata (EXIF location, camera serial) when the
    #: upload completes. The served copy is the re-encoded one (see the module docstring).
    strip_metadata: bool = False
    #: Decoded-size cap for the metadata step (width times height, in pixels).
    max_pixels: int = ORGANISER_LOGO_MAX_PIXELS
    #: The product key a member needs to read a file of this purpose through
    #: ``GET /storage/files/{id}``. Set for files a platform product owns, whose ids
    #: only appear inside records a member may read; without it, a member who has
    #: since lost the key (or never had it) could still fetch a file whose id they
    #: once saw. ``None`` keeps the organisation-member rule (Events and Bookings).
    read_key: str | None = None
    write_key: str | None = None
    #: Stored by the server itself: no member may upload it through the routes.
    server_only: bool = False
    #: Sign-in apps (``auth.apps`` keys) whose app-scoped tokens may also upload this
    #: purpose, for a product whose phone app signs in under its own key: the cleaner
    #: signs in to ``janitor`` and uploads for the ``janitorial`` product. Empty means
    #: only a token for ``app`` itself (or a general account token).
    sign_in_apps: frozenset[str] = frozenset()


PURPOSES: dict[str, Purpose] = {
    "organiser-logo": Purpose(
        app="events",
        max_bytes=2 * 1024 * 1024,
        public=True,
        strip_metadata=True,
        max_pixels=ORGANISER_LOGO_MAX_PIXELS,
    ),
    "listing-image": Purpose(app="events", max_bytes=5 * 1024 * 1024, public=True),
    "booking-logo": Purpose(
        app="bookings",
        max_bytes=2 * 1024 * 1024,
        public=True,
        strip_metadata=True,
        max_pixels=BOOKING_LOGO_MAX_PIXELS,
    ),
    "booking-cover": Purpose(
        app="bookings",
        max_bytes=5 * 1024 * 1024,
        public=True,
        strip_metadata=True,
        max_pixels=BOOKING_COVER_MAX_PIXELS,
    ),
    "booking-gallery": Purpose(
        app="bookings",
        max_bytes=5 * 1024 * 1024,
        public=True,
        strip_metadata=True,
        max_pixels=BOOKING_GALLERY_MAX_PIXELS,
    ),
    # Airport operations (ADR-0067): private evidence photos. Metadata is stripped
    # (a phone photo carries its GPS position and camera serial); the place is
    # recorded as text on the record instead.
    "opslog-photo": Purpose(
        app="opslog",
        max_bytes=10 * 1024 * 1024,
        public=False,
        strip_metadata=True,
        max_pixels=OPS_PHOTO_MAX_PIXELS,
        read_key="opslog.entries.read",
    ),
    "workorder-photo": Purpose(
        app="workorders",
        max_bytes=10 * 1024 * 1024,
        public=False,
        strip_metadata=True,
        max_pixels=OPS_PHOTO_MAX_PIXELS,
        read_key="workorders.orders.read",
        write_key="workorders.photos.attach",
    ),
    "tenancy-document": Purpose(
        app="tenancies",
        max_bytes=10 * 1024 * 1024,
        public=False,
        strip_metadata=True,
        max_pixels=OPS_PHOTO_MAX_PIXELS,
        read_key="tenancies.documents.read",
        write_key="tenancies.documents.attach",
    ),
    "incident-photo": Purpose(
        app="incidents",
        max_bytes=10 * 1024 * 1024,
        public=False,
        strip_metadata=True,
        max_pixels=OPS_PHOTO_MAX_PIXELS,
        read_key="incidents.incidents.read",
    ),
    # A photo sent with a report without sign-in (ADR-0069 decision 9, #1878): stored by
    # the server after the form passed its checks, owned by the organisation, private
    # and read only by holders of the report-reading key. Metadata is stripped.
    "safety-report-photo": Purpose(
        app="safety",
        max_bytes=10 * 1024 * 1024,
        public=False,
        strip_metadata=True,
        max_pixels=OPS_PHOTO_MAX_PIXELS,
        read_key="safety.reports.read",
        server_only=True,
    ),
    "inspection-photo": Purpose(
        app="inspections",
        max_bytes=10 * 1024 * 1024,
        public=False,
        strip_metadata=True,
        max_pixels=OPS_PHOTO_MAX_PIXELS,
        read_key="inspections.findings.read",
        write_key="inspections.findings.write",
    ),
    # Janitor photo proof (#2892): a cleaner's photo belongs to the contractor's
    # organisation, which must hold the janitorial product. Private, metadata stripped.
    "janitorial-photo": Purpose(
        app="janitorial",
        max_bytes=10 * 1024 * 1024,
        public=False,
        strip_metadata=True,
        max_pixels=OPS_PHOTO_MAX_PIXELS,
        read_key="janitorial.photos.read",
        sign_in_apps=frozenset({"janitor"}),
    ),
}


class UploadsNotConfiguredError(AppException):
    def __init__(self) -> None:
        super().__init__(
            "Uploads are not configured", status.HTTP_503_SERVICE_UNAVAILABLE
        )
        self.extra["code"] = "UPLOADS_NOT_CONFIGURED"


class UploadRejectedError(AppException):
    def __init__(self, message: str) -> None:
        super().__init__(message, status.HTTP_422_UNPROCESSABLE_CONTENT)


class UploadStateError(AppException):
    def __init__(self, message: str) -> None:
        super().__init__(message, status.HTTP_409_CONFLICT)


class UploadBudgetExceededError(AppException):
    def __init__(self) -> None:
        super().__init__(
            "Daily upload limit reached for this account; try again tomorrow",
            status.HTTP_429_TOO_MANY_REQUESTS,
        )
        self.extra["code"] = "UPLOAD_DAILY_LIMIT"


class UploadAppError(AppException):
    def __init__(self) -> None:
        super().__init__(
            "This sign-in cannot upload for that app", status.HTTP_403_FORBIDDEN
        )


class UploadPermissionError(AppException):
    def __init__(self) -> None:
        super().__init__(
            "You may not add this kind of file. Ask the person who manages your organisation's roles",
            status.HTTP_403_FORBIDDEN,
        )


def _require_configured() -> None:
    if not storage.storage_service.is_configured:
        raise UploadsNotConfiguredError()


def object_key(
    organisation_id: str,
    app: str,
    purpose: str,
    ext: str,
    *,
    upload_id: uuid.UUID | None = None,
) -> tuple[uuid.UUID, str]:
    upload_id = upload_id or uuid.uuid4()
    return upload_id, f"org/{organisation_id}/{app}/{purpose}/{upload_id}.{ext}"


def validate_request(body: UploadRequest) -> Purpose:
    purpose = PURPOSES.get(body.purpose)
    if purpose is None:
        raise UploadRejectedError("Unknown upload purpose")
    if body.app != purpose.app or not (
        auth_apps.is_registered(body.app) or body.app in entitlements.PRODUCTS
    ):
        raise UploadRejectedError("That purpose does not belong to this app")
    if purpose.server_only:
        raise UploadRejectedError("Files for that purpose cannot be uploaded here")
    if body.content_type not in IMAGE_TYPES:
        raise UploadRejectedError("Only JPEG, PNG and WebP images are accepted")
    if body.size_bytes > purpose.max_bytes:
        limit_mb = purpose.max_bytes // (1024 * 1024)
        raise UploadRejectedError(f"The file is larger than the {limit_mb} MB limit")
    return purpose


def _require_token_app(context: UploadContext, purpose: Purpose) -> None:
    """An app-scoped token uploads only for its own app, or for a purpose that names
    its sign-in app (``Purpose.sign_in_apps``)."""
    token_app = context.token_app
    if token_app is None or token_app == purpose.app:
        return
    if token_app not in purpose.sign_in_apps:
        raise UploadAppError()


async def _require_writer(
    session: AsyncSession, context: UploadContext, purpose: Purpose
) -> None:
    _require_token_app(context, purpose)
    if purpose.write_key and not await grants.has_org_permission(
        session, membership=context.org.membership, permission_key=purpose.write_key
    ):
        raise UploadPermissionError()


async def create_upload(
    session: AsyncSession, context: UploadContext, body: UploadRequest
) -> tuple[OrgUpload, str]:
    """Record a pending upload and return it with its presigned PUT URL."""
    _require_configured()
    purpose = validate_request(body)
    await _require_writer(session, context, purpose)
    if not auth_apps.is_registered(body.app):
        # A platform product has no sign-in of its own; the organisation must hold it.
        await org_service.require_app_enabled(
            session, organisation_id=context.org.organisation_id, app_key=body.app
        )
    # Last check, so a request refused for another reason uses up no budget (#2346).
    if not await budget.upload_budget.reserve(str(context.user.id), body.size_bytes):
        raise UploadBudgetExceededError()
    upload_id, key = object_key(
        context.org.organisation_id,
        body.app,
        body.purpose,
        IMAGE_TYPES[body.content_type],
    )
    now = utc_now()
    row = OrgUpload(
        id=upload_id,
        organisation_id=context.org.organisation_id,
        app=body.app,
        purpose=body.purpose,
        object_key=key,
        content_type=body.content_type,
        size_bytes=body.size_bytes,
        status=UploadStatus.PENDING.value,
        created_by_user_id=context.user.id,
        created_at=now,
        expires_at=now + UPLOAD_TTL,
    )
    session.add(row)
    await session.flush()
    url = storage.storage_service.presigned_upload_url(
        key,
        content_type=body.content_type,
        content_length=body.size_bytes,
        expires_in=int(UPLOAD_TTL.total_seconds()),
    )
    return row, url


async def _own_upload(
    session: AsyncSession,
    organisation_id: str,
    upload_id: uuid.UUID,
    *,
    lock: bool = False,
) -> OrgUpload:
    statement = select(OrgUpload).where(
        OrgUpload.id == upload_id, OrgUpload.organisation_id == organisation_id
    )
    if lock:
        # Held until the router commits: a concurrent completion waits here, then
        # reads the row as complete and writes nothing.
        statement = statement.with_for_update()
    row = await session.scalar(statement)
    if row is None:
        raise NotFoundError("File not found")
    return row


def _served_bytes(content_type: str, raw: bytes, purpose: Purpose | None) -> bytes:
    """The bytes to serve: stripped and re-encoded, or checked as the declared type.

    Raises ``ImageRejectedError`` when the bytes are not that image type.
    """
    if purpose is not None and purpose.strip_metadata:
        return image_metadata.strip_metadata(
            raw, content_type, max_pixels=purpose.max_pixels
        )
    if not image_metadata.has_type_signature(raw, content_type):
        raise image_metadata.ImageRejectedError(
            "The file is not the image type that was requested"
        )
    return raw


async def discard_superseded_object(key: str) -> None:
    """Delete the original object after the row has moved to its served copy.

    Called by the router after the commit, so a failed commit leaves the row pointing
    at a key that still exists. Best effort: a leftover object is never served. Logs
    the area only, never the key or the content.
    """
    try:
        await run_in_threadpool(storage.storage_service.delete_object, key)
    except BotoCoreError, ClientError:
        logger.warning(
            "Could not delete a completed upload's original object",
            extra={"area": "storage"},
        )


async def _row_again(
    session: AsyncSession, organisation_id: str, upload_id: uuid.UUID
) -> OrgUpload | None:
    """The upload as committed now, locked until this transaction ends; None when it
    is gone (the sweep removed it)."""
    locked: OrgUpload | None = await session.scalar(
        select(OrgUpload)
        .where(OrgUpload.id == upload_id, OrgUpload.organisation_id == organisation_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    return locked


async def _finished_row(
    session: AsyncSession, organisation_id: str, upload_id: uuid.UUID
) -> OrgUpload | None:
    """Before a refusal: the row when another request has completed it meanwhile (that
    answer wins), None while it is still pending. A row that is gone is an unknown
    file. The transaction this opens is left to the caller to end."""
    row = await _row_again(session, organisation_id, upload_id)
    if row is None:
        raise NotFoundError("File not found")
    return row if row.status == UploadStatus.COMPLETE.value else None


async def _discard_own_copy(key: str) -> None:
    """Delete the copy this request wrote and did not settle. Best effort."""
    try:
        await run_in_threadpool(storage.storage_service.delete_object, key)
    except BotoCoreError, ClientError:
        logger.warning(
            "Could not delete an unsettled upload copy", extra={"area": "storage"}
        )


async def complete_upload(
    session: AsyncSession, context: UploadContext, upload_id: uuid.UUID
) -> tuple[OrgUpload, str | None]:
    """Complete an upload. Returns the row and the original key to discard once the
    router has committed (``None`` when there is nothing to discard).

    No transaction or row lock is held while storage works (see the module docstring)."""
    _require_configured()
    organisation_id = context.org.organisation_id
    row = await _own_upload(session, organisation_id, upload_id)
    purpose = PURPOSES.get(row.purpose)
    if purpose is None:
        if context.token_app is not None and context.token_app != row.app:
            raise UploadAppError()
    else:
        await _require_writer(session, context, purpose)
    if row.status == UploadStatus.COMPLETE.value:
        return row, None
    if row.expires_at < utc_now():
        raise UploadStateError("The upload link expired; start the upload again")
    original_key = row.object_key
    content_type = row.content_type
    declared_size = row.size_bytes
    app, purpose_key = row.app, row.purpose
    await end_transaction(session)

    head = await run_in_threadpool(storage.storage_service.head_object, original_key)
    if head is None:
        if (
            done := await _finished_row(session, organisation_id, upload_id)
        ) is not None:
            return done, None
        raise UploadStateError("The file has not been uploaded yet")
    stored_type = str(head.get("ContentType") or "")
    if int(head.get("ContentLength") or 0) != declared_size or (
        stored_type != content_type
    ):
        if (
            done := await _delete_unless_finished(
                session, organisation_id, upload_id, original_key
            )
        ) is not None:
            return done, None
        raise UploadRejectedError("The uploaded file does not match what was requested")
    # The bytes validated here are the bytes copied below. The original key stays
    # writable through the presigned PUT until it expires, so a body read earlier
    # could differ from one read now; only this read is ever served.
    raw = await run_in_threadpool(storage.storage_service.get_object, original_key)
    if raw is None:
        # Gone between the HEAD and the GET: the other request may have finished and
        # removed the original. A finished row is the answer.
        if (
            done := await _finished_row(session, organisation_id, upload_id)
        ) is not None:
            return done, None
        raise UploadStateError("The file has not been uploaded yet")
    try:
        clean = await run_in_threadpool(
            functools.partial(
                _served_bytes, content_type, raw, PURPOSES.get(purpose_key)
            )
        )
    except image_metadata.ImageRejectedError as error:
        if (
            done := await _delete_unless_finished(
                session, organisation_id, upload_id, original_key
            )
        ) is not None:
            return done, None
        raise UploadRejectedError(str(error)) from error
    _, served_key = object_key(
        organisation_id, app, purpose_key, IMAGE_TYPES[content_type]
    )
    await run_in_threadpool(
        functools.partial(
            storage.storage_service.put_object,
            served_key,
            clean,
            content_type=content_type,
        )
    )
    # Settle: only a row that is still pending and still names the original key it was
    # read with takes the copy.
    settling = await _row_again(session, organisation_id, upload_id)
    if settling is None:
        await end_transaction(session)
        await _discard_own_copy(served_key)
        raise NotFoundError("File not found")
    row = settling
    if row.status == UploadStatus.COMPLETE.value:
        await end_transaction(session)
        await _discard_own_copy(served_key)
        return row, None
    if row.object_key != original_key:
        await end_transaction(session)
        await _discard_own_copy(served_key)
        raise UploadStateError("The upload changed while it was being completed")
    row.object_key = served_key
    row.size_bytes = len(clean)
    transitions.move_upload(row, "complete")
    row.completed_at = utc_now()
    await session.flush()
    return row, original_key


async def _delete_unless_finished(
    session: AsyncSession,
    organisation_id: str,
    upload_id: uuid.UUID,
    original_key: str,
) -> OrgUpload | None:
    """Before a refusal that deletes the original: the finished row when another request
    completed it meanwhile (its answer wins and nothing is deleted here), else None
    after the transaction ended and the original was deleted. The row stays pending."""
    done = await _finished_row(session, organisation_id, upload_id)
    await end_transaction(session)
    if done is None:
        await run_in_threadpool(storage.storage_service.delete_object, original_key)
    return done


def public_path(row: OrgUpload) -> str | None:
    purpose = PURPOSES.get(row.purpose)
    if purpose is None or not purpose.public:
        return None
    return f"/api/v1/storage/public/{row.id}"


async def private_read_url(
    session: AsyncSession, context: UploadContext, file_id: uuid.UUID
) -> OrgUpload:
    row = await _own_upload(session, context.org.organisation_id, file_id)
    if row.status != UploadStatus.COMPLETE.value:
        raise NotFoundError("File not found")
    purpose = PURPOSES.get(row.purpose)
    # An upload whose purpose is no longer known is refused, as `public_read_url` does:
    # if a purpose were ever removed or renamed, its private files must not fall back to
    # "any member of the organisation".
    if purpose is None:
        raise NotFoundError("File not found")
    if purpose.read_key is not None and not await grants.has_org_permission(
        session, membership=context.org.membership, permission_key=purpose.read_key
    ):
        # 404, not 403: the same answer as a file that is not there, so a member
        # who lost the key learns nothing about whether the file exists.
        raise NotFoundError("File not found")
    if await holds.is_held(session, row.purpose, context.org.membership, row.id):
        raise NotFoundError("File not found")
    return row


# Purposes a domain may sign a link for through `authorised_private_link` (#3727). A new
# caller adds its purpose here on purpose, so a purpose cannot be signed by accident.
AUTHORISED_LINK_PURPOSES = frozenset({"janitorial-photo"})


async def authorised_private_link(
    file_id: uuid.UUID,
    *,
    organisation_id: str,
    purpose: str,
    session: AsyncSession,
    actor_id: uuid.UUID,
    subject: str,
) -> str:
    """Presigned GET for a completed private file whose reader the *caller* has
    already authorised, else 404.

    For a domain that decides who may see its own records' files (janitorial problem and
    visit photos: a supervisor with building access is not a member of the contractor's
    organisation). It skips the organisation-membership and ``read_key`` checks of
    ``private_read_url`` and nothing else: the purpose must be in
    ``AUTHORISED_LINK_PURPOSES`` (a ``ValueError`` otherwise: a programming error, not a
    client one), the file must belong to ``organisation_id``, be of ``purpose`` and be
    complete, and the caller must have checked access to the record that holds the
    reference first. Never call it with a file id from a client.

    Every issued link stages one audit entry on the caller's ``session`` (who, which
    file, which purpose, and ``subject``, a short label of the record such as
    ``janitorial.visit:<id>``); the caller commits it.
    """
    if purpose not in AUTHORISED_LINK_PURPOSES:
        raise ValueError(f"No authorised private link for purpose {purpose!r}")
    async with async_session_factory() as lookup:
        row = await lookup.get(OrgUpload, file_id)
    if (
        row is None
        or row.organisation_id != organisation_id
        or row.purpose != purpose
        or row.status != UploadStatus.COMPLETE.value
    ):
        raise NotFoundError("File not found")
    _require_configured()
    url = storage.storage_service.presigned_download_url(
        row.object_key, expires_in=PRIVATE_READ_SECONDS
    )
    audit_service.stage_entry(
        session,
        entity_type="storage.upload",
        entity_id=str(file_id),
        record_type=purpose,
        record_id=str(file_id),
        action="link_issued",
        changes=[{"field": "subject", "old": None, "new": subject, "sensitive": False}],
        organisation_id=organisation_id,
        actor_user_id=actor_id,
    )
    return url


async def public_read_url(session: AsyncSession, file_id: uuid.UUID) -> str:
    """Presigned GET for a completed file of a public purpose, else 404.

    A ``booking-*`` upload that no reference column points at is also 404 once it
    is older than ``BOOKING_PREVIEW_GRACE`` (#2014): a removed logo, cover or
    photograph stops opening as soon as the reference goes, not when the hourly
    sweep deletes it. The rule is ``sweep.unreferenced()``, checked in the same
    query as the row, so a database error fails the request rather than serving the
    file. Other purposes are not checked. Caches can still reuse an earlier answer
    for up to ``PUBLIC_CACHE_SECONDS`` and a signed URL lives
    ``PUBLIC_REDIRECT_SECONDS``. So a removed file stops opening about 5 minutes
    after removal, or about an hour after upload if it was removed inside the
    preview window.
    """
    from src.storage import sweep  # sweep imports the models of other domains

    row = await session.scalar(
        select(OrgUpload).where(
            OrgUpload.id == file_id,
            or_(
                ~OrgUpload.purpose.startswith(sweep.PURPOSE_PREFIX),
                OrgUpload.completed_at >= utc_now() - BOOKING_PREVIEW_GRACE,
                ~sweep.unreferenced(),
            ),
        )
    )
    purpose = PURPOSES.get(row.purpose) if row is not None else None
    if (
        row is None
        or row.status != UploadStatus.COMPLETE.value
        or purpose is None
        or not purpose.public
    ):
        raise NotFoundError("File not found")
    return storage.storage_service.presigned_download_url(
        row.object_key, expires_in=PUBLIC_REDIRECT_SECONDS
    )


async def lock_usable(
    session: AsyncSession,
    file_id: uuid.UUID,
    *,
    organisation_id: str,
    purpose: str,
) -> bool:
    """``file_is_usable`` on the caller's own transaction, with the row locked
    (``FOR SHARE``) until that transaction ends.

    A caller that stores a reference to a ``booking-*`` upload must use this and write
    the reference in the same transaction: the sweep (``src/storage/sweep.py``) cannot
    delete a locked file, and a deleted file is not found here.
    """
    found = await session.scalar(
        select(OrgUpload.id)
        .where(
            OrgUpload.id == file_id,
            OrgUpload.organisation_id == organisation_id,
            OrgUpload.purpose == purpose,
            OrgUpload.status == UploadStatus.COMPLETE.value,
        )
        .with_for_update(read=True)
    )
    return found is not None


#: The longest one storage call of a copy may take, its own retries included. Two of
#: them stay well under the 300 seconds a transaction may wait.
COPY_CALL_SECONDS = 90


async def _copy_call[T](call: Callable[[], T]) -> T:
    """One storage call with a fixed end. A call given up may still finish in its
    thread; it then writes the object that the next try writes again."""
    with anyio.fail_after(COPY_CALL_SECONDS):
        return await anyio.to_thread.run_sync(call, abandon_on_cancel=True)


async def copy_to_purpose(
    session: AsyncSession,
    file_id: uuid.UUID,
    *,
    copy_id: uuid.UUID,
    organisation_id: str,
    from_app: str,
    purpose: str,
) -> uuid.UUID | None:
    """Copy a finished file into another purpose, whose read key then rules the copy.

    For a domain that passes a file on inside one organisation. ``from_app`` is the
    product the file must belong to; a file of another product, another organisation or
    one that is not finished gives ``None``, as does an image the new purpose refuses.
    The original is only read. The bytes go through the new purpose's metadata step. A
    storage failure or a call over ``COPY_CALL_SECONDS`` raises, so the caller's outbox
    tries again. ``copy_id`` becomes the id of the copy: give the same one on every try
    (the id of the outbox message), so that a repeat replaces the object. Only for an
    outbox handler that holds no other row; never with a file id from a client."""
    _require_configured()
    target = PURPOSES[purpose]
    source = await session.scalar(
        select(OrgUpload).where(
            OrgUpload.id == file_id,
            OrgUpload.organisation_id == organisation_id,
            OrgUpload.app == from_app,
            OrgUpload.status == UploadStatus.COMPLETE.value,
        )
    )
    if source is None or source.purpose not in PURPOSES:
        return None
    raw = await _copy_call(
        functools.partial(storage.storage_service.get_object, source.object_key)
    )
    if raw is None:
        return None
    try:
        clean = await run_in_threadpool(_served_bytes, source.content_type, raw, target)
    except image_metadata.ImageRejectedError:
        return None
    if len(clean) > target.max_bytes:
        return None
    _, key = object_key(
        organisation_id,
        target.app,
        purpose,
        IMAGE_TYPES[source.content_type],
        upload_id=copy_id,
    )
    await _copy_call(
        functools.partial(
            storage.storage_service.put_object,
            key,
            clean,
            content_type=source.content_type,
        )
    )
    now = utc_now()
    copy = OrgUpload(
        id=copy_id,
        organisation_id=organisation_id,
        app=target.app,
        purpose=purpose,
        object_key=key,
        content_type=source.content_type,
        size_bytes=len(clean),
        status=UploadStatus.PENDING.value,
        created_by_user_id=source.created_by_user_id,
        created_at=now,
        expires_at=now,
        completed_at=now,
    )
    transitions.move_upload(copy, "complete")
    session.add(copy)
    await session.flush()
    return copy_id


async def discard_copy(
    session: AsyncSession, copy_id: uuid.UUID, *, organisation_id: str, purpose: str
) -> None:
    """Delete the object that a ``copy_to_purpose`` with this ``copy_id`` may have
    written without a finished file: the copy ended without one. A copy that has its file
    stays. Only for an outbox handler that keeps the copy from starting again."""
    _require_configured()
    if await session.get(OrgUpload, copy_id) is not None:
        return
    app = PURPOSES[purpose].app
    for ext in IMAGE_TYPES.values():
        # The original may be gone and its type with it, so every type is tried.
        _, key = object_key(organisation_id, app, purpose, ext, upload_id=copy_id)
        await _copy_call(functools.partial(storage.storage_service.delete_object, key))


async def uploaded_by(
    session: AsyncSession, user_id: uuid.UUID, file_ids: Iterable[uuid.UUID]
) -> set[uuid.UUID]:
    """Those of ``file_ids`` that this account uploaded."""
    rows = await session.scalars(
        select(OrgUpload.id).where(
            OrgUpload.id.in_(set(file_ids)), OrgUpload.created_by_user_id == user_id
        )
    )
    return set(rows)


async def files_are_usable(
    file_ids: Sequence[uuid.UUID],
    *,
    organisation_id: str,
    purpose: str,
    uploader_id: uuid.UUID,
) -> bool:
    """``file_is_usable`` for several files of one uploader, in one query."""
    wanted = set(file_ids)
    if not wanted:
        return True
    async with async_session_factory() as session:
        found = await session.scalar(
            select(func.count())
            .select_from(OrgUpload)
            .where(
                OrgUpload.id.in_(wanted),
                OrgUpload.organisation_id == organisation_id,
                OrgUpload.purpose == purpose,
                OrgUpload.status == UploadStatus.COMPLETE.value,
                OrgUpload.created_by_user_id == uploader_id,
            )
        )
    return found == len(wanted)


async def file_is_usable(
    file_id: uuid.UUID,
    *,
    organisation_id: str,
    purpose: str,
    uploader_id: uuid.UUID | None = None,
) -> bool:
    """Whether ``file_id`` is a completed upload of ``purpose`` for this organisation.

    With ``uploader_id`` the upload must also have been started by that account, so a
    caller cannot attach a file another member of the organisation uploaded.

    For other domains (Events) that store a file id without a cross-database key.
    """
    async with async_session_factory() as session:
        row = await session.get(OrgUpload, file_id)
    return (
        row is not None
        and row.organisation_id == organisation_id
        and row.purpose == purpose
        and row.status == UploadStatus.COMPLETE.value
        and (uploader_id is None or row.created_by_user_id == uploader_id)
    )
