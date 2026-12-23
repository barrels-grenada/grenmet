"""Magic-byte checks for HR document uploads (#2922).

The client's content type and file name are claims. This module reads the first
bytes and says whether the file is a PDF or one of the accepted images, so another
kind of file cannot be filed as a PDF. It recognises the format and does not
validate the whole file. Standard library only; the accepted formats and the
decision on content scanning are in ADR-0091.
"""

_PNG = bytes.fromhex("89504E470D0A1A0A")
_PNG_END = b"\x00\x00\x00\x00IEND\xaeB`\x82"

#: File extensions each accepted content type may carry (lower case, no dot).
EXTENSIONS: dict[str, frozenset[str]] = {
    "application/pdf": frozenset({"pdf"}),
    "image/png": frozenset({"png"}),
    "image/jpeg": frozenset({"jpg", "jpeg"}),
    "image/webp": frozenset({"webp"}),
    "image/tiff": frozenset({"tif", "tiff"}),
}


def matches_content_type(content_type: str, data: bytes) -> bool:
    """True when ``data`` starts like a file of the claimed ``content_type``."""
    if content_type == "application/pdf":
        return data.startswith(b"%PDF-")
    if content_type == "image/png":
        # Must end with the IEND chunk, so no HTML or SVG rides after the image.
        return data.startswith(_PNG) and data.endswith(_PNG_END)
    if content_type == "image/jpeg":
        return data.startswith(b"\xff\xd8\xff")
    if content_type == "image/webp":
        return data[:4] == b"RIFF" and data[8:12] == b"WEBP"
    if content_type == "image/tiff":
        return data[:4] in (b"II*\x00", b"MM\x00*")
    return False


def extension_matches(content_type: str, filename: str) -> bool:
    """A file name with an extension must carry one that fits the type.

    A name with no extension is accepted: the stored object key takes its
    extension from the sniffed type, never from the name."""
    _, dot, suffix = filename.rpartition(".")
    if not dot:
        return True
    return suffix.lower() in EXTENSIONS.get(content_type, frozenset())
