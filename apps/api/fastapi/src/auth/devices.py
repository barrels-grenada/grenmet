"""Recognise the devices a user signs in from and warn them about new ones.

A device is identified by its browser and operating-system family, not the raw
user agent, so routine browser updates don't look like a new device. IP
addresses are left out on purpose: they change on every mobile network hop.
"""

from __future__ import annotations

import asyncio
import logging
import re
import uuid
from collections.abc import Awaitable, Callable
from datetime import datetime

from src.auth.models import User
from src.config import settings
from src.email import (
    EmailData,
    SendFailure,
    _render_jinja2,
    classify_send_failure,
    is_mail_provider_error,
    render_remote,
    run_send,
    send_email,
)
from src.email_colour import DEFAULT_ACCENT
from src.email_config import email_settings

logger = logging.getLogger(__name__)

# Keep enough history for a phone, a laptop and a few shared machines.
MAX_KNOWN_DEVICES = 20

_BROWSERS: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"Edg/"), "Edge"),
    (re.compile(r"OPR/|Opera"), "Opera"),
    (re.compile(r"Firefox/"), "Firefox"),
    (re.compile(r"Chrome/|CriOS/"), "Chrome"),
    (re.compile(r"Safari/"), "Safari"),
)
_SYSTEMS: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"iPhone|iPad|iPod"), "iOS"),
    (re.compile(r"Android"), "Android"),
    (re.compile(r"Windows"), "Windows"),
    (re.compile(r"Mac OS X|Macintosh"), "macOS"),
    (re.compile(r"CrOS"), "ChromeOS"),
    (re.compile(r"Linux"), "Linux"),
)

# Strong references so scheduled alerts aren't garbage-collected mid-send.
_pending_alerts: set[asyncio.Task[None]] = set()


def _first_match(
    table: tuple[tuple[re.Pattern[str], str], ...], value: str
) -> str | None:
    for pattern, name in table:
        if pattern.search(value):
            return name
    return None


def describe_device(user_agent: str | None) -> str | None:
    """ "Chrome on Windows", or None when the user agent says nothing useful."""
    if not user_agent:
        return None
    browser = _first_match(_BROWSERS, user_agent)
    system = _first_match(_SYSTEMS, user_agent)
    if browser and system:
        return f"{browser} on {system}"
    return browser or system


def remember_device(user: User, user_agent: str | None) -> str | None:
    """Record the device on the user; return its description if it is new.

    The first device an account ever uses is recorded without a warning — there
    is nothing yet to compare it against. The caller commits the session.
    """
    device = describe_device(user_agent)
    if device is None:
        return None
    known = list(user.known_device_keys or [])
    if device in known:
        return None
    is_new = bool(known)
    user.known_device_keys = [*known, device][-MAX_KNOWN_DEVICES:]
    return device if is_new else None


async def _new_sign_in_email(
    *, device: str, ip_address: str | None, signed_in_at: datetime
) -> EmailData:
    base = (settings.FRONTEND_HOST or "").rstrip("/")
    sessions_url = f"{base}/sessions" if base else None
    when = signed_in_at.strftime("%d %b %Y at %H:%M UTC")
    where = f" from IP address {ip_address}" if ip_address else ""
    title = f"New sign-in from {device}"
    body = (
        f"Your account was signed in to on {device}{where} on {when}. "
        "If this was you, there's nothing to do. If not, sign that session out "
        "and change your password straight away."
    )
    if email_settings.EMAIL_RENDER_URL:
        try:
            return await render_remote(
                "notification",
                {
                    "projectName": settings.PROJECT_NAME,
                    "accent": DEFAULT_ACCENT,
                    "title": title,
                    "body": body,
                    "linkUrl": sessions_url,
                },
            )
        except Exception:
            logger.warning("React Email render failed; using Jinja fallback")
    html = _render_jinja2(
        template_name="notification.html",
        context={
            "project_name": settings.PROJECT_NAME,
            "title": title,
            "body": body,
            "link_url": sessions_url,
        },
    )
    return EmailData(html_content=html, subject=title)


