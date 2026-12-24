"""Recipient policy shared by the API and delivery workers."""

import re
from typing import Literal

from src.config import settings
from src.email_config import email_settings

HELD = "Held: test environment"
EmailKind = Literal["broadcast", "requested"]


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


def held(
    kind: EmailKind | Literal["push", "webhook", "social", "wis2"] | None = None,
    *,
    email: str | None = None,
) -> bool:
    """Only explicit self-service mail bypasses the list outside production.

    A push endpoint, webhook, public audience or the weather network has no mailbox.
    The list holds whole addresses. A domain in it lets nobody in: it would stand for
    everybody on it. The bell in the portal is not asked about: it reaches nobody outside.
    """
    if settings.ENVIRONMENT == "production" or kind == "requested":
        return False
    if kind != "broadcast" or not email:
        return True
    if not uses_test_list():
        return False
    address = email.strip().lower()
    listed = {
        entry.strip().lower()
        for entry in email_settings.NON_PRODUCTION_RECIPIENTS.split(",")
    }
    return "@" not in address or address not in listed
