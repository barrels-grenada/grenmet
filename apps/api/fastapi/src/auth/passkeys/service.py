"""Passkey ceremonies and management (ADR-0082).

Every ceremony runs on the auth site, so the one allowed origin is
``auth_settings.PASSKEY_ORIGIN`` (exact match, never widened) and the relying party ID is
``auth_settings.PASSKEY_RP_ID``. A challenge lives in ``auth_challenge`` (hashed,
single use, five minutes) and is bound to a ceremony token the auth site keeps in a
``__Host-`` cookie, so another browser's answer is refused. Every failure of a ceremony
is one generic 400 and the challenge is spent.

The pilot (flag ``passkeys-pilot``) is the privileged staff plus the flag's named users.
It is checked on the resolved user after the assertion verifies, and on registration
with the session user; a person outside it gets the same generic failure as a bad
assertion. Credential data (ids, keys, challenges, assertions, handles) never reaches
logs, Sentry or audit rows; library errors are logged by class only.
"""

import json
import logging
import secrets
import uuid
from datetime import timedelta
from typing import Any

import webauthn
from sqlalchemy import delete, func, or_, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.requests import Request
from webauthn.helpers import base64url_to_bytes, bytes_to_base64url
from webauthn.helpers.cose import COSEAlgorithmIdentifier
from webauthn.helpers.structs import (
    AttestationConveyancePreference,
    AuthenticatorSelectionCriteria,
    AuthenticatorTransport,
    PublicKeyCredentialDescriptor,
    ResidentKeyRequirement,
    UserVerificationRequirement,
)

from src.audit import service as audit
from src.auth import account_notices, app_service, devices, totp_enrolment
from src.auth import service as auth_service
from src.auth.account_security import (
    record_security,
    recovery_hash,
    require_recent_sign_in,
)
from src.auth.config import auth_settings
from src.auth.lockout import (
    passkey_fail_account_limit,
    passkey_make_limit,
)
from src.auth.models import Session as LoginSession
from src.auth.models import User
from src.auth.modern_models import AuthChallenge
from src.auth.modern_service import consume, digest, issue
from src.auth.passkeys import names
from src.auth.passkeys.models import PasskeyCredential
from src.auth.passkeys.schemas import (
    NICKNAME_MAX_LENGTH,
    PasskeyEligibility,
    PasskeyOptionsPublic,
    PasskeyPublic,
    PasskeyRegistered,
    PasskeyRegisterVerify,
    PasskeySignInVerify,
)
from src.auth.privileged_mfa import (
    is_enrolment_privileged,
    is_privileged,
    session_id_from_token,
)
from src.auth.schemas import SessionLoginResponse, SessionPublic, SessionUserPublic
from src.auth.second_factor import has_second_factor, passkey_counts
from src.exceptions import AppException
from src.feature_flags import service as flag_service
from src.feature_flags.keys import PASSKEYS_PILOT
from src.rate_limit import request_ip
from src.utils.datetime import utc_now

logger = logging.getLogger(__name__)

#: ``code`` of the 400 a passkey sign-in gives when the account also needs a code.
TOTP_CODE_REQUIRED_CODE = "totp_code_required"
REGISTRATION_PURPOSE = "passkey_reg"
AUTHENTICATION_PURPOSE = "passkey_auth"
#: A step-up request an admin session made and a passkey ceremony verified (two_step.py).
STEP_UP_REQUEST_PURPOSE = "passkey_step_req"
CHALLENGE_MINUTES = 5
#: A refused assertion whose count is below the stored one, while the stored count was
#: written less than this long ago, is two sign-ins in flight at once, not a copy. Once
#: per stored write.
LATE_ARRIVAL_WINDOW = timedelta(seconds=30)
RECOVERY_CODE_COUNT = 8

# Audit actions (``AuditEntry.action`` holds 20 characters at most).
AUDIT_ADDED = "passkey_added"
AUDIT_REMOVED = "passkey_removed"
AUDIT_RENAMED = "passkey_renamed"
AUDIT_SIGN_IN = "passkey_sign_in"
AUDIT_FAILED = "passkey_failed"
AUDIT_CLONE = "passkey_clone"

#: Stable ``code`` in the 403 body: a privileged account's first passkey needs a session
#: opened by an emailed code in the last 10 minutes (ADR-0059 rule 2).
MAILBOX_PROOF_REQUIRED_CODE = "mailbox_proof_required"
#: Stable ``code`` in the 403 body: where two-step is required, managing passkeys needs
#: a session that already passed two-step.
TWO_STEP_SESSION_REQUIRED_CODE = "two_step_session_required"

