"""App-scoped sign-in: email codes, password, Google and phone codes.

Every flow ends in ``_session_response``, which creates a session bound to one
app and mints an access token carrying that app's claim (ADR-0016).
"""

import asyncio
import base64
import hashlib
import html
import logging
import secrets
import uuid
from datetime import datetime, timedelta
from typing import Any, NoReturn, cast
from urllib.parse import urlencode

import httpx
import jwt
from sqlalchemy import ColumnElement, and_, delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.requests import Request

from src.auth import (
    app_connections,
    app_consent,
    closures,
    modern_service,
    otp,
    placeholders,
    service,
    terms,
    usernames,
)
from src.auth.account_security import (
    record_factor_failure,
    record_security,
    verify_factor,
)
from src.auth.app_schemas import (
    AccountAppPublic,
    AccountEmailCodeLink,
    AccountEmailCodeStart,
    AppConsentPublic,
    AppEmailCodeStart,
    AppEmailCodeVerify,
    AppHandoffCode,
    AppHandoffRedeem,
    AppHandoffStart,
    AppJoinResult,
    AppLeaveResult,
    AppPasswordLogin,
    AppPhoneCodeStart,
    AppPhoneCodeVerify,
    AppShelfPublic,
    ConnectionSource,
    ConsentFieldName,
    NewsletterConfirm,
    NewsletterConfirmed,
    NewsletterSubscribe,
)
from src.auth.apps import (
    AppDefinition,
    all_apps,
    authenticator_required_error,
    fresh_login_required_error,
    is_registered,
    registered_apps,
    require_method,
)
from src.auth.audit_events import (
    GOOGLE_SIGN_IN,
    HANDOFF_SIGN_IN,
    PASSWORD_SIGN_IN,
    RefusedSignInAudit,
    record_auth_event,
    record_failed_sign_in,
)
from src.auth.config import auth_settings
from src.auth.devices import remember_device, schedule_new_sign_in_alert
from src.auth.email_verification import is_admin_activated
from src.auth.lockout import (
    email_code_cooldown,
    email_code_ip_limit,
    email_code_send_limit,
    factor_lockout,
    login_lockout,
    normalised_address,
    record_sign_in_failure,
    reset_sign_in,
    sign_in_locked,
)
from src.auth.models import AppConnection, Role, User, UserRoleLink
from src.auth.models import Session as LoginSession
from src.auth.modern_models import AuthChallenge, ExternalIdentity
from src.auth.modern_schemas import (
    GoogleChallengePublic,
    GoogleComplete,
    GoogleFinish,
    GoogleStart,
    GoogleStartPublic,
)
from src.auth.schemas import SessionLoginResponse, SessionPublic, SessionUserPublic
from src.auth.second_factor import passkey_counts
from src.auth.session_policy import SessionLifetimeError, absolute_end, session_policy
from src.auth.sessions import last_work, revoke_user_app_sessions
from src.auth.utils import get_password_hash_async
from src.email import run_send, send_email
from src.email_config import email_settings
from src.exceptions import AppException
from src.models import Message
from src.rate_limit import request_ip, sign_in_address
from src.utils.datetime import utc_now

logger = logging.getLogger(__name__)

CODE_TTL_MINUTES = 10
#: The Continue link of a code email: its own challenge row, bound to the code's.
LINK_PURPOSE = "code-link"
#: The newsletter confirmation mail of the website box: it confirms the list only.
NEWSLETTER_PURPOSE = "newsletter-confirm"
NEWSLETTER_LINK_HOURS = 24
#: The mailing list the sign-in newsletter box joins (``subscriptions``).
NEWSLETTER_LIST_KEY = "barrels"
MAX_CODE_ATTEMPTS = 5
NEWSLETTER_CHECK_EMAIL = "Check your email: we sent you a link and a code."
GENERIC_SENT = "If that address can sign in here, we've sent a 6-digit code."
GENERIC_PHONE_SENT = (
    "If that number is linked to an account, we've sent a 6-digit code."
)


def new_code() -> str:
    """Six random digits. Patched in tests to read the code back."""
    return f"{secrets.randbelow(1_000_000):06d}"


def _challenge_key(purpose: str, target: str) -> str:
    """One outstanding code per purpose and address/number, user or not."""
    return modern_service.digest(f"{purpose}:{target.lower()}")


def sign_up_code_keys(email: str) -> list[str]:
    """The keys of the emailed sign-in and sign-up codes of one address, for every app.

    A code row holds no address, only this key, and (for an address with no account) the
    names typed at sign-up; account deletion finds the rows by it."""
    return [_challenge_key(f"code:{app.key}", email) for app in all_apps()]


def _code_hash(target: str, code: str) -> str:
    return modern_service.digest(f"{target.lower()}:{code}")


async def _issue_code(
    session: AsyncSession,
    *,
    purpose: str,
    target: str,
    user_id: uuid.UUID | None = None,
    extra: dict[str, Any] | None = None,
) -> str:
    """Replace any outstanding code for this purpose and target with a new one."""
    key = _challenge_key(purpose, target)
    await session.execute(delete(AuthChallenge).where(AuthChallenge.token_hash == key))
    code = new_code()
    session.add(
        AuthChallenge(
            token_hash=key,
            purpose=purpose,
            user_id=user_id,
            expires_at=utc_now() + timedelta(minutes=CODE_TTL_MINUTES),
            data={"code": _code_hash(target, code), "attempts": 0, **(extra or {})},
        )
    )
    await session.flush()
    return code


async def _verify_code(
    session: AsyncSession, *, purpose: str, target: str, code: str, consume: bool = True
) -> AuthChallenge:
    """Single-use, expiring, and locked after MAX_CODE_ATTEMPTS wrong guesses."""
    await modern_service.lock_challenge_account(
        session, _challenge_key(purpose, target)
    )
    challenge = (
        await session.execute(
            select(AuthChallenge)
            .where(
                AuthChallenge.token_hash == _challenge_key(purpose, target),
                AuthChallenge.purpose == purpose,
            )
            .with_for_update()
        )
    ).scalar_one_or_none()
    invalid = AppException("That code is wrong or has expired. Request a new one.", 400)
    if challenge is None or challenge.expires_at < utc_now():
        raise invalid
    if not secrets.compare_digest(
        str(challenge.data.get("code", "")), _code_hash(target, code)
    ):
        attempts = int(challenge.data.get("attempts", 0)) + 1
        if attempts >= MAX_CODE_ATTEMPTS:
            await session.delete(challenge)
        else:
            challenge.data = {**challenge.data, "attempts": attempts}
            session.add(challenge)
        await session.commit()
        raise invalid
    if consume:
        await session.delete(challenge)
        await session.flush()
    return challenge


async def _has_live_challenge(session: AsyncSession, purpose: str, target: str) -> bool:
    challenge = await session.scalar(
        select(AuthChallenge).where(
            AuthChallenge.token_hash == _challenge_key(purpose, target),
            AuthChallenge.purpose == purpose,
            AuthChallenge.expires_at > utc_now(),
        )
    )
    return challenge is not None


async def _verify_sign_in_code(
    session: AsyncSession, app: AppDefinition, email: str, code: str
) -> AuthChallenge:
    """``_verify_code`` for an emailed sign-in code; a refused code is audited (#2916)."""
    purpose = f"code:{app.key}"
    # Only a refusal against a code that was really sent is audited: a guess at an
    # address nobody asked a code for writes nothing, so it cannot flood the trail.
    live = await _has_live_challenge(session, purpose, email)
    try:
        return await _verify_code(
            session, purpose=purpose, target=email, code=code, consume=False
        )
    except AppException:
        if live:
            await record_failed_sign_in(
                session, email, method="email_code", app=app.key
            )
        raise


async def _account_by_email(session: AsyncSession, email: str) -> User | None:
    """The account for an address, whatever its letter case."""
    user: User | None = await session.scalar(
        select(User)
        .where(func.lower(User.email) == email.lower())
        # Addresses are unique ignoring case (#4008): at most one row matches.
        .order_by(User.id)
        .limit(1)
    )
    return user


async def _unique_username(session: AsyncSession, email: str) -> str:
    """A starting name that already follows the username format (#2680): the person
    chooses their own later, once, on the account page."""
    base = "".join(ch for ch in email.split("@", 1)[0].lower() if ch.isalnum())[:20]
    if not base or not base[0].isalpha() or usernames.is_reserved(base):
        base = "member"
    for _ in range(5):
        candidate = f"{base}_{secrets.token_hex(3)}"
        unavailable = await usernames.unavailable_names(
            session, {candidate}, user_id=uuid.uuid4(), now=utc_now()
        )
        if not unavailable and not usernames.is_reserved(candidate):
            return candidate
    return f"member_{uuid.uuid4().hex[:12]}"


