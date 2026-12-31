"""Sensitive account controls with ownership and fresh authentication checks."""

import hashlib
import secrets
import uuid
from datetime import timedelta

import jwt
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import account_notices, totp
from src.auth.audit_events import (
    FACTOR_FAILED,
    FAILED,
    SESSION_REVOKED,
    record_auth_event,
)
from src.auth.config import auth_settings
from src.auth.lockout import (
    SIGNED_IN,
    factor_lockout,
    record_sign_in_failure,
    reset_sign_in,
    sign_in_locked,
)
from src.auth.models import Session as LoginSession
from src.auth.models import User
from src.auth.sessions import end_sign_in, is_session_active
from src.auth.utils import decode_access_token, verify_password_async
from src.exceptions import AppException
from src.utils.datetime import utc_now


async def record_security(
    session: AsyncSession,
    user: User,
    action: str,
    *,
    app: str | None = None,
    actor_id: uuid.UUID | None = None,
) -> None:
    """``app`` names the app of the session, where that decides what the action opens.
    ``actor_id`` names an administrator who did it; without it the holder did."""
    from src.audit import service as audit

    audit.set_actor(session, actor_id or user.id)
    await audit.record_change(
        session,
        entity_type="account",
        entity_id=str(user.id),
        record_type="account_security",
        record_id=str(user.id),
        action=action,
        changes={
            "security": (None, action),
            **({"app": (None, app)} if app else {}),
        },
    )


#: Audited when an administrator moves an account with an authenticator to another
#: address, and read as the proof that its owner set that authenticator.
AUTHENTICATOR_KEPT = "totp_kept"


async def keep_authenticator(session: AsyncSession, user: User) -> None:
    """Call before an administrator's new address clears ``email_verified_at``. The
    owner had proved the old address, so the authenticator is theirs: the first code
    sent to the new one must not clear it as it does for an address that was never
    proved (``app_service._retire_unverified_password``). Keeps the signed-in actor."""
    from src.audit import service as audit

    if not user.totp_enabled or user.email_verified_at is None:
        return
    await audit.record_change(
        session,
        entity_type="account",
        entity_id=str(user.id),
        record_type="account_security",
        record_id=str(user.id),
        action=AUTHENTICATOR_KEPT,
        changes={"security": (None, AUTHENTICATOR_KEPT)},
    )


async def authenticator_was_kept(session: AsyncSession, user: User) -> bool:
    from src.audit.models import AuditEntry

    found = await session.scalar(
        select(AuditEntry.id)
        .where(
            AuditEntry.record_type == "account_security",
            AuditEntry.record_id == str(user.id),
            AuditEntry.action == AUTHENTICATOR_KEPT,
        )
        .limit(1)
    )
    return found is not None


async def record_factor_failure(
    session: AsyncSession, user: User, *, audit_each: bool = True
) -> None:
    """Count a wrong authenticator or recovery code on the per-account factor key.

    The count never touches the password sign-in key. Only the failure that sets
    the lock an ``account_security`` audit entry ``factor_locked`` is written (#1544);
    every wrong code also writes ``factor_failed`` (#2916).
    """
    # Every wrong code is audited (#2916), unless the caller writes its own row.
    if audit_each:
        await record_auth_event(
            session,
            user,
            FACTOR_FAILED,
            method="authenticator",
            outcome=FAILED,
        )
    locked = await factor_lockout.record_failure(str(user.id))
    if locked:
        await record_security(session, user, "factor_locked")
    if locked or audit_each:
        await session.commit()


def recovery_hash(code: str) -> str:

    return hashlib.sha256(code.strip().upper().encode()).hexdigest()


async def verify_factor(session: AsyncSession, user: User, code: str) -> bool:
    locked = (
        (
            await session.execute(
                select(User)
                .where(User.id == user.id)
                .with_for_update()
                .execution_options(populate_existing=True)
            )
        )
        .scalars()
        .one()
    )
    if not locked.totp_enabled or not code.strip():
        return False
    digest = recovery_hash(code)
    if digest in locked.mfa_recovery_hashes:
        locked.mfa_recovery_hashes = [
            item for item in locked.mfa_recovery_hashes if item != digest
        ]
        session.add(locked)
        await session.flush()
        await record_security(session, locked, "recovery_code_used")
        return True
    if await totp.accept_code(session, locked, code):
        if (
            not totp.is_encrypted(locked.totp_secret)
            and auth_settings.AUTH_TOTP_ENCRYPTION_KEYS
        ):
            locked.totp_secret = totp.encrypt_secret(locked.totp_secret or "")
            session.add(locked)
            await session.flush()
        return True
    return False


