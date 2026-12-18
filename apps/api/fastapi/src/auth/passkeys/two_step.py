"""A passkey as the two-step of privileged staff (ADR-0082 decision 6, #3095).

Two ceremonies, both on the auth site and both for privileged staff who are not
superusers (a superuser keeps the authenticator app):

* The second step after a code or Google sign-in. The account session the person
  opened has no two-step stamp; a passkey assertion with user verification gives it
  (``mfa_verified_at``, ``mfa_method="passkey"``, ``mfa_credential_id``), and so does an
  unused recovery code. The challenge row carries the user and the session that asked,
  so another account's passkey, or another session, never completes it. A wrong answer
  counts on the same per-account factor lockout as a wrong authenticator code.
* Step-up of an admin session (ADR-0070). The passkey origin stays the auth site, so
  the admin session makes a single-use five minute request, the auth site runs the
  ceremony for the same person and marks the request verified with the passkey used,
  and the admin session redeems it once, which stamps ``step_up_verified_at`` and
  ``step_up_credential_id``. The return address is stored with the request. Any failure
  of any step uses the request up.

An emailed code, a password or a "confirm it's you" proof never gives either stamp.
Credential data never reaches logs, Sentry or audit rows."""

import json
import logging
import uuid
from datetime import timedelta
from typing import Any

import webauthn
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession
from webauthn.helpers import base64url_to_bytes
from webauthn.helpers.structs import (
    PublicKeyCredentialDescriptor,
    UserVerificationRequirement,
)

from src.auth import step_up
from src.auth.account_security import (
    record_factor_failure,
    record_security,
    recovery_hash,
)
from src.auth.apps import find_app
from src.auth.config import auth_settings
from src.auth.exceptions import AccountLockedError
from src.auth.lockout import factor_lockout
from src.auth.models import Session as LoginSession
from src.auth.models import User
from src.auth.modern_models import AuthChallenge
from src.auth.modern_service import digest, issue
from src.auth.passkeys import service
from src.auth.passkeys.models import PasskeyCredential
from src.auth.passkeys.schemas import (
    PasskeyCeremonyVerify,
    PasskeyOptionsPublic,
    StepUpCeremonyVerify,
    StepUpCompleted,
    StepUpRequestCreate,
    StepUpRequestCreated,
    StepUpRequestInfo,
    TwoStepPassed,
)
from src.auth.passkeys.service import PasskeyFailedError
from src.auth.privileged_mfa import (
    is_privileged,
    require_mfa_session,
    session_id_from_token,
)
from src.auth.schemas import StepUpPublic
from src.auth.second_factor import (
    METHOD_PASSKEY,
    METHOD_RECOVERY,
    METHOD_TOTP,
    has_passkey_factor,
)
from src.auth.sessions import is_session_active
from src.exceptions import AppException
from src.utils.datetime import utc_now

logger = logging.getLogger(__name__)

SECOND_STEP_PURPOSE = "passkey_2nd"
STEP_UP_CEREMONY_PURPOSE = "passkey_step"
STEP_UP_REQUEST_MINUTES = 5
STEP_UP_APP_KEY = step_up.STEP_UP_APP_KEY
STEP_UP_APP_KEYS = step_up.STEP_UP_APP_KEYS

# Audit actions (``AuditEntry.action`` holds 20 characters at most).
AUDIT_SECOND_STEP = "passkey_second_step"
AUDIT_STEP_UP_REQUESTED = "step_up_requested"
AUDIT_STEP_UP_PASSKEY = "passkey_step_up"
AUDIT_RECOVERY_USED = "recovery_code_used"

#: Fixed wording of each registered step-up action, shown on the approval page. The
#: admin session names a key, never the text, so a stolen session cannot word a
#: misleading prompt.
STEP_UP_ACTION_TEXT = {
    "change_access": "Change who has access to Barrels apps or roles",
    "change_users": "Change or remove a person's account",
    "change_secrets": "Change secrets or feature settings",
    "move_money": "Move money or change payment settings",
    "view_pay": "See the whole organisation's pay",
    "other_admin": "Approve a high-impact admin action",
}

REQUEST_GONE = "This approval has expired or was already used. Start again."


def _gone() -> AppException:
    return AppException(REQUEST_GONE, 400)


async def _step_up_app_key(session: AsyncSession, token: str) -> str:
    """The app of the caller's own session when it may be stepped up (the admin console,
    HR or the GMS portal, #4185); any other session is checked as the admin console and
    so refused."""
    session_id = session_id_from_token(token)
    login_session = await session.get(LoginSession, session_id) if session_id else None
    if login_session is not None and login_session.app_name in STEP_UP_APP_KEYS:
        return login_session.app_name
    return STEP_UP_APP_KEY


