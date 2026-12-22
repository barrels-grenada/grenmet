"""HR document upload sniffing, attachment downloads and audit (#2922)."""

import io
import uuid
import zipfile
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.dependencies import get_current_user
from src.hr.documents import service as documents_service
from src.hr.documents import sniff
from src.hr.documents.models import (
    DocumentCategory,
    DocumentSensitivity,
    EmployeeDocument,
)
from src.hr.documents.schemas import DocumentUpload, EmployeeDocumentCreate
from src.hr.exceptions import EmployeeDocumentNotFoundError, HRValidationError
from src.main import app
from src.storage.config import StorageConfig
from src.storage.service import StorageService
from tests.factories import (
    assign_role,
    make_department,
    make_employee,
    make_role_with_permission,
    make_user,
)

PNG = bytes.fromhex("89504E470D0A1A0A") + b"rest" + sniff._PNG_END
JPEG = b"\xff\xd8\xff\xe0 jfif"
PDF = b"%PDF-1.7 body"
WEBP = b"RIFF\x00\x00\x00\x00WEBPVP8 "
TIFF = b"II*\x00data"
OLE2 = bytes.fromhex("D0CF11E0A1B11AE1") + b"x"


def _zip(*names: str) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        for name in names:
            archive.writestr(name, "<x/>")
    return buffer.getvalue()


#: File name, content type and real-looking bytes of each Office format.
OFFICE_FILES = [
    pytest.param("contract.doc", "application/msword", OLE2, id="doc"),
    pytest.param(
        "contract.docx",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        _zip("word/document.xml"),
        id="docx",
    ),
    pytest.param("hours.xls", "application/vnd.ms-excel", OLE2, id="xls"),
    pytest.param(
        "hours.xlsx",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        _zip("xl/workbook.xml"),
        id="xlsx",
    ),
]

#: File name, content type and bytes of each accepted format.
ACCEPTED_FILES = [
    pytest.param("scan.pdf", "application/pdf", PDF, ".pdf", id="pdf"),
    pytest.param("scan.png", "image/png", PNG, ".png", id="png"),
    pytest.param("scan.jpeg", "image/jpeg", JPEG, ".jpg", id="jpeg"),
    pytest.param("scan.webp", "image/webp", WEBP, ".webp", id="webp"),
    pytest.param("scan.tif", "image/tiff", TIFF, ".tiff", id="tiff"),
]


@pytest.mark.parametrize(
    ("content_type", "data"),
    [
        ("application/pdf", PDF),
        ("image/png", PNG),
        ("image/jpeg", JPEG),
        ("image/webp", WEBP),
        ("image/tiff", TIFF),
    ],
)
def test_sniff_accepts_real_files(content_type: str, data: bytes) -> None:
    assert sniff.matches_content_type(content_type, data)


@pytest.mark.parametrize(
    ("content_type", "data"),
    [
        ("application/pdf", b"MZ\x90\x00 an executable"),
        ("application/pdf", b"<script>alert(1)</script>"),
        ("application/pdf", OLE2),
        ("application/pdf", _zip("word/document.xml")),
        ("image/png", JPEG),
        ("image/jpeg", PNG),
        ("image/webp", b"RIFF\x00\x00\x00\x00WAVEfmt "),
        ("image/tiff", _zip("xl/workbook.xml")),
        ("text/html", b"<html>"),
    ],
)
def test_sniff_refuses_mismatched_bytes(content_type: str, data: bytes) -> None:
    assert not sniff.matches_content_type(content_type, data)


def test_sniff_refuses_pdf_marker_deep_in_the_file_and_png_with_trailer() -> None:
    assert not sniff.matches_content_type("application/pdf", b"x" * 100 + b"%PDF-1.4")
    assert not sniff.matches_content_type("image/png", PNG + b"<svg onload=x>")


def test_pdf_marker_must_be_first() -> None:
    assert not sniff.matches_content_type("application/pdf", b"\x00\x00%PDF-1.4")


def test_reference_number_is_sensitive_in_history() -> None:
    from src.audit import registry

    assert "reference_number" in registry.sensitive_fields("employee_document")
    assert "description" in registry.sensitive_fields("employee_document")


def test_extension_must_fit_the_type() -> None:
    assert sniff.extension_matches("image/jpeg", "scan.JPG")
    assert sniff.extension_matches("application/pdf", "no-extension")
    assert not sniff.extension_matches("application/pdf", "scan.html")
    assert not sniff.extension_matches("image/png", "scan.pdf")


@pytest.fixture(autouse=True)
def _stub_storage(monkeypatch: pytest.MonkeyPatch) -> None:
    async def _noop(**_kwargs: object) -> None:
        return None

    monkeypatch.setattr(documents_service, "_store_object", _noop)


async def _uploader(session: AsyncSession):
    user = await make_user(session)
    department = await make_department(session)
    await make_employee(session, user=user, department_id=department.id)
    role, _ = await make_role_with_permission(session, "hr.document.create")
    await assign_role(session, user=user, role=role)
    return user


