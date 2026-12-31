"""Step-up verification for high-impact admin actions (ADR-0070 section 3).

A person on a ``barrels-admin`` session that already passed two-step sign-in re-enters
a current authenticator code. That stamps ``session.step_up_verified_at``. Routes that
move money, change roles, write secrets or touch feature flags then call
``require_step_up``, which refuses a missing or stale stamp with 403 and the stable
body ``code="step_up_required"`` (the pattern of ``apps.AUTHENTICATOR_REQUIRED_CODE``).

Recovery codes are never accepted here: they are single-use fallbacks for losing the
authenticator, not proof of holding it now. A wrong code counts on the same per-account
factor lockout as sign-in (``lockout.factor_lockout``), so the two share one budget.
"""

import uuid
from collections.abc import Sequence
from datetime import UTC, datetime, timedelta

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import totp
from src.auth.account_security import record_factor_failure, record_security
from src.auth.config import auth_settings
from src.auth.exceptions import AccountLockedError
from src.auth.lockout import factor_lockout
from src.auth.models import (
    Permission,
    Role,
    RolePermissionLink,
    User,
    UserRoleAssignment,
    UserRoleLink,
)
from src.auth.models import Session as LoginSession
from src.auth.privileged_mfa import require_mfa_session, session_id_from_token
from src.auth.superuser_mfa import has_authenticator
from src.exceptions import AppException, AuthorizationError
from src.utils.datetime import utc_now

#: Stable ``code`` in the 403 body when a protected action needs a fresh step-up.
STEP_UP_REQUIRED_CODE = "step_up_required"
STEP_UP_APP_KEY = "barrels-admin"
#: Apps whose own sessions may be stepped up with an authenticator code besides the
#: admin console: Barrels HR and the GMS portal (`gaa-admin`, whose payroll screens
#: read the same pay), so a person reading the whole organisation's pay can prove it
#: is them where they read it (#3934). Every console check still asks for
#: ``barrels-admin`` by name, so a stamp here never opens the console.
STEP_UP_APP_KEYS = (STEP_UP_APP_KEY, "hr", "gaa-admin")
#: Operations sessions take a code too, for the Janitor access writes alone (#5225).
#: Every other check refuses their stamp unless it passes ``include_ops=True``.
OPS_APP_KEY = "ops"
#: What a step-up stamp can approve (#4247). Every registered passkey action other than
#: ``view_pay`` is stored as ``other_admin``.
ACTION_VIEW_PAY = "view_pay"
ACTION_OTHER_ADMIN = "other_admin"


def stamp_action(action: str | None) -> str | None:
    """The action a stamp stores for a requested ``action`` key (None stays None)."""
    if action is None:
        return None
    return ACTION_VIEW_PAY if action == ACTION_VIEW_PAY else ACTION_OTHER_ADMIN


CONSOLE_ACCESS_KEY = "app.barrels-admin.access"
CONSOLE_ROLE_PREFIX = "console-"
AUDIT_STEP_UP = "step_up"
AUDIT_STEP_UP_FAILED = "step_up_failed"


class StepUpRequiredError(AppException):
    """403 whose body carries ``code="step_up_required"``; the sentence is for people."""

    def __init__(self) -> None:
        super().__init__(
            "Enter a current authenticator code to continue with this action.", 403
        )
        self.extra = {"code": STEP_UP_REQUIRED_CODE}


def _aware_utc(value: datetime) -> datetime:
    """``value`` as UTC. The column is timestamptz, so the stamp is written aware: a
    naive value would be read in the database session's zone, not UTC."""
    if value.tzinfo is None:
        return value.replace(tzinfo=UTC)
    return value.astimezone(UTC)


def _now() -> datetime:
    return _aware_utc(utc_now())


def is_fresh(stamp: datetime | None) -> bool:
    """True when ``stamp`` is set and within ``AUTH_STEP_UP_MAX_AGE_MINUTES``."""
    if stamp is None:
        return False
    age = _now() - _aware_utc(stamp)
    return (
        timedelta(0)
        <= age
        <= timedelta(minutes=auth_settings.AUTH_STEP_UP_MAX_AGE_MINUTES)
    )


async def _login_session(session: AsyncSession, token: str) -> LoginSession | None:
    session_id = session_id_from_token(token)
    if session_id is None:
        return None
    return await session.get(LoginSession, session_id)


async def current_stamp(session: AsyncSession, token: str) -> datetime:
    """The stamp ``verify_step_up`` just wrote, for the response body."""
    session_id = session_id_from_token(token)
    row = await session.get(LoginSession, session_id) if session_id else None
    if row is None or row.step_up_verified_at is None:
        raise StepUpRequiredError()
    return _aware_utc(row.step_up_verified_at)


