"""
Authentication endpoints for login, password recovery, and password reset.

This router handles all authentication-related operations including:
- OAuth2 token login
- Password recovery email
- Password reset
"""

import logging
from datetime import datetime, timedelta
from typing import Annotated, Any, overload

from fastapi import APIRouter, BackgroundTasks, Depends, status
from fastapi.responses import HTMLResponse
from fastapi.security import OAuth2PasswordRequestForm
from sqlalchemy import delete
from starlette.requests import Request

from src.auth import (
    app_consent,
    apps,
    breached_passwords,
    closed_accounts,
    closures,
    dob,
    modern_service,
    service,
    sessions,
    step_up,
)
from src.auth.account_security import record_factor_failure, verify_factor
from src.auth.audit_events import (
    PASSWORD_RESET,
    PASSWORD_SIGN_IN,
    SESSION_REVOKED,
    SESSIONS_REVOKED_ALL,
    record_auth_event,
    record_failed_sign_in,
)
from src.auth.config import auth_settings
from src.auth.console_keys import console_keys_of
from src.auth.constants import (
    ERROR_INACTIVE_USER,
    ERROR_INCORRECT_CREDENTIALS,
    ERROR_INVALID_CREDENTIALS,
    ERROR_INVALID_SESSION,
    ERROR_INVALID_TOKEN,
    ERROR_USER_NOT_FOUND,
    SUCCESS_LOGGED_OUT,
    SUCCESS_LOGGED_OUT_ALL,
    SUCCESS_PASSWORD_RECOVERY_SENT,
    SUCCESS_PASSWORD_UPDATED,
)
from src.auth.dependencies import get_current_active_superuser
from src.auth.devices import remember_device, schedule_new_sign_in_alert
from src.auth.exceptions import AccountLockedError, PasswordSetupPendingError
from src.auth.lockout import (
    factor_lockout,
    normalised_address,
    password_recovery_ip_limit,
    password_recovery_send_limit,
    record_sign_in_failure,
    reset_sign_in,
    sign_in_locked,
)
from src.auth.models import User
from src.auth.modern_models import AuthChallenge
from src.auth.modern_schemas import EmailRequest
from src.auth.schemas import (
    NewPassword,
    PasswordResetResponse,
    PasswordResetSignIn,
    PasswordResetSignInResponse,
    SessionAccessTokenResponse,
    SessionLoginRequest,
    SessionLoginResponse,
    SessionLogoutRequest,
    SessionPublic,
    SessionTokenRequest,
    SessionUserPublic,
    StaffMePublic,
    StepUpPublic,
    StepUpRequest,
    UserPublic,
)
from src.auth.session_policy import is_background_request
from src.auth.utils import generate_password_reset_token
from src.dependencies import CurrentUser, SessionDep, TokenDep
from src.email import (
    generate_reset_password_email,
    run_send,
    send_email,
)
from src.email_config import email_settings
from src.exceptions import AppException, AuthenticationError, NotFoundError
from src.models import ApiError, Message, Token
from src.openapi_responses import (
    AUTHENTICATED,
    NOT_FOUND,
    RateLimitedBody,
    as_json,
)
from src.rate_limit import limiter, mail_limit_address, request_ip, sign_in_address
from src.utils.datetime import utc_now

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/auth", tags=["login"])


#: ``auth.session.client_type`` of the session behind a ``POST /auth/token`` token.
PASSWORD_GRANT_CLIENT_TYPE = "password-grant"


def _request_metadata(request: Request) -> tuple[str | None, str | None]:
    user_agent = request.headers.get("user-agent")
    ip_address = request_ip(request)
    return user_agent, ip_address


@overload
def _session_auth_response(
    *,
    access_token: str,
    access_token_expires_at: datetime,
    session_token: str,
    db_session: Any,
    user: Any,
    user_public: SessionUserPublic | None = None,
) -> SessionLoginResponse: ...


@overload
def _session_auth_response(
    *,
    access_token: str,
    access_token_expires_at: datetime,
    session_token: None,
    db_session: Any,
    user: Any,
    user_public: SessionUserPublic | None = None,
) -> SessionAccessTokenResponse: ...


