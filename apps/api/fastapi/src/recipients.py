"""Recipient policy shared by the API and delivery workers."""

import re
from typing import Literal

from src.config import settings
from src.email_config import email_settings

HELD = "Held: test environment"
EmailKind = Literal["broadcast", "requested"]
_ADDRESS = re.compile(r"[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)")


def uses_test_list() -> bool:
    """Local SMTP capture does not deliver to the addressed people."""
    host = email_settings.SMTP_HOST or ""
    capture = (
        settings.ENVIRONMENT == "local"
        and not email_settings.RESEND_API_KEY
        and email_settings.SMTP_PORT == 1025
        and (
            host in {"localhost", "127.0.0.1", "::1"}
            or re.fullmatch(r"(?:[a-z0-9]+-)?mailcatcher", host)
        )
    )
    return settings.ENVIRONMENT != "production" and not capture


def restrict_staff_inbox() -> bool:
    """Local inboxes are previews. Staging staff notices follow the email list."""
    return settings.ENVIRONMENT not in {"production", "local"}


def held(
    kind: EmailKind | Literal["push", "webhook", "social"] | None = None,
    *,
    email: str | None = None,
) -> bool:
    """Only explicit self-service mail bypasses the list outside production.

    A push endpoint, webhook or public audience has no recipient mailbox.
    A provider's domain cannot identify the people behind it.
    """
    if settings.ENVIRONMENT == "production" or kind == "requested":
        return False
    if kind != "broadcast" or not email:
        return True
    if not uses_test_list():
        return False
    address = email.strip().lower()
    match = _ADDRESS.fullmatch(address)
    if not match:
        return True
    entries = {
        entry.strip().lower()
        for entry in email_settings.NON_PRODUCTION_RECIPIENTS.split(",")
    }
    return address not in entries and match[1] not in entries