async def _create_member(
    session: AsyncSession, *, email: str, first_name: str | None, last_name: str | None
) -> User:
    """A self-service account: no staff approval, no password until set."""
    placeholders.require_usable_identity(email=email, username=None)
    from src.auth import modern_service
    from src.notifications import service as notifications

    if await notifications.is_suppressed(
        session=session, email=email
    ) or await modern_service._address_is_erased(session, email):
        raise AppException("This address cannot be used for a new account", 409)
    user = User(
        email=email,
        username=await _unique_username(session, email),
        first_name=(first_name or "").strip() or email.split("@", 1)[0][:100],
        last_name=(last_name or "").strip() or "",
        hashed_password=await get_password_hash_async(secrets.token_urlsafe(32)),
        password_setup_pending=True,
        # Staff approval semantics: residents never pass the staff portal gate.
        registration_pending=True,
        email_verification_required=True,
        is_active=True,
        is_superuser=False,
    )
    session.add(user)
    await session.flush()
    return user


#: ``AppConnection.source`` values (ADR-0072 decision 1). ``invite`` is reserved for
#: organisation invitations and is not written yet.
CONNECTION_SIGN_IN = "sign_in"
CONNECTION_STORE = "store"
CONNECTION_ACCOUNT = "account"


def _self_service(app: AppDefinition) -> bool:
    """Apps people join and leave themselves, as opposed to staff-granted ones."""
    return app.scope == "app" and app.self_signup


async def _connect(
    session: AsyncSession, user: User, app: AppDefinition, source: str
) -> None:
    """Open a connection for a self-service app unless one is already open.

    ``ON CONFLICT`` on the partial unique index makes this race-free. Does not
    commit: the caller writes the role link and this row in one transaction.
    """
    if not _self_service(app):
        return
    await app_connections.open_connection(
        session, user_id=user.id, app_key=app.key, source=source
    )


async def ensure_member(
    session: AsyncSession,
    user: User,
    app: AppDefinition,
    *,
    auto_grant: bool = False,
    source: str | None = None,
) -> None:
    """Grant the app's default role on first sign-in when self sign-up is open.

    ``auto_grant`` marks a grant that replaces a skipped Join prompt (the app has
    ``join_prompt`` off). Only a newly created link is audited, in the same commit.
    The connection record (ADR-0072) is opened in that same commit, with ``source``
    (the account app defaults to ``account``, any other sign-in to ``sign_in``).
    """
    connection_source = source or (
        CONNECTION_ACCOUNT if app.key == ACCOUNT_APP_KEY else CONNECTION_SIGN_IN
    )
    if await service.is_eligible_for_app(session=session, user=user, app_key=app.key):
        # Organisation or staff access alone is not a connection: only a person who
        # holds this app's default-role link is connected to it (ADR-0072).
        role_id = await session.scalar(
            select(Role.id).where(Role.name == app.default_role)
        )
        link = (
            None
            if role_id is None
            else await session.get(UserRoleLink, (user.id, role_id))
        )
        if link is not None:
            await _connect(session, user, app, connection_source)
        await session.commit()
        return
    if not app.self_signup:
        raise AppException("Ask the team to give you access to this app.", 403)
    role_id = await session.scalar(select(Role.id).where(Role.name == app.default_role))
    if role_id is None:
        raise AppException("App roles are not seeded yet", 503)
    exists = await session.get(UserRoleLink, (user.id, role_id))
    if exists is None:
        session.add(UserRoleLink(user_id=user.id, role_id=role_id))
        if auto_grant:
            await _record_auto_grant(session, user, app)
    await _connect(session, user, app, connection_source)
    await session.commit()


async def _record_auto_grant(
    session: AsyncSession, user: User, app: AppDefinition
) -> None:
    """Audit row for a default role granted without a Join prompt. Ids and keys only."""
    from src.audit import service as audit

    audit.set_actor(session, user.id)
    await audit.record_change(
        session,
        entity_type="account",
        entity_id=str(user.id),
        record_type="account_membership",
        record_id=str(user.id),
        action="role_auto_grant",
        changes={"app": (None, app.key), "role": (None, app.default_role)},
    )


def _may_self_grant(user: User) -> bool:
    """Whether a skipped Join prompt may grant the default role at all.

    The same account gates as ``is_eligible_for_app``. Ended employment does not
    refuse it: the account app's role outlives employment (ADR-0057, #2361), so the
    grant is effective for a former employee too. A refused person gets the usual
    403 with no link and no audit row.
    """
    return user.is_active and not (
        user.password_setup_pending and user.email_verified_at is None
    )


async def _session_response(
    request: Request,
    session: AsyncSession,
    user: User,
    app: AppDefinition,
    *,
    mfa_verified_at: datetime | None = None,
    mfa_source_session: LoginSession | None = None,
    email_code_verified_at: datetime | None = None,
    signed_in_at: datetime | None = None,
    audit_action: str | None = None,
) -> SessionLoginResponse:
    # Staff apps (ADR-0017) keep the staff gate and mint ordinary staff tokens.
    staff = app.scope == "staff"
    eligible = (
        service.is_staff_eligible(user, superuser_only=app.superuser_only)
        and await app.admits(session=session, user=user)
        if staff
        else await service.is_eligible_for_app(
            session=session, user=user, app_key=app.key
        )
    )
    if not eligible:
        raise AppException("This account can't sign in to this app.", 403)
    # Every method reaches a session here (handoff included), so this is the backstop.
    await _require_app_authenticator(session, app, user)
    if (
        app.authenticator_required_of(user)
        and not user.totp_enabled
        and mfa_verified_at is None
        and (mfa_source_session is None or mfa_source_session.mfa_verified_at is None)
    ):
        # Only a passkey holder reaches here without an authenticator app, and a code
        # sign-in cannot carry the passkey stamp: send them to the account session.
        raise authenticator_required_error(app, verify_again=True)
    user_agent = request.headers.get("user-agent")
    ip_address = request_ip(request)
    new_device = remember_device(user, user_agent)
    db_session, session_token = await service.create_session(
        session=session,
        user=user,
        client_type="web",
        app_name=app.key,
        user_agent=user_agent,
        ip_address=ip_address,
        enforce_approval=staff and not (app.superuser_only and user.is_superuser),
        mfa_verified_at=mfa_verified_at,
        mfa_source_session=mfa_source_session,
        email_code_verified_at=email_code_verified_at,
        signed_in_at=signed_in_at,
    )
    if staff or app.key == "cms":
        from src.auth.privileged_mfa import require_privileged_mfa

        await require_privileged_mfa(
            session,
            user,
            login_session=db_session,
            app_key="cms" if app.key == "cms" else None,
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
        app=None if staff else app.key,
        db_session=db_session,
    )
    if audit_action is not None:
        # Google and the handoff say how the person got in (#3139); the other methods
        # write their own row.
        await record_auth_event(
            session,
            user,
            audit_action,
            method="google" if audit_action == GOOGLE_SIGN_IN else "handoff",
            app=app.key,
            session_id=db_session.id,
            commit=True,
        )
    return SessionLoginResponse(
        access_token=access_token,
        access_token_expires_at=expires,
        session_token=session_token,
        session_expires_at=db_session.expires_at,
        session=SessionPublic.model_validate(db_session, from_attributes=True),
        # A self-service app reads only what the person let it (ADR-0072, #2541).
        user=await app_consent.session_user(session, user, app.key),
    )


async def _require_totp(
    session: AsyncSession,
    user: User,
    totp_code: str | None,
    *,
    password_lock: bool = True,
) -> None:
    """``password_lock=False``: wrong passwords, which any stranger can type, do not
    stop this check. Wrong authenticator codes always do."""
    if not user.totp_enabled:
        return
    if (
        password_lock and await login_lockout.is_locked(user.email)
    ) or await factor_lockout.is_locked(str(user.id)):
        raise AppException(
            "Account temporarily locked due to repeated failed logins", 429
        )
    if not await verify_factor(session, user, totp_code or ""):
        if totp_code:
            await record_factor_failure(session, user)
        await session.commit()
        raise AppException("Two-factor authentication code required or invalid", 400)
    await factor_lockout.reset(str(user.id))


async def _require_app_authenticator(
    session: AsyncSession, app: AppDefinition, user: User
) -> None:
    """Refuse a person with no enrolled authenticator, for an app that requires one.

    Called after the proof of identity (code, password, Google or handoff) and before
    any role is granted or session is created. The refusal is the same for every
    method, so it reveals nothing the proof has not already shown.
    """
    if (
        app.authenticator_required_of(user)
        and not user.totp_enabled
        # A passkey stands in for the app for privileged staff who are not superusers
        # (ADR-0082 decision 6).
        and not await passkey_counts(session, user)
    ):
        raise authenticator_required_error(app)


