"""
Global dependencies for the application.

This module provides reusable dependencies following FastAPI best practices:
1. Dependencies are cached per request (called only once)
2. Dependencies can chain (depend on other dependencies)
3. Type annotations make dependencies clear and reusable

Dependency Chain Example:
    SessionDep -> get_db() -> yields async database session
    TokenDep -> reusable_oauth2 -> extracts JWT token from header
    CurrentUser -> get_current_user(SessionDep, TokenDep) -> validates and returns user
    SettingsDep -> get_settings() -> returns app settings

Usage Example:
    @router.get("/me")
    async def get_me(current_user: CurrentUser):
        # current_user is automatically injected and validated
        return current_user
"""

import uuid
from collections.abc import AsyncGenerator, Awaitable, Callable
from datetime import timedelta
from typing import Annotated, Any, cast

import sentry_sdk
from fastapi import Depends, Request
from fastapi.security import OAuth2PasswordBearer
from jwt.exceptions import InvalidTokenError
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from src.auth import superuser_mfa
from src.auth.apps import (
    FRESH_LOGIN_SECONDS,
    find_app,
    get_app,
    is_registered,
    staff_fresh_login_error,
)
from src.auth.config import auth_settings
from src.auth.constants import (
    ERROR_INACTIVE_USER,
    ERROR_INSUFFICIENT_PRIVILEGES,
    ERROR_INVALID_CREDENTIALS,
)
from src.auth.models import Role, User
from src.auth.models import Session as LoginSession
from src.auth.privileged_mfa import require_mfa_session, require_privileged_mfa
from src.auth.utils import decode_access_token
from src.config import Settings, get_settings
from src.database import async_session_factory
from src.exceptions import AuthenticationError, AuthorizationError
from src.models import TokenPayload
from src.rate_limit import remember_account
from src.utils.datetime import utc_now

# OAuth2 scheme for token extraction
# This extracts the Bearer token from the Authorization header
reusable_oauth2 = OAuth2PasswordBearer(
    tokenUrl=f"{auth_settings.API_V1_STR}/auth/token"
)


# Same scheme, but a missing header gives "" instead of a 401: ``CurrentUser`` already
# refuses a request with no token, so a handler that only passes the token on to a
# step-up check can take it without a second auth gate. "" has no session, so a
# superuser with it is refused by step-up (fail closed).
_optional_oauth2 = OAuth2PasswordBearer(
    tokenUrl=f"{auth_settings.API_V1_STR}/auth/token", auto_error=False
)


async def _optional_token(
    token: Annotated[str | None, Depends(_optional_oauth2)],
) -> str:
    return token or ""


def _unauthorized(detail: str) -> AuthenticationError:
    return AuthenticationError(detail, headers={"WWW-Authenticate": "Bearer"})


async def get_db() -> AsyncGenerator[AsyncSession]:
    """
    Async database session dependency.

    Yields an AsyncSession for the request path.
    """
    async with async_session_factory() as session:
        yield session


# Typed dependency annotations
SessionDep = Annotated[AsyncSession, Depends(get_db)]
TokenDep = Annotated[str, Depends(reusable_oauth2)]
StepUpTokenDep = Annotated[str, Depends(_optional_token)]


def _token_user_id(token: str, *, app: str | None = None) -> uuid.UUID:
    """Validate a staff or account bearer token (never an app-scoped one).

    ``app`` also admits that one app's session; only ``optional_account`` passes it."""
    try:
        payload = decode_access_token(token)
        token_data = TokenPayload(**payload)
    except InvalidTokenError, ValidationError:
        raise _unauthorized(ERROR_INVALID_CREDENTIALS)
    if not token_data.sub:
        raise _unauthorized(ERROR_INVALID_CREDENTIALS)
    if token_data.app is not None and token_data.app != app:
        # App-scoped tokens (src/auth/apps.py) only work on their own app's routes.
        raise _unauthorized("This sign-in is limited to another app")
    try:
        return uuid.UUID(token_data.sub)
    except ValueError:
        raise _unauthorized(ERROR_INVALID_CREDENTIALS)


