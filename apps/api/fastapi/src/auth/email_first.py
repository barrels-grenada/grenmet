"""Email-first sign-up and the limited account (#3976, ADR-0018 amendment).

Entering an email creates a Barrels account at once, with a live account session
and no proof of the mailbox. Until the email is verified the account is *limited*
(``User.email_limited``): ``dependencies.get_authenticated_user`` and
``eligibility.is_eligible_for_app`` refuse it everywhere unless a route opts in,
so a new route is closed to it by default. The opt-ins are the routes that make up
the Account home: read own account and profile, terms, verify the email, the
newsletter choice. Verifying (an emailed code) lifts the limit. An account never
verified is anonymised after ``EMAIL_FIRST_EXPIRY_DAYS``.

A known address is never signed in here: it gets the ordinary emailed sign-in
code. That is the one difference an observer can see between a new and a known
address (the owner has to accept it; see ``docs/api/auth-decisions.md``), so every
outcome costs the same rate-limit tokens and the route is off until switched on.
"""

import logging
import uuid
from datetime import timedelta
from typing import Literal

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.requests import Request

from src.auth import app_service, service, terms
from src.auth.account_security import record_security
from src.auth.config import auth_settings
from src.auth.devices import remember_device
from src.auth.email_first_schemas import (
    EmailFirstResult,
    EmailFirstStart,
    NewsletterStatus,
)
from src.auth.email_verification import EmailNotVerifiedError
from src.auth.lockout import email_first_ip_limit, normalised_address
from src.auth.models import User
from src.auth.schemas import SessionLoginResponse, SessionPublic, SessionUserPublic
from src.email_config import email_settings
from src.exceptions import AppException
from src.models import Message
from src.organisations import grants as organisation_grants
from src.rate_limit import request_ip
from src.utils.datetime import utc_now

logger = logging.getLogger(__name__)

#: The mailing list the newsletter choice joins: the company list (``subscriptions``).
NEWSLETTER_LIST_KEY = "barrels"
VERIFY_PURPOSE = "verify-email"
SIGN_UP_ACTION = "email_first_signup"  # audit action, 20 characters at most
VERIFIED_ACTION = "email_verified"
GENERIC_REPLY = "If that address can sign in here, we've sent a 6-digit code."
LIMITED_ACTION_TEXT = "use this part of Barrels"


def require_not_limited(user: User, action: str = LIMITED_ACTION_TEXT) -> None:
    """403 ``email_verification_required`` for a limited account."""
    if user.email_limited:
        raise EmailNotVerifiedError(action)


def require_enabled() -> None:
    if not auth_settings.EMAIL_FIRST_SIGNUP_ENABLED:
        raise AppException("Not found", 404)


async def start(
    *,
    request: Request,
    session: AsyncSession,
    body: EmailFirstStart,
    client_ip: str | None,
) -> EmailFirstResult:
    """Create a limited account for a new address; send the normal code otherwise."""
    require_enabled()
    agreement = terms.Agreement(body.terms_version, body.privacy_version)
    # Before any lookup, so a missing version never depends on the address.
    terms.require_given(agreement)
    email = str(body.email).lower()
    sent = EmailFirstResult(status="code_sent", message=GENERIC_REPLY)
    # One token per try whatever the outcome (new, known, refused): the difference
    # between them is not cheaper to probe than any other.
    if client_ip is not None and not await email_first_ip_limit.allow(client_ip):
        return sent
    if not await app_service._code_request_allowed(
        client_ip, normalised_address(email)
    ):
        return sent
    existing = await session.scalar(
        select(User).where(func.lower(User.email) == email).limit(1)
    )
    if existing is not None:
        await _send_sign_in_code(session, existing, email, agreement)
        return sent
    try:
        user = await app_service._create_member(
            session, email=email, first_name=None, last_name=None
        )
    except AppException:
        # A suppressed or erased address: no account, and the reply says nothing.
        await session.rollback()
        return sent
    except IntegrityError:
        await session.rollback()
        return sent
    now = utc_now()
    user.email_first_at = now
    session.add(user)
    await terms.record_given(session, user.id, agreement, created=True)
    await record_security(session, user, SIGN_UP_ACTION)
    code = await app_service._issue_code(
        session, purpose=VERIFY_PURPOSE, target=email, user_id=user.id
    )
    await session.commit()
    _send_verification_code(email, code)
    login = await _open_session(request, session, user)
    if body.newsletter_opt_in:
        await _request_newsletter(session, email)
    return EmailFirstResult(
        status="signed_in",
        message="Your account is open. Verify your email to use the rest of Barrels.",
        login=login,
    )