# --- Email one-time code (passwordless sign-in and sign-up) --------------------


# Code emails in flight. Held here so the tasks are not garbage collected.
_pending_code_emails: set[asyncio.Task[None]] = set()


def _schedule_code_email(
    *,
    email: str,
    app_label: str,
    code: str,
    subject: str = "Your sign-in code",
    link: str | None = None,
) -> None:
    task = asyncio.get_running_loop().create_task(
        _deliver_code_email(
            email=email, app_label=app_label, code=code, subject=subject, link=link
        )
    )
    _pending_code_emails.add(task)
    task.add_done_callback(_pending_code_emails.discard)


async def _deliver_code_email(
    *,
    email: str,
    app_label: str,
    code: str,
    subject: str = "Your sign-in code",
    link: str | None = None,
) -> None:
    link_html = (
        f'<p><a href="{html.escape(link, quote=True)}" style="display:inline-block;'
        "padding:12px 20px;background:#0b2a5b;color:#ffffff;border-radius:8px;"
        'text-decoration:none;font-weight:600">Continue</a></p>'
        "<p>Tap Continue on the device where you started signing in, or type the "
        "code there. Either one works once.</p>"
        if link
        else ""
    )
    try:
        await run_send(
            send_email,
            kind="requested",
            email_to=email,
            subject=subject,
            html_content=(
                f"<p>Your {app_label} code is</p>"
                f'<p style="font-size:28px;font-weight:700;letter-spacing:4px">{code}</p>'
                f"{link_html}"
                f"<p>It expires in {CODE_TTL_MINUTES} minutes. If you didn't ask for it, ignore this email.</p>"
            ),
        )
    except Exception as exc:
        # The reply already went out; the person can ask for a new code.
        # Only the class: the message or traceback could carry the address.
        logger.warning(
            "Sign-in code email could not be sent",
            extra={"error_type": type(exc).__name__},
        )


async def _never_proved(session: AsyncSession, user: User) -> bool:
    """A self-registered account whose mailbox nobody has proved yet."""
    if user.email_verified_at is not None or not user.registration_pending:
        return False
    return not await is_admin_activated(session, user)


async def drops_authenticator(session: AsyncSession, user: User) -> bool:
    """Whether the first proof of the mailbox clears the authenticator: a stranger may
    have set it. Not one that a closing kept for its owner (#5140)."""
    return await _never_proved(session, user) and not await closures.authenticator_kept(
        session, user
    )


def clear_authenticator(user: User) -> None:
    user.totp_enabled = False
    user.totp_secret = None
    user.mfa_recovery_hashes = []


async def _second_step_then_retire(
    session: AsyncSession, user: User, totp_code: str | None
) -> None:
    """The authenticator first, where it stays: a missing or wrong code is saved as a
    failure, and must not save the clean-up with it."""
    drop = await drops_authenticator(session, user)
    if not drop:
        await _require_totp(session, user, totp_code)
    await _retire_unverified_password(session, user, drop_authenticator=drop)


async def mailbox_proved(session: AsyncSession, user: User) -> None:
    """The person has proved this address. It ends what a closing kept for it."""
    user.email_verified_at = utc_now()
    session.add(user)
    await closures.forget_kept_authenticator(session, user.id)


async def _retire_unverified_password(
    session: AsyncSession, user: User, *, drop_authenticator: bool
) -> None:
    """Undo whatever an unproven mailbox was given before the owner proved it.

    The old public sign-up let anyone register someone else's address with their
    own password, and that account could also enrol an authenticator, link a
    Google identity, remember devices and issue API keys. On the first verified
    code, for a self-registered account that was never verified, this clears all
    of it, revokes every session and leaves the account needing a password through
    a verified flow. Only self-registered accounts (registration_pending) qualify:
    administrator-created accounts (create_user, seeds, staff onboarding) keep
    their passwords, and admin-activated accounts are exempt. The caller decided about
    the authenticator (``drops_authenticator``) before it asked for a code of it.
    """
    if not await _never_proved(session, user):
        return
    user.hashed_password = await get_password_hash_async(secrets.token_urlsafe(32))
    user.password_setup_pending = True
    if drop_authenticator:
        clear_authenticator(user)
    await revoke_access_material(session, user)
    await record_security(session, user, "pw_retired")


async def revoke_access_material(session: AsyncSession, user: User) -> None:
    """Revoke what an account can sign in with besides its password and authenticator.

    Clears remembered devices, deletes every session and Google (external) identity,
    and revokes the API keys the account created. Shared by the squatting retirement
    and by sign-in setup confirmation (#984). Callers decide about the password,
    the authenticator and the recovery codes; this helper leaves them alone.

    Lock order for every auth path: account, then credential, then session. The
    account lock comes first here (a no-op when the caller holds it), so a passkey
    ceremony that locks the account before the credential and session cannot
    deadlock with this delete (#3357).
    """
    await session.execute(select(User.id).where(User.id == user.id).with_for_update())
    user.known_device_keys = []
    await session.execute(delete(LoginSession).where(LoginSession.user_id == user.id))
    await session.execute(
        delete(ExternalIdentity).where(ExternalIdentity.user_id == user.id)
    )
    # Passkeys too (ADR-0082): their rows go, and the sessions above go with them.
    from src.auth.passkeys.service import delete_for_user

    await delete_for_user(session, user.id)
    from src.organisations.models import ApiKey

    await session.execute(
        update(ApiKey)
        .where(ApiKey.created_by_user_id == user.id, ApiKey.revoked_at.is_(None))
        .values(revoked_at=utc_now())
    )


async def _code_request_allowed(client_ip: str | None, mailbox_key: str) -> bool:
    """Limits for a code request, in the order that keeps them honest.

    The per-mailbox cooldown runs first, so requests it ignores do not use up
    the hourly cap. Each check counts with one atomic INCR.
    """
    if client_ip is not None and not await email_code_ip_limit.allow(client_ip):
        return False
    if not await email_code_cooldown.allow(mailbox_key):
        return False
    return await email_code_send_limit.allow(mailbox_key)


class OwnPagesSignInRetiredError(AppException):
    """410: a phone app's own email-code sign-in was removed (ADR-0086 step 5)."""

    def __init__(self) -> None:
        super().__init__(
            "This sign-in has moved. Update the app and sign in with your Barrels account.",
            410,
        )


def _require_own_pages_sign_in(app: AppDefinition) -> None:
    """Refuse a phone app's own email-code routes once the setting is off.

    Public clients now sign in through the handoff (ADR-0086). Checked before the
    method, the limits and the code store, so a refused call sends no mail, spends no
    code and never says whether an address exists. Confidential apps are untouched.
    """
    if app.public_client and not auth_settings.PUBLIC_CLIENT_EMAIL_CODE_ENABLED:
        raise OwnPagesSignInRetiredError()


async def email_code_start(
    *,
    session: AsyncSession,
    app: AppDefinition,
    body: AppEmailCodeStart,
    client_ip: str | None = None,
    agreement: terms.Agreement | None = None,
    newsletter: bool = False,
    browser_nonce: str | None = None,
    link: bool = False,
) -> Message:
    """Send a code. New addresses get an account only after verifying it.

    ``link`` adds a Continue link to the mail (#3976): bound to the browser that holds
    ``browser_nonce``; with no nonce there is no link. ``newsletter`` confirms the ``barrels`` list at verify."""
    _require_own_pages_sign_in(app)
    require_method(app, "email_code")
    email = str(body.email).lower()
    # Past any limit the reply is the same generic one as for an unknown address,
    # and nothing is issued or sent, so the reply never reveals anything.
    if not await _code_request_allowed(client_ip, normalised_address(email)):
        return Message(message=GENERIC_SENT)
    user = await _account_by_email(session, email)
    if user is None and not app.self_signup:
        return Message(message=GENERIC_SENT)
    if user is not None and not user.is_active:
        from src.auth import closed_accounts

        await closed_accounts.answer_sign_in_request(session, user)
        return Message(message=GENERIC_SENT)
    link_token = secrets.token_urlsafe(48) if link else None
    code = await _issue_code(
        session,
        purpose=f"code:{app.key}",
        target=email,
        user_id=user.id if user else None,
        extra={
            "newsletter": newsletter,
            **(
                {"browser_hash": modern_service.digest(browser_nonce)}
                if browser_nonce
                else {}
            ),
            **(
                {"link_token_hash": modern_service.digest(link_token)}
                if link_token
                else {}
            ),
            "first_name": (body.first_name or "").strip()[:100],
            "last_name": (body.last_name or "").strip()[:100],
            # What the person agreed to on the button (#3419); read again when the
            # code creates the account.
            **(
                {
                    "terms_version": (agreement.terms_version or "")
                    if agreement.is_given()
                    else "",
                    "privacy_version": (agreement.privacy_version or "")
                    if agreement.is_given()
                    else "",
                }
                if agreement
                else {}
            ),
        },
    )
    if link_token:
        session.add(
            AuthChallenge(
                token_hash=modern_service.digest(link_token),
                purpose=LINK_PURPOSE,
                user_id=None,
                expires_at=utc_now() + timedelta(minutes=CODE_TTL_MINUTES),
                data={
                    "email": email,
                    "code_key": _challenge_key(f"code:{app.key}", email),
                },
            )
        )
    await session.commit()
    if email_settings.EMAILS_ENABLED:
        # Sent in the background so the reply never waits on the mail provider.
        # The subject starts with the code so a mail app can offer "Copy code"
        # (owner decision, 26 Nov 2026). It is never logged: see send_email.
        _schedule_code_email(
            email=email,
            app_label=app.label,
            code=code,
            subject=f"{code} is your Barrels code",
            link=(
                f"{auth_settings.AUTH_FRONTEND_URL.rstrip('/')}/code/link"
                f"?{urlencode({'token': link_token})}"
                if link_token
                else None
            ),
        )
    elif auth_settings.ENVIRONMENT == "local":
        logger.warning("Email code for %s (%s): %s", email, app.key, code)
    return Message(message=GENERIC_SENT)