# --- The second step after a code or Google sign-in ----------------------------------


async def _second_step_session(
    session: AsyncSession, user: User, token: str
) -> LoginSession:
    """The caller's own session, when a passkey second step applies to it."""
    session_id = session_id_from_token(token)
    login_session = await session.get(LoginSession, session_id) if session_id else None
    if (
        login_session is None
        or login_session.user_id != user.id
        or not is_session_active(login_session)
    ):
        raise AppException("Sign in again", 401)
    if user.is_superuser or not await is_privileged(session, user):
        raise AppException(
            "A passkey is a second step for privileged staff who are not superusers.",
            403,
        )
    if not await has_passkey_factor(session, user):
        raise AppException("Add a passkey in account security first.", 403)
    if login_session.mfa_verified_at is not None:
        raise AppException("This sign-in already passed two-step verification.", 409)
    return login_session


async def _refuse_second_step(
    session: AsyncSession,
    user: User,
    row: PasskeyCredential | None = None,
    reason: Exception | None = None,
) -> PasskeyFailedError:
    """One wrong answer: counted on the factor lockout (the budget of authenticator
    codes), audited, the spent challenge stays spent, and the one generic 400."""
    if reason is not None:
        logger.info("Passkey ceremony refused: %s", type(reason).__name__)
    await record_factor_failure(session, user, audit_each=False)
    if row is not None:
        await service._audit(session, user, service.AUDIT_FAILED, row.id)
    await session.commit()
    return PasskeyFailedError()


async def second_step_options(
    session: AsyncSession, user: User, token: str
) -> PasskeyOptionsPublic:
    # Lock order of every passkey path: the account row first (held to the commit),
    # so options and verification never wait on each other in a cycle.
    await session.refresh(user, with_for_update=True)
    if await factor_lockout.is_locked(str(user.id)):
        raise AccountLockedError()
    login_session = await _second_step_session(session, user, token)
    credentials = [
        row
        for row in await service._credentials(session, user)
        if row.disabled_at is None
    ]
    if not credentials:
        # allowCredentials is never empty here: the account is already known.
        raise AppException("Add a passkey in account security first.", 403)
    options = webauthn.generate_authentication_options(
        rp_id=auth_settings.PASSKEY_RP_ID,
        allow_credentials=[
            PublicKeyCredentialDescriptor(id=row.credential_id) for row in credentials
        ],
        user_verification=UserVerificationRequirement.REQUIRED,
        timeout=service.CHALLENGE_MINUTES * 60 * 1000,
    )
    # One open second-step ceremony per account.
    await session.execute(
        delete(AuthChallenge).where(
            AuthChallenge.user_id == user.id,
            AuthChallenge.purpose == SECOND_STEP_PURPOSE,
        )
    )
    ceremony_token = await issue(
        session,
        SECOND_STEP_PURPOSE,
        user_id=user.id,
        data={
            "challenge": service._b64(options.challenge),
            "session_id": str(login_session.id),
        },
        minutes=service.CHALLENGE_MINUTES,
    )
    await session.commit()
    return PasskeyOptionsPublic(
        options=json.loads(webauthn.options_to_json(options)),
        ceremony_token=ceremony_token,
        expires_in_seconds=service.CHALLENGE_MINUTES * 60,
    )