GENERIC_FAILURE = "That passkey could not be used. Try another way to sign in."


class PasskeyFailedError(AppException):
    """The one failure every refused ceremony shows (ADR-0082 decision 4)."""

    report_to_sentry = False

    def __init__(self) -> None:
        super().__init__(GENERIC_FAILURE, 400)


def _too_many() -> AppException:
    return AppException("Too many passkey attempts. Try again later.", 429)


def _coded(message: str, code: str, status_code: int = 403) -> AppException:
    error = AppException(message, status_code)
    error.extra = {"code": code}
    return error


def _b64(value: bytes) -> str:
    return bytes_to_base64url(value)


def _public(row: PasskeyCredential) -> PasskeyPublic:
    return PasskeyPublic(
        id=row.id,
        nickname=row.nickname,
        authenticator_name=row.authenticator_name,
        transports=list(row.transports or []),
        backup_eligible=row.backup_eligible,
        backup_state=row.backup_state,
        created_at=row.created_at,
        last_used_at=row.last_used_at,
        disabled=row.disabled_at is not None,
    )


# --- Pilot ---------------------------------------------------------------------


async def in_pilot(session: AsyncSession, user: User) -> bool:
    """Privileged staff, or a user named on the ``passkeys-pilot`` flag.

    Never Barrels organisation membership, which organisation admins can grant by
    invitation. The flag is evaluated for the user alone (no organisation), so only its
    ``user_ids``, ``everyone`` and ``percentage`` rules apply; setting it to ``everyone``
    ends the pilot."""
    if await is_privileged(session, user):
        return True
    return await flag_service.is_enabled(session, PASSKEYS_PILOT, user_id=user.id)


# --- Small queries ---------------------------------------------------------------


async def _credentials(session: AsyncSession, user: User) -> list[PasskeyCredential]:
    rows = await session.scalars(
        select(PasskeyCredential)
        .where(PasskeyCredential.user_id == user.id)
        .order_by(PasskeyCredential.created_at, PasskeyCredential.id)
    )
    return list(rows)


async def _owned(
    session: AsyncSession, user: User, passkey_id: uuid.UUID, *, lock: bool = False
) -> PasskeyCredential:
    statement = select(PasskeyCredential).where(
        PasskeyCredential.id == passkey_id, PasskeyCredential.user_id == user.id
    )
    if lock:
        statement = statement.with_for_update()
    row = await session.scalar(statement)
    if row is None:
        raise AppException("Passkey not found", 404)
    return row


async def list_passkeys(session: AsyncSession, user: User) -> list[PasskeyPublic]:
    return [_public(row) for row in await _credentials(session, user)]


async def registration_eligibility(
    session: AsyncSession, user: User
) -> PasskeyEligibility:
    """Whether registration would be allowed for this account: the pilot check that
    ``registration_options`` and ``register_verify`` make."""
    return PasskeyEligibility(can_register=await in_pilot(session, user))


async def _audit(
    session: AsyncSession, user: User, action: str, credential_id: uuid.UUID
) -> None:
    """One audit row with the credential row id and nothing from the credential."""
    audit.set_actor(session, user.id)
    await audit.record_change(
        session,
        entity_type="account",
        entity_id=str(user.id),
        record_type="account_security",
        record_id=str(user.id),
        action=action,
        changes={"passkey": (None, str(credential_id))},
    )


async def _login_session(
    session: AsyncSession, user: User, token: str
) -> LoginSession | None:
    session_id = session_id_from_token(token)
    if session_id is None:
        return None
    row = await session.get(LoginSession, session_id)
    return row if row is not None and row.user_id == user.id else None


# --- Stamps a passkey gave ---------------------------------------------------------


async def clear_stamps(session: AsyncSession, credential_ids: list[uuid.UUID]) -> None:
    """Take back what these passkeys granted (ADR-0082 decision 7).

    A session where either credential column names one of them loses both the two-step
    and the step-up stamp, as ``disable_totp`` clears ``mfa_verified_at``. Used when a
    passkey is removed or disabled, and by account deletion through
    ``revoke_access_material`` (which deletes the sessions as well)."""
    if not credential_ids:
        return
    await session.execute(
        update(LoginSession)
        .where(
            or_(
                LoginSession.mfa_credential_id.in_(credential_ids),
                LoginSession.step_up_credential_id.in_(credential_ids),
            )
        )
        .values(
            mfa_verified_at=None,
            mfa_method=None,
            mfa_credential_id=None,
            step_up_verified_at=None,
            step_up_credential_id=None,
        )
    )