ERROR_SESSION_ENDED = "Your session has ended. Sign in again."


def _token_session_claims(token: str) -> tuple[uuid.UUID | None, str | None]:
    """The ``sid`` and ``sub`` of an already validated token (``sid`` None: legacy).

    A token that no longer decodes (for example it expired since the first check)
    is refused here rather than let through unchecked."""
    try:
        payload = decode_access_token(token)
    except InvalidTokenError:
        raise _unauthorized(ERROR_INVALID_CREDENTIALS) from None
    sid = payload.get("sid")
    if sid is None:
        return None, None
    try:
        return uuid.UUID(str(sid)), str(payload.get("sub") or "")
    except ValueError:
        raise _unauthorized(ERROR_INVALID_CREDENTIALS) from None


async def require_live_token_session(
    session: AsyncSession, token: str
) -> LoginSession | None:
    """Return the live session, refusing a signed-out, revoked or deleted one.

    Access tokens minted from a session carry its id (``sid``). Without this
    check a token kept working for its whole lifetime after logout, "sign out
    everywhere" or a password reset (break-test 28 Nov 2026, ASVS 7.4.1). The
    session must also belong to the token's user. Tokens without a ``sid``
    (``POST /auth/token``) are not tied to a session and return None."""
    session_id, subject = _token_session_claims(token)
    if session_id is None:
        return None
    login_session = await session.get(LoginSession, session_id)
    if (
        login_session is None
        or login_session.revoked_at is not None
        or str(login_session.user_id) != subject
    ):
        raise _unauthorized(ERROR_SESSION_ENDED)
    # Past its lifetime or idle timeout (#2915): revoke it (committed before the 401)
    # and say which, with a stable code.
    from src.auth.sessions import end_session_past_lifetime

    await end_session_past_lifetime(session=session, db_session=login_session)
    return login_session


def require_fresh_staff_session(login_session: LoginSession) -> None:
    """Staff routes check the account session's sign-in time themselves (#3842).

    Staff tools open only through a handoff, which checks the sign-in behind it
    (``app_service._require_fresh_login``). A copied account-session
    cookie can still be refreshed into a token with no ``app`` claim, so a staff
    route accepts an account session (the hub's, a password sign-in's, any name that
    is not a registered staff app) only while its ``auth_time`` (``signed_in_at``,
    carried through every refresh) is under ``FRESH_LOGIN_SECONDS`` old. A staff app's own session was
    fresh at its handoff and lives its normal length. Both bearer and browser
    cookie paths apply this rule to the validated session."""
    app = find_app(login_session.app_name)
    if app is not None and app.scope == "staff":
        return
    auth_time = login_session.signed_in_at or login_session.created_at
    if utc_now() > auth_time + timedelta(seconds=FRESH_LOGIN_SECONDS):
        raise staff_fresh_login_error()


def _token_app(token: str) -> str | None:
    """The ``app`` claim of a token already validated by ``_token_user_id``."""
    try:
        payload = decode_access_token(token)
        return TokenPayload(**payload).app
    except InvalidTokenError, ValidationError:
        return None


async def get_current_user(session: SessionDep, token: TokenDep) -> User:
    """
    Get current authenticated user dependency.

    This dependency chains two other dependencies:
    1. SessionDep - for database access
    2. TokenDep - for JWT token validation

    Returns the authenticated user if the token is valid.
    Raises AuthenticationError if token is invalid or user not found.

    This dependency is cached, so you can use it multiple times in
    chained dependencies without additional database queries."""
    user_id = _token_user_id(token)
    login_session = await require_live_token_session(session, token)
    if login_session is not None:
        require_fresh_staff_session(login_session)
    user = await get_authenticated_user(session, user_id)

    # Staff tokens carry no app claim. The session identifies a console sign-in.
    await require_privileged_mfa(session, user, login_session=login_session)
    # ADR-0037: the opaque database ID only, never name or email.
    sentry_sdk.set_tag("user_id", str(user.id))
    return user


