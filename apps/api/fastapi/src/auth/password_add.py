"""Add the first password to a code-only account (issue #3078).

An account made by an emailed code has no password (``password_setup_pending``). The
owner wants this simple: the Security page sets one directly, with no link to open in
another email, when the session proved the mailbox a moment ago. Otherwise the same
page asks for a 6-digit code emailed to the account.

Fresh proof reuses the step-up window (``step_up.is_fresh``, ``AUTH_STEP_UP_MAX_AGE_MINUTES``,
default 10): the session was opened by an emailed code (``email_code_verified_at``, copied to
the account app's session at handoff; a rotated session drops it) or confirmed it's you (``identity_confirmed_at``, not an admin step-up) within it. Anything older, such
as a stolen session, needs the code, so a password never appears silently. An account
with an authenticator also needs a session that passed it (``mfa_verified_at``), so a
superuser keeps its second factor.

Wrong codes count on the sign-in lockout (``lockout.SIGNED_IN``) and a correct one never
clears it, as in ``service.update_password``; the caller limits the
route to five a minute per account; code requests share the sign-in mailbox cooldown and
hourly cap. On success this session stays, every other one ends (as a password change
does), and the account is told (``account_notices.Change.PASSWORD_SET``).
"""

import logging

from sqlalchemy import delete, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import account_notices, app_service, breached_passwords, step_up
from src.auth.account_security import has_usable_password
from src.auth.exceptions import AccountLockedError, EmailChangeRateLimitedError
from src.auth.lockout import (
    SIGNED_IN,
    email_code_cooldown,
    email_code_send_limit,
    normalised_address,
    record_sign_in_failure,
    sign_in_locked,
)
from src.auth.models import Session as LoginSession
from src.auth.models import User
from src.auth.modern_models import AuthChallenge
from src.auth.privileged_mfa import session_id_from_token
from src.auth.utils import get_password_hash_async
from src.exceptions import AppException
from src.utils.datetime import utc_now

logger = logging.getLogger(__name__)

CODE_PURPOSE = "password-add"
CODE_SUBJECT = "Your code to add a password"
CODE_APP_LABEL = "account"
CODE_SENT_MESSAGE = "We sent a 6-digit code to your email address."
PASSWORD_ADDED_MESSAGE = "Password added"
#: Stable ``code`` in the 403 body: the page then shows the code field.
PROOF_REQUIRED_CODE = "password_proof_required"
PROOF_REQUIRED_MESSAGE = "Enter the 6-digit code we email you to add a password."
HAS_PASSWORD_MESSAGE = (
    "This account already has a password. Use change password instead."
)
TWO_STEP_REQUIRED_MESSAGE = "Sign in with your authenticator code to add a password."


class PasswordProofRequiredError(AppException):
    """403 whose body carries ``code="password_proof_required"``."""

    def __init__(self) -> None:
        super().__init__(PROOF_REQUIRED_MESSAGE, 403)
        self.extra = {"code": PROOF_REQUIRED_CODE}


async def _login_session(session: AsyncSession, token: str) -> LoginSession | None:
    session_id = session_id_from_token(token)
    if session_id is None:
        return None
    # Read again, not from the identity map: the row may have changed since it was loaded.
    return await session.get(LoginSession, session_id, populate_existing=True)


def _is_fresh(login_session: LoginSession | None, user: User) -> bool:
    if login_session is None or login_session.user_id != user.id:
        return False
    # "Confirm it's you" counts; an admin authenticator step-up stamp does not (#3083).
    return step_up.is_fresh(login_session.email_code_verified_at) or step_up.is_fresh(
        login_session.identity_confirmed_at
    )


async def proof_is_fresh(session: AsyncSession, user: User, token: str) -> bool:
    """True when this session may add a password with no emailed code."""
    return _is_fresh(await _login_session(session, token), user)