async def end_step_up_requests(
    session: AsyncSession, user_id: uuid.UUID, credential_ids: list[uuid.UUID]
) -> None:
    """Use up every unredeemed step-up request these passkeys verified (ADR-0082
    decision 7), so no stamp can name a passkey that is gone. ``data`` is plain JSON,
    so the match is made here; one account has a handful of open requests at most."""
    wanted = {str(item) for item in credential_ids}
    rows = await session.scalars(
        select(AuthChallenge).where(
            AuthChallenge.user_id == user_id,
            AuthChallenge.purpose == STEP_UP_REQUEST_PURPOSE,
        )
    )
    for row in rows:
        if row.data.get("credential_id") in wanted:
            await session.delete(row)


async def revoke_sessions(
    session: AsyncSession, credential_ids: list[uuid.UUID]
) -> None:
    """End the sessions a passkey opened or stamped (clone, removal). Run before
    ``clear_stamps``, which erases the columns this matches on."""
    if not credential_ids:
        return
    await session.execute(
        update(LoginSession)
        .where(
            LoginSession.revoked_at.is_(None),
            or_(
                LoginSession.sign_in_credential_id.in_(credential_ids),
                LoginSession.mfa_credential_id.in_(credential_ids),
                LoginSession.step_up_credential_id.in_(credential_ids),
            ),
        )
        .values(revoked_at=utc_now())
    )


async def delete_for_user(session: AsyncSession, user_id: uuid.UUID) -> None:
    """Delete every passkey of an account (``revoke_access_material``).

    Takes the account lock first (a no-op when the caller holds it), the order every
    passkey path uses, then the credential rows."""
    await session.execute(select(User.id).where(User.id == user_id).with_for_update())
    await session.execute(
        delete(AuthChallenge).where(
            AuthChallenge.user_id == user_id,
            AuthChallenge.purpose == STEP_UP_REQUEST_PURPOSE,
        )
    )
    await session.execute(
        delete(PasskeyCredential).where(PasskeyCredential.user_id == user_id)
    )


# --- Fresh proof and the first passkey -------------------------------------------


async def _require_fresh_proof(
    session: AsyncSession, user: User, token: str, *, lock_session: bool = False
) -> LoginSession:
    """A sign-in from the last 10 minutes (403 ``recent_sign_in_required``), and where
    two-step is required and the account already has a second factor, a session that
    already passed two-step: a fresh code or Google sign-in alone is refused."""
    # The "confirm it's you" stamp does not count here: it may rest on a password or
    # emailed code alone, and the mailbox must not be enough to change passkeys.
    await require_recent_sign_in(session, user, token, accept_confirmation=False)
    login_session = await _login_session(session, user, token)
    if login_session is None:
        raise _coded("Sign in again.", "recent_sign_in_required")
    if lock_session:
        # The route checked the session before the account lock was taken: reload it
        # under a row lock, so a sign-out or revocation in between is seen and no
        # passkey is saved for a session that has ended.
        await session.refresh(login_session, with_for_update=True)
        if (
            login_session.revoked_at is not None
            or login_session.expires_at <= utc_now()
        ):
            raise _coded("Sign in again.", "recent_sign_in_required")
    # Whatever AUTH_PRIVILEGED_MFA_MODE says: an account that already has a second
    # factor never gets another one from a mailbox-only session.
    if (
        user.totp_enabled or await passkey_counts(session, user)
    ) and login_session.mfa_verified_at is None:
        raise _coded(
            "Sign in with your second step before changing your passkeys.",
            TWO_STEP_SESSION_REQUIRED_CODE,
        )
    if login_session.mfa_method == "passkey" and user.is_superuser:
        # A superuser's passkey stamp does not count, as in ``require_mfa_session``.
        raise _coded(
            "Sign in with your authenticator before changing your passkeys.",
            TWO_STEP_SESSION_REQUIRED_CODE,
        )
    return login_session


async def _is_first_privileged_factor(session: AsyncSession, user: User) -> bool:
    """The account is privileged and has no second factor yet (ADR-0059, #952)."""
    return await is_enrolment_privileged(session, user) and not await has_second_factor(
        session, user
    )