async def get_account_user(session: SessionDep, token: TokenDep) -> User:
    """Any active, verified Barrels account, staff-approved or not (ADR-0017).

    Only for self-service routes about the caller's own account (profile,
    password, two-factor, sessions, access). Everything else uses CurrentUser,
    which keeps refusing accounts without staff approval.
    """
    user_id = _token_user_id(token)
    await require_live_token_session(session, token)
    return await get_authenticated_user(session, user_id, allow_unapproved=True)


#: Self-service apps whose own sessions may call the caller's-own-account routes
#: that use ``OwnAccountUser`` (ADR-0057: the account app at account.barrels.gd).
OWN_ACCOUNT_APPS = ("account",)


async def get_own_account_user(session: SessionDep, token: TokenDep) -> User:
    """The caller's own account, from an account token or an account-app session.

    For the few routes the account app calls about the caller's own account
    (profile photo). An app-scoped token is accepted only from an app in
    ``OWN_ACCOUNT_APPS`` and only while the person may use that app; every other
    route keeps refusing app tokens (``CurrentUser``, ``AccountUser``).
    """
    app = _token_app_claim(token)
    if app is not None and app not in OWN_ACCOUNT_APPS:
        raise _unauthorized("This sign-in is limited to another app")
    # Ordinary sign-ins keep the staff-approval gate the photo routes always had;
    # an account-app session is checked by that app's eligibility below.
    user_id = _token_user_id(token, app=app)
    await require_live_token_session(session, token)
    user = await get_authenticated_user(
        session,
        user_id,
        allow_unapproved=app is not None,
        session_app=app,
    )

    if app is None:
        await require_privileged_mfa(session, user, token=token)
        return user
    from src.auth.eligibility import is_eligible_for_app

    if not await is_eligible_for_app(session=session, user=user, app_key=app):
        raise _unauthorized("Sign in to this app to continue")
    # The same privileged-MFA gate as a full token (#2303): the handoff copies the
    # sign-in session's MFA time onto the account-app session, so staff who signed
    # in with their authenticator pass and staff without one are refused, as before.
    await require_privileged_mfa(session, user, token=token, app_key=app)
    return user


async def _own_account_any_user(
    session: SessionDep, token: TokenDep, allowed_apps: tuple[str, ...]
) -> User:
    app = _token_app_claim(token)
    if app is not None and app not in allowed_apps:
        raise _unauthorized("This sign-in is limited to another app")
    user_id = _token_user_id(token, app=app)
    await require_live_token_session(session, token)
    user = await get_authenticated_user(
        session,
        user_id,
        allow_unapproved=True,
        session_app=app,
    )
    if app is None:
        return user
    from src.auth.eligibility import is_eligible_for_app

    if not await is_eligible_for_app(session=session, user=user, app_key=app):
        raise _unauthorized("Sign in to this app to continue")
    return user


async def get_own_account_any_user(session: SessionDep, token: TokenDep) -> User:
    """The caller's own account for an end customer's routes (ADR-0058).

    Differs from ``get_own_account_user`` in two ways, and only for the full
    account token. It keeps the ``AccountUser`` rules: a registration still
    awaiting staff approval is allowed, and no privileged-MFA gate applies, so a
    customer's own list is never refused. An account-app session takes the same
    path as ``get_own_account_user``: only from ``OWN_ACCOUNT_APPS``, and only
    while the person is eligible for that app. Deactivated accounts get 401 on
    both. Every other app's token gets 401. The profile photo routes keep
    ``get_own_account_user`` unchanged.
    """
    return await _own_account_any_user(session, token, OWN_ACCOUNT_APPS)


#: Apps whose own sessions may call the three "confirm it's you" routes and no
#: other own-account route (owner decision, 11 Dec 2026, #3618): the Bookings
#: Studio asks for proof before changing payment settings. Never widen
#: ``OWN_ACCOUNT_APPS`` for this: profile and photo routes share that list.
CONFIRM_IDENTITY_APPS = ("account", "bookings")