async def _create(session: AsyncSession, user, upload: DocumentUpload):
    return await documents_service.create_document(
        session=session,
        current_user=user,
        payload=EmployeeDocumentCreate(
            user_id=user.id, category=DocumentCategory.CERTIFICATION, title="Licence"
        ),
        upload=upload,
    )


async def test_upload_refuses_content_that_is_not_the_claimed_type(
    db_async: AsyncSession,
) -> None:
    user = await _uploader(db_async)
    with pytest.raises(HRValidationError, match="do not match"):
        await _create(
            db_async,
            user,
            DocumentUpload(
                filename="licence.pdf",
                content_type="application/pdf",
                data=b"MZ\x90\x00 executable",
            ),
        )


async def test_upload_refuses_extension_that_does_not_fit_the_type(
    db_async: AsyncSession,
) -> None:
    user = await _uploader(db_async)
    with pytest.raises(HRValidationError, match="extension"):
        await _create(
            db_async,
            user,
            DocumentUpload(
                filename="licence.html",
                content_type="application/pdf",
                data=b"%PDF-1.4 real pdf",
            ),
        )


async def test_upload_is_audited_without_the_file_name_or_title(
    db_async: AsyncSession,
) -> None:
    user = await _uploader(db_async)
    document = await _create(
        db_async,
        user,
        DocumentUpload(
            filename="licence.pdf", content_type="application/pdf", data=b"%PDF-1.4 x"
        ),
    )
    entries = (
        await db_async.scalars(
            select(AuditEntry).where(AuditEntry.entity_id == str(document.id))
        )
    ).all()
    assert [e.action for e in entries] == ["create"]
    fields = {c["field"] for c in entries[0].changes}
    assert not fields & {"object_key", "title", "original_filename"}


