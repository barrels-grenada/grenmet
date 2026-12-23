"""Cloudflare Turnstile server-side verification for public forms.

``require_turnstile`` is called by the route of every public form before any
work is done. Behaviour:

- ``TURNSTILE_ENABLED`` false (default): no check, so local dev and tests work.
- Enabled but ``TURNSTILE_SECRET_KEY`` unset: fail closed with 503 and a log line.
- Enabled and the token is missing or rejected: 400 "Verification failed"
  (no detail about why).
- Cloudflare unreachable (connection error, timeout), answering 5xx or 429: fail
  closed with 400. Every protected form sends email or stores visitor data, so an
  outage blocks submissions instead of letting bots through; visitors can retry.
  Bookings treat this outcome as UNREACHABLE (see ``check_turnstile``).
- Any other 4xx answer, or a malformed body, is REJECTED: the check failed.

A public site (``org.public_site``, ADR-0025 N2) may override this with a
``TurnstilePolicy``: ``inherit`` keeps the global behaviour, ``off`` skips the
check and ``enforce`` verifies with the site's own secret (503 while unset).

The emailed sign-in code start (``POST /auth/email-code/start``, issue #959)
has its own switch: ``AUTH_TURNSTILE_SECRET_KEY`` set means the check is possible
and unset means none. Set, the check runs only on a risk signal computed on the
server (``src.auth.code_risk``, #3086) and always where Redis is missing or down. ``TURNSTILE_ENABLED`` never turns it on, so the
public forms and sign-in can be enabled separately.

The Events ticket claim (``POST /events/listings/{slug}/orders``, issue #2349)
has its own switch too: ``EVENTS_TURNSTILE_ENABLED`` true means enforce with the
platform ``TURNSTILE_SECRET_KEY`` (503 while unset), false (default) means no
check. ``TURNSTILE_ENABLED`` never turns it on, so the Events site can wait until
its Cloudflare widget lists the events hostname. The token must also have been
solved on one of ``EVENTS_TURNSTILE_HOSTNAMES`` (Cloudflare's ``hostname``), so a
token from another site that shares the platform key is refused; an answer with
no hostname is refused too. One exception (#2721): outside production, while the
secret is one of Cloudflare's published test secrets, the hostname rule is not
applied, because Cloudflare answers a test secret with ``hostname: example.com``
whatever site showed the widget. Production always applies the rule, and no
setting switches it off.
"""

import logging
import re
from dataclasses import dataclass
from enum import Enum
from typing import Protocol

import httpx
import sentry_sdk
from fastapi import Request, status
from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict
from sqlalchemy.ext.asyncio import AsyncSession

from src import provider_health
from src.config import settings
from src.db_io import end_transaction
from src.exceptions import AppException
from src.rate_limit import visitor_ip

logger = logging.getLogger(__name__)

SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify"
_TIMEOUT_SECONDS = 5.0


class TurnstileSettings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env.local",
        env_ignore_empty=True,
        extra="ignore",
    )

    TURNSTILE_ENABLED: bool = False
    TURNSTILE_SECRET_KEY: str | None = None
    # Sign-in code start only; pairs with the auth app's
    # NEXT_PUBLIC_AUTH_TURNSTILE_SITE_KEY. Unset: no check.
    AUTH_TURNSTILE_SECRET_KEY: str | None = None
    # Comma-separated CIDR ranges whose code requests always need the sign-in check
    # (#3086). Empty: no network is flagged; repeated requests still are.
    AUTH_TURNSTILE_FLAGGED_NETWORKS: str = ""
    # Events ticket claim only (#2349); verifies with TURNSTILE_SECRET_KEY and
    # pairs with the events app's NEXT_PUBLIC_TURNSTILE_SITE_KEY. False: no check.
    EVENTS_TURNSTILE_ENABLED: bool = False
    # Production emergency switch (#2665): exactly ``true`` lets production deploy
    # and report ready with the bot check off or a secret missing. It changes nothing
    # else: forms stay checked while TURNSTILE_ENABLED is true. Production logs an
    # error on every start while it is on.
    TURNSTILE_EMERGENCY_OFF: bool = False
    # Comma-separated hostnames an Events claim token may have been solved on.
    EVENTS_TURNSTILE_HOSTNAMES: str = "events.barrels.gd,events.staging.barrels.gd"

    @field_validator("TURNSTILE_EMERGENCY_OFF", mode="before")
    @classmethod
    def _emergency_off_is_exactly_true(cls, value: object) -> bool:
        """Only the exact word ``true`` switches the requirement off.

        Any other value ("True", "1", "yes", a typo, stray spaces) leaves the
        production requirement in force instead of failing the start: a mistyped
        emergency switch must never waive the bot check. render-env.py refuses
        such values before a deploy."""
        return value is True or value == "true"

    @property
    def events_turnstile_hostnames(self) -> frozenset[str]:
        """The Events allowlist as lower-case hostnames."""
        return frozenset(
            entry.strip().lower()
            for entry in self.EVENTS_TURNSTILE_HOSTNAMES.split(",")
            if entry.strip()
        )