async def _require_mailbox_proof(
    session: AsyncSession, user: User, login_session: LoginSession
) -> None:
    if await totp_enrolment._proving_session(session, user, login_session.id) is None:
        raise _coded(
            "Sign in with an emailed code, then add your passkey.",
            MAILBOX_PROOF_REQUIRED_CODE,
        )


# --- Rate limits -------------------------------------------------------------------


async def _account_locked(user: User) -> bool:
    """Ten failed verifications an hour on one account lock its passkeys (ADR-0082
    decision 8). A locked account answers with the same 400 as any other failure, and
    failures are counted only after a valid challenge and credential were found, so
    nobody can lock an account without holding one of its passkey ids. The per-address
    limit is the route's own (``limiter``)."""
    return await passkey_fail_account_limit.is_locked(str(user.id))


async def _count_failure(user: User | None = None) -> None:
    if user is not None:
        await passkey_fail_account_limit.record_failure(str(user.id))


# --- Library glue -------------------------------------------------------------------


def _check_not_cross_origin(credential: dict[str, Any]) -> None:
    """Refuse a ceremony run in a cross-origin frame (``crossOrigin`` true), on top of
    the library's exact origin match."""
    raw = credential["response"]["clientDataJSON"]
    data = json.loads(base64url_to_bytes(raw))
    if data.get("crossOrigin"):
        raise ValueError("cross-origin ceremony")


def _challenge_bytes(challenge: AuthChallenge) -> bytes:
    return base64url_to_bytes(str(challenge.data["challenge"]))


def verify_assertion(
    credential: dict[str, Any],
    challenge: AuthChallenge,
    row: PasskeyCredential,
    *,
    handle_optional: bool = False,
    origin: str | None = None,
) -> Any:
    """Check one assertion against the stored challenge and credential: not from a
    cross-origin frame, the user handle of this credential, and the library's checks of
    the origin, relying party, signature and user verification (required). Raises on any
    failure; the caller turns that into the one generic 400.

    The library's own count check is left out (current count 0): the clone rule
    (``_apply_sign_count``) also disables the credential, audits it and sends the notice.

    The handle is mandatory on anonymous discoverable sign-in (it names the account).
    ``handle_optional`` is for the two paths where the account is already known and
    ``allowCredentials`` lists its passkeys: WebAuthn lets the authenticator omit the
    handle there, so an absent one passes once the caller confirmed the credential is
    the user's; a supplied one must still match.

    ``origin`` is the page the ceremony must have run on: the auth site, except for the
    unlock of a staff app, which runs on that app's own page (``session_lock``)."""
    _check_not_cross_origin(credential)
    handle = credential["response"].get("userHandle")
    if (handle or not handle_optional) and (
        not handle
        or not secrets.compare_digest(base64url_to_bytes(handle), row.user_handle)
    ):
        raise ValueError("user handle")
    return webauthn.verify_authentication_response(
        credential=credential,
        expected_challenge=_challenge_bytes(challenge),
        expected_rp_id=auth_settings.PASSKEY_RP_ID,
        expected_origin=origin or auth_settings.PASSKEY_ORIGIN,
        credential_public_key=row.public_key,
        credential_current_sign_count=0,
        require_user_verification=True,
    )


async def _spend(
    session: AsyncSession, token: str, purpose: str
) -> AuthChallenge | None:
    """Consume the challenge, atomically and once. None when missing, used or expired."""
    try:
        return await consume(session, token, purpose)
    except AppException:
        return None


async def _fail(
    session: AsyncSession,
    user: User | None = None,
    credential_id: uuid.UUID | None = None,
    reason: Exception | None = None,
) -> PasskeyFailedError:
    """Count and audit a refused ceremony, keep the spent challenge spent, and return
    the one generic error to raise. Library errors are logged by class only."""
    if reason is not None:
        logger.info("Passkey ceremony refused: %s", type(reason).__name__)
    await _count_failure(user)
    if user is not None and credential_id is not None:
        await _audit(session, user, AUDIT_FAILED, credential_id)
    await session.commit()
    return PasskeyFailedError()


# --- Registration --------------------------------------------------------------------


