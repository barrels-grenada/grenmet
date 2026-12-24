"""Refuse a new password that appears in a known data breach (#2422).

The Have I Been Pwned Pwned Passwords range API is asked with only the first five
hex characters of the password's SHA-1. The full hash never leaves this server; the
match is made here against the suffixes the API returns. ``Add-Padding: true`` makes
the API pad its answer with entries whose count is 0, so the answer's size does not
show how many breached hashes share the prefix. The API needs no key.

Fails open: a timeout, a transport error, an answer larger than ``MAX_BODY_BYTES``,
or any answer other than 200 is logged (without the password, the hash or the
prefix) and the password is accepted, so a provider outage never blocks a sign-up or
a password change.

The setting is ``BREACH_CHECK_ENABLED`` (``src/auth/config.py``). Unset, the
check is on in production and off elsewhere.

Outbound settings: one fixed host, no redirects followed, environment proxy variables
ignored (``trust_env=False``). A client is created per check, as the other outbound
callers here do (``turnstile``, ``bookings.external_calendar``): a check runs only when
a password is set, so a shared client would hold a connection pool for no traffic.
"""

import asyncio
import hashlib
import logging

import httpx
from fastapi import status
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.config import auth_settings
from src.db_io import end_transaction
from src.exceptions import AppException

logger = logging.getLogger(__name__)

#: Fixed host, not user input. Outbound rules that cover user-chosen URLs do not apply.
RANGE_URL = "https://api.pwnedpasswords.com/range/{prefix}"
PREFIX_LENGTH = 5
TIMEOUT_SECONDS = 2.0
#: A real range answer is about 30 KiB; anything bigger is treated as an error.
MAX_BODY_BYTES = 256 * 1024

# Test seam: an httpx transport (e.g. MockTransport) used instead of the network.
_transport: httpx.AsyncBaseTransport | None = None


class BreachedPasswordError(AppException):
    def __init__(self) -> None:
        super().__init__(
            "This password has appeared in a known data breach. Choose a different password.",
            status.HTTP_400_BAD_REQUEST,
        )


class _BodyTooLargeError(Exception):
    """The range answer grew past ``MAX_BODY_BYTES``."""


def enabled() -> bool:
    """The setting when it is set; otherwise on in production only."""
    setting = auth_settings.BREACH_CHECK_ENABLED
    if setting is None:
        return auth_settings.ENVIRONMENT == "production"
    return setting


def _appears(range_body: str, suffix: str) -> bool:
    """True when the answer lists ``suffix`` with a count above 0 (padding has 0)."""
    for line in range_body.splitlines():
        found, _, count = line.strip().partition(":")
        if found.upper() == suffix and count.strip().isdigit() and int(count) > 0:
            return True
    return False


async def _range_answer(prefix: str) -> tuple[int, str]:
    """The status and the body of the range answer, read at most ``MAX_BODY_BYTES``."""
    async with asyncio.timeout(TIMEOUT_SECONDS):
        async with (
            httpx.AsyncClient(
                timeout=TIMEOUT_SECONDS,
                transport=_transport,
                follow_redirects=False,
                trust_env=False,
            ) as client,
            client.stream(
                "GET",
                RANGE_URL.format(prefix=prefix),
                headers={"Add-Padding": "true"},
            ) as response,
        ):
            chunks: list[bytes] = []
            size = 0
            async for chunk in response.aiter_bytes():
                size += len(chunk)
                if size > MAX_BODY_BYTES:
                    raise _BodyTooLargeError
                chunks.append(chunk)
            return response.status_code, b"".join(chunks).decode(
                "ascii", errors="replace"
            )


async def refuse_if_breached(password: str, *, session: AsyncSession) -> None:
    """Raise ``BreachedPasswordError`` when the password is in a known breach.

    Returns without raising when the check is off, the password is not listed, or the
    provider could not answer in time or answered with something unusable (fail open,
    logged).

    ``session`` is the request's session. When the check is on it ends the open
    transaction just before the request goes out (#2842), so no connection or row lock
    is held while the provider answers (up to ``TIMEOUT_SECONDS``). What the caller read
    before is then old: a caller that locked or decided something first must lock and
    read it again after this call. Call it before the first write, so the commit has
    nothing of the caller's own to keep. With the check off the session is not touched."""
    if not enabled():
        return
    digest = (
        hashlib.sha1(password.encode("utf-8"), usedforsecurity=False)
        .hexdigest()
        .upper()
    )
    prefix, suffix = digest[:PREFIX_LENGTH], digest[PREFIX_LENGTH:]
    await end_transaction(session)
    try:
        status_code, body = await _range_answer(prefix)
    except (httpx.HTTPError, TimeoutError, _BodyTooLargeError) as exc:
        logger.warning(
            "Breached password check skipped: %s",
            type(exc).__name__,
            extra={"error_type": type(exc).__name__},
        )
        return
    if status_code != 200:
        logger.warning("Breached password check skipped: HTTP %s", status_code)
        return
    if _appears(body, suffix):
        raise BreachedPasswordError()