async def require_step_up(
    session: AsyncSession,
    user: User,
    token: str,
    app_key: str | None = STEP_UP_APP_KEY,
    action: str = ACTION_OTHER_ADMIN,
    *,
    include_ops: bool = False,
) -> LoginSession:
    """Refuse unless this ``app_key`` session passed two-step sign-in and stepped up
    within the window. Returns the session row. ``app_key=None`` means a session that
    is not scoped to an app (the app a token names is the caller's to pass).

    ``action`` is what the caller protects (``view_pay`` or ``other_admin``). A stamp
    that named an action opens only that one (#4247); a stamp that named none keeps its
    session-wide scope.

    An Operations session is refused whatever its stamp, unless ``include_ops=True``
    (#5225). The session row decides, not ``app_key``: a staff app's token names no app,
    so callers that pass on what the token says pass None."""
    await require_mfa_session(session, user, token=token, app_key=app_key)
    login_session = await _login_session(session, token)
    if login_session is None or not is_fresh(login_session.step_up_verified_at):
        raise StepUpRequiredError()
    if login_session.app_name == OPS_APP_KEY and not include_ops:
        raise StepUpRequiredError()
    if login_session.step_up_action not in (None, action):
        raise StepUpRequiredError()
    # A stamp from a passkey (ADR-0082 decision 6) never stands for a superuser, who
    # steps up with the authenticator app.
    if login_session.step_up_credential_id is not None and user.is_superuser:
        raise StepUpRequiredError()
    # Whoever has no authenticator app steps up with a passkey. A "confirm it's you"
    # stamp (a password or an emailed code, ``confirm_identity``) is not that proof.
    if not has_authenticator(user) and login_session.step_up_credential_id is None:
        raise StepUpRequiredError()
    return login_session


#: The GMS portal's app key: its own session steps up with ``gaa-admin`` as the app.
GMS_PORTAL_APP_KEY = "gaa-admin"
#: Barrels HR, for the writes whose screens live there (``also``).
HR_APP_KEY = "hr"


async def require_step_up_on_console(
    session: AsyncSession,
    user: User,
    token: str,
    *,
    console_only: bool = False,
    include_holders: bool = False,
    include_ops: bool = False,
    also: tuple[str, ...] = (),
) -> None:
    """Step-up for a superuser's role and access writes.

    ``also`` names further apps whose own screens make this one write, such as Barrels
    HR for the roles of a job (ADR-0055). Their session needs the same fresh code; it
    never counts with ``console_only``.

    ``include_holders=True`` asks a non-superuser key holder for the same step-up
    (console or GMS portal session) instead of skipping them (#3424).

    A delegated non-superuser manager (``user.manage`` or a key split from it) is never asked: those routes
    keep their permission checks (ADR-0070 section 6). A superuser must hold a fresh
    step-up on the session they act from: ``barrels-admin`` (the console) or
    ``gaa-admin`` (the GMS portal, whose screens prompt for the code, #4203). A token
    with no session (``POST /auth/token``) or a session of any other app cannot step
    up and gets 403 ``step_up_required``. ``console_only=True`` accepts the console
    session alone (writes that touch console access, see
    ``require_step_up_for_console_roles``). ``include_ops=True`` also accepts an
    Operations session's own step-up, for the Janitor access writes made there (#5225);
    ``console_only`` wins over it."""
    if not user.is_superuser and not include_holders:
        return
    login_session = await _login_session(session, token)
    allowed: tuple[str, ...] = (STEP_UP_APP_KEY,)
    if not console_only:
        allowed += (GMS_PORTAL_APP_KEY, *also)
        if include_ops:
            allowed += (OPS_APP_KEY,)
    if login_session is None or login_session.app_name not in allowed:
        raise StepUpRequiredError()
    await require_step_up(
        session,
        user,
        token,
        app_key=login_session.app_name,
        include_ops=include_ops,
    )


async def require_step_up_on_portal(
    session: AsyncSession, user: User, token: str
) -> None:
    """Fresh step-up for a keyed account action (#3424), for any caller.

    Like ``require_step_up_on_console`` without its superuser-only shortcut: the holder
    of a global key is asked too. The session must be ``barrels-admin`` or the GMS
    portal's ``gaa-admin``, and carry its own fresh stamp; otherwise 403
    ``step_up_required``."""
    login_session = await _login_session(session, token)
    if login_session is None or login_session.app_name not in (
        STEP_UP_APP_KEY,
        GMS_PORTAL_APP_KEY,
    ):
        raise StepUpRequiredError()
    await require_step_up(session, user, token, app_key=login_session.app_name)


def is_console_role_name(name: str | None) -> bool:
    return name is not None and name.startswith(CONSOLE_ROLE_PREFIX)