async def registration_options(
    session: AsyncSession, user: User, token: str
) -> PasskeyOptionsPublic:
    if await passkey_make_limit.is_locked(str(user.id)):
        raise _too_many()
    if not await in_pilot(session, user):
        raise PasskeyFailedError()
    login_session = await _require_fresh_proof(session, user, token)
    if await _is_first_privileged_factor(session, user):
        await _require_mailbox_proof(session, user, login_session)
    await passkey_make_limit.record_failure(str(user.id))
    existing = await _credentials(session, user)
    handle = existing[0].user_handle if existing else secrets.token_bytes(32)
    options = webauthn.generate_registration_options(
        rp_id=auth_settings.PASSKEY_RP_ID,
        rp_name=auth_settings.PASSKEY_RP_NAME,
        user_id=handle,
        user_name=user.email,
        attestation=AttestationConveyancePreference.NONE,
        authenticator_selection=AuthenticatorSelectionCriteria(
            resident_key=ResidentKeyRequirement.REQUIRED,
            user_verification=UserVerificationRequirement.REQUIRED,
        ),
        exclude_credentials=[
            PublicKeyCredentialDescriptor(id=row.credential_id) for row in existing
        ],
        supported_pub_key_algs=[
            COSEAlgorithmIdentifier.ECDSA_SHA_256,
            COSEAlgorithmIdentifier.RSASSA_PKCS1_v1_5_SHA_256,
        ],
        timeout=CHALLENGE_MINUTES * 60 * 1000,
    )
    # One open make ceremony per account.
    await session.execute(
        delete(AuthChallenge).where(
            AuthChallenge.user_id == user.id,
            AuthChallenge.purpose == REGISTRATION_PURPOSE,
        )
    )
    ceremony_token = await issue(
        session,
        REGISTRATION_PURPOSE,
        user_id=user.id,
        data={
            "challenge": _b64(options.challenge),
            "session_id": str(login_session.id),
            "handle": _b64(handle),
        },
        minutes=CHALLENGE_MINUTES,
    )
    await session.commit()
    return PasskeyOptionsPublic(
        options=json.loads(webauthn.options_to_json(options)),
        ceremony_token=ceremony_token,
        expires_in_seconds=CHALLENGE_MINUTES * 60,
    )


def _transports(credential: dict[str, Any]) -> list[str]:
    raw = credential.get("response", {}).get("transports")
    if not isinstance(raw, list):
        return []
    known = {item.value for item in AuthenticatorTransport}
    return [item for item in raw if isinstance(item, str) and item in known][:8]


def _default_nickname(authenticator_name: str, count: int) -> str:
    base = authenticator_name or "Passkey"
    return base if count == 0 else f"{base} {count + 1}"


def _new_recovery_codes() -> list[str]:
    return [secrets.token_hex(12).upper() for _ in range(RECOVERY_CODE_COUNT)]


