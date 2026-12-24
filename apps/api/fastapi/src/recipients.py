"""Recipient policy shared by the API and delivery workers."""

import re
import string
from typing import Literal

from src.config import settings
from src.email_config import email_settings

HELD = "Held: test environment"
EmailKind = Literal["broadcast", "requested"]
# What one plain address is made of, in lower case. Anything else, such as a second
# address or a name in front, is not compared but held.
_LOCAL_PART = frozenset(string.ascii_lowercase + string.digits + "._%+-")
_DOMAIN = frozenset(string.ascii_lowercase + string.digits + ".-")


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
    A provider's domain cannot identify the people behind it. The bell in the portal
    is not asked about: it reaches nobody outside.
    """
    if settings.ENVIRONMENT == "production" or kind == "requested":
        return False
    if kind != "broadcast" or not email:
        return True
    if not uses_test_list():
        return False
    address = email.strip().lower()
    local, _, domain = address.partition("@")
    if not local or not domain or set(local) - _LOCAL_PART or set(domain) - _DOMAIN:
        return True
    entries = {
        entry.strip().lower()
        for entry in email_settings.NON_PRODUCTION_RECIPIENTS.split(",")
    }
    return address not in entries and domain not in entries
