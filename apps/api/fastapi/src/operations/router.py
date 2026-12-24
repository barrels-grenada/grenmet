import logging
import os

import asyncpg
from fastapi import APIRouter, Request, Response, status
from pydantic.networks import EmailStr
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError

from src import recipients, turnstile
from src.auth.lockout import LoginLockout, normalised_address
from src.config import settings
from src.dependencies import SessionDep
from src.email import generate_test_email, run_send, send_email
from src.exceptions import AppException
from src.models import ApiError, Message, ReadinessUnavailable
from src.openapi_responses import AUTHENTICATED, RateLimitedBody
from src.operations import schema_release
from src.operations.dependencies import TestEmailSender
from src.rate_limit import account_address, limiter
from src.redis_config import redis_config
from src.utils.email_hash import hash_email


async def _schema_ahead(session: SessionDep, current: frozenset[str]) -> bool:
    """A newer, compatible release migrated the database (``schema_release.is_ahead``)."""
    checks = " AND ".join(
        f"to_regclass('{t}') IS NOT NULL" for t in schema_release.LINEAGE_TABLES
    )
    if not (await session.execute(text(f"SELECT {checks}"))).scalar():
        return False
    recorded = frozenset(
        (
            await session.execute(
                text("SELECT revision FROM public.schema_release_head")
            )
        ).scalars()
    )
    known = (
        await session.execute(
            text(
                "SELECT count(*) FROM public.schema_known_revision "
                "WHERE revision = ANY(:heads)"
            ),
            {"heads": sorted(schema_release._migration_heads())},
        )
    ).scalar()
    recorded_known = (
        await session.execute(
            text(
                "SELECT count(*) FROM public.schema_known_revision "
                "WHERE revision = ANY(:heads)"
            ),
            {"heads": sorted(recorded)},
        )
    ).scalar()
    floors = list(
        (
            await session.execute(
                text("SELECT revision FROM public.schema_contract_floor")
            )
        ).scalars()
    )
    return schema_release.is_ahead(
        current=current,
        recorded_heads=recorded,
        known_heads=int(known or 0),
        floors=floors,
        recorded_known=int(recorded_known or 0) == len(recorded),
    )


#: Logged once per process: a probe runs every 15 s.
_warned_schema_ahead = False


logger = logging.getLogger(__name__)

ERROR_MAILBOX_CAPPED = (
    "Too many test emails were tried for that mailbox this hour. Try again later."
)
ERROR_TEST_EMAIL_FAILED = "The test email could not be sent"

# Test emails one mailbox may get in an hour, from every sender together: the password
# recovery cap, on its own key (#3424). Like that one it counts attempts, so a failed
# send uses it too, and it fails open without Redis.
TEST_EMAIL_MAILBOX_LIMIT = LoginLockout(
    redis_url=redis_config.REDIS_URL,
    max_attempts=5,
    lockout_seconds=3600,
    window_seconds=3600,
    prefix="testemailsend",
)


class SendFailedError(AppException):
    """502 for a test email that could not be sent; the log line is the one report."""

    report_to_sentry = False

    def __init__(self) -> None:
        super().__init__(ERROR_TEST_EMAIL_FAILED, status.HTTP_502_BAD_GATEWAY)


class SchemaMismatchError(RuntimeError):
    """Database schema is behind this release's migration heads."""


# Dependency-not-ready failures are an expected probe result, not an application
# error: answer 503 without raising so Sentry does not report every probe.
# Anything else (a bug in this handler) still propagates as a reported 500.
_NOT_READY_ERRORS = (
    SQLAlchemyError,
    # SQLAlchemy's asyncpg adapter does not wrap connect-time errors.
    asyncpg.PostgresError,
    asyncpg.InterfaceError,
    OSError,
    TimeoutError,
    SchemaMismatchError,
)

router = APIRouter(prefix="/utils", tags=["utils"])


@router.post(
    "/test-email/",
    status_code=status.HTTP_201_CREATED,
    summary="Send a test email",
    description="Sends a fixed test email to the requested address, at most five a minute for each account and five an hour to each mailbox (failed attempts count). Needs operations.test_email.send (a superuser holds it, no default role does).",
    responses={
        **AUTHENTICATED,
        status.HTTP_429_TOO_MANY_REQUESTS: {
            "model": RateLimitedBody,
            "description": "Rate limit exceeded, or five were tried for the mailbox this hour",
        },
        status.HTTP_502_BAD_GATEWAY: {
            "model": ApiError,
            "description": "The email could not be sent",
        },
    },
)
@limiter.limit("5/minute", key_func=account_address)
async def test_email(
    *, request: Request, sender: TestEmailSender, email_to: EmailStr
) -> Message:
    _ = request  # the rate limiter reads it
    mailbox = hash_email(normalised_address(str(email_to)))
    if not await TEST_EMAIL_MAILBOX_LIMIT.allow(mailbox):
        raise AppException(ERROR_MAILBOX_CAPPED, status.HTTP_429_TOO_MANY_REQUESTS)
    if recipients.held("broadcast", email=email_to):
        logger.info(recipients.HELD, extra={"actor_id": str(sender.id)})
        return Message(message=recipients.HELD)
    email_data = generate_test_email(email_to=email_to)
    # The logs name the account, never the address: it can be anyone's.
    try:
        await run_send(
            send_email,
            kind="broadcast",
            email_to=email_to,
            subject=email_data.subject,
            html_content=email_data.html_content,
        )
    except Exception as exc:
        # Only the class: the message or traceback could carry the address.
        logger.error(
            "Test email could not be sent",
            extra={"actor_id": str(sender.id), "error_type": type(exc).__name__},
        )
        raise SendFailedError() from None
    logger.info("Test email sent", extra={"actor_id": str(sender.id)})
    return Message(message="Test email sent")