async def registration_verify(
    session: AsyncSession,
    user: User,
    token: str,
    body: PasskeyRegisterVerify,
) -> PasskeyRegistered:
    # The account is locked first, so two tabs enrolling a first passkey run one after the
    # other (one set of recovery codes, one user handle), and in the common lock order.
    await session.refresh(user, with_for_update=True)
    # The challenge is spent next: whatever happens after, it cannot be used again.
    challenge = await _spend(session, body.ceremony_token, REGISTRATION_PURPOSE)
    if challenge is None:
        raise await _fail(session, user)
    if await _account_locked(user):
        await session.commit()
        raise PasskeyFailedError()
    login_session = await _login_session(session, user, token)
    if (
        login_session is None
        or challenge.user_id != user.id
        or challenge.data.get("session_id") != str(login_session.id)
    ):
        raise await _fail(session, user)
    if not await in_pilot(session, user):
        raise await _fail(session, user)
    try:
        login_session = await _require_fresh_proof(
            session, user, token, lock_session=True
        )
        first_privileged = await _is_first_privileged_factor(session, user)
        if first_privileged:
            await _require_mailbox_proof(session, user, login_session)
    except AppException:
        await session.commit()
        raise
    try:
        _check_not_cross_origin(body.credential)
        verified = webauthn.verify_registration_response(
            credential=body.credential,
            expected_challenge=_challenge_bytes(challenge),
            expected_rp_id=auth_settings.PASSKEY_RP_ID,
            expected_origin=auth_settings.PASSKEY_ORIGIN,
            require_user_verification=True,
            supported_pub_key_algs=[
                COSEAlgorithmIdentifier.ECDSA_SHA_256,
                COSEAlgorithmIdentifier.RSASSA_PKCS1_v1_5_SHA_256,
            ],
        )
    except Exception as exc:
        raise await _fail(session, user, reason=exc)

    existing = await _credentials(session, user)
    aaguid = _parse_aaguid(verified.aaguid)
    name = names.authenticator_name(aaguid)
    nickname = (body.nickname or "").strip()[:NICKNAME_MAX_LENGTH] or _default_nickname(
        name, len(existing)
    )
    handle = base64url_to_bytes(str(challenge.data["handle"]))
    row = PasskeyCredential(
        user_id=user.id,
        credential_id=verified.credential_id,
        public_key=verified.credential_public_key,
        sign_count=verified.sign_count,
        transports=_transports(body.credential),
        backup_eligible=verified.credential_device_type == "multi_device",
        backup_state=bool(verified.credential_backed_up),
        aaguid=aaguid,
        authenticator_name=name,
        user_handle=handle,
        nickname=nickname,
    )
    taken = await session.scalar(
        select(PasskeyCredential.id).where(
            PasskeyCredential.credential_id == verified.credential_id
        )
    )
    if taken is not None:
        raise await _fail(session, user)
    session.add(row)
    try:
        await session.flush()
    except IntegrityError as exc:
        # A concurrent make of the same credential: the rollback also undoes the spent
        # challenge, so it is spent again here.
        await session.rollback()
        await session.execute(
            delete(AuthChallenge).where(
                AuthChallenge.token_hash == digest(body.ceremony_token)
            )
        )
        await session.commit()
        logger.info("Passkey ceremony refused: %s", type(exc).__name__)
        raise PasskeyFailedError()

    recovery_codes: list[str] | None = None
    if first_privileged:
        # The first-authenticator rules of ADR-0059 (``totp_enrolment``): other sessions
        # end, the account's own address is warned, and a privileged account that is not
        # a superuser gets recovery codes, so a passkey-only account is never left
        # without them. A superuser's recovery codes come from the authenticator app.
        await session.execute(
            update(LoginSession)
            .where(
                LoginSession.user_id == user.id,
                LoginSession.revoked_at.is_(None),
                LoginSession.id != login_session.id,
            )
            .values(revoked_at=utc_now())
        )
        if not user.is_superuser:
            recovery_codes = _new_recovery_codes()
            user.mfa_recovery_hashes = [recovery_hash(code) for code in recovery_codes]
            session.add(user)
            await record_security(session, user, "recovery_replaced")
    else:
        account_notices.notify(
            session,
            email=user.email,
            change=account_notices.Change.PASSKEY_ADDED,
            kind="requested",
        )
    await _audit(session, user, AUDIT_ADDED, row.id)
    await session.commit()
    if first_privileged:
        devices.schedule_authenticator_added_alert(email_to=user.email, user_id=user.id)
    return PasskeyRegistered(passkey=_public(row), recovery_codes=recovery_codes)


def _parse_aaguid(value: object) -> uuid.UUID | None:
    try:
        return uuid.UUID(str(value))
    except ValueError:
        return None


# --- Sign-in -------------------------------------------------------------------------


async def authentication_options(session: AsyncSession) -> PasskeyOptionsPublic:
    options = webauthn.generate_authentication_options(
        rp_id=auth_settings.PASSKEY_RP_ID,
        user_verification=UserVerificationRequirement.REQUIRED,
        timeout=CHALLENGE_MINUTES * 60 * 1000,
    )
    # Expired sign-in ceremonies are dropped as new ones start.
    await session.execute(
        delete(AuthChallenge).where(
            AuthChallenge.purpose == AUTHENTICATION_PURPOSE,
            AuthChallenge.expires_at < utc_now(),
        )
    )
    ceremony_token = await issue(
        session,
        AUTHENTICATION_PURPOSE,
        data={"challenge": _b64(options.challenge)},
        minutes=CHALLENGE_MINUTES,
    )
    await session.commit()
    return PasskeyOptionsPublic(
        options=json.loads(webauthn.options_to_json(options)),
        ceremony_token=ceremony_token,
        expires_in_seconds=CHALLENGE_MINUTES * 60,
    )


async def _disable(
    session: AsyncSession, row: PasskeyCredential, user: User, *, reason: str
) -> None:
    """Disable a copied credential, end the sessions it opened, take back the stamps it
    gave, audit and notify. The caller holds the account lock (sign-in takes it before
    the credential), so a session rotation, which locks the account too, either ends
    before this runs or starts after it commits and finds its source revoked."""
    row.disabled_at = utc_now()
    session.add(row)
    await revoke_sessions(session, [row.id])
    await clear_stamps(session, [row.id])
    await end_step_up_requests(session, user.id, [row.id])
    await _audit(session, user, AUDIT_CLONE, row.id)
    account_notices.notify(
        session,
        email=user.email,
        change=account_notices.Change.PASSKEY_REFUSED,
        kind="requested",
    )
    logger.warning("Passkey disabled: %s", reason)