async def get_confirm_identity_user(session: SessionDep, token: TokenDep) -> User:
    """``get_own_account_any_user`` for the confirm-it's-you routes only.

    Same eligibility check; the allow-list is ``CONFIRM_IDENTITY_APPS``.
    """
    return await _own_account_any_user(session, token, CONFIRM_IDENTITY_APPS)


#: Apps whose own sessions may send a climate data request (#4067): the GMS site
#: (registry key ``weather``) signs people in through single sign-on and posts for
#: them. Used by that route only; never widen ``OWN_ACCOUNT_APPS`` for this.
DATA_REQUEST_APPS = ("account", "weather")


async def get_data_request_user(session: SessionDep, token: TokenDep) -> User:
    """``get_own_account_any_user`` for the climate data request route only."""
    return await _own_account_any_user(session, token, DATA_REQUEST_APPS)


#: Apps whose own sessions may open and sync a Scan job (ADR-0076 amendment 2,
#: access tier 1): the Scan PWA signs in as ``ticketing``. Used by the Scan routes
#: only; never widen ``OWN_ACCOUNT_APPS`` for this.
SCAN_APPS = ("account", "ticketing")


async def get_scan_user(session: SessionDep, token: TokenDep) -> User:
    """``get_own_account_any_user`` for the Scan routes: also accepts ``ticketing``."""
    user = await _own_account_any_user(session, token, SCAN_APPS)
    app = _token_app_claim(token)
    if app == "ticketing":
        # As the ticketing routes do (``require_ticketing_app_user``): the app is
        # privileged for everyone, so every request, ordinary door staff included,
        # needs an enrolled authenticator and a session that passed it.
        await require_mfa_session(session, user, token=token, app_key=app)
    return user


def token_app_claim(token: str) -> str | None:
    """The token's ``app`` claim, or None for a full account token."""
    return _token_app_claim(token)


def _token_app_claim(token: str) -> str | None:
    """The ``app`` claim, or None; invalid tokens fail in ``_token_user_id``."""
    try:
        payload = decode_access_token(token)
        return TokenPayload(**payload).app
    except InvalidTokenError, ValidationError:
        return None


def _superuser_only_app_session(user: User, session_app: str | None) -> bool:
    """A superuser on a superuser-only app (barrels-admin) is not held by staff
    approval (ADR-0059 rule 5). Any other app, or an account token, is unchanged."""
    return (
        user.is_superuser
        and session_app is not None
        and is_registered(session_app)
        and get_app(session_app).superuser_only
    )


async def get_authenticated_user(
    session: AsyncSession,
    user_id: uuid.UUID,
    *,
    allow_unapproved: bool = False,
    session_app: str | None = None,
) -> User:
    """Apply the same live account and role checks for every credential type.

    ``session_app`` is the app claim of the token the caller validated (``None`` for
    an account token). It stamps how the actor signed in, once per request."""
    stmt = (
        select(User)
        .where(User.id == user_id)
        .options(
            selectinload(cast(Any, User.roles)).selectinload(
                cast(Any, Role.permissions)
            ),
            selectinload(cast(Any, User.user_image)),
        )
    )
    result = await session.execute(stmt)
    user = result.scalars().unique().first()
    if not user:
        raise _unauthorized(ERROR_INVALID_CREDENTIALS)
    if not user.is_active:
        raise _unauthorized(ERROR_INACTIVE_USER)
    if (
        user.registration_pending
        and not allow_unapproved
        and not _superuser_only_app_session(user, session_app)
    ):
        raise AuthorizationError("Your registration is awaiting administrator approval")
    if user.password_setup_pending and user.email_verified_at is None:
        raise AuthorizationError("Finish account activation before continuing")
    from src.auth.access import load_effective_roles

    await load_effective_roles(session, user)
    # Attribute this request's audited changes to the signed-in person, and say the
    # sign-in was an account session (app sessions set their own, see organisations).
    from src.audit.service import set_actor, set_actor_session

    set_actor(session, user.id)
    set_actor_session(session, app=session_app)
    return user


