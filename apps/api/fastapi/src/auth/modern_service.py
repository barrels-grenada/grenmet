"""Verified email and Google OIDC, sharing the existing persisted sessions."""

import asyncio
import base64
import hashlib
import logging
import secrets
import uuid
from datetime import timedelta
from typing import Any
from urllib.parse import urlencode

import httpx
import jwt
from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.requests import Request

from src import recipients
from src.auth import account_notices, breached_passwords, closures, service, terms
from src.auth.account_security import (
    has_usable_password,
    record_factor_failure,
    session_id_of,
    verify_factor,
)
from src.auth.audit_events import (
    GOOGLE_SIGN_IN,
    RefusedSignInAudit,
    record_auth_event,
)
from src.auth.config import auth_settings
from src.auth.devices import remember_device, schedule_new_sign_in_alert
from src.auth.lockout import (
    factor_lockout,
    google_signup_ip_limit,
    normalised_address,
    password_setup_ip_limit,
    password_setup_send_limit,
)
from src.auth.models import User
from src.auth.modern_models import AuthChallenge, ExternalIdentity
from src.auth.modern_schemas import (
    AccountGoogleStart,
    AccountSecurityPublic,
    EmailConfirm,
    EmailRequest,
    GoogleChallengePublic,
    GoogleComplete,
    GoogleFinish,
    GoogleStartPublic,
    SecuritySessionPublic,
)
from src.auth.schemas import SessionLoginResponse, SessionPublic, SessionUserPublic
from src.auth.utils import get_password_hash_async
from src.db_io import end_transaction
from src.dependencies import SessionDep
from src.email import run_send, send_email
from src.exceptions import AppException
from src.models import Message
from src.rate_limit import mail_limit_address, request_ip
from src.utils.datetime import utc_now

logger = logging.getLogger(__name__)

#: The refusal for a Google email with no usable Barrels account. The web callback
#: pins this exact sentence (apps/web/auth/src/lib/google-failure.ts); change both
#: together.
NO_GOOGLE_ACCOUNT_DETAIL = (
    "No active Barrels account is available for that Google email."
)