def _session_auth_response(
    *,
    access_token: str,
    access_token_expires_at: datetime,
    session_token: str | None,
    db_session: Any,
    user: Any,
    user_public: SessionUserPublic | None = None,
) -> SessionLoginResponse | SessionAccessTokenResponse:
    """``user_public`` is the projection for an app session (``app_consent``)."""
    payload = {
        "access_token": access_token,
        "token_type": "bearer",
        "access_token_expires_at": access_token_expires_at,
        "session_expires_at": db_session.expires_at,
        "session": SessionPublic.model_validate(db_session, from_attributes=True),
        "user": user_public
        or SessionUserPublic.model_validate(user, from_attributes=True),
    }
    if session_token is not None:
        return SessionLoginResponse(session_token=session_token, **payload)
    return SessionAccessTokenResponse(**payload)


@router.post(
    "/token",
    response_model=Token,
    status_code=status.HTTP_200_OK,
    summary="Login with OAuth2",
    description="OAuth2 compatible token login. Returns an access token for future requests.",
    responses={
        status.HTTP_200_OK: {
            "description": "Login successful, access token returned",
            "model": Token,
        },
        status.HTTP_400_BAD_REQUEST: {
            "model": ApiError,
            "description": "Incorrect email/password or inactive user",
        },
        status.HTTP_429_TOO_MANY_REQUESTS: {
            "model": RateLimitedBody,
            "description": "Rate limit exceeded",
        },
    },
)
@limiter.limit("10/minute")
async def login_access_token(
    request: Request,
    session: SessionDep,
    form_data: Annotated[OAuth2PasswordRequestForm, Depends()],
) -> Token:
    """
    OAuth2 compatible token login, get an access token for future requests.

    Accounts with 2FA enabled must use /auth/sessions (which carries the TOTP code);
    this legacy OAuth2 endpoint rejects them rather than bypassing 2FA.
    """
    address = sign_in_address(request)
    if await sign_in_locked(form_data.username, address):
        raise AccountLockedError()
    user = await service.authenticate(
        session=session, email=form_data.username, password=form_data.password
    )
    if not user:
        locked = await record_sign_in_failure(form_data.username, address)
        await record_failed_sign_in(
            session, form_data.username, method="password", locked=locked
        )
        raise AppException(ERROR_INCORRECT_CREDENTIALS, 400)
    if not user.is_active:
        await closures.refuse_if_closed(session, user)
        raise AppException(ERROR_INACTIVE_USER, 400)
    service.require_approved_account(user)
    if user.password_setup_pending:
        raise PasswordSetupPendingError()
    if user.totp_enabled:
        raise AppException(
            "This account uses two-factor authentication; sign in via /auth/sessions",
            400,
        )
    await reset_sign_in(form_data.username, address)
    # Tie the token to a persisted session (#2184): logout-all, a password change
    # and session revocation end it like every other access token. The session's
    # secret is never returned, so it cannot be refreshed; it lives as long as the
    # token and shows in the account's session list, where it can be revoked.
    access_token_expires = service.get_legacy_access_token_expires_delta()
    user_agent, ip_address = _request_metadata(request)
    db_session, _secret = await service.create_session(
        session=session,
        user=user,
        client_type=PASSWORD_GRANT_CLIENT_TYPE,
        user_agent=user_agent,
        ip_address=ip_address,
        expires_delta=access_token_expires,
        enforce_approval=False,
    )
    await record_auth_event(
        session,
        user,
        PASSWORD_SIGN_IN,
        method="password",
        session_id=db_session.id,
        commit=True,
    )
    access_token, _expires_at = service.issue_access_token_for_user(
        user=user, expires_delta=access_token_expires, db_session=db_session
    )
    return Token(access_token=access_token)