# Convenience type annotations for common dependencies
# Use these in route parameters for clean, readable code
CurrentUser = Annotated[User, Depends(get_current_user)]
AccountUser = Annotated[User, Depends(get_account_user)]
OwnAccountUser = Annotated[User, Depends(get_own_account_user)]
OwnAccountAnyUser = Annotated[User, Depends(get_own_account_any_user)]
DataRequestUser = Annotated[User, Depends(get_data_request_user)]
ScanUser = Annotated[User, Depends(get_scan_user)]
ConfirmIdentityUser = Annotated[User, Depends(get_confirm_identity_user)]
SettingsDep = Annotated[Settings, Depends(get_settings)]


async def remember_account_limit(request: Request, current_user: AccountUser) -> User:
    """``AccountUser`` that also keys the route's rate limit on the account
    (``rate_limit.account_address``). Use with a limiter whose key_func is that."""
    remember_account(request, current_user.id)
    return current_user


RateLimitedAccountUser = Annotated[User, Depends(remember_account_limit)]


async def remember_own_account_limit(
    request: Request, current_user: OwnAccountUser
) -> User:
    """``OwnAccountUser`` that also keys the route's rate limit on the account."""
    remember_account(request, current_user.id)
    return current_user


RateLimitedOwnAccountUser = Annotated[User, Depends(remember_own_account_limit)]


async def remember_own_account_any_limit(
    request: Request, current_user: OwnAccountAnyUser
) -> User:
    """``OwnAccountAnyUser`` that also keys the route's rate limit on the account."""
    remember_account(request, current_user.id)
    return current_user


RateLimitedOwnAccountAnyUser = Annotated[User, Depends(remember_own_account_any_limit)]


async def remember_scan_limit(request: Request, current_user: ScanUser) -> User:
    """``ScanUser`` that also keys the route's rate limit on the account."""
    remember_account(request, current_user.id)
    return current_user


RateLimitedScanUser = Annotated[User, Depends(remember_scan_limit)]


async def remember_confirm_identity_limit(
    request: Request, current_user: ConfirmIdentityUser
) -> User:
    """``ConfirmIdentityUser`` that also keys the route's rate limit on the account."""
    remember_account(request, current_user.id)
    return current_user


RateLimitedConfirmIdentityUser = Annotated[
    User, Depends(remember_confirm_identity_limit)
]


async def get_current_active_superuser(current_user: CurrentUser) -> User:
    """Shared superuser dependency (canonical in src.dependencies)."""
    if not current_user.is_superuser:
        raise AuthorizationError(ERROR_INSUFFICIENT_PRIVILEGES)
    return current_user


def is_user_manager(user: User) -> bool:
    """Superuser or holder of user.manage (delegated account administration)."""
    from src.auth.policy import has_permission

    return user.is_superuser or has_permission(
        current_user=user, permission_key="user.manage"
    )


async def get_current_user_manager(current_user: CurrentUser) -> User:
    """Allow superusers and users holding the user.manage permission.

    user.manage delegates account administration (create staff logins,
    deactivate leavers) to hr-admins; anything touching superuser status or
    role/permission definitions stays superuser-only via in-route guards.
    """
    if not is_user_manager(current_user):
        raise AuthorizationError(ERROR_INSUFFICIENT_PRIVILEGES)
    return current_user


async def get_current_role_assigner(current_user: CurrentUser) -> User:
    """Allow superusers and holders of user.roles.assign (split from user.manage, #3424).

    Each grant is still checked against the caller's scope and delegation ceiling."""
    from src.auth.policy import has_permission

    if not (
        current_user.is_superuser
        or has_permission(current_user=current_user, permission_key="user.roles.assign")
    ):
        raise AuthorizationError(ERROR_INSUFFICIENT_PRIVILEGES)
    return current_user


AdminUser = Annotated[User, Depends(get_current_active_superuser)]


async def get_current_mfa_superuser(
    admin: AdminUser, session: SessionDep, token: TokenDep
) -> User:
    """Superuser with an enrolled authenticator and a session that passed MFA.

    Applies in every environment, whatever ``AUTH_PRIVILEGED_MFA_MODE`` says."""
    from src.auth import privileged_mfa

    superuser_mfa.require_superuser_mfa(admin)
    await privileged_mfa.require_mfa_session(session, admin, token=token)
    return admin