turnstile_settings = TurnstileSettings()

# Test seam: an httpx transport (e.g. MockTransport) used instead of the network.
_transport: httpx.AsyncBaseTransport | None = None


def missing_secret_settings() -> list[str]:
    """Readiness: one reason per Turnstile switch that is on but has no secret.

    Names only, never values. The sign-in code check is on exactly when its own
    secret (AUTH_TURNSTILE_SECRET_KEY) is set, so it cannot be on without one and
    is not listed here."""
    # A secret that is only whitespace is no secret: the check would send an empty key.
    if (turnstile_settings.TURNSTILE_SECRET_KEY or "").strip():
        return []
    reasons: list[str] = []
    if turnstile_settings.TURNSTILE_ENABLED:
        reasons.append("TURNSTILE_ENABLED needs TURNSTILE_SECRET_KEY")
    if turnstile_settings.EVENTS_TURNSTILE_ENABLED:
        reasons.append("EVENTS_TURNSTILE_ENABLED needs TURNSTILE_SECRET_KEY")
    return reasons


def production_requirement_gaps(environment: str) -> list[str]:
    """Readiness in production (#2665): one reason per bot-check requirement unmet.

    Production must run with ``TURNSTILE_ENABLED`` true and both
    ``TURNSTILE_SECRET_KEY`` and ``AUTH_TURNSTILE_SECRET_KEY`` set. Other
    environments, and production with ``TURNSTILE_EMERGENCY_OFF`` true, have no
    requirement. Names only, never values; readiness uses them to decide and puts
    them in neither its answer nor its log."""
    if environment != "production" or turnstile_settings.TURNSTILE_EMERGENCY_OFF:
        return []
    reasons: list[str] = []
    if not turnstile_settings.TURNSTILE_ENABLED:
        reasons.append("production needs TURNSTILE_ENABLED=true")
    if not (turnstile_settings.TURNSTILE_SECRET_KEY or "").strip():
        reasons.append("production needs TURNSTILE_SECRET_KEY")
    if not (turnstile_settings.AUTH_TURNSTILE_SECRET_KEY or "").strip():
        reasons.append("production needs AUTH_TURNSTILE_SECRET_KEY")
    return reasons


def emergency_off_in_use(environment: str) -> bool:
    """True while production runs with the bot-check requirement switched off.

    The switch has no effect outside production, so it is not "in use" there."""
    return environment == "production" and turnstile_settings.TURNSTILE_EMERGENCY_OFF


EMERGENCY_OFF_MESSAGE = (
    "The bot check emergency switch is on: production deploys and reports ready "
    "without the Turnstile bot check. Switch it off as soon as the emergency is over."
)


def report_emergency_off(environment: str) -> bool:
    """Startup: alert while production runs with the emergency switch on.

    True when the switch is in use. An error log line (operators) and a Sentry
    event with one fingerprint, so every start while the switch is on lands on
    the same Sentry issue. The message is a constant: no setting value and
    nothing derived from a secret. Outside production the switch does nothing,
    so nothing is reported there.

    The alert must never stop the API starting: a failure inside it (a logging
    handler, the Sentry client) is logged and start-up carries on."""
    if not emergency_off_in_use(environment):
        return False
    try:
        logger.error(EMERGENCY_OFF_MESSAGE)
        sentry_sdk.capture_message(
            EMERGENCY_OFF_MESSAGE,
            level="error",
            tags={"bot_check": "emergency-off"},
            fingerprint=["bot-check-emergency-off"],
        )
    except Exception:
        logger.exception("The bot check emergency switch alert failed")
    return True