#: How recent the sign-in behind a request must be for an act that cannot be undone
#: (deleting your own account, #2272). The session's original sign-in counts
#: (``signed_in_at``, ADR-0061), so refreshes and app handoffs never renew it.
RECENT_SIGN_IN_WINDOW = timedelta(minutes=10)
#: Stable code in the 403 body's ``code`` field; the sentence is for people.
RECENT_SIGN_IN_REQUIRED_CODE = "recent_sign_in_required"
RECENT_SIGN_IN_MESSAGE = (
    "For your safety, confirm it's you before deleting your account. Deleting needs "
    "a sign-in or a confirmation from the last 10 minutes."
)


def recent_sign_in_required_error(message: str | None = None) -> AppException:
    error = AppException(message or RECENT_SIGN_IN_MESSAGE, 403)
    error.extra = {"code": RECENT_SIGN_IN_REQUIRED_CODE}
    return error


def session_id_of(token: str) -> uuid.UUID | None:
    """The session an access token was made for; None when it names none."""
    try:
        sid = decode_access_token(token).get("sid")
        return uuid.UUID(str(sid)) if sid is not None else None
    except jwt.InvalidTokenError, ValueError:
        return None


async def require_recent_sign_in(
    session: AsyncSession,
    user: User,
    token: str,
    *,
    accept_confirmation: bool = True,
    message: str | None = None,
    read_again: bool = False,
) -> None:
    """Refuse (403, ``recent_sign_in_required``) unless the token's session belongs
    to ``user`` and was first signed in to no more than ``RECENT_SIGN_IN_WINDOW`` ago,
    or confirmed it's you (``confirm_identity``) within ``AUTH_STEP_UP_MAX_AGE_MINUTES``.

    A token with no session id (``POST /auth/token``) cannot prove when the person
    signed in, so it is refused too.

    ``accept_confirmation=False`` ignores the confirm stamp: that proof can be earned
    without a second factor (password or emailed code only), so changes to the second
    factor itself (passkeys, ADR-0082 decision 7) need a real recent sign-in.

    ``read_again=True`` reads the session row from the database even when this
    transaction has loaded it before, so a session that ended while the caller waited
    for a lock is seen as ended."""
    session_id = session_id_of(token)
    if session_id is None:
        raise recent_sign_in_required_error(message)
    login_session = await session.get(
        LoginSession, session_id, populate_existing=read_again
    )
    if login_session is None or login_session.user_id != user.id:
        raise recent_sign_in_required_error(message)
    # Read again under the lock: a password change on another device, "sign out this
    # device" and an ended lifetime only set ``revoked_at`` or pass the end date.
    if read_again and not is_session_active(login_session):
        raise recent_sign_in_required_error(message)
    signed_in = login_session.signed_in_at or login_session.created_at
    if utc_now() - signed_in <= RECENT_SIGN_IN_WINDOW:
        return
    # "Confirm it's you" (#3083): a proof on this session within the step-up window
    # counts like a recent sign-in, so no one has to sign in again.
    from src.auth import step_up

    if accept_confirmation and step_up.is_fresh(login_session.identity_confirmed_at):
        return
    raise recent_sign_in_required_error(message)