MfaAdminUser = Annotated[User, Depends(get_current_mfa_superuser)]


async def get_step_up_superuser(
    admin: MfaAdminUser, session: SessionDep, token: TokenDep
) -> User:
    """``MfaAdminUser`` on a barrels-admin session that stepped up in the last
    ``AUTH_STEP_UP_MAX_AGE_MINUTES`` (ADR-0070). Otherwise 403 ``step_up_required``."""
    from src.auth import step_up

    await step_up.require_step_up(session, admin, token)
    return admin


StepUpAdminUser = Annotated[User, Depends(get_step_up_superuser)]


async def require_console_step_up(
    current_user: CurrentUser, session: SessionDep, token: TokenDep
) -> None:
    """Route dependency for role writes: a superuser needs a fresh step-up on a
    console or GMS portal session (#4203). A sid-less token is refused."""
    from src.auth import step_up

    await step_up.require_step_up_on_console(session, current_user, token)


ConsoleStepUp = Annotated[None, Depends(require_console_step_up)]


async def require_assignment_step_up(
    current_user: CurrentUser, session: SessionDep, token: TokenDep
) -> None:
    """``require_console_step_up`` for giving, changing and ending one person's role,
    which Barrels HR does too: a fresh code on its session counts here. A write that
    touches a console role still needs the console's own (the handler checks it)."""
    from src.auth import step_up

    await step_up.require_step_up_on_console(
        session, current_user, token, also=(step_up.HR_APP_KEY,)
    )


def require_global_permission(
    permission_key: str, *, superuser_mfa_session: bool = False
) -> Callable[..., Awaitable[User]]:
    """Route dependency: the caller holds one global key (a superuser holds every one).

    For platform-wide routes that were superuser-only: the key lets an administrator be
    given a single action through a role (#3424). The key must be declared and
    ``risk="elevated"`` or above (checked here, at definition), and a holder who is not
    a superuser must have an enrolled second factor and a session that passed it, in
    every environment and whatever ``AUTH_PRIVILEGED_MFA_MODE`` says (the same rule as
    ADR-0050 staff keys). A superuser is unchanged: these routes never asked for more,
    unless ``superuser_mfa_session`` is set, for routes whose superuser check already
    asked for an enrolled authenticator and an MFA-passed session (``MfaAdminUser``)."""
    from src.auth.permissions import ALL_PERMISSION_KEYS, TWO_STEP_PERMISSION_KEYS

    if permission_key not in ALL_PERMISSION_KEYS:
        raise ValueError(f"Not a declared permission key: {permission_key}")
    if permission_key not in TWO_STEP_PERMISSION_KEYS:
        raise ValueError(
            f"Key must be declared risk='elevated' or above: {permission_key}"
        )

    async def dependency(
        current_user: CurrentUser, session: SessionDep, token: TokenDep
    ) -> User:
        from src.auth import privileged_mfa
        from src.auth.policy import require_permission

        require_permission(current_user=current_user, permission_key=permission_key)
        if current_user.is_superuser and superuser_mfa_session:
            superuser_mfa.require_superuser_mfa(current_user)
        if superuser_mfa_session or not current_user.is_superuser:
            await privileged_mfa.require_mfa_session(session, current_user, token=token)
        return current_user

    return dependency


async def require_holder_step_up(
    current_user: CurrentUser, session: SessionDep, token: TokenDep
) -> None:
    """The step-up half of ``require_global_permission_step_up``.

    A superuser gets exactly ``StepUpAdminUser``'s checks (their own authenticator, an
    MFA-passed session, a fresh step-up). Anyone else needs an MFA-passed session with a
    fresh step-up, the proof non-superuser staff already use (``step_up.require_step_up``).
    Its own function so the tests can open it and the step-up guard test can name it."""
    from src.auth import step_up

    if current_user.is_superuser:
        superuser_mfa.require_superuser_mfa(current_user)
    await step_up.require_step_up(session, current_user, token)