async def _send_sign_in_code(
    session: AsyncSession, user: User, email: str, agreement: terms.Agreement
) -> None:
    """A known address gets the ordinary sign-in code (the account path)."""
    if not user.is_active:
        return
    code = await app_service._issue_code(
        session,
        purpose="code:account",
        target=email,
        user_id=user.id,
        extra={
            "first_name": "",
            "last_name": "",
            "terms_version": agreement.terms_version or "",
            "privacy_version": agreement.privacy_version or "",
        },
    )
    await session.commit()
    _send_code(email, code, subject=f"{code} is your Barrels code")


def _send_verification_code(email: str, code: str) -> None:
    _send_code(email, code, subject=f"{code} is your Barrels verification code")


def _send_code(email: str, code: str, *, subject: str) -> None:
    if email_settings.EMAILS_ENABLED:
        app_service._schedule_code_email(
            email=email, app_label="Barrels", code=code, subject=subject
        )
    elif auth_settings.ENVIRONMENT == "local":
        logger.warning("Email code for %s: %s", email, code)


async def _open_session(
    request: Request, session: AsyncSession, user: User
) -> SessionLoginResponse:
    """The account session of a brand-new limited account: no mailbox proof stamp."""
    user_agent = request.headers.get("user-agent")
    # A first sign-in on a new account needs no new-device alert.
    remember_device(user, user_agent)
    db_session, session_token = await service.create_session(
        session=session,
        user=user,
        client_type="web",
        app_name="auth",
        user_agent=user_agent,
        ip_address=request_ip(request),
        enforce_approval=False,
        mfa_verified_at=None,
        email_code_verified_at=None,
    )
    access_token, expires = service.issue_access_token_for_user(
        user=user,
        expires_delta=service.get_session_access_token_expires_delta(),
        db_session=db_session,
    )
    return SessionLoginResponse(
        access_token=access_token,
        access_token_expires_at=expires,
        session_token=session_token,
        session_expires_at=db_session.expires_at,
        session=SessionPublic.model_validate(db_session, from_attributes=True),
        user=SessionUserPublic.model_validate(user, from_attributes=True),
    )


async def _request_newsletter(session: AsyncSession, email: str) -> None:
    """Queue the double opt-in mail; a failure never undoes the account."""
    from src.subscriptions import service as subscriptions

    try:
        await subscriptions.subscribe(
            session=session, list_key=NEWSLETTER_LIST_KEY, email=email
        )
    except Exception as exc:
        await session.rollback()
        logger.warning(
            "Newsletter opt-in could not be queued",
            extra={"error_type": type(exc).__name__},
        )


# --- Verify the email (the limited account's one way out) ------------------------


async def request_verification_code(
    session: AsyncSession, user: User, *, client_ip: str | None
) -> Message:
    """Mail a verification code to the account's own address. The same reply whether
    or not one was sent (limits, already verified)."""
    reply = Message(message="If your email still needs verifying, we've sent a code.")
    if user.email_verified_at is not None:
        return reply
    if not await app_service._code_request_allowed(
        client_ip, normalised_address(user.email)
    ):
        return reply
    code = await app_service._issue_code(
        session, purpose=VERIFY_PURPOSE, target=user.email, user_id=user.id
    )
    await session.commit()
    _send_verification_code(user.email, code)
    return reply