@router.post(
    "/sessions",
    response_model=SessionLoginResponse,
    status_code=status.HTTP_200_OK,
    summary="Create a persisted web session",
    description="Authenticate a user, create an opaque persisted session, and mint a short-lived access token.",
    responses={
        status.HTTP_200_OK: {"description": "Session created successfully"},
        status.HTTP_400_BAD_REQUEST: {
            "model": ApiError,
            "description": "Incorrect email/password or inactive user",
        },
        status.HTTP_429_TOO_MANY_REQUESTS: {
            "model": RateLimitedBody,
            "description": "Rate limit exceeded",
        },
    },
)
@limiter.limit("10/minute")
async def login_session(
    request: Request,
    session: SessionDep,
    body: SessionLoginRequest,
) -> SessionLoginResponse:
    """Create a long-lived session plus a short-lived access token for web clients."""
    address = sign_in_address(request)
    if await sign_in_locked(body.email, address):
        raise AccountLockedError()
    user = await service.authenticate(
        session=session,
        email=body.email,
        password=body.password,
    )
    if not user:
        locked = await record_sign_in_failure(body.email, address)
        await record_failed_sign_in(
            session, body.email, method="password", locked=locked
        )
        raise AppException(ERROR_INCORRECT_CREDENTIALS, 400)
    if not user.is_active:
        await closures.refuse_if_closed(session, user)
        raise AppException(ERROR_INACTIVE_USER, 400)
    # Any account may hold an account session (ADR-0017); staff approval is
    # checked by staff routes and the staff-app handoff, not at sign-in.
    if user.password_setup_pending:
        raise PasswordSetupPendingError()
    if user.totp_enabled:
        if await factor_lockout.is_locked(str(user.id)):
            raise AccountLockedError()
        if not await verify_factor(session, user, body.totp_code or ""):
            if body.totp_code:
                await record_factor_failure(session, user)
            raise AppException(
                "Two-factor authentication code required or invalid", 400
            )
        await factor_lockout.reset(str(user.id))
    await reset_sign_in(body.email, address)

    user_agent, ip_address = _request_metadata(request)
    new_device = remember_device(user, user_agent)
    db_session, session_token = await service.create_session(
        session=session,
        user=user,
        client_type=body.client_type,
        # Registered app keys are reserved for app sign-in and the handoff.
        app_name=None if apps.is_registered(body.app_name) else body.app_name,
        user_agent=user_agent,
        ip_address=ip_address,
        enforce_approval=False,
        mfa_verified_at=utc_now() if user.totp_enabled else None,
    )
    await record_auth_event(
        session,
        user,
        PASSWORD_SIGN_IN,
        method="password",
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
    access_token, access_token_expires_at = service.issue_access_token_for_user(
        user=user,
        expires_delta=service.get_session_access_token_expires_delta(),
        db_session=db_session,
    )
    return _session_auth_response(
        access_token=access_token,
        access_token_expires_at=access_token_expires_at,
        session_token=session_token,
        db_session=db_session,
        user=user,
    )


@router.post(
    "/sessions/access-token",
    response_model=SessionAccessTokenResponse,
    status_code=status.HTTP_200_OK,
    summary="Exchange a session secret for a short-lived access token",
    description="Validate a persisted session and mint a fresh access token for server-side API calls. A session past its absolute lifetime or idle timeout is refused with 401.",
)
async def exchange_session_for_access_token(
    request: Request,
    session: SessionDep,
    body: SessionTokenRequest,
) -> SessionAccessTokenResponse:
    """Exchange an opaque session secret for a short-lived API access token."""
    user_agent, ip_address = _request_metadata(request)
    exchange = await service.exchange_session_for_access_token(
        session=session,
        session_secret=body.session_token,
        user_agent=user_agent,
        ip_address=ip_address,
        background=is_background_request(request),
    )
    if not exchange:
        raise AuthenticationError(
            ERROR_INVALID_SESSION, headers={"WWW-Authenticate": "Bearer"}
        )

    db_session, user, access_token, access_token_expires_at = exchange
    response = _session_auth_response(
        access_token=access_token,
        access_token_expires_at=access_token_expires_at,
        session_token=None,
        db_session=db_session,
        user=user,
        user_public=await app_consent.session_user(session, user, db_session.app_name),
    )
    if db_session.app_name == "events":
        response.recorded_under_13 = dob.recorded_under_13(user)
    return response


@router.post(
    "/sessions/me/step-up",
    response_model=StepUpPublic,
    status_code=status.HTTP_200_OK,
    summary="Step up this admin or HR session",
    description=(
        "Verify a current authenticator code on a barrels-admin, hr, gaa-admin or ops session that "
        "already passed two-step sign-in (an hr session reads the whole organisation's "
        "pay with it, #3934; an ops session changes Janitor access with it and "
        "nothing else, #5225). Recovery codes are refused. On success the session "
        "may do high-impact admin actions for AUTH_STEP_UP_MAX_AGE_MINUTES (default 10). "
        "A wrong code counts on the sign-in factor lockout (429 when locked). Every "
        "success and failure is audited."
    ),
    responses={
        **AUTHENTICATED,
        status.HTTP_400_BAD_REQUEST: {
            "model": ApiError,
            "description": "Invalid or expired authenticator code",
        },
        status.HTTP_429_TOO_MANY_REQUESTS: {
            "model": ApiError,
            "description": "Account temporarily locked after repeated wrong codes",
        },
    },
)
async def step_up_session(
    session: SessionDep,
    current_user: CurrentUser,
    token: TokenDep,
    body: StepUpRequest,
) -> StepUpPublic:
    await step_up.verify_step_up(
        session, current_user, token, body.code, action=body.action
    )
    stamp = await step_up.current_stamp(session, token)
    return StepUpPublic(
        step_up_verified_at=stamp,
        expires_at=stamp
        + timedelta(minutes=auth_settings.AUTH_STEP_UP_MAX_AGE_MINUTES),
    )


@router.post(
    "/sessions/refresh",
    response_model=SessionLoginResponse,
    status_code=status.HTTP_200_OK,
    summary="Rotate a persisted session",
    description=(
        "Rotate a valid session secret and mint a fresh short-lived access token. "
        "A session past its absolute lifetime or idle timeout is revoked and refused "
        "with 401."
    ),
)
async def refresh_session(
    request: Request,
    session: SessionDep,
    body: SessionTokenRequest,
) -> SessionLoginResponse:
    """Rotate an existing session and return a replacement secret plus access token."""
    db_session = await service.get_session_by_secret(
        session=session, session_secret=body.session_token
    )
    if not db_session:
        raise AuthenticationError(
            ERROR_INVALID_SESSION, headers={"WWW-Authenticate": "Bearer"}
        )
    if db_session.revoked_at is not None and db_session.replaced_by_id is not None:
        # #2193: a rotated secret replayed after the grace window ends the chain it
        # started. Inside the window it is a retry: the same 401, nothing else.
        await service.end_reused_session_chain_with_retry(
            session=session, secret=body.session_token, db_session=db_session
        )
        raise AuthenticationError(
            ERROR_INVALID_SESSION, headers={"WWW-Authenticate": "Bearer"}
        )

    user = await service.get_user_by_id(session=session, user_id=db_session.user_id)
    # #2915: past its absolute lifetime or idle timeout, the session is revoked and
    # refused with a stable code the web apps turn into "sign in again".
    if db_session.revoked_at is None:
        await service.end_session_past_lifetime(session=session, db_session=db_session)
    # ADR-0061: a session its app now refuses (cap passed, or authenticator gone) is
    # revoked here, so the access-token exchange cannot keep minting from it.
    if await service.end_refused_session(
        session=session, db_session=db_session, user=user
    ):
        raise AuthenticationError(
            ERROR_INVALID_SESSION, headers={"WWW-Authenticate": "Bearer"}
        )
    if not service.is_session_active(db_session):
        raise AuthenticationError(
            ERROR_INVALID_SESSION, headers={"WWW-Authenticate": "Bearer"}
        )
    scoped_app = (
        db_session.app_name if apps.is_app_scoped(db_session.app_name) else None
    )
    # A staff app with its own admission rule (barrels-admin) checks it again on
    # refresh, as the access-token exchange does: a person who lost the access (a
    # demoted superuser, a removed console role, the flag switched off) cannot
    # rotate the session into a fresh one (ADR-0070 step 5).
    gated_app = apps.find_app(db_session.app_name)
    if (
        user is not None
        and gated_app is not None
        and gated_app.scope == "staff"
        and gated_app.superuser_only
        and not await gated_app.admits(session=session, user=user)
    ):
        await service.revoke_session(session=session, db_session=db_session)
        raise AuthenticationError(
            ERROR_INVALID_SESSION, headers={"WWW-Authenticate": "Bearer"}
        )
    if (
        not user
        or not user.is_active
        or (
            scoped_app is not None
            and not await service.is_eligible_for_app(
                session=session, user=user, app_key=scoped_app
            )
        )
    ):
        raise AuthenticationError(
            ERROR_INVALID_CREDENTIALS, headers={"WWW-Authenticate": "Bearer"}
        )

    user_agent, ip_address = _request_metadata(request)
    new_session, new_session_token = await service.rotate_session(
        session=session,
        db_session=db_session,
        user=user,
        user_agent=user_agent,
        ip_address=ip_address,
    )
    access_token, access_token_expires_at = service.issue_access_token_for_user(
        user=user,
        expires_delta=service.get_session_access_token_expires_delta(),
        db_session=new_session,
        app=scoped_app,
    )
    return _session_auth_response(
        access_token=access_token,
        access_token_expires_at=access_token_expires_at,
        session_token=new_session_token,
        db_session=new_session,
        user=user,
        user_public=await app_consent.session_user(session, user, new_session.app_name),
    )


@router.post(
    "/sessions/logout",
    response_model=Message,
    status_code=status.HTTP_200_OK,
    summary="Revoke a persisted session",
    description=(
        "Revoke the current persisted session. This endpoint is idempotent. For a "
        "staff app it ends the whole sign-in of this browser: the account session "
        "and every app opened from it. For the account session it ends the staff apps "
        "opened from it. With `this_device` it ends everything the person opened in "
        "this browser. Other browsers and devices stay signed in."
    ),
)
async def logout_session(session: SessionDep, body: SessionLogoutRequest) -> Message:
    """Revoke a single persisted session."""
    db_session = await service.get_session_by_secret(
        session=session, session_secret=body.session_token
    )
    if db_session:
        was_live = db_session.revoked_at is None
        if body.next_session_token is not None and not body.this_device:
            ended = await sessions.replace_sign_in(
                session=session,
                db_session=db_session,
                successor=await service.get_session_by_secret(
                    session=session, session_secret=body.next_session_token
                ),
            )
        else:
            ended = await sessions.end_sign_in(
                session=session, db_session=db_session, this_device=body.this_device
            )
        user = await service.get_user_by_id(session=session, user_id=db_session.user_id)
        # Also when a session that had ended before still ended others.
        if (was_live or ended) and user is not None:
            await record_auth_event(
                session,
                user,
                SESSION_REVOKED,
                method="logout",
                app=db_session.app_name,
                session_id=db_session.id,
                commit=False,
            )
        await session.commit()
    return Message(message=SUCCESS_LOGGED_OUT)


@router.post(
    "/sessions/logout-all",
    response_model=Message,
    status_code=status.HTTP_200_OK,
    summary="Revoke every session for the current user",
    description="Invalidate all persisted sessions belonging to the current user.",
)
async def logout_all_sessions(
    session: SessionDep, body: SessionTokenRequest
) -> Message:
    """Revoke all active sessions for the user identified by the supplied session secret."""
    db_session = await service.get_active_session_by_secret(
        session=session, session_secret=body.session_token
    )
    if not db_session:
        raise AuthenticationError(
            ERROR_INVALID_SESSION, headers={"WWW-Authenticate": "Bearer"}
        )
    user = await service.get_user_by_id(session=session, user_id=db_session.user_id)
    revoked = await service.revoke_user_sessions(
        session=session, user_id=db_session.user_id
    )
    if user is not None and revoked:
        await record_auth_event(
            session,
            user,
            SESSIONS_REVOKED_ALL,
            method="logout",
            session_id=db_session.id,
            commit=True,
        )
    return Message(message=SUCCESS_LOGGED_OUT_ALL)


@router.get(
    "/staff/me",
    response_model=StaffMePublic,
    summary="Check the staff gate",
    description=(
        "Return the current user if the access token passes the staff gate (approval "
        "and privileged two-step verification), with the admin console permission "
        "keys they hold (`console_keys`; a superuser holds all of them). The admin "
        "app uses the keys to show each page only to the people whose key opens it; "
        "every console route still checks its own permission."
    ),
    responses={**AUTHENTICATED},
)
async def read_staff_me(current_user: CurrentUser) -> Any:
    """
    Return the current staff user and their console keys.
    """
    return StaffMePublic.model_validate(
        {
            **UserPublic.model_validate(
                current_user, from_attributes=True
            ).model_dump(),
            "console_keys": console_keys_of(current_user),
        }
    )


@router.post(
    "/password/recovery",
    responses={
        status.HTTP_429_TOO_MANY_REQUESTS: {
            "model": RateLimitedBody,
            "description": "Rate limit exceeded",
        },
    },
)
@limiter.limit("5/minute")
async def recover_password(
    request: Request,
    body: EmailRequest,
    session: SessionDep,
    background_tasks: BackgroundTasks,
) -> Message:
    """
    Password Recovery.
    """
    # The same reply for every address: known, unknown, inactive and capped. Each
    # mailbox gets at most five recovery mails an hour and each client address twenty
    # (#2342), as for emailed codes; past a cap nothing is sent and the reply is the same.
    email = body.email
    within_limits = await password_recovery_ip_limit.allow(
        mail_limit_address(request)
    ) and await password_recovery_send_limit.allow(normalised_address(str(email)))
    if not within_limits:
        return Message(message=SUCCESS_PASSWORD_RECOVERY_SENT)
    # Account before its challenges (#3357).
    user = await service.get_user_by_email(session=session, email=email, lock=True)
    if user and user.is_active:
        await session.execute(
            delete(AuthChallenge).where(
                AuthChallenge.user_id == user.id,
                AuthChallenge.purpose == "password-reset",
            )
        )
        password_reset_token = await modern_service.issue(
            session,
            "password-reset",
            user_id=user.id,
            data={"email": user.email},
            minutes=email_settings.EMAIL_RESET_TOKEN_EXPIRE_HOURS * 60,
        )
        await session.commit()
        # Send after the reply: a mail provider refusal or outage must not turn
        # into a 500, which only registered addresses could get and so would
        # tell anyone which addresses have accounts (break-test 28 Nov 2026).
        background_tasks.add_task(
            _deliver_reset_email,
            email_to=user.email,
            email=email,
            token=password_reset_token,
        )
    elif user:
        await closed_accounts.answer_sign_in_request(session, user, new_password=True)
    return Message(message=SUCCESS_PASSWORD_RECOVERY_SENT)


async def _deliver_reset_email(*, email_to: str, email: str, token: str) -> None:
    try:
        email_data = await generate_reset_password_email(
            email_to=email_to, email=email, token=token
        )
        await run_send(
            send_email,
            kind="requested",
            email_to=email_to,
            subject=email_data.subject,
            html_content=email_data.html_content,
        )
    except Exception as exc:
        # The reply has already gone out. Only the class: the message or
        # traceback could carry the address.
        logger.warning(
            "Password reset email could not be sent",
            extra={"error_type": type(exc).__name__},
        )


@router.post(
    "/password/reset",
    responses={
        status.HTTP_429_TOO_MANY_REQUESTS: {
            "model": RateLimitedBody,
            "description": "Rate limit exceeded",
        },
    },
)
@limiter.limit("5/minute")
async def reset_password(
    request: Request, session: SessionDep, body: NewPassword
) -> PasswordResetResponse:
    """Reset the password with the emailed link. Every session ends and none opens:
    the person signs in with the new password, and with a second step where one is set
    (OWASP, Forgot Password)."""
    # A made-up or spent link makes no outbound call; a refused password keeps the link.
    await modern_service.peek(session, body.token, "password-reset")
    await breached_passwords.refuse_if_breached(body.new_password, session=session)
    challenge = await modern_service.consume(session, body.token, "password-reset")
    user = await session.get(User, challenge.user_id)
    if not user or not user.is_active or user.email != challenge.data.get("email"):
        raise AppException(ERROR_INVALID_TOKEN, 400)
    await service.set_password(
        session=session,
        user=user,
        new_password=body.new_password,
        audit_action=PASSWORD_RESET,
    )
    # The mailbox is proven and the guesses were at the old password: the sign-in that
    # follows must not meet their lock. The authenticator's own lock stays.
    await reset_sign_in(user.email, sign_in_address(request))
    return PasswordResetResponse(
        message=SUCCESS_PASSWORD_UPDATED,
        email=user.email,
        password_ready=not user.password_setup_pending,
    )


@router.post(
    "/password/reset/sign-in",
    response_model=PasswordResetSignInResponse,
    summary="Reset the password and sign in",
    deprecated=True,
    description=(
        "Same link and password rules as /auth/password/reset, then opens a "
        "session so the person is signed in. Every other session ends. An account "
        "with two-step verification must send totp_code: without a right one "
        "nothing changes and the link stays usable (400, 'Two-factor "
        "authentication code required or invalid'). An account still waiting to "
        "set a password gets session null."
    ),
    responses={
        status.HTTP_400_BAD_REQUEST: {
            "model": ApiError,
            "description": "Link expired or used, password refused, or "
            "authenticator code missing or wrong",
        },
        status.HTTP_429_TOO_MANY_REQUESTS: {
            "model": RateLimitedBody,
            "description": "Rate limit exceeded",
        },
    },
)
@limiter.limit("5/minute")
async def reset_password_and_sign_in(
    request: Request, session: SessionDep, body: PasswordResetSignIn
) -> PasswordResetSignInResponse:
    """Reset the password with the emailed link and open a session (#3085)."""
    # A made-up or spent link, or a refused password, changes nothing and keeps the link.
    peeked = await modern_service.peek(session, body.token, "password-reset")
    await breached_passwords.refuse_if_breached(body.new_password, session=session)
    user = await session.get(User, peeked.user_id)
    if not user or not user.is_active or user.email != peeked.data.get("email"):
        raise AppException(ERROR_INVALID_TOKEN, 400)
    # The authenticator comes first: whoever holds the mailbox must still pass it
    # before a session opens, and a wrong code leaves the password and link alone.
    if user.totp_enabled and not user.password_setup_pending:
        if await factor_lockout.is_locked(str(user.id)):
            raise AccountLockedError()
        if not await verify_factor(session, user, body.totp_code or ""):
            if body.totp_code:
                await record_factor_failure(session, user)
            raise AppException(
                "Two-factor authentication code required or invalid", 400
            )
        await factor_lockout.reset(str(user.id))
    await modern_service.consume(session, body.token, "password-reset")
    # Ends every session, the other devices included. The new one is opened after.
    await service.set_password(
        session=session,
        user=user,
        new_password=body.new_password,
        audit_action=PASSWORD_RESET,
    )
    if user.password_setup_pending:
        return PasswordResetSignInResponse(message=SUCCESS_PASSWORD_UPDATED)

    user_agent, ip_address = _request_metadata(request)
    db_session, session_token = await service.create_session(
        session=session,
        user=user,
        client_type=body.client_type,
        app_name=None if apps.is_registered(body.app_name) else body.app_name,
        user_agent=user_agent,
        ip_address=ip_address,
        enforce_approval=False,
        mfa_verified_at=utc_now() if user.totp_enabled else None,
    )
    access_token, access_token_expires_at = service.issue_access_token_for_user(
        user=user,
        expires_delta=service.get_session_access_token_expires_delta(),
        db_session=db_session,
    )
    return PasswordResetSignInResponse(
        message=SUCCESS_PASSWORD_UPDATED,
        session=_session_auth_response(
            access_token=access_token,
            access_token_expires_at=access_token_expires_at,
            session_token=session_token,
            db_session=db_session,
            user=user,
        ),
    )


@router.post(
    "/password/recovery/preview",
    dependencies=[Depends(get_current_active_superuser)],
    response_class=HTMLResponse,
    responses=as_json({**AUTHENTICATED, **NOT_FOUND}),
)
async def recover_password_html_content(body: EmailRequest, session: SessionDep) -> Any:
    """
    HTML Content for Password Recovery.
    """
    email = body.email
    user = await service.get_user_by_email(session=session, email=email)

    if not user:
        raise NotFoundError(ERROR_USER_NOT_FOUND)
    password_reset_token = generate_password_reset_token(email=email)
    email_data = await generate_reset_password_email(
        email_to=user.email, email=email, token=password_reset_token
    )

    return HTMLResponse(
        content=email_data.html_content, headers={"X-Email-Subject": email_data.subject}
    )