async def _own_credential(
    session: AsyncSession, user: User, credential: dict[str, Any]
) -> PasskeyCredential | None:
    """The asserted credential when it is an active passkey of ``user``, locked. The
    account row is already locked by the caller (the order of every passkey path)."""
    try:
        raw_id = base64url_to_bytes(str(credential["rawId"]))
    except Exception:
        return None
    row = await session.scalar(
        select(PasskeyCredential)
        .where(
            PasskeyCredential.credential_id == raw_id,
            PasskeyCredential.user_id == user.id,
        )
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if row is None or row.disabled_at is not None:
        return None
    return row


async def _accept_assertion(
    session: AsyncSession, user: User, row: PasskeyCredential, verified: Any
) -> None:
    """The backup flag and clone rules of a sign-in, then the saved counts. Raises the
    generic 400 (after committing the disable or the audit) when refused."""
    if (verified.credential_device_type == "multi_device") != row.backup_eligible:
        await service._disable(session, row, user, reason="backup flag")
        await service._count_failure(user)
        await session.commit()
        raise PasskeyFailedError()
    await service._apply_sign_count(session, row, user, verified.new_sign_count)
    row.sign_count = verified.new_sign_count
    row.backup_state = bool(verified.credential_backed_up)
    row.last_used_at = utc_now()
    row.tolerance_used = False
    session.add(row)


async def second_step_verify(
    session: AsyncSession, user: User, token: str, body: PasskeyCeremonyVerify
) -> TwoStepPassed:
    await session.refresh(user, with_for_update=True)
    challenge = await service._spend(session, body.ceremony_token, SECOND_STEP_PURPOSE)
    if challenge is None:
        raise await _refuse_second_step(session, user)
    if await factor_lockout.is_locked(str(user.id)):
        await session.commit()  # the spent challenge stays spent
        raise AccountLockedError()
    try:
        login_session = await _second_step_session(session, user, token)
    except AppException:
        await session.commit()
        raise
    if challenge.user_id != user.id or challenge.data.get("session_id") != str(
        login_session.id
    ):
        raise await _refuse_second_step(session, user)
    row = await _own_credential(session, user, body.credential)
    if row is None:
        raise await _refuse_second_step(session, user)
    try:
        verified = service.verify_assertion(
            body.credential, challenge, row, handle_optional=True
        )
    except Exception as exc:
        raise await _refuse_second_step(session, user, row, exc)
    await _accept_assertion(session, user, row, verified)
    stamp = utc_now()
    login_session.mfa_verified_at = stamp
    login_session.mfa_method = METHOD_PASSKEY
    login_session.mfa_credential_id = row.id
    session.add(login_session)
    await factor_lockout.reset(str(user.id))
    await service._audit(session, user, AUDIT_SECOND_STEP, row.id)
    await session.commit()
    return TwoStepPassed(mfa_verified_at=stamp, method=METHOD_PASSKEY)


async def second_step_recovery(
    session: AsyncSession, user: User, token: str, code: str
) -> TwoStepPassed:
    """A recovery code as the second step of a passkey account (ADR-0082 decision 7:
    the way back in when the passkey is lost). Single use; a wrong one counts on the
    factor lockout like a wrong authenticator code."""
    await session.refresh(user, with_for_update=True)
    if await factor_lockout.is_locked(str(user.id)):
        raise AccountLockedError()
    login_session = await _second_step_session(session, user, token)
    # Lock order: account (above), then session. Re-read the session under its lock so
    # a refresh that rotated it away meanwhile refuses the code before it is spent (#3364).
    await session.refresh(login_session, with_for_update=True)
    if not is_session_active(login_session):
        raise AppException("Sign in again", 401)
    code_hash = recovery_hash(code)
    if code_hash not in user.mfa_recovery_hashes:
        await record_factor_failure(session, user)
        await session.commit()
        raise AppException("Recovery code was not accepted", 400)
    user.mfa_recovery_hashes = [h for h in user.mfa_recovery_hashes if h != code_hash]
    session.add(user)
    stamp = utc_now()
    login_session.mfa_verified_at = stamp
    # Recorded as what it is: it stands on no one passkey, so removing one does not
    # take it back, yet rotation drops it once the account has no second factor left.
    login_session.mfa_method = METHOD_RECOVERY
    login_session.mfa_credential_id = None
    session.add(login_session)
    await factor_lockout.reset(str(user.id))
    await record_security(session, user, AUDIT_RECOVERY_USED)
    await session.commit()
    return TwoStepPassed(mfa_verified_at=stamp, method=METHOD_TOTP)


# --- Step-up of an admin session ----------------------------------------------------------


async def _burn(session: AsyncSession, request_id: str) -> None:
    """Use a request up."""
    await session.execute(
        delete(AuthChallenge).where(
            AuthChallenge.token_hash == digest(request_id),
            AuthChallenge.purpose == service.STEP_UP_REQUEST_PURPOSE,
        )
    )
    await session.commit()


async def _load_request(session: AsyncSession, request_id: str) -> AuthChallenge | None:
    """The live request, locked. An expired one is used up here."""
    row = await session.scalar(
        select(AuthChallenge)
        .where(
            AuthChallenge.token_hash == digest(request_id),
            AuthChallenge.purpose == service.STEP_UP_REQUEST_PURPOSE,
        )
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if row is None:
        return None
    if row.expires_at < utc_now():
        await session.delete(row)
        await session.commit()
        return None
    return row


async def create_step_up_request(
    session: AsyncSession, user: User, token: str, body: StepUpRequestCreate
) -> StepUpRequestCreated:
    """An admin session asks for a passkey step-up. Needs a session that already passed
    two-step, a person who is not a superuser, and a passkey."""
    app_key = await _step_up_app_key(session, token)
    await require_mfa_session(session, user, token=token, app_key=app_key)
    session_id = session_id_from_token(token)
    login_session = await session.get(LoginSession, session_id) if session_id else None
    if login_session is None:
        raise AppException("Sign in again", 401)
    if user.is_superuser:
        raise AppException("Superusers step up with the authenticator app.", 403)
    if not await has_passkey_factor(session, user):
        raise AppException("Add a passkey in account security first.", 403)
    app = find_app(app_key)
    if app is None:
        raise AppException("Step-up is not available.", 404)
    # One open request per admin session.
    open_requests = await session.scalars(
        select(AuthChallenge).where(
            AuthChallenge.user_id == user.id,
            AuthChallenge.purpose == service.STEP_UP_REQUEST_PURPOSE,
        )
    )
    for stale in open_requests:
        if stale.data.get("session_id") == str(login_session.id):
            await session.delete(stale)
    request_id = await issue(
        session,
        service.STEP_UP_REQUEST_PURPOSE,
        user_id=user.id,
        data={
            "session_id": str(login_session.id),
            "app": app.label,
            "action": body.action,
            "return_url": app.url,
            "state": "open",
            "credential_id": None,
        },
        minutes=STEP_UP_REQUEST_MINUTES,
    )
    await record_security(session, user, AUDIT_STEP_UP_REQUESTED)
    await session.commit()
    return StepUpRequestCreated(
        request_id=request_id,
        auth_url=f"{auth_settings.PASSKEY_ORIGIN}/step-up",
        expires_in_seconds=STEP_UP_REQUEST_MINUTES * 60,
    )


async def describe_step_up(
    session: AsyncSession, user: User, request_id: str
) -> StepUpRequestInfo:
    """What the auth page names before the person approves: the app and the action.
    Refused for another account; reading it does not use the request up."""
    request = await _load_request(session, request_id)
    if (
        request is None
        or request.user_id != user.id
        or request.data.get("state") != "open"
    ):
        await session.rollback()
        raise _gone()
    remaining = int((request.expires_at - utc_now()).total_seconds())
    info = StepUpRequestInfo(
        app_label=str(request.data.get("app") or ""),
        action=STEP_UP_ACTION_TEXT.get(
            str(request.data.get("action")), STEP_UP_ACTION_TEXT["other_admin"]
        ),
        expires_in_seconds=max(remaining, 0),
    )
    await session.rollback()  # release the row lock
    return info


async def step_up_options(
    session: AsyncSession, user: User, request_id: str
) -> PasskeyOptionsPublic:
    """Start the ceremony for request R. The signed-in auth-site account must be the
    request's user: another account, a spent or expired request and a locked account
    all use R up and answer the same way."""
    # Lock order of verification: the account row, then request R (held to the commit),
    # so options and verify cannot each hold one and wait for the other.
    await session.refresh(user, with_for_update=True)
    request = await _load_request(session, request_id)
    if request is None:
        raise _gone()
    if (
        request.user_id != user.id
        or request.data.get("state") != "open"
        or user.is_superuser
    ):
        await _burn(session, request_id)
        raise _gone()
    if await factor_lockout.is_locked(str(user.id)):
        await _burn(session, request_id)
        raise AccountLockedError()
    credentials = [
        row
        for row in await service._credentials(session, user)
        if row.disabled_at is None
    ]
    if not credentials:
        await _burn(session, request_id)
        raise _gone()
    options = webauthn.generate_authentication_options(
        rp_id=auth_settings.PASSKEY_RP_ID,
        allow_credentials=[
            PublicKeyCredentialDescriptor(id=row.credential_id) for row in credentials
        ],
        user_verification=UserVerificationRequirement.REQUIRED,
        timeout=service.CHALLENGE_MINUTES * 60 * 1000,
    )
    await session.execute(
        delete(AuthChallenge).where(
            AuthChallenge.user_id == user.id,
            AuthChallenge.purpose == STEP_UP_CEREMONY_PURPOSE,
        )
    )
    ceremony_token = await issue(
        session,
        STEP_UP_CEREMONY_PURPOSE,
        user_id=user.id,
        data={
            "challenge": service._b64(options.challenge),
            "request": digest(request_id),
        },
        minutes=service.CHALLENGE_MINUTES,
    )
    await session.commit()
    return PasskeyOptionsPublic(
        options=json.loads(webauthn.options_to_json(options)),
        ceremony_token=ceremony_token,
        expires_in_seconds=service.CHALLENGE_MINUTES * 60,
    )


async def step_up_verify(
    session: AsyncSession, user: User, body: StepUpCeremonyVerify
) -> StepUpCompleted:
    """Check the assertion for request R and mark R verified with the passkey used.
    Every failure uses R up."""
    request_id = body.request_id
    await session.refresh(user, with_for_update=True)
    challenge = await service._spend(
        session, body.ceremony_token, STEP_UP_CEREMONY_PURPOSE
    )
    request = await _load_request(session, request_id)
    if challenge is None or request is None:
        await _burn(session, request_id)
        raise await _refuse_second_step(session, user)
    try:
        return await _verify_step_up_ceremony(session, user, body, challenge, request)
    except AppException:
        await _burn(session, request_id)
        raise


async def _verify_step_up_ceremony(
    session: AsyncSession,
    user: User,
    body: StepUpCeremonyVerify,
    challenge: AuthChallenge,
    request: AuthChallenge,
) -> StepUpCompleted:
    if (
        request.user_id != user.id
        or challenge.user_id != user.id
        or challenge.data.get("request") != digest(body.request_id)
        or request.data.get("state") != "open"
        or user.is_superuser
    ):
        raise await _refuse_second_step(session, user)
    if await factor_lockout.is_locked(str(user.id)):
        raise AccountLockedError()
    # The passkey must be the request's own user's (a passkey of another account is
    # refused whatever it signs): looked up under that user only.
    row = await _own_credential(session, user, body.credential)
    if row is None:
        raise await _refuse_second_step(session, user)
    try:
        verified = service.verify_assertion(
            body.credential, challenge, row, handle_optional=True
        )
    except Exception as exc:
        raise await _refuse_second_step(session, user, row, exc)
    await _accept_assertion(session, user, row, verified)
    request.data = {
        **request.data,
        "state": "verified",
        "credential_id": str(row.id),
    }
    session.add(request)
    await factor_lockout.reset(str(user.id))
    await service._audit(session, user, AUDIT_STEP_UP_PASSKEY, row.id)
    return_url = str(request.data["return_url"])
    await session.commit()
    return StepUpCompleted(return_url=return_url)


async def redeem_step_up(
    session: AsyncSession, user: User, token: str, request_id: str
) -> StepUpPublic:
    """The admin session redeems request R once: it must be the session and user that
    made R, R must be verified, and the passkey that verified it must still be active.
    The credential row is locked ``FOR SHARE`` while the stamp is written, the row
    removal and disabling lock ``FOR UPDATE``: one runs first, so no stamp can name a
    passkey that is gone. Every refusal after R is found uses it up."""
    await require_mfa_session(
        session, user, token=token, app_key=await _step_up_app_key(session, token)
    )
    session_id = session_id_from_token(token)
    # Account row first, then the credential: the lock order of every passkey path.
    await session.refresh(user, with_for_update=True)
    request = await _load_request(session, request_id)
    if request is None:
        raise _gone()
    try:
        login_session = (
            await session.get(LoginSession, session_id) if session_id else None
        )
        credential_id = request.data.get("credential_id")
        if (
            login_session is None
            or user.is_superuser
            or request.user_id != user.id
            or request.data.get("session_id") != str(login_session.id)
            or request.data.get("state") != "verified"
            or not credential_id
        ):
            raise _gone()
        row = await session.scalar(
            select(PasskeyCredential)
            .where(
                PasskeyCredential.id == uuid.UUID(str(credential_id)),
                PasskeyCredential.user_id == user.id,
            )
            .with_for_update(read=True)
            .execution_options(populate_existing=True)
        )
        if row is None or row.disabled_at is not None:
            raise _gone()
    except AppException:
        await _burn(session, request_id)
        raise
    await session.delete(request)
    stamp = step_up._now()
    login_session.step_up_verified_at = stamp
    login_session.step_up_credential_id = row.id
    login_session.step_up_action = step_up.stamp_action(
        str(request.data.get("action") or step_up.ACTION_OTHER_ADMIN)
    )
    session.add(login_session)
    await service._audit(session, user, step_up.AUDIT_STEP_UP, row.id)
    await session.commit()
    return StepUpPublic(
        step_up_verified_at=stamp,
        expires_at=stamp
        + timedelta(minutes=auth_settings.AUTH_STEP_UP_MAX_AGE_MINUTES),
    )
