"""Employee document storage.

Files are uploaded through the API rather than by presigned PUT direct to
storage. At GAA's volume the scaling argument for presigning buys nothing, and
routing the bytes through here is what lets the API guarantee that what landed
in the bucket is what the row claims: declared type checked against an
allowlist, size capped, and the row and the object committed together. The
storage call is isolated behind ``_store_object`` so a future switch to
presigned uploads is a change to this module alone.
"""

import asyncio
import logging
import mimetypes
import unicodedata
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import date
from urllib.parse import quote

from botocore.exceptions import BotoCoreError, ClientError
from fastapi.concurrency import run_in_threadpool
from sqlalchemy import and_, func, or_, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.service import stage_entry
from src.auth.models import User
from src.auth.policy import require_permission
from src.db_io import end_transaction
from src.hr.constants import (
    ERROR_DOCUMENT_CONTENT_MISMATCH,
    ERROR_DOCUMENT_EMPTY_FILE,
    ERROR_DOCUMENT_EXPIRY_BEFORE_ISSUE,
    ERROR_DOCUMENT_EXTENSION_MISMATCH,
    ERROR_DOCUMENT_FILE_FOR_USER_NOT_ALLOWED,
    ERROR_DOCUMENT_MANAGE_NOT_ALLOWED,
    ERROR_DOCUMENT_READ_NOT_ALLOWED,
    ERROR_DOCUMENT_TOO_LARGE,
    ERROR_DOCUMENT_TYPE_NOT_ALLOWED,
)
from src.hr.exceptions import (
    EmployeeDocumentNotFoundError,
    HRPermissionDeniedError,
    HRValidationError,
)
from src.hr.models import EmploymentRecord
from src.storage.service import StorageNotConfiguredError, storage_service
from src.utils.datetime import utc_now

from . import sniff
from .access import LAUNCH_CATEGORIES, SUPERVISOR_CATEGORIES, resolve_access
from .models import (
    DocumentCategory,
    DocumentSensitivity,
    EmployeeDocument,
    sensitivity_for,
)
from .schemas import DocumentUpload, EmployeeDocumentCreate, EmployeeDocumentUpdate

logger = logging.getLogger(__name__)

# What a new upload may be: PDF and images (ADR-0091). Anything not listed is
# rejected outright rather than stored as application/octet-stream — an HR file
# whose type is unknown is a file nobody can safely open later. Keep the names in
# DOCUMENT_FORMATS_HELP (hr/constants.py) and the upload form in step.
ALLOWED_CONTENT_TYPES: dict[str, str] = {
    "application/pdf": ".pdf",
    "image/png": ".png",
    "image/jpeg": ".jpg",
    "image/webp": ".webp",
    "image/tiff": ".tiff",
}

# What a stored document may be: downloads read this map, never the one above.
# Office documents filed before ADR-0091 stay and keep their extension.
STORED_CONTENT_TYPES: dict[str, str] = {
    **ALLOWED_CONTENT_TYPES,
    "application/msword": ".doc",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
    "application/vnd.ms-excel": ".xls",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
}

MAX_DOCUMENT_BYTES = 25 * 1024 * 1024

# Presigned download links are short-lived: the link is the capability, so it
# should outlive the click and nothing more.
DOWNLOAD_URL_EXPIRY_SECONDS = 120

STORAGE_PREFIX = "hr/documents"


def _extension_for(content_type: str, filename: str) -> str:
    """Prefer the extension the stored type dictates over whatever the client sent."""
    known = STORED_CONTENT_TYPES.get(content_type)
    if known:
        return known
    guessed = mimetypes.guess_extension(content_type)
    if guessed:
        return guessed
    _, dot, suffix = filename.rpartition(".")
    return f".{suffix.lower()}" if dot and suffix.isalnum() else ""


def object_key_for(
    *, user_id: uuid.UUID, document_id: uuid.UUID, extension: str
) -> str:
    return f"{STORAGE_PREFIX}/{user_id}/{document_id}{extension}"