@router.get(
    "/health-check/",
    summary="Liveness",
    description="Simple liveness probe; returns 200 if the process is running.",
)
async def health_check() -> bool:
    return True


@router.get(
    "/ready/",
    summary="Readiness",
    # 200 also when the schema is ahead of this release (an older image during a
    # deploy or a rollback): migrations are additive, expand then contract.
    description="Readiness probe; returns 200 if the app can reach the database and the bot check is configured (every enabled Turnstile switch has its secret; in production the bot check must be on with both secrets), 503 otherwise. While production runs with that requirement switched off, the 200 body also carries the string value `bot_check: emergency_off`. The 200 body also carries `release`, the commit SHA this deploy runs, when the deploy sets one.",
    responses={
        200: {"description": "Database reachable"},
        503: {
            "description": "Database unreachable, schema out of date, or bot check configuration incomplete",
            "model": ReadinessUnavailable,
        },
    },
)
async def ready(session: SessionDep, response: Response) -> dict[str, str]:
    global _warned_schema_ahead
    # Config first: no database round trip.
    missing = turnstile.missing_secret_settings()
    missing += turnstile.production_requirement_gaps(settings.ENVIRONMENT)
    if missing:
        # The probe is anonymous, so the answer says nothing about which setting is
        # wrong (#2665 review), and the log line is a constant (CodeQL treats anything
        # derived from the secret check as secret data). The deploy render
        # (scripts/production/render-env.py) names the setting to the operator.
        logger.warning("Readiness check failed: bot check configuration incomplete")
        response.status_code = status.HTTP_503_SERVICE_UNAVAILABLE
        return {"detail": "Not ready"}
    if turnstile.production_test_key_settings():
        # A Cloudflare test secret passes every token, so production never runs on
        # one (#2635), emergency switch or not. Same generic answer and a constant
        # log line: the setting is named only by the deploy render.
        logger.warning(
            "Readiness check failed: a Turnstile test key is set in production"
        )
        response.status_code = status.HTTP_503_SERVICE_UNAVAILABLE
        return {"detail": "Not ready"}
    ready_body = {"status": "ready"}
    release = os.environ.get("SENTRY_RELEASE", "").strip()
    if release:
        # The commit SHA the deploy set (render-env.py), so the staging journeys
        # test the commit staging serves (#3063). Public: it is a commit of a
        # public repository.
        ready_body["release"] = release
    if turnstile.emergency_off_in_use(settings.ENVIRONMENT):
        # A plain flag for monitoring: no setting name, no secret. A string, so the
        # response stays the string-valued object it has always been.
        ready_body["bot_check"] = "emergency_off"
    try:
        versions = await session.execute(
            text("SELECT version_num FROM public.alembic_version")
        )
        current = frozenset(versions.scalars())
        if current != schema_release._migration_heads():
            if await _schema_ahead(session, current):
                # A newer, compatible release migrated the database: this image
                # is the old one during a deploy, or the target of a rollback
                # (whose prestart skips migrating for the same reason). Additive
                # migrations keep it working, so stay in rotation (audit, 28 Nov
                # 2026: an exact match turned every migration deploy into 503s).
                if not _warned_schema_ahead:
                    _warned_schema_ahead = True
                    logger.warning("Database schema is ahead of this release")
            else:
                raise SchemaMismatchError("Schema behind this release")
        # Empty datasets are valid; these reads verify required schema and permissions.
        await session.execute(text('SELECT id FROM "user" LIMIT 0'))
        await session.execute(text("SELECT id FROM hr.department LIMIT 0"))
        return ready_body
    except _NOT_READY_ERRORS as exc:
        logger.warning("Readiness check failed: %s", type(exc).__name__)
        response.status_code = status.HTTP_503_SERVICE_UNAVAILABLE
        if isinstance(exc, SchemaMismatchError):
            return {"detail": "Database schema is behind this release"}
        return {"detail": "Database unreachable"}
