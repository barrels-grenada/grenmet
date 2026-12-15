"""Per-job verification keys for Scan (ADR-0076 amendment 2, #4002).

Issued tickets are signed with the application ``SECRET_KEY`` (``tickets.py``), which
must never reach a device. A Scan job instead gets its own key, derived with HKDF
from the dedicated ``EVENTS_SCAN_SIGNING_KEY`` and the job id. The device checks
``BS1.<code>.<tag>`` tokens with that key (``pwa-kit`` ``createTokenVerifier``); the
server mints those job tokens when it prepares the job's ticket list (#4004). A key
leaked from one phone verifies only that job's tokens and cannot mint a token for any
other job, the ticket QR codes, or anything signed with ``SECRET_KEY``.
"""

import base64
import uuid

from src.utils import signed_token

from .config import events_settings
from .exceptions import EventsScanUnavailable

JOB_TOKEN_PREFIX = "BS1"
#: Signed into every tag, so a job tag never verifies for another purpose.
JOB_TOKEN_PURPOSE = "events-scan-ticket"
JOB_TAG_BYTES = 12
_JOB_LABEL = b"barrels-events-scan-job-v1"
_INVITE_LABEL = b"barrels-events-scan-invite-v1"
KEY_BYTES = 32
_TOKEN_PARTS = 3  # prefix, code, tag


def derive_job_key(job_id: uuid.UUID, *, signing_key: str | None = None) -> bytes:
    """The job's device key: HKDF-SHA256 of the scan signing key, salted by the job id."""
    if signing_key is None:
        configured = events_settings.SCAN_SIGNING_KEY
        if configured is None:
            raise EventsScanUnavailable()
        signing_key = configured.get_secret_value()
    return signed_token.hkdf_sha256(
        signing_key.encode(), salt=job_id.bytes, info=_JOB_LABEL, length=KEY_BYTES
    )


def derive_invite_key(
    job_id: uuid.UUID, invite_id: uuid.UUID, *, signing_key: str | None = None
) -> bytes:
    """A volunteer's device key: HKDF of the scan signing key, salted by job and invite
    id, with its own label. It differs from the job key, so a volunteer never holds the
    key staff devices use, and revoking the invite lets the server refuse its tokens."""
    if signing_key is None:
        configured = events_settings.SCAN_SIGNING_KEY
        if configured is None:
            raise EventsScanUnavailable()
        signing_key = configured.get_secret_value()
    return signed_token.hkdf_sha256(
        signing_key.encode(),
        salt=job_id.bytes + invite_id.bytes,
        info=_INVITE_LABEL,
        length=KEY_BYTES,
    )


def encode_key(key: bytes) -> str:
    """Unpadded URL-safe base64, the form the device decodes."""
    return base64.urlsafe_b64encode(key).rstrip(b"=").decode()


def job_token(key: bytes, code: str) -> str:
    """``BS1.<code>.<tag>`` for a ticket code under one job's key."""
    tag = signed_token.tag(
        key, f"{JOB_TOKEN_PURPOSE}:{code}".encode(), length=JOB_TAG_BYTES
    )
    return f"{JOB_TOKEN_PREFIX}.{code}.{tag}"


def code_from_job_token(key: bytes, value: str) -> str | None:
    """The ticket code of a ``BS1`` token under this job's key, else ``None``.

    The server runs the same check the device does, so a token forged or lifted
    from another job never reaches the ledger."""
    parts = value.strip().split(".")
    if len(parts) != _TOKEN_PARTS or parts[0] != JOB_TOKEN_PREFIX:
        return None
    if not signed_token.matches(job_token(key, parts[1]), value.strip()):
        return None
    return parts[1]