async def confirm_verification(
    session: AsyncSession,
    user: User,
    code: str,
    *,
    keep_session_id: uuid.UUID | None = None,
) -> User:
    """Check the emailed code and verify the account's address; lifts the limit."""
    if user.email_verified_at is not None:
        return user
    await app_service._verify_code(
        session, purpose=VERIFY_PURPOSE, target=user.email, code=code
    )
    # Serialised with the expiry job, which takes the same lock: an account that is
    # verified here is never anonymised after, and one anonymised first is refused.
    user = await organisation_grants.lock_user(session, user.id)
    if user.email_verified_at is not None:
        return user
    # The mailbox is proven only now: whatever the account held before (sessions,
    # a password or authenticator, passkeys, app connections, a staff request) was
    # made by whoever typed the address, so it goes. This session is kept.
    await app_service._retire_unverified_password(
        session, user, keep_session_id=keep_session_id
    )
    user.email_verified_at = utc_now()
    user.email_verification_required = False
    session.add(user)
    await record_security(session, user, VERIFIED_ACTION)
    await session.commit()
    await session.refresh(user)
    return user


# --- Newsletter choice (double opt-in through ``subscriptions``) -----------------


async def newsletter_status(session: AsyncSession, user: User) -> NewsletterStatus:
    from src.subscriptions import service as subscriptions
    from src.subscriptions.constants import MAILING_LISTS
    from src.subscriptions.models import SubscriptionStatus

    found = await subscriptions.address_status(
        session, list_key=NEWSLETTER_LIST_KEY, email=user.email
    )
    status: Literal["none", "pending", "confirmed"] = "none"
    if found is SubscriptionStatus.CONFIRMED:
        status = "confirmed"
    elif found is SubscriptionStatus.PENDING:
        status = "pending"
    return NewsletterStatus(
        list_key=NEWSLETTER_LIST_KEY,
        list_name=MAILING_LISTS[NEWSLETTER_LIST_KEY].name,
        status=status,
    )


async def set_newsletter(
    session: AsyncSession, user: User, *, opt_in: bool
) -> NewsletterStatus:
    from src.subscriptions import service as subscriptions

    if opt_in:
        # A mail to an address nobody has proven is the one thing that could be
        # aimed at a stranger, so the choice waits for the verified email.
        require_not_limited(user, "join the newsletter")
        await subscriptions.subscribe(
            session=session, list_key=NEWSLETTER_LIST_KEY, email=user.email
        )
    else:
        await subscriptions.opt_out(
            session, list_key=NEWSLETTER_LIST_KEY, email=user.email
        )
    return await newsletter_status(session, user)


# --- Expiry ----------------------------------------------------------------------


async def expire_unverified(session: AsyncSession, *, batch: int = 200) -> int:
    """Anonymise email-first accounts never verified within the expiry window.

    No "account deleted" notice goes to the unproven address, a mailing-list row the
    mailbox owner confirmed stays, and a pending one is purged with the account.
    Idempotent: an anonymised account has no ``email_first_at``. Returns the count."""
    cutoff = utc_now() - timedelta(days=auth_settings.EMAIL_FIRST_EXPIRY_DAYS)
    users = (
        await session.scalars(
            select(User)
            .where(
                User.email_first_at.is_not(None),
                User.email_first_at < cutoff,
                User.email_verified_at.is_(None),
                User.is_active.is_(True),
            )
            .order_by(User.email_first_at)
            .limit(batch)
        )
    ).all()
    expired = 0
    for user in users:
        user_id = user.id
        if await service.delete_user(
            session=session, user=user, expired_unverified=True
        ):
            expired += 1
        logger.info("Email-first account expired", extra={"user_id": str(user_id)})
    return expired