def _validate_upload(upload: DocumentUpload) -> None:
    if upload.content_type not in ALLOWED_CONTENT_TYPES:
        raise HRValidationError(ERROR_DOCUMENT_TYPE_NOT_ALLOWED)
    if len(upload.filename) > 255:
        raise HRValidationError("Document filename must be 255 characters or fewer")
    if not upload.data:
        raise HRValidationError(ERROR_DOCUMENT_EMPTY_FILE)
    if len(upload.data) > MAX_DOCUMENT_BYTES:
        raise HRValidationError(
            ERROR_DOCUMENT_TOO_LARGE.format(
                limit_mb=MAX_DOCUMENT_BYTES // (1024 * 1024)
            )
        )


def _sniff_upload(upload: DocumentUpload) -> None:
    """The declared type and name are claims: the bytes must agree (#2922)."""
    if not sniff.matches_content_type(upload.content_type, upload.data):
        raise HRValidationError(ERROR_DOCUMENT_CONTENT_MISMATCH)
    if not sniff.extension_matches(upload.content_type, upload.filename):
        raise HRValidationError(ERROR_DOCUMENT_EXTENSION_MISMATCH)


def safe_download_filename(document: EmployeeDocument) -> str:
    """The name a browser saves a document under: no path, no control characters.

    Keeps the stored extension, which was checked against the type at upload."""
    extension = _extension_for(document.content_type, document.original_filename)
    stem = document.original_filename.replace("\\", "/").rsplit("/", 1)[-1]
    stem = "".join(ch for ch in stem if ch.isprintable() and ch not in '"<>:*?|')
    stem = stem.rsplit(".", 1)[0].strip(" .")[:120]
    return f"{stem or 'document'}{extension}"


def _validate_dates(issued_date: date | None, expiry_date: date | None) -> None:
    if issued_date and expiry_date and expiry_date < issued_date:
        raise HRValidationError(ERROR_DOCUMENT_EXPIRY_BEFORE_ISSUE)


async def _store_object(*, key: str, upload: DocumentUpload) -> None:
    """boto3 is synchronous; keep its network call off the event loop."""
    await run_in_threadpool(
        storage_service.put_object,
        key,
        upload.data,
        content_type=upload.content_type,
    )


#: Seconds a clean-up waits before checking for a row, so a commit already sent
#: by a cancelled request lands first.
ORPHAN_RECHECK_DELAY_SECONDS = 5.0

#: Held so the clean-ups are not garbage-collected before they finish.
_ORPHAN_CLEANUPS: set[asyncio.Task[None]] = set()


async def _remove_if_unreferenced(document_id: uuid.UUID, key: str) -> None:
    """Delete a stored document object once no row points at it (#2862).

    Runs on its own session: after a failed commit the request's session may be
    unusable, and the commit may even have reached the database before a
    cancellation. The row decides, so a saved document's file is never removed.
    """
    from src.database import async_session_factory

    await asyncio.sleep(ORPHAN_RECHECK_DELAY_SECONDS)
    try:
        async with async_session_factory() as fresh:
            referenced = await fresh.scalar(
                select(EmployeeDocument.id).where(EmployeeDocument.object_key == key)
            )
            await fresh.rollback()
    except SQLAlchemyError, OSError:
        logger.warning(
            "Employee document clean-up not checked",
            extra={"document_id": str(document_id)},
        )
        return
    if referenced is not None:
        return
    try:
        await run_in_threadpool(storage_service.delete_object, key)
    except StorageNotConfiguredError, BotoCoreError, ClientError, OSError:
        logger.warning(
            "Employee document object not deleted",
            extra={"document_id": str(document_id)},
        )


def _schedule_orphan_cleanup(*, document_id: uuid.UUID, key: str) -> None:
    # No await here: a cancelled request cannot interrupt scheduling.
    task = asyncio.create_task(_remove_if_unreferenced(document_id, key))
    _ORPHAN_CLEANUPS.add(task)
    task.add_done_callback(_ORPHAN_CLEANUPS.discard)


async def wait_for_orphan_cleanups() -> None:
    """Tests: let scheduled clean-ups finish."""
    while _ORPHAN_CLEANUPS:
        await asyncio.gather(*_ORPHAN_CLEANUPS)


