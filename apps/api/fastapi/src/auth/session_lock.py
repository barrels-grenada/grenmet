"""Lock and unlock of a staff app's session (ADR-0086, amended 27 Dec 2026).

After the idle timeout the session of a staff app is locked: every read and write is
refused with ``session_locked``, but the session stays, so the open page and what was
typed on it stay too. The person goes on with one proof, their passkey or their
password. NIST SP 800-63B-4 (section 2.2.3) allows a single factor here because the
session secret is still in the browser. After the absolute lifetime there is no unlock,
only a full sign-in.

A wrong password counts on the sign-in lockout and a wrong passkey on the factor
lockout, both checked first, as in ``confirm_identity``. An unlock is not a step-up: it
stamps nothing, so a sensitive action still asks for its own proof. Nothing else may
revive an idle session.

One sign-in is every session with the same ``signed_in_at`` (``sessions._same_sign_in``):
a refresh or a handoff carries that column and never writes a new time to it.

The passkey ceremony runs on the app's own page, because leaving the page would lose
what was typed. Only here is an origin other than the auth site accepted: the one of the
app whose session is unlocked, for a challenge made for that session."""

import json
import uuid
from typing import NoReturn
from urllib.parse import urlsplit

import webauthn
from sqlalchemy import delete
from sqlalchemy.ext.asyncio import AsyncSession
from webauthn.helpers.structs import (
    PublicKeyCredentialDescriptor,
    UserVerificationRequirement,
)

from src.auth import sessions
from src.auth.account_security import has_usable_password, record_security
from src.auth.apps import get_app
from src.auth.config import auth_settings
from src.auth.constants import ERROR_INVALID_SESSION
from src.auth.exceptions import AccountLockedError
from src.auth.lockout import (
    SIGNED_IN,
    factor_lockout,
    record_sign_in_failure,
    sign_in_locked,
)
from src.auth.models import Session as LoginSession
from src.auth.models import User
from src.auth.modern_models import AuthChallenge
from src.auth.modern_service import issue
from src.auth.passkeys import service as passkeys
from src.auth.passkeys import two_step
from src.auth.passkeys.models import PasskeyCredential
from src.auth.passkeys.schemas import PasskeyOptionsPublic
from src.auth.schemas import (
    SessionLockRequest,
    SessionStatePublic,
    SessionStateRequest,
    SessionUnlockRequest,
)
from src.auth.session_policy import (
    SessionLifetimeError,
    absolute_end,
    can_unlock,
    end_reason,
    session_policy,
)
from src.auth.user_queries import get_user_by_id
from src.auth.utils import verify_password_async
from src.exceptions import AppException, AuthenticationError
from src.feature_flags import service as flag_service
from src.feature_flags.keys import PASSKEYS
from src.utils.datetime import utc_now

UNLOCK_PURPOSE = "session_unlock"
AUDIT_UNLOCKED = "session_unlocked"
AUDIT_UNLOCK_FAILED = "unlock_failed"
OTHER_ACCOUNT_CODE = "other_account"
WRONG_PASSWORD_MESSAGE = "That password did not match. Check it and try again."


def _no_session() -> NoReturn:
    raise AuthenticationError(
        ERROR_INVALID_SESSION, headers={"WWW-Authenticate": "Bearer"}
    )


async def _staff_session(
    session: AsyncSession, body: SessionLockRequest | SessionStateRequest
) -> tuple[LoginSession, User]:
    """The staff app session of this secret, open or locked, and its person.

    Refuses an ended session (401), any other kind of session (404) and a page that was
    opened for another account than the one signed in now (409)."""
    stored = await sessions.get_session_by_secret(
        session=session, session_secret=body.session_token
    )
    if stored is None or stored.revoked_at is not None:
        # A rotated secret replayed after its grace window ends the chain (#2193).
        await sessions.get_active_session_by_secret(
            session=session, session_secret=body.session_token
        )
        _no_session()
    if not can_unlock(stored):
        raise AppException("This app has no session lock.", 404)
    if end_reason(stored) == "expired":
        await sessions.end_session_past_lifetime(session=session, db_session=stored)
    user = await get_user_by_id(session=session, user_id=stored.user_id)
    if user is None or not user.is_active:
        _no_session()
    if body.account is not None and user.id != body.account:
        error = AppException("Another account is signed in here now.", 409)
        error.extra = {"code": OTHER_ACCOUNT_CODE}
        raise error
    return stored, user


async def _usable_passkeys(
    session: AsyncSession, user: User
) -> list[PasskeyCredential]:
    if not await flag_service.is_enabled(session, PASSKEYS):
        return []
    rows = [
        row
        for row in await passkeys._credentials(session, user)
        if row.disabled_at is None
    ]
    return rows if rows and await passkeys.in_pilot(session, user) else []


async def _public(
    session: AsyncSession, stored: LoginSession, user: User
) -> SessionStatePublic:
    now = utc_now()
    policy = session_policy(stored.app_name, stored.privileged)
    ends = min(
        stored.expires_at,
        absolute_end(
            stored.app_name,
            stored.signed_in_at or stored.created_at,
            stored.privileged,
        ),
    )
    left = max(0, int((ends - now).total_seconds()))
    if end_reason(stored, now) == "idle":
        return SessionStatePublic(
            account=user.id,
            name=user.full_name or user.email,
            status="locked",
            locks_in_seconds=0,
            ends_in_seconds=left,
            password=has_usable_password(user),
            passkey=bool(await _usable_passkeys(session, user)),
        )
    idle = stored.last_used_at + policy.idle - now
    return SessionStatePublic(
        account=user.id,
        name=user.full_name or user.email,
        status="open",
        locks_in_seconds=max(0, int(idle.total_seconds())),
        ends_in_seconds=left,
    )