# Cloudflare's published Turnstile test keys (dummy site keys and secrets that
# always pass, always fail or report a reused token): 1x, 2x or 3x, zeros, then
# two capital letters, e.g. 1x0000000000000000000000000000000AA (#2635).
_TEST_KEY = re.compile(r"[123]x0+[A-Z]{2}")


def is_test_key(value: str | None) -> bool:
    """True when ``value`` is one of Cloudflare's published Turnstile test keys."""
    return bool(_TEST_KEY.fullmatch((value or "").strip()))


def production_test_key_settings() -> list[str]:
    """Readiness: names of Turnstile secrets set to a Cloudflare test key in production.

    Staging runs on the test keys on purpose; production never may, because a
    test secret accepts every token and so turns the bot check off. The
    emergency switch (``TURNSTILE_EMERGENCY_OFF``) does not waive this: a test
    key in production is always refused. Names only, never values; readiness
    uses them to decide and puts them in neither its answer nor its log."""
    if settings.ENVIRONMENT != "production":
        return []
    return [
        f"{name} is a Cloudflare test key"
        for name in ("TURNSTILE_SECRET_KEY", "AUTH_TURNSTILE_SECRET_KEY")
        if is_test_key(getattr(turnstile_settings, name))
    ]


class VerificationFailedError(AppException):
    def __init__(self) -> None:
        super().__init__("Verification failed", status.HTTP_400_BAD_REQUEST)


class VerificationUnavailableError(AppException):
    def __init__(self) -> None:
        super().__init__(
            "Verification is unavailable", status.HTTP_503_SERVICE_UNAVAILABLE
        )


class VerificationRetryError(AppException):
    """Cloudflare could not be reached, so the check could not be completed."""

    def __init__(self) -> None:
        super().__init__(
            "We could not check this request just now. Please try again in a few "
            "minutes.",
            status.HTTP_503_SERVICE_UNAVAILABLE,
        )


class SitePolicy(Protocol):
    """A per-site override; ``src.organisations.sites.TurnstilePolicy`` fits it."""

    @property
    def mode(self) -> str: ...

    @property
    def secret(self) -> str | None: ...


@dataclass(frozen=True)
class FixedPolicy:
    """A policy decided by settings rather than by a public site."""

    mode: str
    secret: str | None = None
    #: When set, the token must have been solved on one of these hostnames
    #: (Cloudflare's ``hostname``); a missing or other hostname is REJECTED.
    hostnames: frozenset[str] | None = None


def auth_turnstile_policy() -> FixedPolicy:
    """The sign-in code start's policy: enforce with its secret, or off."""
    secret = turnstile_settings.AUTH_TURNSTILE_SECRET_KEY
    return FixedPolicy("enforce", secret) if secret else FixedPolicy("off")


def events_turnstile_policy() -> FixedPolicy:
    """The Events ticket claim's policy: enforce with the platform secret, or off.

    Enforce without ``TURNSTILE_SECRET_KEY`` fails closed with 503.

    The token must have been solved on an Events hostname, except outside
    production with one of Cloudflare's test secrets (#2721). A test secret
    accepts every token and is answered with ``hostname: example.com``, so the
    rule would refuse every claim on staging while protecting nothing. The
    exception is decided by the environment and the secret alone, never by what
    the answer says about itself, and production keeps the rule even for a test
    secret (which readiness refuses there, ``production_test_key_settings``)."""
    if not turnstile_settings.EVENTS_TURNSTILE_ENABLED:
        return FixedPolicy("off")
    secret = turnstile_settings.TURNSTILE_SECRET_KEY
    if settings.ENVIRONMENT != "production" and is_test_key(secret):
        return FixedPolicy("enforce", secret)
    return FixedPolicy("enforce", secret, turnstile_settings.events_turnstile_hostnames)


class TurnstileOutcome(Enum):
    """What Cloudflare said, kept apart so a caller can tell a rejected token from an
    outage (the bookings fallback needs that difference)."""

    PASSED = "passed"
    REJECTED = "rejected"
    UNREACHABLE = "unreachable"