async def _deliver_alert(
    build: Callable[[], Awaitable[EmailData]],
    *,
    email_to: str,
    what: str,
    user_id: uuid.UUID | None = None,
) -> None:
    """Build and send one alert email; a failure is logged and never raised.

    ``user_id`` (the internal id, allowed in logs by ADR-0037) says whose alert
    failed; the address is never logged. A mail provider's error is logged by
    class only, because its message can quote the address; any other failure
    keeps its traceback."""
    try:
        message = await build()
        await run_send(
            send_email,
            kind="requested",
            email_to=email_to,
            subject=message.subject,
            html_content=message.html_content,
        )
    except Exception as exc:
        extra = {
            "error_type": type(exc).__name__,
            "user_id": str(user_id) if user_id else None,
        }
        if classify_send_failure(exc) is SendFailure.PERMANENT:
            # The provider refused the address for good: nothing to fix on our
            # side. Only the class: the message quotes the address.
            logger.warning("%s refused by the provider", what, extra=extra)
        elif is_mail_provider_error(exc):
            # Still an error, but no traceback or message text (as the outbox does).
            logger.error("%s could not be sent", what, extra=extra)
        else:
            logger.exception("%s could not be sent", what, extra=extra)


async def wait_for_pending_alerts() -> None:
    """Wait for alerts already scheduled (used by tests to drain the background work)."""
    await asyncio.gather(*_pending_alerts)


async def _send_new_sign_in_alert(
    *,
    email_to: str,
    device: str,
    ip_address: str | None,
    signed_in_at: datetime,
    user_id: uuid.UUID | None = None,
) -> None:
    await _deliver_alert(
        lambda: _new_sign_in_email(
            device=device, ip_address=ip_address, signed_in_at=signed_in_at
        ),
        email_to=email_to,
        what="New sign-in alert",
        user_id=user_id,
    )


def schedule_new_sign_in_alert(
    *,
    email_to: str,
    device: str,
    ip_address: str | None,
    signed_in_at: datetime,
    user_id: uuid.UUID | None = None,
) -> None:
    """Send the warning in the background so sign-in never waits on email."""
    if not email_settings.emails_enabled:
        return
    task = asyncio.get_running_loop().create_task(
        _send_new_sign_in_alert(
            email_to=email_to,
            device=device,
            ip_address=ip_address,
            signed_in_at=signed_in_at,
            user_id=user_id,
        )
    )
    _pending_alerts.add(task)
    task.add_done_callback(_pending_alerts.discard)


async def _authenticator_added_email() -> EmailData:
    title = "An authenticator was added to your account"
    body = (
        "An authenticator app was added to your account and your other sessions "
        "were signed out. If this was you, there is nothing to do. If it was not, "
        "contact a Barrels administrator straight away."
    )
    html = _render_jinja2(
        template_name="notification.html",
        context={
            "project_name": settings.PROJECT_NAME,
            "title": title,
            "body": body,
            "link_url": None,
        },
    )
    return EmailData(html_content=html, subject=title)


async def _send_authenticator_added_alert(
    *, email_to: str, user_id: uuid.UUID | None = None
) -> None:
    await _deliver_alert(
        _authenticator_added_email,
        email_to=email_to,
        what="Authenticator-added alert",
        user_id=user_id,
    )


def schedule_authenticator_added_alert(
    *, email_to: str, user_id: uuid.UUID | None = None
) -> None:
    """Warn the account owner, in the background, that an authenticator was added.

    Detection only: it names no secret and no code."""
    if not email_settings.emails_enabled:
        return
    task = asyncio.get_running_loop().create_task(
        _send_authenticator_added_alert(email_to=email_to, user_id=user_id)
    )
    _pending_alerts.add(task)
    task.add_done_callback(_pending_alerts.discard)