@asynccontextmanager
async def organisation_files() -> AsyncIterator[list[EmployeeDocument]]:
    """Files stored for the organisation inside the block, removed again unless the
    block ends well. The caller commits inside it: the bytes go to storage before the
    row, so a failure in between must not leave a file nobody points at (#2862)."""
    stored: list[EmployeeDocument] = []
    finished = False
    try:
        yield stored
        finished = True
    finally:
        if not finished:
            for document in stored:
                _schedule_orphan_cleanup(
                    document_id=document.id, key=document.object_key
                )


async def store_organisation_file(
    *,
    session: AsyncSession,
    files: list[EmployeeDocument],
    organisation_id: str,
    title: str,
    upload: DocumentUpload,
    entity_type: str,
    entity_id: uuid.UUID,
    uploaded_by: uuid.UUID,
) -> EmployeeDocument:
    """Store a file that belongs to the organisation and return its unsaved row.

    The same checks and storage as a person's document. Category OTHER keeps the row
    out of every employee document route. Ends the caller's transaction first: no
    connection is held while storage answers (#2842)."""
    _validate_upload(upload)
    _sniff_upload(upload)
    document_id = uuid.uuid4()
    key = (
        f"{STORAGE_PREFIX}/organisations/{organisation_id}/{document_id}"
        f"{_extension_for(upload.content_type, upload.filename)}"
    )
    document = EmployeeDocument(
        id=document_id,
        organisation_id=organisation_id,
        user_id=None,
        category=DocumentCategory.OTHER,
        sensitivity=sensitivity_for(DocumentCategory.OTHER),
        title=title,
        object_key=key,
        original_filename=upload.filename,
        content_type=upload.content_type,
        size_bytes=len(upload.data),
        entity_type=entity_type,
        entity_id=entity_id,
        uploaded_by_user_id=uploaded_by,
    )
    await end_transaction(session)
    files.append(document)
    await _store_object(key=key, upload=upload)
    return document


async def ensure_can_read(
    *, session: AsyncSession, current_user: User, document: EmployeeDocument
) -> None:
    """Use the same launch-category and employee scope as document lists."""
    access = await resolve_access(session, current_user, document.organisation_id)
    if not access.can_read(document):
        raise HRPermissionDeniedError(ERROR_DOCUMENT_READ_NOT_ALLOWED)


async def create_document(
    *,
    session: AsyncSession,
    current_user: User,
    payload: EmployeeDocumentCreate,
    upload: DocumentUpload,
) -> EmployeeDocument:
    require_permission(current_user=current_user, permission_key="hr.document.create")
    access = await resolve_access(session, current_user, payload.organisation_id)
    if payload.user_id not in access.create_users:
        raise HRPermissionDeniedError(ERROR_DOCUMENT_FILE_FOR_USER_NOT_ALLOWED)
    employment = await session.scalar(
        select(EmploymentRecord).where(
            EmploymentRecord.user_id == payload.user_id,
            EmploymentRecord.organisation_id == access.organisation_id,
        )
    )
    if employment is None:
        raise HRValidationError(
            "Document subject must have employment in the selected organisation"
        )
    if payload.category not in LAUNCH_CATEGORIES:
        raise HRValidationError(
            "This document category is not available in this release"
        )
    if payload.entity_type is not None or payload.entity_id is not None:
        raise HRValidationError("Form attachments are not available in this release")

    if not payload.title.strip():
        raise HRValidationError("Document title cannot be blank")
    payload.title = payload.title.strip()
    _validate_upload(upload)
    _sniff_upload(upload)
    _validate_dates(payload.issued_date, payload.expiry_date)

    document_id = uuid.uuid4()
    key = object_key_for(
        user_id=payload.user_id,
        document_id=document_id,
        extension=_extension_for(upload.content_type, upload.filename),
    )
    # Store first, commit second: a failed upload leaves no row, while a failed
    # commit leaves an unreferenced object. Orphaned bytes are recoverable;
    # a row pointing at nothing is not. The checks above only read, so their
    # transaction ends before the put: no connection is held while storage answers
    # (#2842), and the row goes in on its own short transaction.
    await end_transaction(session)
    await _store_object(key=key, upload=upload)

    document = EmployeeDocument(
        id=document_id,
        organisation_id=access.organisation_id,
        user_id=payload.user_id,
        category=payload.category,
        sensitivity=sensitivity_for(payload.category),
        title=payload.title,
        description=payload.description,
        object_key=key,
        original_filename=upload.filename,
        content_type=upload.content_type,
        size_bytes=len(upload.data),
        issued_date=payload.issued_date,
        expiry_date=payload.expiry_date,
        issuing_authority=payload.issuing_authority,
        reference_number=payload.reference_number,
        entity_type=payload.entity_type,
        entity_id=payload.entity_id,
        uploaded_by_user_id=current_user.id,
    )
    session.add(document)
    committed = False
    try:
        await session.commit()
        committed = True
    finally:
        if not committed:
            # The bytes are stored but may have no row: remove them unless a row
            # turns out to point at them (#2862).
            _schedule_orphan_cleanup(document_id=document_id, key=key)
    await session.refresh(document)
    logger.info(
        "Employee document stored",
        extra={
            "document_id": str(document.id),
            "subject_user_id": str(document.user_id),
            "category": document.category.value,
            "sensitivity": document.sensitivity.value,
            "uploaded_by": str(current_user.id),
        },
    )
    return document