async def _apply_sign_count(
    session: AsyncSession,
    row: PasskeyCredential,
    user: User,
    new_count: int,
) -> None:
    """The clone rule (ADR-0082 decision 3). The caller holds the credential row lock.

    When either count is above zero the new one must be higher, else the sign-in is
    refused and the credential disabled. One exception: a count below the stored one
    while the stored count was written under 30 seconds ago is a late arrival, so only
    that sign-in is refused (audited, noticed), once per stored write."""
    stored = row.sign_count
    if stored == 0 and new_count == 0:
        return
    if new_count > stored:
        return
    recent = utc_now() - row.last_used_at < LATE_ARRIVAL_WINDOW
    if new_count < stored and recent and not row.tolerance_used:
        row.tolerance_used = True
        session.add(row)
        await _audit(session, user, AUDIT_FAILED, row.id)
        account_notices.notify(
            session,
            email=user.email,
            change=account_notices.Change.PASSKEY_REFUSED,
            kind="requested",
        )
        await _count_failure(user)
        await session.commit()
        raise PasskeyFailedError()
    await _disable(session, row, user, reason="sign count")
    await _count_failure(user)
    await session.commit()
    raise PasskeyFailedError()


async def authentication_verify(
    session: AsyncSession, request: Request, body: PasskeySignInVerify
) -> SessionLoginResponse:
    challenge = await _spend(session, body.ceremony_token, AUTHENTICATION_PURPOSE)
    if challenge is None:
        raise await _fail(session)
    try:
        raw_id = base64url_to_bytes(str(body.credential["rawId"]))
    except Exception as exc:
        raise await _fail(session, reason=exc)
    # Lock order everywhere: the account row, then the credential row (account deletion,
    # removal, registration and this sign-in), so none can wait on the other in a cycle.
    # The credential is read once to find its account, then locked and read again: two
    # assertions for one credential are decided one after the other, never together.
    found = await session.scalar(
        select(PasskeyCredential.user_id).where(
            PasskeyCredential.credential_id == raw_id
        )
    )
    if found is None:
        raise await _fail(session)
    user = await session.scalar(
        select(User)
        .where(User.id == found)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if user is None or not user.is_active:
        raise await _fail(session)
    row = await session.scalar(
        select(PasskeyCredential)
        .where(PasskeyCredential.credential_id == raw_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if row is None or row.user_id != user.id:
        raise await _fail(session)
    if await _account_locked(user):
        await session.commit()  # the spent challenge stays spent
        raise PasskeyFailedError()
    try:
        verified = verify_assertion(body.credential, challenge, row)
    except Exception as exc:
        raise await _fail(session, user, row.id, reason=exc)
    if row.disabled_at is not None or not await in_pilot(session, user):
        raise await _fail(session, user, row.id)
    if (verified.credential_device_type == "multi_device") != row.backup_eligible:
        # The backup-eligible flag cannot change after the make: treated like a clone.
        await _disable(session, row, user, reason="backup flag")
        await _count_failure(user)
        await session.commit()
        raise PasskeyFailedError()
    await _apply_sign_count(session, row, user, verified.new_sign_count)

    # A user-verified passkey stands in for the second step of privileged staff who are
    # not superusers (decision 6). Everyone else with two-step on still gives a code.
    passkey_is_two_step = not user.is_superuser and await is_privileged(session, user)
    if not passkey_is_two_step:
        try:
            await app_service._require_totp(session, user, body.totp_code)
        except AppException as refusal:
            await session.commit()  # the spent challenge stays spent
            if refusal.status_code == 400:
                # The passkey was fine: only the authenticator code is missing or wrong.
                # The challenge is spent, so the page asks for the code and starts a
                # fresh ceremony (a lockout, 429, keeps its own answer).
                refusal.extra = {"code": TOTP_CODE_REQUIRED_CODE}
            raise

    row.sign_count = verified.new_sign_count
    row.backup_state = bool(verified.credential_backed_up)
    row.last_used_at = utc_now()
    row.tolerance_used = False
    session.add(row)
    await passkey_fail_account_limit.reset(str(user.id))
    await _audit(session, user, AUDIT_SIGN_IN, row.id)
    # The session is created and the count saved in this one transaction, while the
    # credential row is still locked: a removal or clone-disable waits for it and then
    # revokes this session, so no session can name a passkey that is already gone.
    return await _open_session(
        session,
        request,
        user,
        passkey=row,
        mfa=passkey_is_two_step or user.totp_enabled,
        passkey_stamp=passkey_is_two_step,
    )


async def _open_session(
    session: AsyncSession,
    request: Request,
    user: User,
    *,
    passkey: PasskeyCredential,
    mfa: bool,
    passkey_stamp: bool,
) -> SessionLoginResponse:
    """The same account session as an emailed-code sign-in (``app_name="auth"``).

    ``sign_in_credential_id`` names the passkey on every session it opened, so removing
    or disabling it ends them. Commits, which also releases the credential lock."""
    user_agent = request.headers.get("user-agent")
    ip_address = request_ip(request)
    new_device = devices.remember_device(user, user_agent)
    db_session, session_token = await auth_service.create_session(
        session=session,
        user=user,
        client_type="web",
        app_name="auth",
        user_agent=user_agent,
        ip_address=ip_address,
        enforce_approval=False,
        mfa_verified_at=utc_now() if mfa else None,
        mfa_method=("passkey" if passkey_stamp else "totp") if mfa else None,
        mfa_credential_id=passkey.id if passkey_stamp else None,
        sign_in_credential_id=passkey.id,
        commit=False,
    )
    access_token, expires = auth_service.issue_access_token_for_user(
        user=user,
        expires_delta=auth_service.get_session_access_token_expires_delta(),
        db_session=db_session,
    )
    response = SessionLoginResponse(
        access_token=access_token,
        access_token_expires_at=expires,
        session_token=session_token,
        session_expires_at=db_session.expires_at,
        session=SessionPublic.model_validate(db_session, from_attributes=True),
        user=SessionUserPublic.model_validate(user, from_attributes=True),
    )
    email, user_id, signed_in_at = user.email, user.id, db_session.created_at
    await session.commit()
    if new_device:
        devices.schedule_new_sign_in_alert(
            email_to=email,
            user_id=user_id,
            device=new_device,
            ip_address=ip_address,
            signed_in_at=signed_in_at,
        )
    return response


# --- Manage ---------------------------------------------------------------------------


async def rename(
    session: AsyncSession, user: User, passkey_id: uuid.UUID, nickname: str
) -> PasskeyPublic:
    """Renaming needs only the session. The account row is locked first (the order of
    sign-in), because the audit insert needs a share lock on it."""
    await session.refresh(user, with_for_update=True)
    row = await _owned(session, user, passkey_id, lock=True)
    row.nickname = nickname.strip()[:NICKNAME_MAX_LENGTH] or row.nickname
    session.add(row)
    await _audit(session, user, AUDIT_RENAMED, row.id)
    await session.commit()
    return _public(row)


async def remove(
    session: AsyncSession, user: User, token: str, passkey_id: uuid.UUID
) -> None:
    """Remove a passkey: fresh proof first, then the sessions it opened end, the stamps
    it gave are taken back, one audit row and one notice. A privileged account cannot remove its last second
    factor."""
    # The account row is locked and reloaded first, then the credential row (the order
    # of sign-in and account deletion), before the others are counted: two removals run
    # one after the other and cannot both see a passkey that the other is deleting, and
    # a change to ``totp_enabled`` in between is seen.
    await session.refresh(user, with_for_update=True)
    row = await _owned(session, user, passkey_id, lock=True)
    await _require_fresh_proof(session, user, token, lock_session=True)
    if (
        not user.totp_enabled
        and not user.is_superuser
        and row.disabled_at is None
        and await is_enrolment_privileged(session, user)
    ):
        others = await session.scalar(
            select(func.count())
            .select_from(PasskeyCredential)
            .where(
                PasskeyCredential.user_id == user.id,
                PasskeyCredential.id != row.id,
                PasskeyCredential.disabled_at.is_(None),
            )
        )
        if not others:
            raise AppException(
                "A privileged account needs a second step. Add another passkey or an "
                "authenticator app first.",
                409,
            )
    await revoke_sessions(session, [row.id])
    await clear_stamps(session, [row.id])
    await end_step_up_requests(session, user.id, [row.id])
    await _audit(session, user, AUDIT_REMOVED, row.id)
    await session.delete(row)
    account_notices.notify(
        session,
        email=user.email,
        change=account_notices.Change.PASSKEY_REMOVED,
        kind="requested",
    )
    await session.commit()