async def email_code_verify(
    *,
    request: Request,
    session: AsyncSession,
    app: AppDefinition,
    body: AppEmailCodeVerify,
) -> SessionLoginResponse:
    _require_own_pages_sign_in(app)
    require_method(app, "email_code")
    email = str(body.email).lower()
    challenge = await _verify_sign_in_code(session, app, email, body.code)
    agreement = terms.Agreement(
        challenge.data.get("terms_version") or None,
        challenge.data.get("privacy_version") or None,
    )
    created = False
    user = await _account_by_email(session, email)
    if user is None:
        if not app.self_signup:
            raise AppException("Ask the team to give you access to this app.", 403)
        # A new address has no authenticator yet. Refusing here, before the account
        # exists and before the code is spent, keeps a refused sign-in from leaving
        # an account or a used code behind (ADR-0061).
        if app.require_authenticator:
            raise authenticator_required_error(app)
        user = await _create_member(
            session,
            email=email,
            first_name=challenge.data.get("first_name") or None,
            last_name=challenge.data.get("last_name") or None,
        )
        created = True
    if not user.is_active:
        raise AppException("That code is wrong or has expired. Request a new one.", 400)
    await _second_step_then_retire(session, user, body.totp_code)
    # Only now is the sign-in complete (second factor passed): record the agreement
    # the form sent, if any (#3444). Same helper as the account's own sign-up.
    await terms.record_given(session, user.id, agreement, created=created)
    await session.delete(challenge)
    if user.email_verified_at is None:
        await mailbox_proved(session, user)
    await record_security(session, user, "code_sign_in")
    await session.commit()
    await _require_app_authenticator(session, app, user)
    await ensure_member(session, user, app)
    return await _session_response(
        request,
        session,
        user,
        app,
        mfa_verified_at=utc_now() if user.totp_enabled else None,
        email_code_verified_at=utc_now(),
    )


# --- Email and password -------------------------------------------------------


async def password_login(
    *,
    request: Request,
    session: AsyncSession,
    app: AppDefinition,
    body: AppPasswordLogin,
) -> SessionLoginResponse:
    require_method(app, "password")
    email = str(body.email).lower()
    address = sign_in_address(request)
    if await sign_in_locked(email, address):
        raise AppException(
            "Account temporarily locked due to repeated failed logins", 429
        )
    user = await service.authenticate(
        session=session, email=email, password=body.password
    )
    if user is None or user.password_setup_pending:
        locked = await record_sign_in_failure(email, address)
        await record_failed_sign_in(
            session, email, method="password", locked=locked, app=app.key
        )
        raise AppException("Incorrect email or password", 400)
    await closures.refuse_if_closed(session, user)
    await _require_totp(session, user, body.totp_code)
    await _require_app_authenticator(session, app, user)
    await reset_sign_in(email, address)
    # Same rule as the handoff (#4047): no app session, and no app role, before the
    # current Terms and Privacy Notice are agreed.
    await _require_current_terms(session, app, user)
    await ensure_member(session, user, app)
    await record_auth_event(
        session, user, PASSWORD_SIGN_IN, method="password", app=app.key
    )
    return await _session_response(
        request,
        session,
        user,
        app,
        mfa_verified_at=utc_now() if user.totp_enabled else None,
    )


# --- Google -------------------------------------------------------------------