async def start_code(*, session: AsyncSession, user: User) -> None:
    """Email a code to the account's address, for a session whose proof is old."""
    if has_usable_password(user):
        raise AppException(HAS_PASSWORD_MESSAGE, 400)
    key = normalised_address(user.email)
    if not await email_code_cooldown.allow(key):
        raise EmailChangeRateLimitedError(
            "Wait a minute before asking for another code."
        )
    if not await email_code_send_limit.allow(key):
        raise EmailChangeRateLimitedError(
            "Too many codes were requested. Try again later."
        )
    code = await app_service._issue_code(
        session, purpose=CODE_PURPOSE, target=user.email, user_id=user.id
    )
    await session.commit()
    # Sent after the commit, in the background, like the sign-in code.
    app_service._schedule_code_email(
        email=user.email, app_label=CODE_APP_LABEL, code=code, subject=CODE_SUBJECT
    )


async def _locked_checks(
    session: AsyncSession, *, user: User, token: str, email_code: str | None
) -> tuple[LoginSession, bool]:
    """Lock the account row and refuse unless a first password may be added now.

    Two requests cannot both add the first password: the row lock makes the second wait
    and then see the password. Returns the caller's sign-in session and whether its
    proof of the mailbox is fresh."""
    await session.refresh(user, with_for_update=True)
    if has_usable_password(user):
        raise AppException(HAS_PASSWORD_MESSAGE, 400)
    login_session = await _login_session(session, token)
    if (
        login_session is None
        or login_session.user_id != user.id
        # Signed out, revoked or run out meanwhile (the breach check pauses the request).
        or login_session.revoked_at is not None
        or login_session.expires_at <= utc_now()
    ):
        raise AppException("Sign in again", 401)
    if user.totp_enabled and login_session.mfa_verified_at is None:
        raise AppException(TWO_STEP_REQUIRED_MESSAGE, 403)
    fresh = _is_fresh(login_session, user)
    if not fresh and not email_code:
        raise PasswordProofRequiredError()
    return login_session, fresh


async def add_password(
    *,
    session: AsyncSession,
    user: User,
    token: str,
    new_password: str,
    email_code: str | None,
) -> None:
    """Set the first password. Raises 400 when one exists, 403 when proof is missing."""
    if await sign_in_locked(user.email, SIGNED_IN):
        raise AccountLockedError()
    await _locked_checks(session, user=user, token=token, email_code=email_code)
    # The lock is only a lock so far: nothing is written. The breach check ends the
    # transaction before it asks the outside service (#2842), so the account is locked
    # and read again afterwards; the same refusals come out in the same order.
    await breached_passwords.refuse_if_breached(new_password, session=session)
    login_session, fresh = await _locked_checks(
        session, user=user, token=token, email_code=email_code
    )
    if not fresh and email_code:
        try:
            await app_service._verify_code(
                session, purpose=CODE_PURPOSE, target=user.email, code=email_code
            )
        except AppException:
            await record_sign_in_failure(user.email, SIGNED_IN)
            raise
    keep_id = login_session.id
    user.hashed_password = await get_password_hash_async(new_password)
    user.password_changed_at = utc_now()
    user.password_setup_pending = False
    session.add(user)
    await session.execute(delete(AuthChallenge).where(AuthChallenge.user_id == user.id))
    now = utc_now()
    await session.execute(
        update(LoginSession)
        .where(
            LoginSession.user_id == user.id,
            LoginSession.id != keep_id,
            LoginSession.revoked_at.is_(None),
        )
        .values(revoked_at=now, updated_at=now)
    )
    account_notices.notify(
        session,
        email=user.email,
        change=account_notices.password_change(was_pending=True),
        kind="requested",
    )
    await session.commit()
    logger.info("Password added", extra={"user_id": str(user.id)})


__all__ = [
    "PROOF_REQUIRED_CODE",
    "PasswordProofRequiredError",
    "add_password",
    "proof_is_fresh",
    "start_code",
]