async def _siteverify(
    token: str | None,
    remote_ip: str | None,
    secret: str,
    hostnames: frozenset[str] | None = None,
) -> TurnstileOutcome:
    """Ask Cloudflare and classify the answer. Never raises.

    UNREACHABLE: a transport error (connect, timeout), HTTP 5xx or 429.
    REJECTED: any other non-2xx answer, a malformed body, ``success`` not true,
    or, with ``hostnames``, a ``hostname`` that is missing or not listed.
    PASSED: a 2xx answer whose JSON says ``success: true`` (on a listed host)."""
    data = {"secret": secret, "response": token or ""}
    if remote_ip:
        data["remoteip"] = remote_ip
    try:
        async with httpx.AsyncClient(
            timeout=_TIMEOUT_SECONDS, transport=_transport
        ) as client:
            response = await client.post(SITEVERIFY_URL, data=data)
    except httpx.TransportError as exc:
        provider_health.record_failure("turnstile", "siteverify", exc)
        return TurnstileOutcome.UNREACHABLE
    status_code = response.status_code
    if status_code >= 500 or status_code == 429:
        provider_health.record_failure("turnstile", "siteverify", f"HTTP {status_code}")
        return TurnstileOutcome.UNREACHABLE
    if not 200 <= status_code < 300:
        provider_health.record_failure("turnstile", "siteverify", f"HTTP {status_code}")
        return TurnstileOutcome.REJECTED
    try:
        body = response.json()
    except ValueError:
        provider_health.record_failure("turnstile", "siteverify", "malformed body")
        return TurnstileOutcome.REJECTED
    provider_health.record_success("turnstile", "siteverify")
    passed = isinstance(body, dict) and body.get("success") is True
    if passed and hostnames is not None:
        host = body.get("hostname")
        passed = isinstance(host, str) and host.lower() in hostnames
    return TurnstileOutcome.PASSED if passed else TurnstileOutcome.REJECTED


def _secret_for(policy: SitePolicy | None) -> str | None:
    """The secret to verify with, or None when the check is off.

    Raises ``VerificationUnavailableError`` when the check is on but cannot run."""
    mode = policy.mode if policy else "inherit"
    if mode == "off":
        return None
    if mode == "enforce":
        secret = policy.secret if policy else None
        if not secret:
            logger.error("Public site enforces Turnstile but has no usable secret")
            raise VerificationUnavailableError
        return secret
    if not turnstile_settings.TURNSTILE_ENABLED:
        return None
    secret = turnstile_settings.TURNSTILE_SECRET_KEY
    if not secret:
        logger.error("TURNSTILE_ENABLED is true but TURNSTILE_SECRET_KEY is not set")
        raise VerificationUnavailableError
    return secret


async def check_turnstile(
    request: Request,
    token: str | None,
    policy: SitePolicy | None = None,
    *,
    session: AsyncSession | None = None,
) -> TurnstileOutcome:
    """Ask Cloudflare about the token and classify the outcome (see ``_siteverify``).

    PASSED when the check is off. A missing token is REJECTED without a network
    call. Raises ``VerificationUnavailableError`` when the check is on but has no
    secret (fail closed). ``session`` is the request's session when it has only read
    so far: its transaction is ended before Cloudflare is asked, so no connection is
    held while it answers (#2842). Leave it out inside a transaction the caller must
    keep whole (``run_idempotent``)."""
    secret = _secret_for(policy)
    if secret is None:
        return TurnstileOutcome.PASSED
    if not token:
        return TurnstileOutcome.REJECTED
    hostnames = policy.hostnames if isinstance(policy, FixedPolicy) else None
    if session is not None:
        await end_transaction(session)
    return await _siteverify(token, visitor_ip(request), secret, hostnames)


async def require_turnstile(
    request: Request,
    token: str | None,
    policy: SitePolicy | None = None,
    *,
    session: AsyncSession | None = None,
) -> None:
    """Raise unless the request passes Turnstile (no-op when disabled).

    ``policy`` is the public site's override; None or ``inherit`` uses the
    global settings. An unreachable Cloudflare is refused like a rejected token.
    ``session``: as for ``check_turnstile``."""
    outcome = await check_turnstile(request, token, policy, session=session)
    if outcome is not TurnstileOutcome.PASSED:
        raise VerificationFailedError
