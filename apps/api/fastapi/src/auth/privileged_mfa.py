"""Staged privileged MFA policy, shared by bearer and cookie authentication."""

import uuid

import jwt
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import apps, service
from src.auth.config import auth_settings
from src.auth.exceptions import SignInAgainError
from src.auth.models import Session as LoginSession
from src.auth.models import User
from src.auth.permissions import TWO_STEP_PERMISSION_KEYS
from src.auth.second_factor import has_passkey_factor
from src.auth.superuser_mfa import has_authenticator
from src.auth.utils import decode_access_token
from src.exceptions import AuthorizationError

# Stable machine-readable suffix of the 403 detail (the detail still starts with
# "Set up two-step verification", which GAA Admin and the auth app match to send
# the person to account security) for a privileged account that
# has not enrolled an authenticator. Account security stays reachable to enrol.
ENROLMENT_REQUIRED_CODE = "mfa_enrolment_required"

# Anyone who can manage users or approve/publish CAP warnings is privileged, and so is
# every holder of the admin console access key (the console-* roles, ADR-0070): the key
# is held by people whose tokens reach routes that check only a key, so every token of a
# holder (account session, app session or one with no session) is MFA-checked, not only
# their barrels-admin sessions. The list is derived from each key's declared ``risk``
# (``PermissionDef``, ADR-0080): declare ``risk="elevated"`` or ``"privileged"`` in the
# owning manifest to add a key; this module names no product key.
PRIVILEGED_PERMISSION_KEYS = TWO_STEP_PERMISSION_KEYS


async def is_privileged(session: AsyncSession, user: User) -> bool:
    if user.is_superuser:
        return True
    from src.auth.access import effective_roles

    # One role lookup for every key (all are global keys, none organisation-bound).
    held = {
        permission.key.lower()
        for role in await effective_roles(session, user)
        for permission in role.permissions
    }
    return any(key in held for key in PRIVILEGED_PERMISSION_KEYS)


async def is_enrolment_privileged(session: AsyncSession, user: User) -> bool:
    """Privileged for authenticator enrolment only (ADR-0061).

    ``is_privileged``, or holding the access of an app whose ``privileged_members``
    is on. Used by ``totp_enrolment`` alone (emailed code, ending other sessions, the
    email-change guard). Sign-in enforcement and the sign-in-setup ceiling keep using
    ``is_privileged``, so an app's setting never changes who must sign in with an
    authenticator.
    """
    if await is_privileged(session, user):
        return True
    for app in apps.all_apps():
        if app.privileged_members and await service.is_eligible_for_app(
            session=session, user=user, app_key=app.key
        ):
            return True
    return False


def session_id_from_token(token: str) -> uuid.UUID | None:
    """The ``sid`` claim of a bearer JWT, or None when absent or malformed.

    Raises 401 for an invalid token."""
    try:
        payload = decode_access_token(token)
    except jwt.InvalidTokenError:
        raise SignInAgainError() from None
    try:
        return uuid.UUID(str(payload.get("sid", "")))
    except ValueError:
        return None


async def require_mfa_session(
    session: AsyncSession,
    user: User,
    *,
    token: str | None = None,
    login_session: LoginSession | None = None,
    app_key: str | None = None,
) -> None:
    """Mode-independent check: an enrolled second factor and a session that passed MFA.

    A bearer token without a ``sid`` (legacy) or whose session never completed the
    factor check (``mfa_verified_at`` empty) is refused."""
    if login_session is None and token is not None:
        session_id = session_id_from_token(token)
        if session_id is not None:
            login_session = await session.get(LoginSession, session_id)
    # An authenticator app, or a passkey for staff who are not superusers (ADR-0082
    # decision 6); a superuser's passkey never counts as enrolment.
    if not has_authenticator(user) and not await has_passkey_factor(session, user):
        raise AuthorizationError(
            "Set up two-step verification and save recovery codes in account "
            "security before using privileged staff tools "
            f"({ENROLMENT_REQUIRED_CODE})"
        )
    if (
        login_session is None
        or login_session.user_id != user.id
        or (
            login_session.app_name != app_key
            if app_key
            else apps.is_app_scoped(login_session.app_name)
        )
        or not service.is_session_active(login_session)
        or login_session.mfa_verified_at is None
        # A passkey never stands in for a superuser's authenticator (ADR-0082
        # decision 6): a stamp given while the person was staff dies when they become
        # a superuser.
        or (login_session.mfa_method == "passkey" and user.is_superuser)
    ):
        raise AuthorizationError(
            "Sign in again with your authenticator or recovery code before using privileged staff tools"
        )


async def _is_console_session(
    session: AsyncSession,
    *,
    login_session: LoginSession | None,
    token: str | None,
    target_app: str | None,
) -> bool:
    """Whether the sign-in is for an app admitted by access key (the admin console).

    Every console role holder is privileged (ADR-0070): admission to such an app is
    only ever given to a superuser or a holder of its access key, so a session of the
    app, or a handoff to it, stands for that. Looks at nothing else, so a plain
    request of a non-console person costs no extra query.
    """
    app_key = target_app
    if app_key is None and login_session is None and token is not None:
        try:
            session_id = session_id_from_token(token)
        except SignInAgainError:
            return False
        if session_id is not None:
            login_session = await session.get(LoginSession, session_id)
    if app_key is None and login_session is not None:
        app_key = login_session.app_name
    if app_key is None:
        return False
    app = apps.find_app(app_key)
    return app is not None and app.access_key is not None


async def require_privileged_mfa(
    session: AsyncSession,
    user: User,
    *,
    token: str | None = None,
    login_session: LoginSession | None = None,
    app_key: str | None = None,
    target_app: str | None = None,
) -> None:
    """Refuse a privileged person whose session did not pass the authenticator.

    ``target_app`` is the app a handoff is for, when ``login_session`` is the account
    session that starts it. A session of an app admitted by access key (the admin
    console), or a handoff to one, counts as privileged for every holder."""
    if auth_settings.AUTH_PRIVILEGED_MFA_MODE != "enforce":
        return
    if not await is_privileged(session, user) and not await _is_console_session(
        session, login_session=login_session, token=token, target_app=target_app
    ):
        return
    await require_mfa_session(
        session, user, token=token, login_session=login_session, app_key=app_key
    )
