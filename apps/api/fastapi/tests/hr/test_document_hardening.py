"""HR document upload sniffing, attachment downloads and audit (#2922)."""

import io
import uuid
import zipfile

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.hr.documents import service as documents_service
from src.hr.documents import sniff
from src.hr.documents.models import DocumentCategory
from src.hr.documents.schemas import DocumentUpload, EmployeeDocumentCreate
from src.hr.exceptions import EmployeeDocumentNotFoundError, HRValidationError
from tests.factories import (
    assign_role,
    make_department,
    make_employee,
    make_role_with_permission,
    make_user,
)

PNG = bytes.fromhex("89504E470D0A1A0A") + b"rest" + sniff._PNG_END
JPEG = b"\xff\xd8\xff\xe0 jfif"


def _zip(*names: str) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        for name in names:
            archive.writestr(name, "<x/>")
    return buffer.getvalue()


@pytest.mark.parametrize(
    ("content_type", "data"),
    [
        ("application/pdf", b"%PDF-1.7 body"),
        ("image/png", PNG),
        ("image/jpeg", JPEG),
        ("image/webp", b"RIFF\x00\x00\x00\x00WEBPVP8 "),
        ("image/tiff", b"II*\x00data"),
        ("application/msword", bytes.fromhex("D0CF11E0A1B11AE1") + b"x"),
        ("application/vnd.ms-excel", bytes.fromhex("D0CF11E0A1B11AE1") + b"x"),
        (sniff.DOCX, _zip("word/document.xml")),
        (sniff.XLSX, _zip("xl/workbook.xml")),
    ],
)
def test_sniff_accepts_real_files(content_type: str, data: bytes) -> None:
    assert sniff.matches_content_type(content_type, data)


@pytest.mark.parametrize(
    ("content_type", "data"),
    [
        ("application/pdf", b"MZ\x90\x00 an executable"),
        ("application/pdf", b"<script>alert(1)</script>"),
        ("image/png", JPEG),
        ("image/jpeg", PNG),
        ("image/webp", b"RIFF\x00\x00\x00\x00WAVEfmt "),
        (sniff.DOCX, _zip("xl/workbook.xml")),
        (sniff.XLSX, _zip("word/document.xml")),
        (sniff.DOCX, b"PK\x03\x04 not really a zip"),
        ("application/msword", b"%PDF-1.4"),
        ("text/html", b"<html>"),
    ],
)
def test_sniff_refuses_mismatched_bytes(content_type: str, data: bytes) -> None:
    assert not sniff.matches_content_type(content_type, data)


def test_sniff_refuses_pdf_marker_deep_in_the_file_and_png_with_trailer() -> None:
    assert not sniff.matches_content_type("application/pdf", b"x" * 100 + b"%PDF-1.4")
    assert not sniff.matches_content_type("image/png", PNG + b"<svg onload=x>")


def test_sniff_refuses_corrupt_and_oversized_zips(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    good = _zip("word/document.xml")
    assert sniff.matches_content_type(sniff.DOCX, good)
    # Corrupt the central directory header (break its signature).
    at = good.rfind(b"PK\x01\x02")
    broken = good[:at] + b"PX" + good[at + 2 :]
    assert not sniff.matches_content_type(sniff.DOCX, broken)
    assert not sniff.matches_content_type(sniff.DOCX, good[:-30])

    def unsupported(*_args: object, **_kwargs: object) -> None:
        raise NotImplementedError("unsupported zip feature")

    monkeypatch.setattr(sniff.zipfile, "ZipFile", unsupported)
    assert not sniff.matches_content_type(sniff.DOCX, good)


def test_sniff_refuses_zip_with_too_many_entries() -> None:
    many = _zip("word/document.xml", *(f"p/{i}.xml" for i in range(2100)))
    assert not sniff.matches_content_type(sniff.DOCX, many)


def test_sniff_refuses_a_forged_low_entry_count() -> None:
    many = bytearray(_zip("word/document.xml", *(f"p/{i}.xml" for i in range(2100))))
    at = bytes(many).rfind(b"PK\x05\x06")
    many[at + 8 : at + 12] = (3).to_bytes(2, "little") * 2  # claims 3 entries
    assert not sniff.matches_content_type(sniff.DOCX, bytes(many))


def test_sniff_refuses_a_directory_over_budget_and_zip64() -> None:
    long_names = _zip(
        "word/document.xml", *(f"{i:04d}" + "a" * 2000 for i in range(1100))
    )
    assert not sniff.matches_content_type(sniff.DOCX, long_names)

    good = _zip("word/document.xml")
    at = good.rfind(b"PK\x05\x06")
    zip64 = good[:at] + b"PK\x06\x07" + bytes(16) + good[at:]
    assert not sniff.matches_content_type(sniff.DOCX, zip64)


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


def _with_declared(data: bytes, entries: int, directory_size: int) -> bytes:
    forged = bytearray(data)
    at = bytes(forged).rfind(b"PK\x05\x06")
    forged[at + 8 : at + 12] = entries.to_bytes(2, "little") * 2
    forged[at + 12 : at + 16] = directory_size.to_bytes(4, "little")
    return bytes(forged)


def test_zip_directory_budget_is_per_declared_entry() -> None:
    """A forged count of 3 with a 2 MB directory is refused by the pre-check
    itself, before zipfile parses ~46k entries (#4242)."""
    good = _zip("word/document.xml")
    per_entry = 46 + 1024
    assert sniff._zip_within_budget(_with_declared(good, 3, 3 * per_entry))
    assert not sniff._zip_within_budget(_with_declared(good, 3, 3 * per_entry + 1))
    assert not sniff._zip_within_budget(_with_declared(good, 3, 2_000_000))