async def require_confirmation(
    session: AsyncSession, user: User, token: str, *, message: str | None = None
) -> None:
    """Refuse (403, ``recent_sign_in_required``) unless this session holds a live
    "Confirm it's you" stamp (``confirm_identity``).

    Stricter than ``require_recent_sign_in``: a sign-in under ten minutes old does not
    count, because it may have used a recovery code or have been opened before
    two-step was set up. Turning two-step off and new recovery codes need this. Only
    ``session.identity_confirmed_at`` counts: not the admin authenticator step-up
    (``step_up_verified_at``, which a console session also holds) and not a passkey's
    stamp. ``message`` replaces the sentence in the 403 (the code is the same)."""
    session_id = session_id_of(token)
    login_session = await session.get(LoginSession, session_id) if session_id else None
    if login_session is None or login_session.user_id != user.id:
        raise recent_sign_in_required_error(message)
    from src.auth import step_up

    if step_up.is_fresh(login_session.identity_confirmed_at):
        return
    raise recent_sign_in_required_error(message)


def has_usable_password(user: User) -> bool:
    """True when the account has a password it can sign in with.

    Email-code accounts carry a random hash that nobody knows and sit in
    ``password_setup_pending``; password sign-in refuses them (``login.py``). Any
    other account has a password, so the password is required for it.
    """
    return not user.password_setup_pending


def make_recovery_codes(user: User) -> list[str]:
    """Eight new recovery codes. Only their hashes are stored; the caller shows the
    plain codes once and commits."""
    codes = [secrets.token_hex(12).upper() for _ in range(8)]
    user.mfa_recovery_hashes = [recovery_hash(item) for item in codes]
    return codes


async def new_recovery_codes(
    session: AsyncSession,
    user: User,
    password: str | None,
    code: str | None,
    email_code: str | None = None,
) -> list[str]:
    """Replace the recovery codes (ADR-0059 rule 3).

    A live authenticator code (or an unused recovery code) is always required. The
    password is required only when the account has one; an email-code account sends
    ``email_code`` (from ``POST .../2fa/code``) instead, as turning two-step off does,
    so a recovery code alone cannot mint a fresh set (#3083).

    ``code=None`` means the caller required a fresh "Confirm it's you" (#3083), which
    already proved the password and the authenticator code; a value sent is checked.
    """
    if await sign_in_locked(user.email, SIGNED_IN) or await factor_lockout.is_locked(
        str(user.id)
    ):
        # A stolen email-code session must not get unlimited guesses at the code.
        raise AppException(
            "Account temporarily locked due to repeated failed logins", 429
        )
    if not user.totp_enabled:
        raise AppException("Confirm your password and authenticator code", 400)
    challenge = None
    if code is not None:
        if has_usable_password(user):
            if not password or not await verify_password_async(
                password, user.hashed_password
            ):
                await record_sign_in_failure(user.email, SIGNED_IN)
                raise AppException("Confirm your password and authenticator code", 400)
        else:
            # Lazy: security_proof imports app_service, which imports this module.
            from src.auth import security_proof

            challenge = await security_proof.check_code(
                session=session, user=user, email_code=email_code
            )
        if not await verify_factor(session, user, code):
            await record_factor_failure(session, user)
            raise AppException("Authenticator or recovery code was not accepted", 400)
        if challenge is not None:
            await security_proof.use_up(session=session, challenge=challenge)
        await reset_sign_in(user.email, SIGNED_IN)
        await factor_lockout.reset(str(user.id))
    codes = make_recovery_codes(user)
    await record_security(session, user, "recovery_replaced")
    session.add(user)
    account_notices.notify(
        session,
        email=user.email,
        change=account_notices.Change.RECOVERY_CODES,
        kind="requested",
    )
    await session.commit()
    return codes


async def revoke_owned_session(
    session: AsyncSession, user: User, session_id: uuid.UUID
) -> None:
    # Account before session (src/auth/AGENTS.md, Lock order), as an unlock does.
    await session.execute(select(User.id).where(User.id == user.id).with_for_update())
    target = (
        (
            await session.execute(
                select(LoginSession)
                .where(
                    LoginSession.id == session_id,
                    LoginSession.user_id == user.id,
                    LoginSession.revoked_at.is_(None),
                )
                .with_for_update()
            )
        )
        .scalars()
        .first()
    )
    if target is None:
        raise AppException("Session not found", 404)
    # A staff app alone would be opened again from the same sign-in without a proof.
    await end_sign_in(session=session, db_session=target)
    await record_auth_event(
        session, user, SESSION_REVOKED, method="account", session_id=target.id
    )
    await session.commit()
