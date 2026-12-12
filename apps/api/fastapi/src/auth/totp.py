"""TOTP helpers and versioned authenticated encryption of stored secrets."""

from __future__ import annotations

import base64
import hmac
import logging
import re
from binascii import Error as Base32Error
from datetime import UTC, datetime

import pyotp
from cryptography.fernet import Fernet, MultiFernet
from sqlalchemy import or_, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.attributes import set_committed_value

from src.auth.config import auth_settings
from src.auth.models import User
from src.exceptions import AppException
from src.utils import secret_box

logger = logging.getLogger(__name__)

ISSUER = "Barrels account"
ENCRYPTED_PREFIX = secret_box.ENCRYPTED_PREFIX
_SIX_DIGITS = re.compile(r"[0-9]{6}")
MIN_SECRET_BYTES = 14  # 112 bits; enforced here, not left to pyotp's own minimum


def _check_secret_length(secret: str) -> None:
    """Refuse a stored secret under 112 bits, whatever pyotp itself would accept."""
    cleaned = secret.replace(" ", "").upper()
    padded = cleaned + "=" * (-len(cleaned) % 8)
    if len(base64.b32decode(padded)) < MIN_SECRET_BYTES:
        raise ValueError("TOTP secret is under 112 bits")


def generate_secret() -> str:
    return pyotp.random_base32()


def provisioning_uri(*, secret: str, account_name: str) -> str:
    return pyotp.TOTP(secret).provisioning_uri(name=account_name, issuer_name=ISSUER)


def cipher() -> MultiFernet:
    if not auth_settings.AUTH_TOTP_ENCRYPTION_KEYS:
        raise AppException(
            "Authenticator setup is unavailable; contact the platform operator", 503
        )
    return MultiFernet(
        [Fernet(key.encode()) for key in auth_settings.AUTH_TOTP_ENCRYPTION_KEYS]
    )


def encrypt_secret(secret: str) -> str:
    cipher()  # 503 when no keys are configured
    return secret_box.encrypt(secret, auth_settings.AUTH_TOTP_ENCRYPTION_KEYS)


def is_encrypted(secret: str | None) -> bool:
    return secret_box.is_encrypted(secret)


def decrypt_secret(secret: str) -> str:
    if not is_encrypted(secret):
        # Compatibility during enrolment rollout; never accept plaintext in enforce mode.
        if auth_settings.AUTH_PRIVILEGED_MFA_MODE == "enforce":
            raise AppException(
                "Authenticator storage must be upgraded by the platform operator", 503
            )
        return secret
    cipher()  # 503 when no keys are configured
    try:
        return secret_box.decrypt(secret, auth_settings.AUTH_TOTP_ENCRYPTION_KEYS)
    except secret_box.SecretBoxError:
        raise AppException(
            "Authenticator storage is unavailable; contact the platform operator", 503
        ) from None


def matching_step(*, secret: str, code: str, now: datetime | None = None) -> int | None:
    """The time step whose code ``code`` is, allowing one step of clock skew either
    side; ``None`` when it matches none."""
    candidate = (code or "").strip()
    # Six ASCII digits only: anything else (including other scripts' digits,
    # which compare_digest refuses) is simply a wrong code.
    if not secret or not _SIX_DIGITS.fullmatch(candidate):
        return None
    try:
        _check_secret_length(secret)
        totp = pyotp.TOTP(secret)
        current = totp.timecode(now or datetime.now(UTC))
        for step in (current - 1, current, current + 1):
            if hmac.compare_digest(totp.generate_otp(step), candidate):
                return step
    except ValueError, TypeError, Base32Error:
        # A stored secret under 112 bits (or one pyotp refuses)
        # would fail every check: say so loudly, never silently lock someone out.
        # The secret itself is never logged.
        logger.error("Stored authenticator secret is unusable; re-enrolment needed")
    return None


def verify_code(*, secret: str, code: str) -> bool:
    """Whether ``code`` is valid now (one step of skew either side). It does not
    consume the code: sign-in and step-up use ``accept_code``."""
    return matching_step(secret=secret, code=code) is not None


async def accept_code(session: AsyncSession, user: User, code: str) -> bool:
    """Check ``user``'s authenticator code and use it up (#2917).

    A code is accepted only for a time step later than the last one accepted, so the
    same code (or an older one still inside the skew window) cannot be replayed. The
    step is claimed with one conditional update, so two requests racing with one
    code cannot both pass: the second waits for the first's row lock and then finds
    the step taken. If the caller's transaction rolls back, the code is not used."""
    step = matching_step(secret=decrypt_secret(user.totp_secret or ""), code=code)
    if step is None:
        return False
    return await _claim_step(session, user, step)


async def _claim_step(session: AsyncSession, user: User, step: int) -> bool:
    """Record ``step`` as used unless it, or a later one, already is."""
    claimed = await session.execute(
        update(User)
        .where(
            User.id == user.id,
            or_(User.totp_last_step.is_(None), User.totp_last_step < step),
        )
        .values(totp_last_step=step)
        .execution_options(synchronize_session=False)
    )
    if getattr(claimed, "rowcount", 0) != 1:
        return False
    set_committed_value(user, "totp_last_step", step)
    return True