async def state(session: AsyncSession, body: SessionStateRequest) -> SessionStatePublic:
    """Where the session stands. Reading it is no activity; ``active`` is."""
    stored, user = await _staff_session(session, body)
    if body.active and end_reason(stored) is None:
        await sessions.record_activity(session=session, db_session=stored)
    return await _public(session, stored, user)


def _app_origin(stored: LoginSession) -> str:
    url = urlsplit(get_app(stored.app_name or "").url)
    return f"{url.scheme}://{url.netloc}"


async def _refuse_when_locked_out(user: User, *, password: bool) -> None:
    """The sign-in lockout stops passwords only: anybody can cause it from outside, and
    a passkey is not guessed."""
    if await factor_lockout.is_locked(str(user.id)) or (
        password and await sign_in_locked(user.email, SIGNED_IN)
    ):
        raise AccountLockedError()


async def unlock_options(
    session: AsyncSession, body: SessionLockRequest
) -> PasskeyOptionsPublic:
    """Start the passkey ceremony for this locked session."""
    stored, user = await _staff_session(session, body)
    # The account row first, as in every passkey path (src/auth/AGENTS.md, Lock order).
    await session.refresh(user, with_for_update=True)
    await _refuse_when_locked_out(user, password=False)
    rows = await _usable_passkeys(session, user)
    if end_reason(stored) != "idle" or not rows:
        raise AppException("Unlock with your password.", 400)
    options = webauthn.generate_authentication_options(
        rp_id=auth_settings.PASSKEY_RP_ID,
        allow_credentials=[
            PublicKeyCredentialDescriptor(id=row.credential_id) for row in rows
        ],
        user_verification=UserVerificationRequirement.REQUIRED,
        timeout=passkeys.CHALLENGE_MINUTES * 60 * 1000,
    )
    # One open ceremony for each session: the person can unlock two devices at once.
    await session.execute(
        delete(AuthChallenge).where(
            AuthChallenge.user_id == user.id,
            AuthChallenge.purpose == UNLOCK_PURPOSE,
            AuthChallenge.data["session_id"].as_string() == str(stored.id),
        )
    )
    ceremony_token = await issue(
        session,
        UNLOCK_PURPOSE,
        user_id=user.id,
        data={
            "challenge": passkeys._b64(options.challenge),
            "session_id": str(stored.id),
        },
        minutes=passkeys.CHALLENGE_MINUTES,
    )
    return PasskeyOptionsPublic(
        options=json.loads(webauthn.options_to_json(options)),
        ceremony_token=ceremony_token,
        expires_in_seconds=passkeys.CHALLENGE_MINUTES * 60,
    )


async def _check_password(session: AsyncSession, user: User, password: str) -> None:
    if has_usable_password(user) and await verify_password_async(
        password, user.hashed_password
    ):
        return
    await record_sign_in_failure(user.email, SIGNED_IN)
    await record_security(session, user, AUDIT_UNLOCK_FAILED)
    # commit: the audit row of a refusal must survive the rollback that follows
    await session.commit()
    raise AppException(WRONG_PASSWORD_MESSAGE, 400)


async def _check_passkey(
    session: AsyncSession,
    user: User,
    body: SessionUnlockRequest,
    *,
    session_id: uuid.UUID,
    origin: str,
) -> None:
    credential = (
        body.credential.model_dump(by_alias=True, exclude_none=True)
        if body.credential
        else {}
    )
    challenge = await passkeys._spend(
        session, body.ceremony_token or "", UNLOCK_PURPOSE
    )
    row = None
    if (
        challenge is not None
        and challenge.user_id == user.id
        and challenge.data.get("session_id") == str(session_id)
        and await _usable_passkeys(session, user)
    ):
        row = await two_step._own_credential(session, user, credential)
    if challenge is None or row is None:
        await record_security(session, user, AUDIT_UNLOCK_FAILED)
        raise await two_step._refuse_second_step(session, user)
    try:
        verified = passkeys.verify_assertion(
            credential, challenge, row, handle_optional=True, origin=origin
        )
    except Exception as exc:
        await record_security(session, user, AUDIT_UNLOCK_FAILED)
        raise await two_step._refuse_second_step(session, user, row, exc) from None
    try:
        await two_step._accept_assertion(session, user, row, verified)
    except passkeys.PasskeyFailedError:
        await record_security(session, user, AUDIT_UNLOCK_FAILED)
        # commit: the audit row stays after the refusal
        await session.commit()
        raise
    await factor_lockout.reset(str(user.id))


async def unlock(
    session: AsyncSession, body: SessionUnlockRequest
) -> SessionStatePublic:
    """Check the one proof and open this browser's sign-in again."""
    stored, user = await _staff_session(session, body)
    session_id, origin = stored.id, _app_origin(stored)
    await session.refresh(user, with_for_update=True)
    await _refuse_when_locked_out(user, password=body.password is not None)
    if body.password is not None:
        await _check_password(session, user, body.password)
    else:
        await _check_passkey(session, user, body, session_id=session_id, origin=origin)
    # Read again under a lock: a sign-out or the absolute end during the check wins.
    await session.refresh(stored, with_for_update=True)
    await session.refresh(user)
    if stored.revoked_at is not None or not user.is_active:
        # commit: the spent challenge stays spent after the refusal
        await session.commit()
        _no_session()
    if end_reason(stored) == "expired":
        # commit: the spent challenge stays spent after the refusal
        await session.commit()
        raise SessionLifetimeError("expired")
    stored.last_used_at = stored.updated_at = utc_now()
    session.add(stored)
    await record_security(session, user, AUDIT_UNLOCKED)
    await session.flush()
    await sessions.share_activity(session=session, db_session=stored, unlock=True)
    return await _public(session, stored, user)
