"""Magic-byte checks for HR document uploads (#2922).

The client's content type and file name are claims. This module reads the first
bytes (and, for Office Open XML, the zip directory only, never the members) and
says what the file really is, so a script or executable cannot be filed as a PDF.
Standard library only; no virus scanner (that is a separate decision).
"""

import io
import zipfile

_OLE2 = bytes.fromhex("D0CF11E0A1B11AE1")
_PNG = bytes.fromhex("89504E470D0A1A0A")

DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"

#: File extensions each accepted content type may carry (lower case, no dot).
EXTENSIONS: dict[str, frozenset[str]] = {
    "application/pdf": frozenset({"pdf"}),
    "image/png": frozenset({"png"}),
    "image/jpeg": frozenset({"jpg", "jpeg"}),
    "image/webp": frozenset({"webp"}),
    "image/tiff": frozenset({"tif", "tiff"}),
    "application/msword": frozenset({"doc"}),
    DOCX: frozenset({"docx"}),
    "application/vnd.ms-excel": frozenset({"xls"}),
    XLSX: frozenset({"xlsx"}),
}


#: An Office document has a few dozen parts; more than this is a zip bomb shape.
MAX_ZIP_ENTRIES = 2000
_EOCD = b"PK\x05\x06"
_PNG_END = b"\x00\x00\x00\x00IEND\xaeB`\x82"


def _declared_entries(data: bytes) -> int | None:
    """Entry count from the end-of-central-directory record, without parsing."""
    at = data.rfind(_EOCD)
    if at < 0 or len(data) < at + 12:
        return None
    return int.from_bytes(data[at + 10 : at + 12], "little")


def _zip_members(data: bytes) -> frozenset[str]:
    """Names in the zip directory; any failure or oversized archive gives none,
    so the caller refuses the file (a 400, never a 500)."""
    declared = _declared_entries(data)
    if declared is None or declared > MAX_ZIP_ENTRIES:
        return frozenset()
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            if len(archive.infolist()) > MAX_ZIP_ENTRIES:
                return frozenset()
            return frozenset(archive.namelist())
    except Exception:  # corrupt, unsupported or hostile archive: refuse it
        return frozenset()


def matches_content_type(content_type: str, data: bytes) -> bool:
    """True when ``data`` starts like a file of the claimed ``content_type``."""
    if content_type == "application/pdf":
        return b"%PDF-" in data[:8]
    if content_type == "image/png":
        # Must end with the IEND chunk, so no HTML or SVG rides after the image.
        return data.startswith(_PNG) and data.endswith(_PNG_END)
    if content_type == "image/jpeg":
        return data.startswith(b"\xff\xd8\xff")
    if content_type == "image/webp":
        return data[:4] == b"RIFF" and data[8:12] == b"WEBP"
    if content_type == "image/tiff":
        return data[:4] in (b"II*\x00", b"MM\x00*")
    if content_type in ("application/msword", "application/vnd.ms-excel"):
        return data.startswith(_OLE2)
    if content_type == DOCX:
        return data.startswith(b"PK\x03\x04") and "word/document.xml" in _zip_members(
            data
        )
    if content_type == XLSX:
        return data.startswith(b"PK\x03\x04") and "xl/workbook.xml" in _zip_members(
            data
        )
    return False


def extension_matches(content_type: str, filename: str) -> bool:
    """A file name with an extension must carry one that fits the type.

    A name with no extension is accepted: the stored object key takes its
    extension from the sniffed type, never from the name."""
    _, dot, suffix = filename.rpartition(".")
    if not dot:
        return True
    return suffix.lower() in EXTENSIONS.get(content_type, frozenset())