async def is_console_role(session: AsyncSession, role_id: uuid.UUID) -> bool:
    """Whether a role is a ``console-*`` role or carries the console access key."""
    name = await session.scalar(select(Role.name).where(Role.id == role_id))
    if is_console_role_name(name):
        return True
    return bool(
        await session.scalar(
            select(RolePermissionLink.role_id)
            .join(Permission, Permission.id == RolePermissionLink.permission_id)
            .where(
                RolePermissionLink.role_id == role_id,
                Permission.key == CONSOLE_ACCESS_KEY,
            )
            .limit(1)
        )
    )


async def holds_console_role(session: AsyncSession, user_id: uuid.UUID) -> bool:
    """Whether the account holds a console role, as a plain link or an assignment not yet
    ended. Employment state and the account's own ``is_active`` are ignored on purpose:
    a deactivated or ended-employment account keeps its rows, and reactivating or
    restoring it puts them back in effect (#3453, #3347). Read-only."""
    now = utc_now()
    role_ids = set(
        (
            await session.scalars(
                select(UserRoleLink.role_id).where(UserRoleLink.user_id == user_id)
            )
        ).all()
    )
    role_ids.update(
        (
            await session.scalars(
                select(UserRoleAssignment.role_id).where(
                    UserRoleAssignment.user_id == user_id,
                    UserRoleAssignment.effective_to.is_(None)
                    | (UserRoleAssignment.effective_to > now),
                )
            )
        ).all()
    )
    for role_id in sorted(role_ids):
        if await is_console_role(session, role_id):
            return True
    return False


async def require_step_up_to_reactivate(
    session: AsyncSession, actor: User, token: str, target: User
) -> None:
    """Reactivating an inactive account that holds a console role, or is a superuser,
    revives console access, so it needs the same real step-up as granting the role (no
    GMS portal exception, #3453). Call before any write; a no-op for an active target
    or a non-superuser actor."""
    if target.is_active or not actor.is_superuser:
        return
    # An inactive superuser keeps the flag, and the flag admits to the console too.
    if target.is_superuser or await holds_console_role(session, target.id):
        await require_step_up_on_console(session, actor, token, console_only=True)


async def require_step_up_for_console_roles(
    session: AsyncSession,
    user: User,
    token: str,
    *,
    role_ids: Sequence[uuid.UUID] = (),
    role_names: Sequence[str | None] = (),
    permission_keys: Sequence[str] = (),
) -> None:
    """Real step-up, from the console session alone, when the write touches console access.

    The shared role and role-assignment routes accept a superuser's GMS portal step-up
    (#4203). That must not reach the console: a write is
    protected when it names a ``console-*`` role or one that carries
    ``app.barrels-admin.access``, or sets that key on a role. Call it from the handler
    before the write, with every role the write touches (the new name and key list of
    an edit, the stored role of an assignment)."""
    protected = (
        any(is_console_role_name(name) for name in role_names)
        or CONSOLE_ACCESS_KEY in permission_keys
        or any([await is_console_role(session, role_id) for role_id in role_ids])
    )
    if protected:
        await require_step_up_on_console(session, user, token, console_only=True)


async def verify_step_up(
    session: AsyncSession,
    user: User,
    token: str,
    code: str,
    action: str | None = None,
) -> None:
    """Check an authenticator code and stamp the session. Raises on every failure.

    Order: the session must be a two-step ``barrels-admin``, ``hr``, ``gaa-admin`` or ``ops``
    session (403), the account must not be locked (429), then the code is checked. A wrong code counts toward the
    factor lockout and is audited; a right one clears the count and is audited."""
    login_session = await _login_session(session, token)
    app_key = (
        login_session.app_name
        if login_session is not None
        and login_session.app_name in (*STEP_UP_APP_KEYS, OPS_APP_KEY)
        else STEP_UP_APP_KEY
    )
    await require_mfa_session(session, user, token=token, app_key=app_key)
    if login_session is None or not has_authenticator(user):
        raise AuthorizationError("Sign in again with your authenticator")
    if await factor_lockout.is_locked(str(user.id)):
        raise AccountLockedError()
    if not await totp.accept_code(session, user, code):
        await record_factor_failure(session, user, audit_each=False)
        await record_security(session, user, AUDIT_STEP_UP_FAILED)
        await session.commit()
        raise AppException("Invalid or expired authenticator code", 400)
    await factor_lockout.reset(str(user.id))
    login_session.step_up_verified_at = _now()
    login_session.step_up_credential_id = None
    login_session.step_up_action = stamp_action(action)
    session.add(login_session)
    await record_security(session, user, AUDIT_STEP_UP, app=login_session.app_name)
    await session.commit()


__all__ = [
    "AUDIT_STEP_UP",
    "AUDIT_STEP_UP_FAILED",
    "STEP_UP_APP_KEYS",
    "STEP_UP_REQUIRED_CODE",
    "StepUpRequiredError",
    "holds_console_role",
    "is_fresh",
    "require_step_up",
    "require_step_up_on_console",
    "require_step_up_on_portal",
    "require_step_up_to_reactivate",
    "verify_step_up",
]