def digest(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


async def issue(
    session: AsyncSession,
    purpose: str,
    *,
    user_id: uuid.UUID | None = None,
    data: dict[str, Any] | None = None,
    minutes: int = 15,
) -> str:
    raw = secrets.token_urlsafe(48)
    session.add(
        AuthChallenge(
            token_hash=digest(raw),
            purpose=purpose,
            user_id=user_id,
            expires_at=utc_now() + timedelta(minutes=minutes),
            data=data or {},
        )
    )
    await session.flush()
    return raw


async def lock_challenge_account(session: AsyncSession, token_hash: str) -> None:
    """Lock the account a challenge belongs to, before the challenge itself (#3357).

    ``set_password`` holds the account while it deletes the account's challenges, so
    a path that took its challenge first could deadlock with it. NO KEY UPDATE does
    not block rows that only reference the account."""
    user_id = await session.scalar(
        select(AuthChallenge.user_id).where(AuthChallenge.token_hash == token_hash)
    )
    if user_id is not None:
        await session.execute(
            select(User.id).where(User.id == user_id).with_for_update(key_share=True)
        )


async def consume(session: AsyncSession, token: str, purpose: str) -> AuthChallenge:
    await lock_challenge_account(session, digest(token))
    result = await session.execute(
        select(AuthChallenge)
        .where(
            AuthChallenge.token_hash == digest(token),
            AuthChallenge.purpose == purpose,
        )
        .with_for_update()
    )
    challenge = result.scalars().first()
    if challenge is None or challenge.expires_at < utc_now():
        raise AppException("Link expired or already used. Request a new link.", 400)
    await session.delete(challenge)
    await session.flush()
    return challenge


async def peek(session: AsyncSession, token: str, purpose: str) -> AuthChallenge:
    """Check that a link is usable, without spending it. Same refusal as ``consume``."""
    challenge = await session.scalar(
        select(AuthChallenge)
        .where(
            AuthChallenge.token_hash == digest(token),
            AuthChallenge.purpose == purpose,
        )
        .execution_options(populate_existing=True)
    )
    if challenge is None or challenge.expires_at < utc_now():
        raise AppException("Link expired or already used. Request a new link.", 400)
    return challenge


class VerificationDeliveryError(RuntimeError):
    """The verification provider could not deliver the requested message."""


class VerificationHeldError(VerificationDeliveryError):
    """A test environment writes only to the people on its list (``src/recipients.py``)."""


_GENERIC_LINK_REPLY = "If your account is ready, a verification link has been sent."
# Password-setup mail in flight. Held so the tasks are not garbage collected.
_pending_setup_emails: set[asyncio.Task[None]] = set()


def _setup_mail_html(url: str) -> str:
    return f'<p>Finish setting up your account. This link expires in 15 minutes.</p><p><a href="{url}">Verify email and set password</a></p>'


async def _deliver_setup_email(*, email: str, url: str) -> None:
    try:
        await run_send(
            send_email,
            kind="requested",
            email_to=email,
            subject="Verify your email and set your password",
            html_content=_setup_mail_html(url),
        )
    except Exception as exc:
        # The reply already went out, so it cannot tell a delivery failure apart.
        # Only the class: the message or traceback could carry the address.
        logger.warning(
            "Password setup email could not be sent",
            extra={"error_type": type(exc).__name__},
        )


def _schedule_setup_email(*, email: str, url: str) -> None:
    task = asyncio.get_running_loop().create_task(
        _deliver_setup_email(email=email, url=url)
    )
    _pending_setup_emails.add(task)
    task.add_done_callback(_pending_setup_emails.discard)


async def drain_setup_emails() -> None:
    """Wait for queued setup mail (tests and shutdown)."""
    if _pending_setup_emails:
        await asyncio.gather(*list(_pending_setup_emails), return_exceptions=True)


async def email_request(
    request: Request,
    session: SessionDep,
    body: EmailRequest,
    *,
    await_delivery: bool = False,
) -> Message:
    """Request a verification link. The public route never waits on mail.

    ``await_delivery=True`` is for an administrator's resend, which must report
    a failed delivery; it sends first and raises VerificationDeliveryError. The
    receiver did not ask for that mail, so outside production it goes to the list only.
    That is decided first: a held one counts against no limit and ends no older link.
    """
    if await_delivery and recipients.held("broadcast", email=str(body.email)):
        raise VerificationHeldError(recipients.HELD)
    # Same reply, same limits and no SMTP wait for every address, so the reply
    # reveals nothing: known, unknown, capped and failed delivery all look alike.
    ip = mail_limit_address(request)
    limited = not await password_setup_ip_limit.allow(
        ip
    ) or not await password_setup_send_limit.allow(normalised_address(str(body.email)))
    if limited:
        if await_delivery:
            # An administrator must learn that nothing was sent (F4).
            raise AppException(
                "A link was already sent to this address recently. Try again later.",
                429,
            )
        return Message(message=_GENERIC_LINK_REPLY)
    user = await service.get_user_by_email(session=session, email=body.email)
    if user and user.is_active:
        if await_delivery:
            await _deliver_setup_link_now(session, user_id=user.id, email=user.email)
            return Message(message=_GENERIC_LINK_REPLY)
        await session.execute(
            delete(AuthChallenge).where(
                AuthChallenge.user_id == user.id,
                AuthChallenge.purpose == "email",
            )
        )
        token = await issue(
            session, "email", user_id=user.id, data={"email": user.email}
        )
        await session.commit()
        _schedule_setup_email(email=user.email, url=_setup_url(token))
    return Message(message=_GENERIC_LINK_REPLY)


def _setup_url(token: str) -> str:
    query = urlencode({"token": token})
    return f"{auth_settings.AUTH_FRONTEND_URL.rstrip('/')}/verify-email?{query}"


async def _deliver_setup_link_now(
    session: AsyncSession, *, user_id: uuid.UUID, email: str
) -> None:
    """Send a new setup link and report a failed delivery (an administrator's resend).

    No transaction is open while the mail provider answers (#2842): the new link is
    committed first, next to any older one, then sent. Its token hash is the key of
    the second, short transaction: a delivered link replaces the older ones, and an
    undelivered one is deleted, so the older link keeps working, as before. Only the
    links that existed before this send are replaced: one a concurrent request issued
    while the mail was being sent is newer and keeps working (#2866)."""
    token = await issue(session, "email", user_id=user_id, data={"email": email})
    token_hash = digest(token)
    older = list(
        await session.scalars(
            select(AuthChallenge.token_hash).where(
                AuthChallenge.user_id == user_id,
                AuthChallenge.purpose == "email",
                AuthChallenge.token_hash != token_hash,
            )
        )
    )
    await end_transaction(session)
    try:
        await run_send(
            send_email,
            kind="broadcast",
            email_to=email,
            subject="Verify your email and set your password",
            html_content=_setup_mail_html(_setup_url(token)),
        )
    except Exception as exc:
        await session.execute(
            delete(AuthChallenge).where(AuthChallenge.token_hash == token_hash)
        )
        await session.commit()
        raise VerificationDeliveryError("Verification delivery unavailable") from exc
    if older:
        await session.execute(
            delete(AuthChallenge).where(
                AuthChallenge.user_id == user_id,
                AuthChallenge.purpose == "email",
                AuthChallenge.token_hash.in_(older),
            )
        )
        await session.commit()


async def email_confirm(
    request: Request, session: SessionDep, body: EmailConfirm
) -> Message:
    _ = request
    # A made-up or spent link makes no outbound call; a refused password keeps the link.
    await peek(session, body.token, "email")
    await breached_passwords.refuse_if_breached(body.new_password, session=session)
    # Lazy import: app_service imports this module.
    from src.auth import app_service

    challenge = await consume(session, body.token, "email")
    user = await session.get(User, challenge.user_id)
    if not user or not user.is_active or user.email != challenge.data.get("email"):
        raise AppException("Account is not available for verification", 400)
    first_password = user.password_setup_pending
    # The first proof of the mailbox: the same set-up as after the first emailed code.
    drop = await app_service.drops_authenticator(session, user)
    await app_service._retire_unverified_password(
        session, user, drop_authenticator=drop
    )
    user.hashed_password = await get_password_hash_async(body.new_password)
    user.password_changed_at = utc_now()
    await app_service.mailbox_proved(session, user)
    user.password_setup_pending = False
    await session.execute(delete(AuthChallenge).where(AuthChallenge.user_id == user.id))
    session.add(user)
    from src.auth.models import Session as LoginSession

    await session.execute(delete(LoginSession).where(LoginSession.user_id == user.id))
    account_notices.notify(
        session,
        email=user.email,
        change=account_notices.password_change(was_pending=first_password),
        kind="requested",
    )
    await session.commit()
    return Message(message="Email verified. You can now sign in.")


def google_ready() -> None:
    if not (
        auth_settings.GOOGLE_CLIENT_ID
        and auth_settings.GOOGLE_CLIENT_SECRET.get_secret_value()
        and auth_settings.GOOGLE_REDIRECT_URI
    ):
        raise AppException("Google sign-in is not configured yet", 503)


async def google_start(
    request: Request, session: SessionDep, body: AccountGoogleStart
) -> GoogleStartPublic:
    _ = request
    google_ready()
    nonce, verifier = (secrets.token_urlsafe(32), secrets.token_urlsafe(48))
    state = await issue(
        session,
        "google",
        data={
            "binding": body.browser_binding,
            "nonce": nonce,
            "verifier": verifier,
            # What the person agreed to on the page; a new account needs the
            # current versions (#3419).
            "terms_version": body.terms_version,
            "privacy_version": body.privacy_version,
        },
        minutes=10,
    )
    await session.commit()
    params = {
        "client_id": auth_settings.GOOGLE_CLIENT_ID,
        "redirect_uri": auth_settings.GOOGLE_REDIRECT_URI,
        "response_type": "code",
        "scope": "openid email profile",
        "state": state,
        "nonce": nonce,
        "code_challenge": base64.urlsafe_b64encode(
            hashlib.sha256(verifier.encode()).digest()
        )
        .decode()
        .rstrip("="),
        "code_challenge_method": "S256",
        "prompt": "select_account",
    }
    return GoogleStartPublic(
        authorization_url="https://accounts.google.com/o/oauth2/v2/auth?"
        + urlencode(params)
    )


GOOGLE_ERROR_ENUMS = frozenset(
    {
        "invalid_client",
        "invalid_grant",
        "invalid_request",
        "invalid_scope",
        "redirect_uri_mismatch",
        "unauthorized_client",
        "unsupported_grant_type",
        "access_denied",
    }
)


def _raise_for_google_status(response: httpx.Response, step: str) -> None:
    """``raise_for_status`` that first logs the HTTP status and Google's error enum.

    Only the status and an allowlisted ``error`` value are logged; never the code,
    tokens, secrets, email or the response body.
    """
    if response.is_success:
        return
    try:
        error = response.json().get("error")
    except ValueError, AttributeError:
        error = None
    reason = (
        error if isinstance(error, str) and error in GOOGLE_ERROR_ENUMS else "other"
    )
    logger.warning(
        "Google %s failed: status=%s error=%s", step, response.status_code, reason
    )
    response.raise_for_status()


async def google_claims(
    code: str, verifier: str, redirect_uri: str | None = None
) -> dict[str, Any]:
    """Exchange the code; ``redirect_uri`` must match the one used to start."""
    async with httpx.AsyncClient(timeout=15) as client:
        response = await client.post(
            "https://oauth2.googleapis.com/token",
            data={
                "code": code,
                "client_id": auth_settings.GOOGLE_CLIENT_ID,
                "client_secret": auth_settings.GOOGLE_CLIENT_SECRET.get_secret_value(),
                "redirect_uri": redirect_uri or auth_settings.GOOGLE_REDIRECT_URI,
                "grant_type": "authorization_code",
                "code_verifier": verifier,
            },
        )
        _raise_for_google_status(response, "token exchange")
        token = response.json()["id_token"]
        keys = await client.get("https://www.googleapis.com/oauth2/v3/certs")
        _raise_for_google_status(keys, "certificate fetch")
    header = jwt.get_unverified_header(token)
    key = next((k for k in keys.json()["keys"] if k["kid"] == header.get("kid")), None)
    if key is None:
        raise AppException("Google identity could not be verified", 400)
    claims = jwt.decode(
        token,
        jwt.PyJWK.from_dict(key).key,
        algorithms=["RS256"],
        audience=auth_settings.GOOGLE_CLIENT_ID,
        options={"require": ["exp", "iat", "iss", "sub", "nonce", "email"]},
    )
    if claims["iss"] not in {"https://accounts.google.com", "accounts.google.com"}:
        raise AppException("Invalid Google issuer", 400)
    return claims


async def _address_is_erased(session: AsyncSession, email: str) -> bool:
    """True when a contact with this address was erased (the hash tombstone stays)."""
    from src.contacts.models import Contact
    from src.utils.email_hash import hash_email

    return (
        await session.scalar(
            select(Contact.id)
            .where(
                Contact.email_hash == hash_email(email),
                Contact.erased_at.is_not(None),
            )
            .limit(1)
        )
    ) is not None


async def _create_google_member(
    request: Request,
    session: AsyncSession,
    claims: dict[str, Any],
    agreement: terms.Agreement,
) -> User:
    """Create the account for a verified Google email that matches nobody (#2513).

    Same account as an email sign-up (``app_service._create_member``), with the
    email marked verified because Google verified it. Never links to an existing
    user: any row with this address, in any letter case, refuses instead. The
    Google identity is linked to this new user only, at ``google_finish``.
    """
    from src.audit import service as audit
    from src.auth import app_service
    from src.notifications import service as notifications

    email = str(claims["email"]).strip().lower()
    domain = email.rsplit("@", 1)[-1]
    if auth_settings.GOOGLE_SIGNUP_REQUIRE_HD and (
        domain != "gmail.com" and claims.get("hd") != domain
    ):
        raise AppException(NO_GOOGLE_ACCOUNT_DETAIL, 403)
    taken = await session.scalar(
        select(User.id).where(func.lower(User.email) == email).limit(1)
    )
    if (
        taken is not None
        or await notifications.is_suppressed(session=session, email=email)
        or await _address_is_erased(session, email)
    ):
        raise AppException(NO_GOOGLE_ACCOUNT_DETAIL, 403)
    if not await google_signup_ip_limit.allow(mail_limit_address(request)):
        raise AppException("Too many sign-ups. Try again later.", 429)
    # The button the person pressed is the agreement; no account without it (#3419).
    terms.require_given(agreement)
    try:
        user = await app_service._create_member(
            session,
            email=email,
            first_name=claims.get("given_name"),
            last_name=claims.get("family_name"),
        )
    except IntegrityError as exc:
        await session.rollback()
        raise AppException(NO_GOOGLE_ACCOUNT_DETAIL, 403) from exc
    user.email_verified_at = utc_now()
    session.add(user)
    audit.set_actor(session, user.id)
    await audit.record_change(
        session,
        entity_type="account",
        entity_id=str(user.id),
        record_type="account_creation",
        record_id=str(user.id),
        action="google_sign_up",
        changes={"method": (None, "google")},
    )
    return user


async def google_complete(
    request: Request, session: SessionDep, body: GoogleComplete
) -> GoogleChallengePublic:
    _ = request
    google_ready()
    state = await consume(session, body.state, "google")
    if not secrets.compare_digest(state.data["binding"], body.browser_binding):
        raise AppException("Google sign-in browser mismatch", 400)
    await session.commit()
    try:
        claims = await google_claims(body.code, state.data["verifier"])
    except (httpx.HTTPError, jwt.PyJWTError, KeyError, ValueError) as exc:
        raise AppException("Google sign-in failed. Start again.", 400) from exc
    if (
        claims.get("nonce") != state.data["nonce"]
        or claims.get("email_verified") is not True
    ):
        raise AppException("Google identity could not be verified", 400)
    identity = await session.get(ExternalIdentity, (claims["sub"], "google"))
    user = (
        await session.get(User, identity.user_id)
        if identity
        else await service.get_user_by_email(session=session, email=claims["email"])
    )
    created = False
    agreement = terms.Agreement(
        terms_version=state.data.get("terms_version"),
        privacy_version=state.data.get("privacy_version"),
    )
    if user is None and identity is None:
        user = await _create_google_member(request, session, claims, agreement)
        created = True
    audit = RefusedSignInAudit(session, method="google")
    audit.user_id = user.id if user else None
    async with audit:
        closure = await closures.restorable(session, user)
        if not user or not (user.is_active or closure):
            raise AppException(NO_GOOGLE_ACCOUNT_DETAIL, 403)
        domain = claims["email"].rsplit("@", 1)[-1].lower()
        if claims["email"].lower() != user.email.lower():
            raise AppException(
                "Google email does not match this account. Verify the current email first.",
                403,
            )
        # A new account was already checked against the sign-up domain rule.
        # A linked identity is trusted without the hd rule; only an unlinked match by
        # address needs it.
        linked = identity is not None and identity.user_id == user.id
        if (
            not created
            and not linked
            and domain != "gmail.com"
            and claims.get("hd") != domain
        ):
            raise AppException(
                "Use verified email/password; Google must manage this email domain.",
                403,
            )
        if closure:
            raise closures.ClosedAccountError(closure)
    token = await issue(
        session,
        "google-login",
        user_id=user.id,
        data={
            "subject": claims["sub"],
            "email": user.email,
            # Recorded at google_finish, once any second factor has passed (#3419).
            "created": created,
            "terms_version": agreement.terms_version,
            "privacy_version": agreement.privacy_version,
        },
    )
    await session.commit()
    return GoogleChallengePublic(challenge=token, requires_totp=user.totp_enabled)


async def google_finish(
    request: Request, session: SessionDep, body: GoogleFinish
) -> SessionLoginResponse:
    challenge = await consume(session, body.challenge, "google-login")
    user = await session.get(User, challenge.user_id)
    audit = RefusedSignInAudit(session, method="google")
    audit.user_id = user.id if user else None
    async with audit:
        if not user or not user.is_active or user.email != challenge.data["email"]:
            raise AppException("Account unavailable", 403)
    # Google proved the mailbox: undo what an unproven registration was given
    # (password, authenticator, devices, sessions, identities), as an email code does.
    from src.auth import app_service

    # The authenticator comes first where it stays: the refusal below is saved.
    drop = await app_service.drops_authenticator(session, user)
    if user.totp_enabled and not drop:
        if await factor_lockout.is_locked(str(user.id)):
            raise AppException(
                "Account temporarily locked due to repeated failed logins", 429
            )
        if not await verify_factor(session, user, body.totp_code or ""):
            if body.totp_code:
                await record_factor_failure(session, user)
            await session.commit()
            raise AppException(
                "Invalid authenticator code. Start Google sign-in again.", 400
            )
        await factor_lockout.reset(str(user.id))
    await app_service._retire_unverified_password(
        session, user, drop_authenticator=drop
    )
    identity = await session.get(
        ExternalIdentity, (challenge.data["subject"], "google")
    )
    async with audit:
        if identity is not None and identity.user_id != user.id:
            raise AppException("Google account is already linked", 409)
    if identity is None:
        session.add(
            ExternalIdentity(
                subject=challenge.data["subject"], provider="google", user_id=user.id
            )
        )
    await app_service.mailbox_proved(session, user)
    await terms.record_given(
        session,
        user.id,
        terms.Agreement(
            challenge.data.get("terms_version"), challenge.data.get("privacy_version")
        ),
        created=bool(challenge.data.get("created")),
    )
    user_agent = request.headers.get("user-agent")
    ip_address = request_ip(request)
    new_device = remember_device(user, user_agent)
    session.add(user)
    await session.commit()
    db_session, session_token = await service.create_session(
        session=session,
        user=user,
        client_type="web",
        app_name="auth",
        user_agent=user_agent,
        ip_address=ip_address,
        enforce_approval=False,
        mfa_verified_at=utc_now() if user.totp_enabled else None,
    )
    await record_auth_event(
        session,
        user,
        GOOGLE_SIGN_IN,
        method="google",
        session_id=db_session.id,
        commit=True,
    )
    if new_device:
        schedule_new_sign_in_alert(
            email_to=user.email,
            user_id=user.id,
            device=new_device,
            ip_address=ip_address,
            signed_in_at=db_session.created_at,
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


async def account_security(
    *, session: AsyncSession, user: User, token: str | None = None
) -> AccountSecurityPublic:
    from src.auth import password_add
    from src.auth.models import Session as LoginSession

    identities = (
        (
            await session.execute(
                select(ExternalIdentity).where(
                    ExternalIdentity.user_id == user.id,
                    ExternalIdentity.provider == "google",
                )
            )
        )
        .scalars()
        .all()
    )
    sessions = (
        (
            await session.execute(
                select(LoginSession)
                .where(
                    LoginSession.user_id == user.id,
                    LoginSession.revoked_at.is_(None),
                    LoginSession.expires_at > utc_now(),
                )
                .order_by(LoginSession.last_used_at.desc())
            )
        )
        .scalars()
        .all()
    )
    # What this browser opened: with the sign-in that asks, or with an earlier one here.
    # "Sign out" ends all of these (``sessions.end_sign_in``), so the page keeps them
    # apart from other devices.
    here = session_id_of(token) if token else None
    this_sign_in = {
        row.signed_in_at or row.created_at for row in sessions if row.id == here
    }
    this_browser = {
        row.browser_id for row in sessions if row.id == here and row.browser_id
    }
    return AccountSecurityPublic(
        privileged_mfa_required=await service.holds_user_admin_key(session, user),
        privileged_mfa_enforced=auth_settings.AUTH_PRIVILEGED_MFA_MODE == "enforce",
        authenticator_storage_ready=bool(auth_settings.AUTH_TOTP_ENCRYPTION_KEYS),
        recovery_codes_remaining=len(user.mfa_recovery_hashes),
        email_verified=user.email_verified_at is not None,
        google_configured=bool(
            auth_settings.GOOGLE_CLIENT_ID
            and auth_settings.GOOGLE_CLIENT_SECRET.get_secret_value()
            and auth_settings.GOOGLE_REDIRECT_URI
        ),
        google_linked=bool(identities),
        password_changed_at=user.password_changed_at,
        has_password=has_usable_password(user),
        password_proof_fresh=token is not None
        and await password_add.proof_is_fresh(session, user, token),
        totp_enabled=user.totp_enabled,
        sessions=[
            SecuritySessionPublic(
                id=str(row.id),
                mfa_verified_at=row.mfa_verified_at,
                app_name=row.app_name,
                client_type=row.client_type,
                user_agent=row.user_agent,
                ip_address=row.ip_address,
                last_used_at=row.last_used_at,
                expires_at=row.expires_at,
                current_sign_in=(row.signed_in_at or row.created_at) in this_sign_in
                or row.browser_id in this_browser,
            )
            for row in sessions
        ],
    )