async def google_start(
    *, session: AsyncSession, app: AppDefinition, body: GoogleStart
) -> GoogleStartPublic:
    require_method(app, "google")
    nonce, verifier = secrets.token_urlsafe(32), secrets.token_urlsafe(48)
    state = await modern_service.issue(
        session,
        f"g:{app.key}",
        data={"binding": body.browser_binding, "nonce": nonce, "verifier": verifier},
        minutes=10,
    )
    await session.commit()
    params = {
        "client_id": auth_settings.GOOGLE_CLIENT_ID,
        "redirect_uri": app.google_redirect_uri,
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


async def google_complete(
    *, session: AsyncSession, app: AppDefinition, body: GoogleComplete
) -> GoogleChallengePublic:
    require_method(app, "google")
    state = await modern_service.consume(session, body.state, f"g:{app.key}")
    if not secrets.compare_digest(state.data["binding"], body.browser_binding):
        raise AppException("Google sign-in browser mismatch", 400)
    await session.commit()
    try:
        claims = await modern_service.google_claims(
            body.code, state.data["verifier"], redirect_uri=app.google_redirect_uri
        )
    except (httpx.HTTPError, jwt.PyJWTError, KeyError, ValueError) as exc:
        raise AppException("Google sign-in failed. Start again.", 400) from exc
    if (
        claims.get("nonce") != state.data["nonce"]
        or claims.get("email_verified") is not True
    ):
        raise AppException("Google identity could not be verified", 400)
    email = str(claims["email"]).lower()
    domain = email.rsplit("@", 1)[-1]
    # Only trust Google for addresses Google actually manages.
    if domain != "gmail.com" and claims.get("hd") != domain:
        raise AppException("Use an email code for this address instead.", 403)
    identity = await session.get(ExternalIdentity, (claims["sub"], "google"))
    user = (
        await session.get(User, identity.user_id)
        if identity
        else await service.get_user_by_email(session=session, email=email)
    )
    if user is None:
        if not app.self_signup:
            raise AppException("Ask the team to give you access to this app.", 403)
        user = await _create_member(
            session,
            email=email,
            first_name=claims.get("given_name"),
            last_name=claims.get("family_name"),
        )
    async with RefusedSignInAudit(session, method="google", app=app.key) as audit:
        audit.user_id = user.id
        if user.email.lower() == email:
            await closures.refuse_if_closed(session, user)
        if not user.is_active or user.email.lower() != email:
            raise AppException("This Google account can't sign in here.", 403)
    token = await modern_service.issue(
        session,
        f"gl:{app.key}",
        user_id=user.id,
        data={"subject": claims["sub"], "email": user.email},
    )
    await session.commit()
    return GoogleChallengePublic(challenge=token, requires_totp=user.totp_enabled)


async def google_finish(
    *, request: Request, session: AsyncSession, app: AppDefinition, body: GoogleFinish
) -> SessionLoginResponse:
    require_method(app, "google")
    challenge = await modern_service.consume(session, body.challenge, f"gl:{app.key}")
    user = await session.get(User, challenge.user_id)
    audit = RefusedSignInAudit(session, method="google", app=app.key)
    audit.user_id = user.id if user else None
    async with audit:
        if user is None or not user.is_active or user.email != challenge.data["email"]:
            raise AppException("Account unavailable", 403)
    # Google proved the mailbox: retire what an unproven registration was given
    # before an authenticator that a stranger may have set is demanded, as an email
    # code does. A wrong code is audited as a factor failure by `_require_totp`; the
    # refusals around it are audited here.
    await _second_step_then_retire(session, user, body.totp_code)
    async with audit:
        await _require_app_authenticator(session, app, user)
        # Same rule as the handoff (#4047), before the Google identity is linked.
        await _require_current_terms(session, app, user)
        identity = await session.get(
            ExternalIdentity, (challenge.data["subject"], "google")
        )
        if identity is not None and identity.user_id != user.id:
            raise AppException("Google account is already linked", 409)
    if identity is None:
        session.add(
            ExternalIdentity(
                subject=challenge.data["subject"], provider="google", user_id=user.id
            )
        )
    if user.email_verified_at is None:
        await mailbox_proved(session, user)
    await session.commit()
    async with audit:
        await ensure_member(session, user, app)
        return await _session_response(
            request,
            session,
            user,
            app,
            mfa_verified_at=utc_now() if user.totp_enabled else None,
            audit_action=GOOGLE_SIGN_IN,
        )


# --- Phone and WhatsApp (linked accounts only; off until a provider is chosen) --


async def phone_code_start(
    *, session: AsyncSession, app: AppDefinition, body: AppPhoneCodeStart
) -> Message:
    require_method(app, "phone")
    user = await session.scalar(
        select(User).where(
            User.phone_e164 == body.phone, User.phone_verified_at.is_not(None)
        )
    )
    if user is None or not user.is_active:
        return Message(message=GENERIC_PHONE_SENT)
    code = await _issue_code(
        session, purpose=f"phone:{app.key}", target=body.phone, user_id=user.id
    )
    await session.commit()
    otp.send_code(phone=body.phone, channel=body.channel, code=code)
    return Message(message=GENERIC_PHONE_SENT)


async def phone_code_verify(
    *,
    request: Request,
    session: AsyncSession,
    app: AppDefinition,
    body: AppPhoneCodeVerify,
) -> SessionLoginResponse:
    require_method(app, "phone")
    user = await session.scalar(select(User).where(User.phone_e164 == body.phone))
    if user is None or not user.is_active:
        raise AppException("That code is wrong or has expired. Request a new one.", 400)
    challenge = await _verify_code(
        session,
        purpose=f"phone:{app.key}",
        target=body.phone,
        code=body.code,
        consume=False,
    )
    await _require_totp(session, user, body.totp_code)
    await _require_app_authenticator(session, app, user)
    # Same rule as the handoff (#4047), before the code is spent.
    await _require_current_terms(session, app, user)
    await session.delete(challenge)
    await session.commit()
    await ensure_member(session, user, app)
    return await _session_response(
        request,
        session,
        user,
        app,
        mfa_verified_at=utc_now() if user.totp_enabled else None,
    )


async def phone_link_start(
    *, session: AsyncSession, app: AppDefinition, user: User, body: AppPhoneCodeStart
) -> Message:
    require_method(app, "phone")
    owner = await session.scalar(select(User.id).where(User.phone_e164 == body.phone))
    if owner is not None and owner != user.id:
        # Don't reveal which numbers are registered.
        return Message(message="We've sent a 6-digit code to that number.")
    # Keyed by user as well, so two members can't race for the same number.
    code = await _issue_code(
        session,
        purpose=f"plink:{app.key}",
        target=f"{user.id}:{body.phone}",
        user_id=user.id,
    )
    await session.commit()
    otp.send_code(phone=body.phone, channel=body.channel, code=code)
    return Message(message="We've sent a 6-digit code to that number.")


async def phone_link_verify(
    *, session: AsyncSession, app: AppDefinition, user: User, body: AppPhoneCodeVerify
) -> Message:
    require_method(app, "phone")
    await _verify_code(
        session,
        purpose=f"plink:{app.key}",
        target=f"{user.id}:{body.phone}",
        code=body.code,
    )
    owner = await session.scalar(select(User.id).where(User.phone_e164 == body.phone))
    if owner is not None and owner != user.id:
        raise AppException("That number is linked to another account.", 409)
    user.phone_e164 = body.phone
    user.phone_verified_at = utc_now()
    session.add(user)
    await session.commit()
    return Message(message="Phone number linked. You can now sign in with a code.")


# --- Single sign-on handoff from auth.barrels.gd (ADR-0017) -------------------

HANDOFF_PURPOSE = "app_handoff"
HANDOFF_TTL_MINUTES = 1
HANDOFF_EXPIRED = "That sign-in link expired or was already used. Try again."


def _require_sso(app: AppDefinition) -> None:
    if app.sso:
        return
    if app.key == "hr":
        raise AppException("Barrels HR sign-in is not configured", 503)
    raise AppException("This app doesn't accept single sign-on", 404)


#: The account app's own key (ADR-0057): account.barrels.gd manages the person's account.
ACCOUNT_APP_KEY = "account"


async def _account_session_user(
    session: AsyncSession, session_token: str, *, allow_account_app: bool = False
) -> tuple[LoginSession, User]:
    """The live session and its user, for the account page's own calls.

    The auth.barrels.gd session always counts. With ``allow_account_app`` the
    account app's own session counts too (ADR-0057), so account.barrels.gd can
    list, join and leave apps. Every other registered app's session is refused,
    and so is an inactive user. Handoffs never pass ``allow_account_app``: no app
    session may mint access to another app.
    """
    account = await service.get_active_session_by_secret(
        session=session, session_secret=session_token
    )
    if account is None:
        raise AppException("Sign in again", 401)
    if is_registered(account.app_name) and not (
        allow_account_app and account.app_name == ACCOUNT_APP_KEY
    ):
        raise AppException("Sign in again", 401)
    user = await service.get_user_by_id(session=session, user_id=account.user_id)
    if user is None or not user.is_active:
        raise AppException("Sign in again", 401)
    return account, user


STAFF_REQUEST_PENDING = "Your request is waiting for an administrator to approve it."


async def _staff_app_request(
    session: AsyncSession, user: User, app: AppDefinition, *, join: bool
) -> NoReturn:
    """A staff app's "Join" asks for staff access; an administrator approves it."""
    if not user.registration_pending:
        raise AppException(
            "Ask an administrator to approve your account for staff tools.", 403
        )
    if user.staff_access_requested_at is None and not join:
        raise AppException(f"Request access to {app.label} to continue.", 409)
    await service.request_staff_access(session=session, user=user)
    raise AppException(STAFF_REQUEST_PENDING, 403)


def _public_client_binding(app: AppDefinition, body: AppHandoffStart) -> dict[str, str]:
    """What a public client's code is bound to (ADR-0086): redirect URI and challenge.

    The redirect URI must be one the registry holds, compared exactly, and the
    challenge must be S256 (the schema refuses any other method).
    """
    if body.code_challenge is None or body.code_challenge_method != "S256":
        raise AppException("This app signs in with PKCE (S256).", 400)
    if body.redirect_uri is None or body.redirect_uri not in app.redirect_uris:
        raise AppException("That return address is not registered for this app.", 400)
    return {"code_challenge": body.code_challenge, "redirect_uri": body.redirect_uri}


def _pkce_challenge(verifier: str) -> str:
    digest = hashlib.sha256(verifier.encode("ascii")).digest()
    return base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")


async def _require_fresh_login(
    session: AsyncSession,
    app: AppDefinition,
    source: LoginSession,
    *,
    slack: timedelta = timedelta(0),
) -> None:
    """Step-up (ADR-0086 amendment, item 2): the privileged app checks ``auth_time`` itself.

    ``auth_time`` is when the account session's credential was presented
    (``signed_in_at``; a refresh carries it, a fresh sign-in makes a new session). It
    is read here, on the server, never from anything the app or browser sends. A staff
    app also refuses a sign-in that nobody worked with for the idle timeout: an
    ordinary account session lives for days, and must not open what is locked."""
    max_age = app.fresh_login_seconds
    if max_age is None:
        return
    now = utc_now() - slack
    auth_time = source.signed_in_at or source.created_at
    if now > auth_time + timedelta(seconds=max_age):
        raise fresh_login_required_error(app)
    if app.scope == "staff":
        used = await last_work(session=session, db_session=source)
        if now > used + session_policy(app.key).idle:
            raise fresh_login_required_error(app)


async def _require_current_terms(
    session: AsyncSession, app: AppDefinition, user: User
) -> None:
    """Refuse a handoff for an account that has not agreed to the current Terms and
    Privacy Notice (#3661). The pages show the Agree screen first; this is the same
    rule on the server, so a direct call or a stale page cannot skip it. The account
    app is exempt, as on the pages: a person who will not agree must still reach it
    to delete the account or sign out."""
    if app.key == terms.EXEMPT_APP_KEY:
        return
    if terms.needs_acceptance(await terms.latest(session, user.id)):
        raise terms.acceptance_required_error()


async def handoff_start(
    *, session: AsyncSession, app: AppDefinition, body: AppHandoffStart
) -> AppHandoffCode:
    """Turn a live account session into a one-use code for one app.

    Only the account session (from auth.barrels.gd, not a registered app's
    session) may start a handoff, so no app session can mint access to another.
    """
    _require_sso(app)
    pkce: dict[str, str] = {}
    if app.public_client:
        pkce = _public_client_binding(app, body)
    account, user = await _account_session_user(session, body.session_token)
    await _require_fresh_login(session, app, account)
    await _require_current_terms(session, app, user)
    # Asked before anything is granted, so a refused or unanswered screen joins nothing.
    consent = await _consent_answer(session, app, user, body)
    join_on_redeem = False
    if app.scope == "staff":
        if not await app.admits(session=session, user=user):
            raise AppException(f"{app.label} is for Barrels staff only.", 403)
        if not service.is_staff_eligible(user, superuser_only=app.superuser_only):
            await _staff_app_request(session, user, app, join=body.join)
        await _require_app_authenticator(session, app, user)
    elif not await service.is_eligible_for_app(
        session=session, user=user, app_key=app.key
    ):
        if not app.self_signup:
            raise AppException("Ask the team to give you access to this app.", 403)
        if not _may_self_grant(user):
            raise AppException("This account can't sign in to this app.", 403)
        if body.join or not app.join_prompt:
            await ensure_member(
                session,
                user,
                app,
                auto_grant=not app.join_prompt,
                source=CONNECTION_STORE if body.join else None,
            )
            if not await service.is_eligible_for_app(
                session=session, user=user, app_key=app.key
            ):
                raise AppException("This account can't sign in to this app.", 403)
        else:
            # Straight in (#3081): no "Join <app>?" page. The role is granted when
            # the app redeems this code with the state only it holds, never on a
            # link someone else wrote.
            join_on_redeem = True
    if app.scope == "staff" or app.key == "cms":
        from src.auth.privileged_mfa import require_privileged_mfa

        await require_privileged_mfa(
            session, user, login_session=account, target_app=app.key
        )
    code = await modern_service.issue(
        session,
        HANDOFF_PURPOSE,
        user_id=user.id,
        data={
            "app": app.key,
            "state": modern_service.digest(body.state),
            "source_session_id": str(account.id),
            **({"join": True} if join_on_redeem else {}),
            **consent,
            **pkce,
        },
        minutes=HANDOFF_TTL_MINUTES,
    )
    await session.commit()
    return AppHandoffCode(
        code=code, callback_url=pkce.get("redirect_uri", app.callback_url)
    )


async def _consent_answer(
    session: AsyncSession, app: AppDefinition, user: User, body: AppHandoffStart
) -> dict[str, Any]:
    """The consent screen's answer to carry to the redeem, or a 409 to ask first.

    Before first use, and again after the app's declared fields change, no code is
    issued until the person answers (ADR-0072 decision 2, #2541). The answer is
    checked against the registry now and recorded when the app redeems the code,
    for the code's own account only. Apps that declare no fields never ask."""
    if not app_consent.asks(app):
        return {}
    if body.consent_fields is not None and body.consent_version is not None:
        fields = app_consent.check_answer(
            app, body.consent_fields, body.consent_version
        )
        return {"consent_fields": fields, "consent_version": body.consent_version}
    if await app_consent.consent_required(session, user, app):
        raise app_consent.consent_required_error(app)
    return {}


async def _record_consent(
    session: AsyncSession, app: AppDefinition, user: User, data: dict[str, Any]
) -> None:
    """Record the answer a handoff carried, then refuse a code still without one.

    A list changed while the code was out (a deploy) spends the code like any
    other mismatch: the person is asked again on the next try."""
    if not app_consent.asks(app):
        return
    fields, shown = data.get("consent_fields"), data.get("consent_version")
    if isinstance(fields, list) and isinstance(shown, str):
        if shown != app_consent.version(app):
            raise AppException(HANDOFF_EXPIRED, 400)
        await app_consent.record(
            session,
            user=user,
            app=app,
            fields=[str(field_name) for field_name in fields],
            shown_version=shown,
            source=CONNECTION_SIGN_IN,
        )
        await session.commit()
    if await app_consent.consent_required(session, user, app):
        raise AppException(HANDOFF_EXPIRED, 400)


async def handoff_redeem(
    *,
    request: Request,
    session: AsyncSession,
    app: AppDefinition,
    body: AppHandoffRedeem,
) -> SessionLoginResponse:
    """Exchange a handoff code for a new session in this app only.

    Success and refusal are audited (#3139); a refusal before the code names an
    account (wrong app secret, unknown or spent code) writes nothing."""
    async with RefusedSignInAudit(session, method="handoff", app=app.key) as audit:
        return await _redeem_handoff(
            request=request, session=session, app=app, body=body, audit=audit
        )


async def _redeem_handoff(
    *,
    request: Request,
    session: AsyncSession,
    app: AppDefinition,
    body: AppHandoffRedeem,
    audit: RefusedSignInAudit,
) -> SessionLoginResponse:
    from src.dependencies import OWN_ACCOUNT_APPS

    _require_sso(app)
    if app.public_client:
        # No secret to present: the verifier proves this is the app that started
        # the sign-in. Missing is refused before the code is touched, like a wrong
        # secret, so a stranger can't spend it; a wrong one spends it below.
        if body.code_verifier is None or body.redirect_uri is None:
            raise AppException(HANDOFF_EXPIRED, 400)
    elif body.client_secret is None or not secrets.compare_digest(
        body.client_secret.encode(), app.client_secret.encode()
    ):
        raise AppException("Unknown app credentials", 401)
    try:
        challenge = await modern_service.consume(session, body.code, HANDOFF_PURPOSE)
    except AppException:
        raise AppException(HANDOFF_EXPIRED, 400) from None
    data, user_id = challenge.data, challenge.user_id
    # From here the account is known, so a refusal is audited by the caller.
    audit.user_id = user_id
    # The code is spent even when it doesn't match, so it can't be retried.
    await session.commit()
    matches = data.get("app") == app.key and secrets.compare_digest(
        str(data.get("state", "")), modern_service.digest(body.state)
    )
    if not app.public_client and "code_challenge" in data:
        # A code issued to a public client never redeems with a secret alone, even
        # if the registry has since made this app confidential.
        matches = False
    if app.public_client and matches:
        matches = (
            body.code_verifier is not None
            and body.redirect_uri is not None
            and secrets.compare_digest(
                str(data.get("code_challenge", "")).encode(),
                _pkce_challenge(body.code_verifier).encode(),
            )
            and secrets.compare_digest(
                str(data.get("redirect_uri", "")).encode(), body.redirect_uri.encode()
            )
        )
    if not matches or user_id is None:
        raise AppException(HANDOFF_EXPIRED, 400)
    user = await service.get_user_by_id(session=session, user_id=user_id)
    if user is None or not user.is_active:
        raise AppException(HANDOFF_EXPIRED, 400)
    try:
        source_id = uuid.UUID(str(data.get("source_session_id", "")))
    except ValueError:
        raise AppException(HANDOFF_EXPIRED, 400) from None
    source = await session.get(LoginSession, source_id)
    if source is not None and source.user_id == user.id:
        await service.sync_privilege(session=session, db_session=source, user=user)
    if (
        source is None
        or source.user_id != user.id
        or is_registered(source.app_name)
        or not service.is_session_active(source)
    ):
        raise AppException(HANDOFF_EXPIRED, 400)
    if data.get("join") is True:
        # The grant deferred by handoff_start, now that the app has proved it
        # started this sign-in (the state matched). Audited as role_auto_grant.
        if not _may_self_grant(user):
            raise AppException(HANDOFF_EXPIRED, 400)
        await ensure_member(session, user, app, auto_grant=True)
        if not await service.is_eligible_for_app(
            session=session, user=user, app_key=app.key
        ):
            raise AppException(HANDOFF_EXPIRED, 400)
    await _record_consent(session, app, user, data)
    # The app session counts from the account session's original sign-in, so a
    # handoff never restarts the cap (ADR-0061).
    original_sign_in = source.signed_in_at or source.created_at
    # Checked again at redeem: the code lives a minute, so allow for that.
    await _require_fresh_login(
        session, app, source, slack=timedelta(minutes=HANDOFF_TTL_MINUTES)
    )
    if app.authenticator_required_of(user) and source.mfa_verified_at is None:
        raise authenticator_required_error(app, verify_again=True)
    # The app's absolute lifetime counts from the account sign-in (#2915). Past it the
    # account session is ended too, so the person signs in again rather than looping.
    if utc_now() >= absolute_end(app.key, original_sign_in, source.privileged):
        await service.revoke_session(session=session, db_session=source)
        raise SessionLifetimeError("expired")
    return await _session_response(
        request,
        session,
        user,
        app,
        mfa_verified_at=source.mfa_verified_at,
        mfa_source_session=source,
        # The mailbox proof moves to the account app's session only (#3078), unchanged,
        # so it still counts from the code and ends with its window.
        email_code_verified_at=(
            source.email_code_verified_at if app.key in OWN_ACCOUNT_APPS else None
        ),
        signed_in_at=original_sign_in,
        audit_action=HANDOFF_SIGN_IN,
    )


# --- Barrels account: email-code sign-in at auth.barrels.gd (ADR-0017) --------


def _account() -> AppDefinition:
    """The account itself, for the shared code helpers (not a registered app)."""
    return AppDefinition(
        key="account",
        label="Barrels account",
        url=auth_settings.AUTH_FRONTEND_URL.rstrip("/"),
        self_signup=auth_settings.ALLOW_PUBLIC_SIGNUP,
        default_role="",
        google_redirect_uri="",
        methods=frozenset({"email_code"}),
    )


async def account_email_code_start(
    *, session: AsyncSession, body: AccountEmailCodeStart, client_ip: str | None = None
) -> Message:
    return await email_code_start(
        session=session,
        app=_account(),
        body=body,
        client_ip=client_ip,
        agreement=terms.Agreement(body.terms_version, body.privacy_version),
        newsletter=body.newsletter_opt_in,
        browser_nonce=body.browser_nonce,
        link=body.browser_nonce is not None,
    )


def _schedule_newsletter_email(*, email: str, link: str) -> None:
    task = asyncio.get_running_loop().create_task(
        _deliver_newsletter_email(email=email, link=link)
    )
    _pending_code_emails.add(task)
    task.add_done_callback(_pending_code_emails.discard)


async def _deliver_newsletter_email(*, email: str, link: str) -> None:
    try:
        await run_send(
            send_email,
            kind="requested",
            email_to=email,
            subject="Confirm your Barrels newsletter subscription",
            html_content=(
                "<p>Someone, probably you, asked to get the Barrels newsletter at "
                "this address.</p>"
                f'<p><a href="{html.escape(link, quote=True)}" style="display:'
                "inline-block;padding:12px 20px;background:#0b2a5b;color:#ffffff;"
                'border-radius:8px;text-decoration:none;font-weight:600">'
                "Confirm my subscription</a></p>"
                "<p>This only subscribes you to the newsletter. It does not sign "
                "you in or make an account. If you did not ask for it, ignore this "
                "email and nothing happens.</p>"
            ),
        )
    except Exception as exc:
        logger.warning(
            "Newsletter confirmation email could not be sent",
            extra={"error_type": type(exc).__name__},
        )


def newsletter_link_sent_after(moment: datetime) -> ColumnElement[bool]:
    """SQL condition on ``AuthChallenge``: a newsletter link asked for after then."""
    return and_(
        AuthChallenge.purpose == NEWSLETTER_PURPOSE,
        AuthChallenge.expires_at > moment + timedelta(hours=NEWSLETTER_LINK_HOURS),
    )


async def newsletter_subscribe(
    *, session: AsyncSession, body: NewsletterSubscribe, client_ip: str | None = None
) -> Message:
    """The public website box (#3976): a newsletter confirmation mail whose link only
    confirms the list. It never signs in, makes an account or records Terms, so a
    link nobody is bound to cannot open a session for whoever presses it. Always the
    same reply, whatever the address."""
    email = str(body.email).lower()
    if await _code_request_allowed(client_ip, normalised_address(email)):
        token = secrets.token_urlsafe(48)
        session.add(
            AuthChallenge(
                token_hash=modern_service.digest(token),
                purpose=NEWSLETTER_PURPOSE,
                user_id=None,
                expires_at=utc_now() + timedelta(hours=NEWSLETTER_LINK_HOURS),
                data={"email": email},
            )
        )
        await session.commit()
        if email_settings.EMAILS_ENABLED:
            _schedule_newsletter_email(
                email=email,
                link=(
                    f"{auth_settings.AUTH_FRONTEND_URL.rstrip('/')}"
                    f"/newsletter/confirm?{urlencode({'token': token})}"
                ),
            )
        elif auth_settings.ENVIRONMENT == "local":
            logger.warning("Newsletter confirmation for %s sent", email)
    return Message(message=NEWSLETTER_CHECK_EMAIL)


async def _newsletter_row(session: AsyncSession, token: str) -> AuthChallenge:
    row = await session.scalar(
        select(AuthChallenge)
        .where(
            AuthChallenge.token_hash == modern_service.digest(token),
            AuthChallenge.purpose == NEWSLETTER_PURPOSE,
        )
        .with_for_update()
    )
    if row is None or row.expires_at < utc_now():
        raise AppException("That link is wrong or has expired.", 400)
    return row


async def newsletter_preview(
    *, session: AsyncSession, body: NewsletterConfirm
) -> NewsletterConfirmed:
    """Which address a confirmation link is for. Changes nothing, so a mail scanner
    that opens the page cannot subscribe anyone."""
    row = await _newsletter_row(session, body.token)
    return NewsletterConfirmed(email=str(row.data.get("email", "")))


async def newsletter_confirm(
    *, session: AsyncSession, body: NewsletterConfirm
) -> NewsletterConfirmed:
    """Follow the confirmation mail: subscribe the address, nothing else. The mailbox
    holder is the only person who has the token, which is the double opt-in."""
    row = await _newsletter_row(session, body.token)
    email = str(row.data.get("email", ""))
    from src.subscriptions import service as subscriptions

    await session.delete(row)
    await subscriptions.confirm_verified(
        session, list_key=NEWSLETTER_LIST_KEY, email=email
    )
    await session.commit()
    return NewsletterConfirmed(email=email)


async def account_email_code_verify(
    *, request: Request, session: AsyncSession, body: AppEmailCodeVerify
) -> SessionLoginResponse:
    """Verify the code and open an account session; first use creates the account."""
    account = _account()
    email = str(body.email).lower()
    challenge = await _verify_sign_in_code(session, account, email, body.code)
    return await _finish_account_sign_in(
        request=request,
        session=session,
        account=account,
        email=email,
        challenge=challenge,
        totp_code=body.totp_code,
    )


class OtherDeviceError(AppException):
    """403 ``other_device``: the Continue link was opened on a device that did not ask
    for the sign-in (#3976). Nothing is spent, so the right device can still use it."""

    def __init__(self) -> None:
        super().__init__(
            "other_device: open this link on the device where you started signing "
            "in, or type the code from the email there.",
            403,
        )


async def account_email_code_link_verify(
    *, request: Request, session: AsyncSession, body: AccountEmailCodeLink
) -> SessionLoginResponse:
    """Finish the sign-in with the Continue link of a code email (#3976).

    The link and the code are two ways to finish one challenge: a link that is not the
    latest for its code, or whose code is spent or expired, is refused like a made-up
    one. A challenge started in a browser (a stored digest of its cookie value) is
    finished only by that browser; a refusal for another device spends nothing."""
    account = _account()
    invalid = AppException("That link is wrong or has expired. Request a new one.", 400)
    link = await session.scalar(
        select(AuthChallenge).where(
            AuthChallenge.token_hash == modern_service.digest(body.token),
            AuthChallenge.purpose == LINK_PURPOSE,
        )
    )
    if link is None or link.expires_at < utc_now():
        raise invalid
    email = str(link.data.get("email", ""))
    await modern_service.lock_challenge_account(
        session, str(link.data.get("code_key", ""))
    )
    challenge = await session.scalar(
        select(AuthChallenge)
        .where(
            AuthChallenge.token_hash == str(link.data.get("code_key", "")),
            AuthChallenge.purpose == f"code:{account.key}",
        )
        .with_for_update()
    )
    if (
        challenge is None
        or challenge.expires_at < utc_now()
        or not secrets.compare_digest(
            str(challenge.data.get("link_token_hash", "")), link.token_hash
        )
    ):
        raise invalid
    bound = str(challenge.data.get("browser_hash", ""))
    # A link is only ever issued with a browser to bind to; one without is refused.
    if not bound:
        raise invalid
    if not (
        body.browser_nonce
        and secrets.compare_digest(bound, modern_service.digest(body.browser_nonce))
    ):
        raise OtherDeviceError
    return await _finish_account_sign_in(
        request=request,
        session=session,
        account=account,
        email=email,
        challenge=challenge,
        totp_code=body.totp_code,
    )


async def _finish_account_sign_in(
    *,
    request: Request,
    session: AsyncSession,
    account: AppDefinition,
    email: str,
    challenge: AuthChallenge,
    totp_code: str | None,
) -> SessionLoginResponse:
    """The rest of an account sign-in once a code or its link has proved the mailbox."""
    agreement = terms.Agreement(
        challenge.data.get("terms_version") or None,
        challenge.data.get("privacy_version") or None,
    )
    user = await _account_by_email(session, email)
    created = False
    if user is None:
        if not account.self_signup:
            raise AppException("Registration is currently closed", 403)
        # The code is still unspent when this refuses (#3419): no account, no
        # spent code, and the person can agree and try again.
        terms.require_given(agreement)
        user = await _create_member(
            session,
            email=email,
            first_name=challenge.data.get("first_name") or None,
            last_name=challenge.data.get("last_name") or None,
        )
        created = True
    if not user.is_active:
        raise AppException("That code is wrong or has expired. Request a new one.", 400)
    await _second_step_then_retire(session, user, totp_code)
    # Only now is the sign-in complete (second factor passed): record the agreement.
    await terms.record_given(session, user.id, agreement, created=created)
    # One challenge, two ways in: spending it spends the code and its link.
    link_hash = str(challenge.data.get("link_token_hash", ""))
    if link_hash:
        await session.execute(
            delete(AuthChallenge).where(
                AuthChallenge.token_hash == link_hash,
                AuthChallenge.purpose == LINK_PURPOSE,
            )
        )
    await session.delete(challenge)
    if user.email_verified_at is None:
        await mailbox_proved(session, user)
    if challenge.data.get("newsletter") is True:
        # The proven mailbox is the double opt-in proof (#3976).
        from src.subscriptions import service as subscriptions

        await subscriptions.confirm_verified(
            session, list_key=NEWSLETTER_LIST_KEY, email=user.email
        )
    await record_security(session, user, "code_sign_in")
    await session.commit()

    user_agent = request.headers.get("user-agent")
    ip_address = request_ip(request)
    new_device = remember_device(user, user_agent)
    db_session, session_token = await service.create_session(
        session=session,
        user=user,
        client_type="web",
        app_name="auth",
        user_agent=user_agent,
        ip_address=ip_address,
        enforce_approval=False,
        mfa_verified_at=utc_now() if user.totp_enabled else None,
        email_code_verified_at=utc_now(),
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


def _can_join(app: AppDefinition) -> bool:
    """Self-service apps join instantly; staff apps take an access request."""
    return _self_service(app) or (app.scope == "staff" and not app.superuser_only)


async def _uses_app(session: AsyncSession, user: User, app: AppDefinition) -> bool:
    if app.scope == "staff":
        return service.is_staff_eligible(
            user, superuser_only=app.superuser_only
        ) and await app.admits(session=session, user=user)
    return await service.is_eligible_for_app(
        session=session, user=user, app_key=app.key
    )


async def list_account_apps(
    *, session: AsyncSession, session_token: str
) -> list[AccountAppPublic]:
    """The apps this account uses, is waiting for, or can join by itself.

    Staff and admin tools a person has not been given stay off the list (owner
    decision, 7 Dec 2026): they appear once an administrator grants access, or
    while the person's own access request waits. Joining one still happens
    from the tool itself ("Request access") or through an administrator."""
    _, user = await _account_session_user(
        session, session_token, allow_account_app=True
    )
    open_connections = {
        connection.app_key: connection
        for connection in (
            await session.scalars(
                select(AppConnection).where(
                    AppConnection.user_id == user.id,
                    AppConnection.removed_at.is_(None),
                )
            )
        ).all()
    }
    apps: list[AccountAppPublic] = []
    for app in registered_apps():
        # The account app is the page itself, not one of the apps it lists.
        if app.key == ACCOUNT_APP_KEY:
            continue
        joined = await _uses_app(session, user, app)
        # A staff access request covers the tools it can admit; superuser-only
        # tools never take one, so they never show as waiting.
        pending = (
            app.scope == "staff"
            and _can_join(app)
            and not joined
            and user.registration_pending
            and user.staff_access_requested_at is not None
        )
        if not (joined or pending or _self_service(app)):
            continue
        connection = open_connections.get(app.key)
        apps.append(
            AccountAppPublic(
                key=app.key,
                label=app.label,
                url=app.url,
                joined=joined,
                can_join=_can_join(app),
                pending=pending,
                can_leave=_self_service(app) and app.key != ACCOUNT_APP_KEY,
                connected_at=connection.connected_at if connection else None,
                source=cast(ConnectionSource, connection.source)
                if connection
                else None,
            )
        )
    return apps


async def list_shelf_apps(*, session: AsyncSession, user: User) -> AppShelfPublic:
    """The signed-in person's apps for an app's Apps sheet (ADR-0072 decision 5).

    ``user`` comes from the requesting app's own token, so only that person's rows
    are read. A self-service app is listed while its connection is open and the
    person can still use it; staff and admin-granted apps are not connections and
    are listed when the person can use them now. The account app is the Barrels ID
    link beside the sheet, not an entry on it. Keys only: no labels, sessions or
    other personal data.
    """
    connected = set(
        (
            await session.scalars(
                select(AppConnection.app_key).where(
                    AppConnection.user_id == user.id,
                    AppConnection.removed_at.is_(None),
                )
            )
        ).all()
    )
    keys: list[str] = []
    for app in registered_apps():
        if app.key == ACCOUNT_APP_KEY:
            continue
        if _self_service(app) and app.key not in connected:
            continue
        if await _uses_app(session, user, app):
            keys.append(app.key)
    return AppShelfPublic(app_keys=keys)


async def join_account_app(
    *, session: AsyncSession, app: AppDefinition, session_token: str
) -> AppJoinResult:
    """Join an app from the account page, without signing in to it.

    Self-service apps join instantly; a staff app records an access request
    for an administrator to approve.
    """
    _, user = await _account_session_user(
        session, session_token, allow_account_app=True
    )
    # Joining adds an app role or a staff request, so it needs the same agreement the
    # handoff does (#4047).
    await _require_current_terms(session, app, user)
    if app.scope == "staff":
        if not await app.admits(session=session, user=user):
            raise AppException(f"{app.label} is for Barrels staff only.", 403)
        if service.is_staff_eligible(user):
            return AppJoinResult(joined=True)
        if not user.registration_pending:
            raise AppException(
                "Ask an administrator to approve your account for staff tools.", 403
            )
        await service.request_staff_access(session=session, user=user)
        return AppJoinResult(joined=False, pending=True)
    if not _self_service(app):
        raise AppException("Ask the team to give you access to this app.", 403)
    await ensure_member(session, user, app, source=CONNECTION_STORE)
    return AppJoinResult(joined=True)


async def leave_account_app(
    *, session: AsyncSession, app: AppDefinition, session_token: str
) -> AppLeaveResult:
    """Drop the app's default role and end the person's sessions in that app.

    The account and every other app are untouched. Idempotent. Staff apps are
    granted by an administrator, so they can't be left here.
    """
    _, user = await _account_session_user(
        session, session_token, allow_account_app=True
    )
    if app.key == ACCOUNT_APP_KEY:
        # Leaving the account would end the very session that asks for it.
        raise AppException("Your Barrels account can't be left from here.", 403)
    if not _self_service(app):
        raise AppException("Access to this app is managed by your administrators.", 403)
    # The connection (and its field grants), the role link and the sessions change
    # in one transaction.
    await app_connections.close_for_app(session, user_id=user.id, app_key=app.key)
    role_id = await session.scalar(select(Role.id).where(Role.name == app.default_role))
    if role_id is not None:
        link = await session.get(UserRoleLink, (user.id, role_id))
        if link is not None:
            await session.delete(link)
    await revoke_user_app_sessions(
        session=session, user_id=user.id, app_key=app.key, commit=False
    )
    await session.commit()
    logger.info("User left app", extra={"user_id": str(user.id), "app": app.key})
    still = await service.is_eligible_for_app(
        session=session, user=user, app_key=app.key
    )
    return AppLeaveResult(left=True, still_has_access=still)


async def account_app_consent(
    *, session: AsyncSession, app: AppDefinition, session_token: str
) -> AppConsentPublic:
    """What this app reads about the signed-in person, and whether to ask first.

    The list comes from the registry; the answer is the session owner's own. The
    consent screen at auth.barrels.gd shows it before the handoff (#2541)."""
    _, user = await _account_session_user(
        session, session_token, allow_account_app=True
    )
    fields, consented_at, required = await app_consent.granted_fields(
        session, user.id, app
    )
    return AppConsentPublic(
        key=app.key,
        label=app.label,
        fields=cast(list[ConsentFieldName], app_consent.shown_fields(app)),
        version=app_consent.version(app),
        consent_required=required,
        consented_at=consented_at,
        granted_fields=list(fields),
    )
