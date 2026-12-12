"""Signed area codes for the QR labels.

The printed area code (``GND-A0010``) is public and guessable, so a label
carries ``v1.<code>.<signature>`` instead: an HMAC of the code under a key
derived (HKDF-SHA256, RFC 5869) from ``SECRET_KEY`` with a domain-separated
info string, the same approach as the bookings manage links. The leading key id
lets a later change add a new derivation; rotating ``SECRET_KEY`` itself
invalidates every printed label, so labels are reprinted with it (docs/env.md). A
scan with an unknown key id, or a missing, edited or moved signature, is
refused. A scan is a record of a label, not proof of presence: the label never
changes, so anyone with a photo of it can produce the same token.
"""

from src.auth.config import auth_settings
from src.utils import signed_token

CURRENT_VERSION = "v1"
_KEY_INFO = {"v1": b"janitorial-area-qr-key-v1"}
_CONTEXT = b"janitorial-area-qr:"
_SIGNATURE_BYTES = 12


def _signature(version: str, code: str) -> str:
    key = signed_token.derive_key(
        auth_settings.SECRET_KEY.get_secret_value(), info=_KEY_INFO[version]
    )
    return signed_token.tag(
        key,
        _CONTEXT + version.encode() + b":" + code.encode(),
        length=_SIGNATURE_BYTES,
    )


def sign_area(code: str) -> str:
    return f"{CURRENT_VERSION}.{code}.{_signature(CURRENT_VERSION, code)}"


def verify_area(token: str) -> str | None:
    """The area code the token signs, or ``None`` when it is not genuine."""
    parts = token.split(".")
    if len(parts) != 3:
        return None
    version, code, signature = parts
    if version not in _KEY_INFO or not code:
        return None
    if signed_token.matches(_signature(version, code), signature):
        return code
    return None