async def get_document(
    *, session: AsyncSession, current_user: User, document_id: uuid.UUID
) -> EmployeeDocument:
    document = await session.get(EmployeeDocument, document_id)
    if not document:
        raise EmployeeDocumentNotFoundError()
    await ensure_can_read(session=session, current_user=current_user, document=document)
    return document


async def list_documents(
    *,
    session: AsyncSession,
    current_user: User,
    user_id: uuid.UUID | None = None,
    department_id: str | None = None,
    organisation_id: str | None = None,
    category: DocumentCategory | None = None,
    include_archived: bool = False,
    skip: int = 0,
    limit: int = 100,
) -> tuple[list[EmployeeDocument], int]:
    access = await resolve_access(session, current_user, organisation_id)
    statement = select(EmployeeDocument).where(
        EmployeeDocument.organisation_id == access.organisation_id,
        EmployeeDocument.category.in_(LAUNCH_CATEGORIES),
        EmployeeDocument.sensitivity == DocumentSensitivity.STANDARD,
        or_(
            EmployeeDocument.user_id == current_user.id,
            EmployeeDocument.user_id.in_(access.manage_users),
            and_(
                EmployeeDocument.user_id.in_(access.read_users),
                EmployeeDocument.category.in_(SUPERVISOR_CATEGORIES),
            ),
        ),
    )
    if department_id:
        require_permission(
            current_user=current_user, permission_key="hr.document.read.department"
        )
        statement = statement.where(
            EmployeeDocument.user_id.in_(
                select(EmploymentRecord.user_id).where(
                    EmploymentRecord.department_id == department_id
                )
            )
        )
    if user_id:
        if user_id != current_user.id and user_id not in access.read_users:
            raise HRPermissionDeniedError(ERROR_DOCUMENT_READ_NOT_ALLOWED)
        statement = statement.where(EmployeeDocument.user_id == user_id)
    elif not department_id:
        statement = statement.where(EmployeeDocument.user_id == current_user.id)

    if category:
        statement = statement.where(EmployeeDocument.category == category)
    if not include_archived:
        statement = statement.where(EmployeeDocument.archived_at.is_(None))

    total = await session.scalar(select(func.count()).select_from(statement.subquery()))
    result = await session.execute(
        statement.order_by(EmployeeDocument.created_at.desc()).offset(skip).limit(limit)
    )
    return list(result.scalars().all()), total or 0


def _attachment_header(name: str) -> str:
    """RFC 6266 attachment header: ASCII fallback plus the UTF-8 encoded name."""
    stem, dot, extension = name.rpartition(".")
    folded = unicodedata.normalize("NFKD", stem).encode("ascii", "ignore").decode()
    folded = "".join(ch for ch in folded if ch.isalnum() or ch in " -_()").strip()
    fallback = f"{folded or 'document'}{dot}{extension}"
    return (
        f"attachment; filename=\"{fallback}\"; filename*=UTF-8''{quote(name, safe='')}"
    )


async def download_url(
    *, session: AsyncSession, current_user: User, document_id: uuid.UUID
) -> str:
    document = await get_document(
        session=session, current_user=current_user, document_id=document_id
    )
    url = issue_download(session, document, current_user.id)
    await session.commit()
    return url