async def require_portal_holder_step_up(
    current_user: CurrentUser, session: SessionDep, token: TokenDep
) -> None:
    """``require_holder_step_up`` for the account screens of the GMS portal (#3424).

    The step-up must sit on the session the caller acts from: ``barrels-admin`` (the
    console) or ``gaa-admin`` (the GMS portal, whose Users dialogs prompt for the code,
    #4203). A session of any other app, or none, gets 403 ``step_up_required``. Its own
    function so the tests can open it and the step-up guard test can name it."""
    from src.auth import step_up

    if current_user.is_superuser:
        superuser_mfa.require_superuser_mfa(current_user)
    await step_up.require_step_up_on_portal(session, current_user, token)


def require_global_permission_step_up(
    permission_key: str,
) -> Callable[..., Awaitable[User]]:
    """``require_global_permission`` plus a fresh step-up, for routes that were
    superuser-only with step-up (#3424). Same definition-time checks on the key."""
    holds_key = require_global_permission(permission_key)

    async def dependency(
        user: Annotated[User, Depends(holds_key)],
        _step_up: Annotated[None, Depends(require_holder_step_up)],
    ) -> User:
        return user

    return dependency


async def get_portal_step_up_superuser(
    admin: MfaAdminUser,
    _step_up: Annotated[None, Depends(require_portal_holder_step_up)],
) -> User:
    """``MfaAdminUser`` (enrolled authenticator, MFA-passed session) plus a fresh
    step-up on the console or the GMS portal (#3424). For account actions that mint
    access and so stay superuser-only: issuing an activation link and vouching."""
    return admin


PortalStepUpAdmin = Annotated[User, Depends(get_portal_step_up_superuser)]


async def get_current_mfa_sign_in_setup_issuer(
    current_user: CurrentUser, session: SessionDep, token: TokenDep
) -> User:
    """Holder of user.sign_in_setup.issue (or a superuser) whose session passed the
    authenticator (split from user.manage, #3424).

    Unlike ``get_current_user`` this applies in every environment, whatever
    ``AUTH_PRIVILEGED_MFA_MODE`` says, for account-recovery powers."""
    from src.auth import privileged_mfa
    from src.auth.policy import require_permission

    require_permission(
        current_user=current_user, permission_key="user.sign_in_setup.issue"
    )
    await privileged_mfa.require_mfa_session(session, current_user, token=token)
    return current_user


MfaSignInSetupIssuer = Annotated[User, Depends(get_current_mfa_sign_in_setup_issuer)]


async def optional_account(
    request: Request, session: AsyncSession, *, app: str | None = None
) -> User | None:
    """The signed-in account behind a bearer header, or None.

    For public routes that stay anonymous but apply a rule to a signed-in
    caller (for example the verified-email deposit gate, ADR-0018). It reads the
    header itself so the route's OpenAPI security stays public, and a missing or
    bad credential never fails the request: browsing needs no sign-in. ``app``
    also recognises that app's own session (for example ``bookings``), so its
    users are not mistaken for guests; it grants nothing, it only names the caller."""
    scheme, _, token = request.headers.get("Authorization", "").partition(" ")
    if scheme.lower() != "bearer" or not token.strip():
        return None
    try:
        token_app = _token_app(token.strip())
        user_id = _token_user_id(token.strip(), app=app)
        # Before the lookup, which names the actor for audit: an ended session
        # is a guest and must not be attributed.
        await require_live_token_session(session, token.strip())
        user = await get_authenticated_user(
            session,
            user_id,
            allow_unapproved=True,
            session_app=token_app,
        )
        if app is not None and token_app == app:
            # An app session counts only while the account still holds that
            # app's access (the check user_for_app makes).
            from src.auth.eligibility import is_eligible_for_app

            if not await is_eligible_for_app(session=session, user=user, app_key=app):
                # A guest from here on: undo the audit attribution made above.
                from src.audit.service import clear_actor_session, set_actor

                set_actor(session, None)
                clear_actor_session(session)
                return None
        return user
    except AuthenticationError, AuthorizationError:
        return None
