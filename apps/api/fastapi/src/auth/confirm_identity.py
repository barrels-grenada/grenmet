"""Confirm it's you: an inline proof before a sensitive account action (#3083).

The person stays signed in. A correct proof stamps ``session.step_up_verified_at`` (the
ADR-0070 step-up stamp, valid for ``AUTH_STEP_UP_MAX_AGE_MINUTES``, default 10) on the
request's own session only. Actions that need a recent proof (deleting the account,
``account_security.require_recent_sign_in``) accept that stamp as well as a recent
sign-in, so no one has to sign out everywhere and sign in again.

What is asked depends on the account:

* it has a password: the password;
* it has none (signs in with emailed codes): a 6-digit code emailed to the account
  address, from ``start_code``. A stolen cookie alone cannot pass, since the mailbox
  is needed;
* two-step is on: also a current authenticator code. A recovery code is not accepted
  here (a single-use fallback is not proof of holding the app now), as in step-up.

A wrong password or emailed code counts on the sign-in lockout for the account address
(a right one never clears it, as in ``service.update_password``) and a wrong authenticator
code on the factor lockout, both checked before any hash or
code, like ``service.verify_disable_proof``. The emailed code is single use and is
only used up once every other check has passed, so a wrong authenticator code does not
cost a second email. Sending shares the sign-in mailbox cooldown and hourly cap.
"""

from datetime import UTC, datetime, timedelta

from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import app_service, totp
from src.auth.account_security import (
    has_usable_password,
    record_factor_failure,
    record_security,
)
from src.auth.config import auth_settings
from src.auth.exceptions import AccountLockedError, EmailChangeRateLimitedError
from src.auth.lockout import (
    SIGNED_IN,
    email_code_cooldown,
    email_code_send_limit,
    factor_lockout,
    normalised_address,
    record_sign_in_failure,
    sign_in_locked,
)
from src.auth.models import Session as LoginSession
from src.auth.models import User
from src.auth.privileged_mfa import session_id_from_token
from src.auth.utils import verify_password_async
from src.exceptions import AppException

CODE_PURPOSE = "confirm-identity"
CODE_SUBJECT = "Your code to confirm it's you"
CODE_APP_LABEL = "account"
CODE_SENT_MESSAGE = "We sent a 6-digit code to your email address."
HAS_PASSWORD_MESSAGE = "This account has a password. Enter your password instead."
PASSWORD_MESSAGE = "Enter your password to confirm it's you."
EMAIL_CODE_MESSAGE = "Enter the 6-digit code we emailed you."
FACTOR_MESSAGE = "Enter the 6-digit code from your authenticator app."
WRONG_PROOF_MESSAGE = "That did not match. Check it and try again."
AUDIT_CONFIRMED = "identity_confirmed"
# 20 characters: the audit ``action`` column is varchar(20).
AUDIT_CONFIRM_FAILED = "identity_conf_failed"


async def _audit_failure(session: AsyncSession, user: User) -> None:
    """Audit a wrong proof, as step-up writes ``step_up_failed`` (#3159). Committed here
    because the caller raises straight after."""
    await record_security(session, user, AUDIT_CONFIRM_FAILED)
    await session.commit()


async def start_code(*, session: AsyncSession, user: User) -> None:
    """Email a code to the account address. Only for an account with no password."""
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


async def confirm(
    *,
    session: AsyncSession,
    user: User,
    token: str,
    password: str | None,
    email_code: str | None,
    code: str | None,
) -> datetime:
    """Check the proof this account needs and stamp the request's session.

    Returns when the stamp runs out. Raises 400 for a missing or wrong proof and
    429 while the account is locked."""
    # Lock the account row first, in the same order as ``password_add``.
    await session.refresh(user, with_for_update=True)
    session_id = session_id_from_token(token)
    login_session = await session.get(LoginSession, session_id) if session_id else None
    if (
        login_session is None
        or login_session.user_id != user.id
        or login_session.revoked_at is not None
    ):
        raise AppException("Sign in again", 401)
    if await sign_in_locked(user.email, SIGNED_IN) or await factor_lockout.is_locked(
        str(user.id)
    ):
        raise AccountLockedError()

    challenge = None
    if has_usable_password(user):
        if not password:
            raise AppException(PASSWORD_MESSAGE, 400)
        if not await verify_password_async(password, user.hashed_password):
            await record_sign_in_failure(user.email, SIGNED_IN)
            await _audit_failure(session, user)
            raise AppException(WRONG_PROOF_MESSAGE, 400)
    else:
        if not email_code or not email_code.strip():
            raise AppException(EMAIL_CODE_MESSAGE, 400)
        try:
            challenge = await app_service._verify_code(
                session,
                purpose=CODE_PURPOSE,
                target=user.email,
                code=email_code.strip(),
                consume=False,
            )
        except AppException:
            await record_sign_in_failure(user.email, SIGNED_IN)
            await _audit_failure(session, user)
            raise
    if user.totp_enabled:
        if not code or not code.strip():
            raise AppException(FACTOR_MESSAGE, 400)
        if not user.totp_secret or not await totp.accept_code(
            session, user, code.strip()
        ):
            await record_factor_failure(session, user)
            await _audit_failure(session, user)
            raise AppException(WRONG_PROOF_MESSAGE, 400)
        await factor_lockout.reset(str(user.id))
    if challenge is not None:
        await session.delete(challenge)

    # Written timezone-aware, like ``step_up.verify_step_up``: the column is timestamptz.
    stamp = datetime.now(UTC)
    login_session.step_up_verified_at = stamp
    # The stamp only a real confirmation writes (#3083); the account checks read it.
    login_session.identity_confirmed_at = stamp
    # Not a passkey proof: a stamp this proof renews no longer names the passkey that
    # gave the earlier one, so ``step_up.require_step_up`` cannot be satisfied by it.
    login_session.step_up_credential_id = None
    login_session.step_up_action = None
    session.add(login_session)
    await record_security(session, user, AUDIT_CONFIRMED)
    await session.commit()
    return stamp + timedelta(minutes=auth_settings.AUTH_STEP_UP_MAX_AGE_MINUTES)