def issue_download(
    session: AsyncSession, document: EmployeeDocument, actor_id: uuid.UUID
) -> str:
    """A short-lived download link, with its audit entry in the caller's transaction.
    The caller has already decided that the actor may read the document."""
    # Presigning is local signing, no network call — safe to await directly.
    name = safe_download_filename(document)
    # Always a download, never rendered inline from the storage origin; the
    # stored type is signed in so the browser does not guess one (#2922).
    url = storage_service.presigned_download_url(
        document.object_key,
        expires_in=DOWNLOAD_URL_EXPIRY_SECONDS,
        content_type=document.content_type,
        content_disposition=_attachment_header(name),
    )
    # Ids only: who read which document is the record, not what it says.
    stage_entry(
        session,
        entity_type="employee_document",
        entity_id=str(document.id),
        record_type="employee_document",
        record_id=str(document.id),
        organisation_id=document.organisation_id,
        action="download",
        actor_user_id=actor_id,
        changes=[],
    )
    logger.info(
        "Employee document download issued",
        extra={
            "document_id": str(document.id),
            "requested_by": str(actor_id),
        },
    )
    return url


async def update_document(
    *,
    session: AsyncSession,
    current_user: User,
    document_id: uuid.UUID,
    payload: EmployeeDocumentUpdate,
) -> EmployeeDocument:
    document = await session.get(EmployeeDocument, document_id)
    if not document:
        raise EmployeeDocumentNotFoundError()
    await _ensure_can_manage(
        session=session, current_user=current_user, document=document
    )

    fields = payload.model_dump(exclude_unset=True)
    if "title" in fields:
        if not fields["title"] or not fields["title"].strip():
            raise HRValidationError("Document title cannot be blank")
        fields["title"] = fields["title"].strip()
    _validate_dates(
        fields.get("issued_date", document.issued_date),
        fields.get("expiry_date", document.expiry_date),
    )
    for field, value in fields.items():
        setattr(document, field, value)
    document.updated_at = utc_now()
    session.add(document)
    await session.commit()
    await session.refresh(document)
    return document


async def archive_document(
    *, session: AsyncSession, current_user: User, document_id: uuid.UUID
) -> EmployeeDocument:
    document = await session.get(EmployeeDocument, document_id)
    if not document:
        raise EmployeeDocumentNotFoundError()
    await _ensure_can_manage(
        session=session, current_user=current_user, document=document
    )
    if document.archived_at is None:
        document.archived_at = utc_now()
        document.archived_by_user_id = current_user.id
        document.updated_at = utc_now()
        session.add(document)
        await session.commit()
        await session.refresh(document)
        logger.info(
            "Employee document archived",
            extra={
                "document_id": str(document.id),
                "archived_by": str(current_user.id),
            },
        )
    return document


async def _ensure_can_manage(
    *, session: AsyncSession, current_user: User, document: EmployeeDocument
) -> None:
    access = await resolve_access(session, current_user, document.organisation_id)
    if not access.can_manage(document):
        raise HRPermissionDeniedError(ERROR_DOCUMENT_MANAGE_NOT_ALLOWED)


async def list_document_employees(
    *,
    session: AsyncSession,
    current_user: User,
    search: str,
    organisation_id: str | None = None,
    skip: int,
    limit: int,
) -> tuple[list[tuple[User, str]], int]:
    access = await resolve_access(session, current_user, organisation_id)
    query = (
        select(User, EmploymentRecord.department_id)
        .join(EmploymentRecord, EmploymentRecord.user_id == User.id)
        .where(
            EmploymentRecord.organisation_id == access.organisation_id,
            User.id.in_(access.read_users | {current_user.id}),
        )
    )
    if search.strip():
        query = query.where(
            func.concat(User.first_name, " ", User.last_name).icontains(
                search.strip(), autoescape=True
            )
        )
    count = await session.scalar(select(func.count()).select_from(query.subquery()))
    rows = (
        await session.execute(
            query.order_by(User.last_name, User.first_name, User.id)
            .offset(skip)
            .limit(limit)
        )
    ).all()
    return [(user, department) for user, department in rows], count or 0