async def test_download_is_attachment_with_safe_name_and_audited(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    user = await _uploader(db_async)
    document = await _create(
        db_async,
        user,
        DocumentUpload(
            filename="../../Zoë <licence>.pdf",
            content_type="application/pdf",
            data=b"%PDF-1.4 x",
        ),
    )
    seen: dict[str, object] = {}

    def sign(key: str, **kwargs: object) -> str:
        seen.update(kwargs, key=key)
        return "https://storage.example.test/x"

    monkeypatch.setattr(
        documents_service.storage_service, "presigned_download_url", sign
    )
    await documents_service.download_url(
        session=db_async, current_user=user, document_id=document.id
    )
    header = str(seen["content_disposition"])
    assert header.startswith("attachment;")
    assert "/" not in header.split("filename*=")[0]
    assert "<" not in header
    assert "filename*=UTF-8''Zo%C3%AB%20licence.pdf" in header
    assert seen["content_type"] == "application/pdf"

    entries = (
        await db_async.scalars(
            select(AuditEntry).where(
                AuditEntry.entity_id == str(document.id),
                AuditEntry.action == "download",
            )
        )
    ).all()
    assert len(entries) == 1
    assert entries[0].actor_user_id == user.id
    assert entries[0].changes == []
    assert entries[0].organisation_id == document.organisation_id


async def test_download_of_a_missing_document_writes_no_audit(
    db_async: AsyncSession,
) -> None:
    user = await _uploader(db_async)
    with pytest.raises(EmployeeDocumentNotFoundError):
        await documents_service.download_url(
            session=db_async, current_user=user, document_id=uuid.uuid4()
        )
    count = (
        await db_async.scalars(
            select(AuditEntry).where(AuditEntry.action == "download")
        )
    ).all()
    assert count == []


def test_attachment_header_keeps_extension_for_non_ascii_names() -> None:
    header = documents_service._attachment_header("文档.docx")
    assert 'filename="document.docx"' in header
    assert "filename*=UTF-8''" in header


async def _stored_count(session: AsyncSession) -> int:
    return await session.scalar(select(func.count()).select_from(EmployeeDocument)) or 0


def _record_storage(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    stored: list[str] = []

    async def store(**kwargs: object) -> None:
        stored.append(str(kwargs["key"]))

    monkeypatch.setattr(documents_service, "_store_object", store)
    return stored


@pytest.mark.parametrize(("filename", "content_type", "data"), OFFICE_FILES)
async def test_upload_refuses_office_types(
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    filename: str,
    content_type: str,
    data: bytes,
) -> None:
    stored = _record_storage(monkeypatch)
    user = await _uploader(db_async)
    with pytest.raises(HRValidationError):
        await _create(
            db_async,
            user,
            DocumentUpload(filename=filename, content_type=content_type, data=data),
        )
    assert stored == []
    assert await _stored_count(db_async) == 0


@pytest.mark.parametrize(("filename", "content_type", "data"), OFFICE_FILES)
async def test_upload_refuses_an_office_file_presented_as_pdf(
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    filename: str,
    content_type: str,
    data: bytes,
) -> None:
    """The bytes decide: neither the name nor the declared type makes it a PDF."""
    assert content_type != "application/pdf"
    stored = _record_storage(monkeypatch)
    user = await _uploader(db_async)
    for name in ("contract.pdf", filename, "no-extension"):
        with pytest.raises(HRValidationError):
            await _create(
                db_async,
                user,
                DocumentUpload(
                    filename=name, content_type="application/pdf", data=data
                ),
            )
    assert stored == []
    assert await _stored_count(db_async) == 0


@pytest.mark.parametrize(
    "upload",
    [
        pytest.param(
            DocumentUpload(
                filename="contract.doc", content_type="application/msword", data=OLE2
            ),
            id="office type",
        ),
        pytest.param(
            DocumentUpload(
                filename="contract.docx",
                content_type="application/octet-stream",
                data=_zip("word/document.xml"),
            ),
            id="type unknown to the browser",
        ),
        pytest.param(
            DocumentUpload(
                filename="contract.pdf", content_type="application/pdf", data=OLE2
            ),
            id="renamed to pdf",
        ),
        pytest.param(
            DocumentUpload(
                filename="contract.docx", content_type="application/pdf", data=PDF
            ),
            id="wrong extension",
        ),
    ],
)
async def test_refusal_names_the_accepted_formats(
    db_async: AsyncSession, upload: DocumentUpload
) -> None:
    user = await _uploader(db_async)
    with pytest.raises(HRValidationError) as refusal:
        await _create(db_async, user, upload)
    message = str(refusal.value)
    for name in ("PDF", "PNG", "JPEG", "WebP", "TIFF"):
        assert name in message
    assert "Save a Word or Excel document as PDF first" in message
    # Plain words: no MIME type reaches the person.
    assert "application/" not in message


@pytest.mark.parametrize(
    ("filename", "content_type", "data", "extension"), ACCEPTED_FILES
)
async def test_upload_still_accepts_pdf_and_images(
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    filename: str,
    content_type: str,
    data: bytes,
    extension: str,
) -> None:
    stored = _record_storage(monkeypatch)
    user = await _uploader(db_async)
    document = await _create(
        db_async,
        user,
        DocumentUpload(filename=filename, content_type=content_type, data=data),
    )
    assert document.content_type == content_type
    assert document.object_key.endswith(extension)
    assert stored == [document.object_key]


def test_every_accepted_type_has_a_content_check_and_extensions() -> None:
    accepted = {param.values[1] for param in ACCEPTED_FILES}
    assert set(documents_service.ALLOWED_CONTENT_TYPES) == accepted
    assert set(sniff.EXTENSIONS) == accepted
    # Downloads keep every type a stored document may have.
    office = {param.values[1] for param in OFFICE_FILES}
    assert set(documents_service.STORED_CONTENT_TYPES) == accepted | office


async def test_office_upload_answers_400_with_the_accepted_formats(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    stored = _record_storage(monkeypatch)
    user = await _uploader(db_async)
    monkeypatch.setitem(app.dependency_overrides, get_current_user, lambda: user)
    response = await async_client.post(
        "/api/v1/hr/documents",
        data={"user_id": str(user.id), "category": "CONTRACT", "title": "Contract"},
        files={"file": ("contract.doc", OLE2, "application/msword")},
    )
    assert response.status_code == 400, response.text
    assert response.json()["detail"] == (
        "This type of file is not accepted. Upload a PDF or an image "
        "(PNG, JPEG, WebP or TIFF). Save a Word or Excel document as PDF first."
    )
    assert stored == []


@pytest.mark.parametrize(("filename", "content_type", "data"), OFFICE_FILES)
async def test_existing_office_document_still_downloads_as_attachment_with_its_extension(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    filename: str,
    content_type: str,
    data: bytes,
) -> None:
    user = await _uploader(db_async)
    extension = filename.rpartition(".")[2]
    document = EmployeeDocument(
        organisation_id="gaa",
        user_id=user.id,
        category=DocumentCategory.CONTRACT,
        title="Contract",
        sensitivity=DocumentSensitivity.STANDARD,
        object_key=f"hr/documents/{user.id}/{uuid.uuid4()}.{extension}",
        original_filename=filename,
        content_type=content_type,
        size_bytes=len(data),
    )
    db_async.add(document)
    await db_async.commit()

    # The real signer (local, no network), so the test reads the signed URL.
    monkeypatch.setattr(
        documents_service,
        "storage_service",
        StorageService(
            StorageConfig(
                STORAGE_ENDPOINT_URL="https://storage.example.test",
                STORAGE_BUCKET="test-bucket",
                STORAGE_ACCESS_KEY_ID="storage-test-id-01",
                STORAGE_SECRET_ACCESS_KEY="storage-test-key-01",
            )
        ),
    )
    monkeypatch.setitem(app.dependency_overrides, get_current_user, lambda: user)
    response = await async_client.get(
        f"/api/v1/hr/documents/{document.id}/download", follow_redirects=False
    )

    assert response.status_code == 307, response.text
    assert response.headers["x-content-type-options"] == "nosniff"
    query = parse_qs(urlsplit(response.headers["location"]).query)
    disposition = query["response-content-disposition"][0]
    assert disposition.startswith("attachment;")
    assert f'filename="{filename}"' in disposition
    assert disposition.endswith(f"filename*=UTF-8''{filename}")
    assert query["response-content-type"] == [content_type]
