"""Browser sessions and access-token issuing."""

import logging
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import ColumnElement, and_, func, literal, or_, select, true, update
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.apps import (
    all_apps,
    find_app,
    get_app,
    is_app_scoped,
    is_registered,
    session_cap,
)
from src.auth.audit_events import SESSION_REVOKED, record_auth_event
from src.auth.config import auth_settings
from src.auth.eligibility import (
    is_eligible_for_app,
    is_staff_eligible,
    require_approved_account,
)
from src.auth.models import Session as AuthSession
from src.auth.models import (
    User,
)
from src.auth.schemas import (
    SessionCreate,
)
from src.auth.second_factor import METHOD_RECOVERY, METHOD_TOTP, passkey_counts
from src.auth.session_policy import (
    SessionLifetimeError,
    absolute_end,
    can_unlock,
    end_reason,
    session_policy,
)
from src.auth.user_queries import get_user_by_id
from src.auth.utils import (
    create_access_token,
    create_session_token,
    hash_session_token,
)
from src.exceptions import AppException
from src.utils.datetime import utc_now


def get_legacy_access_token_expires_delta() -> timedelta:
    """Get the existing access-token TTL used by direct-token clients."""
    return timedelta(minutes=auth_settings.ACCESS_TOKEN_EXPIRE_MINUTES)


def get_session_access_token_expires_delta() -> timedelta:
    """Get the short-lived access-token TTL used by session-backed clients."""
    return timedelta(minutes=auth_settings.SESSION_ACCESS_TOKEN_EXPIRE_MINUTES)


def get_session_expires_delta() -> timedelta:
    """Get the persisted session TTL used by web clients."""
    return timedelta(days=auth_settings.SESSION_EXPIRE_DAYS)


def issue_access_token_for_user(
    *,
    user: User,
    db_session: AuthSession,
    expires_delta: timedelta | None = None,
    app: str | None = None,
) -> tuple[str, Any]:
    """Issue an access token for a persisted session and return its expiry.

    The session is required: its id travels as ``sid`` so logout, sign out
    everywhere and a password change end the token (``require_live_token_session``).
    The only way to mint an access token in ``src`` (#2184,
    ``tests/auth/test_bearer_paths_check_session.py``)."""
    ttl = expires_delta or get_legacy_access_token_expires_delta()
    expires_at = utc_now() + ttl
    return create_access_token(
        user.id,
        expires_delta=ttl,
        app=app,
        session_id=str(db_session.id),
    ), expires_at


def is_session_active(db_session: AuthSession, now: Any | None = None) -> bool:
    """Return whether a stored session is active and usable."""
    current_time = now or utc_now()
    return (
        db_session.revoked_at is None and end_reason(db_session, current_time) is None
    )


async def create_session(
    *,
    session: AsyncSession,
    user: User,
    client_type: str = "web",
    app_name: str | None = None,
    user_agent: str | None = None,
    ip_address: str | None = None,
    expires_delta: timedelta | None = None,
    enforce_approval: bool = True,
    mfa_verified_at: datetime | None = None,
    mfa_source_session: AuthSession | None = None,
    step_up_verified_at: datetime | None = None,
    identity_confirmed_at: datetime | None = None,
    email_code_verified_at: datetime | None = None,
    signed_in_at: datetime | None = None,
    mfa_method: str | None = None,
    mfa_credential_id: uuid.UUID | None = None,
    step_up_credential_id: uuid.UUID | None = None,
    step_up_action: str | None = None,
    sign_in_credential_id: uuid.UUID | None = None,
    privileged_floor: bool = False,
    browser_id: uuid.UUID | None = None,
    commit: bool = True,
) -> tuple[AuthSession, str]:
    """Create and persist a new opaque session for a user.

    App-scoped sessions (``enforce_approval=False``) skip the staff approval
    gate; the caller has already checked app eligibility. ``email_code_verified_at``
    is set only by an emailed-code sign-in (ADR-0059 rule 2).

    ``signed_in_at`` is the original sign-in: left out for a new sign-in (now), and
    passed through by ``rotate_session``. An app with a session cap (ADR-0061) gets
    ``min(normal expiry, signed_in_at + cap)``, so a capped session never outlives it.

    ``privileged_floor`` carries the privilege stamp of the session being replaced
    (rotation; a handoff takes it from ``mfa_source_session``): the successor is
    privileged when the person is now or the old session was, so removing a role
    cannot lengthen a session that already runs on the privileged lifetimes.

    ``browser_id`` is carried the same way. A new sign-in gets a new one, which
    ``replace_sign_in`` changes when the browser held the same person's session.

    ``commit=False`` only flushes, so ``rotate_session`` can link the old row and
    commit both in one transaction (#2193). The caller then owns the commit.
    """
    if mfa_verified_at is not None or mfa_source_session is not None:
        verified_secret = user.totp_secret
        # Hold the same account lock as disable until the new session is committed.
        # A completed factor check cannot outlive concurrent disable/re-enrolment.
        await session.flush()
        await session.refresh(user, with_for_update=True)
        # A passkey stamp (ADR-0082 decision 6) stands on the passkey, not on the
        # authenticator app, so it survives an account that has no app.
        if mfa_method == METHOD_RECOVERY:
            # A recovery code given to passkey staff stands on the account's second
            # factor: kept while an authenticator app or a counting passkey remains.
            if not (
                (user.totp_enabled and user.totp_secret == verified_secret)
                or await passkey_counts(session, user)
            ):
                mfa_verified_at = None
        elif mfa_method != "passkey" and (
            not user.totp_enabled or user.totp_secret != verified_secret
        ):
            mfa_verified_at = None
        if mfa_source_session is not None:
            source = await session.scalar(
                select(AuthSession)
                .where(AuthSession.id == mfa_source_session.id)
                .execution_options(populate_existing=True)
            )
            if (
                source is None
                or source.user_id != user.id
                or not is_session_active(source)
            ):
                raise AppException("Sign in again", 401)
            mfa_verified_at = source.mfa_verified_at
            mfa_method = source.mfa_method
            mfa_credential_id = source.mfa_credential_id
            sign_in_credential_id = source.sign_in_credential_id
            privileged_floor = privileged_floor or source.privileged
            browser_id = source.browser_id
    # The columns are timestamptz: a naive stamp would be read in the database
    # session's zone, not UTC, so it is made aware here (a caller meant UTC).
    if mfa_verified_at is not None and mfa_verified_at.tzinfo is None:
        mfa_verified_at = mfa_verified_at.replace(tzinfo=UTC)
    if step_up_verified_at is not None and step_up_verified_at.tzinfo is None:
        step_up_verified_at = step_up_verified_at.replace(tzinfo=UTC)
    if mfa_verified_at is None:
        # A step-up stands on the factor check; without one it cannot be carried.
        step_up_verified_at = None
        mfa_method = mfa_credential_id = None
    elif mfa_method is None:
        # Wherever ``mfa_verified_at`` is set without a passkey, the authenticator app
        # (or a recovery code) gave it (ADR-0082 decision 6).
        mfa_method = METHOD_TOTP
    if step_up_verified_at is None:
        step_up_credential_id = None
        step_up_action = None
    if enforce_approval:
        require_approved_account(user)
    now = utc_now()
    session_secret = create_session_token()
    privileged = privileged_floor or await person_is_privileged(session, user)
    user.last_login_at = now
    session.add(user)
    original_sign_in = signed_in_at or now
    expires_at = now + (expires_delta or get_session_expires_delta())
    # Absolute lifetime (#2915): never later than the original sign-in plus the app's
    # lifetime, so a refresh (which passes ``signed_in_at`` through) cannot extend it.
    expires_at = min(expires_at, absolute_end(app_name, original_sign_in, privileged))
    cap = session_cap(app_name)
    if cap is not None:
        expires_at = min(expires_at, original_sign_in + cap)
    db_session = AuthSession(
        **SessionCreate(
            mfa_verified_at=mfa_verified_at,
            step_up_verified_at=step_up_verified_at,
            email_code_verified_at=email_code_verified_at,
            signed_in_at=original_sign_in,
            privileged=privileged,
            user_id=user.id,
            session_token=hash_session_token(session_secret),
            expires_at=expires_at,
            client_type=client_type,
            app_name=app_name,
            user_agent=user_agent,
            ip_address=ip_address,
            last_used_at=now,
        ).model_dump()
    )
    # How the stamps were given, so a removed passkey takes back exactly its own.
    db_session.mfa_method = mfa_method
    db_session.mfa_credential_id = mfa_credential_id
    db_session.step_up_credential_id = step_up_credential_id
    db_session.step_up_action = step_up_action
    # Its own stamp (#3083), never tied to the factor check: rotation carries it with
    # its original time, so the window still counts from the confirmation (#3192).
    db_session.identity_confirmed_at = identity_confirmed_at
    db_session.sign_in_credential_id = sign_in_credential_id
    # A row from before the column is found by its sign-in time (``_same_browser``), so
    # what continues it stays without one too.
    if browser_id is None and signed_in_at is None:
        browser_id = uuid.uuid4()
    db_session.browser_id = browser_id
    session.add(db_session)
    if not commit:
        await session.flush()
        return db_session, session_secret
    await session.commit()
    await session.refresh(db_session)
    return db_session, session_secret


async def get_session_by_secret(
    *, session: AsyncSession, session_secret: str
) -> AuthSession | None:
    """Look up a persisted session by the raw opaque secret."""
    # A password reset in another transaction can revoke a row already loaded here.
    statement = (
        select(AuthSession)
        .where(AuthSession.session_token == hash_session_token(session_secret))
        .execution_options(populate_existing=True)
    )
    result = await session.execute(statement)
    return result.scalars().first()


async def get_active_session_by_secret(
    *,
    session: AsyncSession,
    session_secret: str,
    raise_on_lifetime: bool = False,
) -> AuthSession | None:
    """Return an active session or None when the secret is invalid, expired, or revoked.

    With ``raise_on_lifetime`` a session past its absolute lifetime or idle timeout is
    revoked and refused with ``SessionLifetimeError`` (401 with a ``code``), so the
    client can say why and send the person to sign in again (#2915).

    Every lookup of a session secret (cookies, access tokens, app handoff) comes through
    here, so a rotated secret replayed after the grace window ends its chain first
    (#2193)."""
    db_session = await get_session_by_secret(
        session=session, session_secret=session_secret
    )
    if not db_session:
        return None
    if db_session.revoked_at is not None and db_session.replaced_by_id is not None:
        await end_reused_session_chain_with_retry(
            session=session, secret=session_secret, db_session=db_session
        )
        return None
    if raise_on_lifetime and db_session.revoked_at is None:
        await end_session_past_lifetime(session=session, db_session=db_session)
    if not is_session_active(db_session):
        return None
    return db_session


async def person_is_privileged(session: AsyncSession, user: User) -> bool:
    """Whether the person holds privileged access (superuser or privileged permission)."""
    from src.auth.privileged_mfa import is_privileged

    return await is_privileged(session, user)


async def sync_privilege(
    *,
    session: AsyncSession,
    db_session: AuthSession,
    user: User,
    commit: bool = True,
) -> None:
    """Raise a session to the privileged lifetimes when its person now holds access.

    Sessions are stamped at creation. A role gained later is picked up here, at the
    next access-token exchange, refresh, cookie request or handoff, so the person's
    older sessions (account session included) follow the privileged policy too. Only
    ever raises: a demotion shortens nothing and lengthens nothing.

    ``commit=False`` only flushes, for ``rotate_session``: a commit would release the
    row locks it holds and let a concurrent refresh fork the chain (#2193)."""
    if db_session.privileged or db_session.revoked_at is not None:
        return
    if await person_is_privileged(session, user):
        db_session.privileged = True
        db_session.updated_at = utc_now()
        session.add(db_session)
        if commit:
            await session.commit()
        else:
            await session.flush()


async def end_session_past_lifetime(
    *, session: AsyncSession, db_session: AuthSession
) -> None:
    """Revoke a session whose absolute lifetime or idle timeout is over and refuse it.

    Does nothing while the session is live. Raises ``SessionLifetimeError`` (401,
    ``code`` ``session_expired`` or ``session_idle``) after the revoke is committed.

    An idle session of a staff app is refused as ``session_locked`` and kept: it can do
    nothing until ``session_lock.unlock``. The account session of a privileged person
    is kept too, so that the same unlock brings it back.
    """
    reason = end_reason(db_session, utc_now())
    if reason is None:
        return
    if reason == "idle" and db_session.revoked_at is None:
        if can_unlock(db_session):
            raise SessionLifetimeError("locked")
        if db_session.privileged and not is_registered(db_session.app_name):
            raise SessionLifetimeError("idle")
    if db_session.revoked_at is None:
        await revoke_session(session=session, db_session=db_session)
        user = await get_user_by_id(session=session, user_id=db_session.user_id)
        if user is not None:
            # The same row and savepoint as a logout (#2916); the reason stands in
            # for the method, and no row is written for a session already revoked.
            await record_auth_event(
                session,
                user,
                SESSION_REVOKED,
                method=f"session_{reason}",
                app=db_session.app_name,
                session_id=db_session.id,
                commit=True,
            )
    raise SessionLifetimeError(reason)


async def touch_session(
    *,
    session: AsyncSession,
    db_session: AuthSession,
    user_agent: str | None = None,
    ip_address: str | None = None,
) -> AuthSession:
    """Update activity metadata for a session."""
    now = utc_now()
    db_session.last_used_at = now
    db_session.updated_at = now
    if user_agent is not None:
        db_session.user_agent = user_agent
    if ip_address is not None:
        db_session.ip_address = ip_address
    session.add(db_session)
    await session.flush()
    await share_activity(session=session, db_session=db_session)
    await session.commit()
    await session.refresh(db_session)
    return db_session


#: A cookie session's activity is recorded at most this often, so reads stay cheap.
ACTIVITY_WRITE_INTERVAL = timedelta(seconds=60)

#: How far another app of the same sign-in can be behind only because writes are spared:
#: one interval, and one more when another request held its row (``share_activity``).
_BEHIND = 2 * ACTIVITY_WRITE_INTERVAL


async def record_activity(
    *, session: AsyncSession, db_session: AuthSession, background: bool = False
) -> None:
    """Move the idle clock of a session used through its cookie (#2915).

    Bearer clients move it on every access-token exchange; the cookie routes
    (``browser.get_cookie_user``) never exchange, so they record it here. A
    ``background`` poll records nothing."""
    if background:
        return
    now = utc_now()
    if now - db_session.last_used_at < ACTIVITY_WRITE_INTERVAL:
        return
    db_session.last_used_at = now
    db_session.updated_at = now
    session.add(db_session)
    await session.flush()
    await share_activity(session=session, db_session=db_session)
    await session.commit()


def _same_sign_in(db_session: AuthSession) -> ColumnElement[bool]:
    """The sessions that began with the same sign-in as ``db_session``.

    A handoff and a refresh carry ``signed_in_at`` unchanged, so the account session of
    a browser and every app opened from it share it, to the microsecond. Another
    browser or device signed in at another moment."""
    return and_(
        AuthSession.user_id == db_session.user_id,
        func.coalesce(AuthSession.signed_in_at, AuthSession.created_at)
        == (db_session.signed_in_at or db_session.created_at),
        AuthSession.revoked_at.is_(None),
    )


def _same_browser(db_session: AuthSession) -> ColumnElement[bool]:
    """The person's sessions in the browser of ``db_session``, from this sign-in and
    from the earlier ones it took the place of (``replace_sign_in``)."""
    same = _same_sign_in(db_session)
    if db_session.browser_id is None:
        return same
    return or_(
        same,
        and_(
            AuthSession.user_id == db_session.user_id,
            AuthSession.browser_id == db_session.browser_id,
            AuthSession.revoked_at.is_(None),
        ),
    )


def _staff_app_keys() -> list[str]:
    return [app.key for app in all_apps() if app.scope == "staff"]


def _account_session() -> ColumnElement[bool]:
    """The auth.barrels.gd session: it names no registered app."""
    return or_(
        AuthSession.app_name.is_(None),
        AuthSession.app_name.not_in([app.key for app in all_apps()]),
    )


async def last_work(*, session: AsyncSession, db_session: AuthSession) -> datetime:
    """When this sign-in was last used for work: signing in, or a staff app since.

    Looking at the account pages does not count. They stay open for days, so the next
    person at the computer could otherwise renew a locked sign-in from there."""
    used = await session.scalar(
        select(func.max(AuthSession.last_used_at)).where(
            _same_sign_in(db_session), AuthSession.app_name.in_(_staff_app_keys())
        )
    )
    signed_in = db_session.signed_in_at or db_session.created_at
    return max(used, signed_in) if used is not None else signed_in


async def share_activity(
    *, session: AsyncSession, db_session: AuthSession, unlock: bool = False
) -> None:
    """Work in one staff app counts for the whole sign-in of this browser.

    Its other staff apps and the account session behind them get the same activity, so
    a person who works in one is not locked out of the next. A session that was idle
    before this work stays so, except for ``unlock``, after the person proved who they
    are; one that is past its limit only because its last write was spared does not. The
    absolute lifetime never moves. The caller has flushed its own row, and commits."""
    if not can_unlock(db_session):
        return
    now = db_session.last_used_at
    rows = select(AuthSession.id).where(
        _same_sign_in(db_session),
        or_(_account_session(), AuthSession.app_name.in_(_staff_app_keys())),
    )
    if unlock:
        rows = rows.where(AuthSession.last_used_at < now)
    else:
        idle = session_policy(db_session.app_name, db_session.privileged).idle
        rows = rows.where(
            AuthSession.last_used_at <= now - ACTIVITY_WRITE_INTERVAL,
            AuthSession.last_used_at > now - idle - _BEHIND,
        )
    # Two apps can do this at once. A fixed order, and a row that another request holds
    # is passed over (that request writes the same time), so they never wait in a circle.
    held = rows.order_by(AuthSession.id).with_for_update(skip_locked=not unlock)
    ids = list((await session.scalars(held)).all())
    if ids:
        await session.execute(
            update(AuthSession)
            .where(AuthSession.id.in_(ids))
            .values(last_used_at=now, updated_at=now)
            .execution_options(synchronize_session=False)
        )


async def end_sign_in(
    *, session: AsyncSession, db_session: AuthSession, this_device: bool = False
) -> int:
    """Log out of a session, and of what its sign-in opened in this browser.

    Returns how many other sessions ended with it.

    One sign-in opens every staff app (ADR-0086, amended 27 Dec 2026), so an account
    session left behind would open them for the next person at the computer. A staff app
    therefore ends the whole sign-in. The account session ends its staff apps with it,
    also when a new sign-in replaces it: nothing would end them later. Any other app
    ends alone, and other browsers and devices keep their sessions. The route commits.

    ``this_device`` is the person's own "Sign out", in any app: it ends everything they
    opened in this browser, everyday apps and earlier sign-ins included, so that the
    next person at a shared computer finds nothing open. An app that lets a session go
    by itself never sends it."""
    # Account before session (src/auth/AGENTS.md, Lock order). A refresh that is under
    # way finishes first, and its new session is ended here too.
    await session.execute(
        select(User.id).where(User.id == db_session.user_id).with_for_update()
    )
    # The caller read the row before the lock; a sign-in may have changed it since.
    await session.refresh(db_session)
    await revoke_session(session=session, db_session=db_session, commit=False)
    scope = _same_sign_in(db_session)
    opened: ColumnElement[bool]
    if this_device:
        scope, opened = _same_browser(db_session), true()
    elif can_unlock(db_session):
        opened = true()
    elif not is_registered(db_session.app_name):
        opened = or_(_account_session(), AuthSession.app_name.in_(_staff_app_keys()))
    else:
        await session.flush()
        return 0
    now = utc_now()
    # The session itself is written first, so that it is not counted.
    await session.flush()
    ended = await session.scalars(
        update(AuthSession)
        .where(scope, opened)
        .values(revoked_at=now, updated_at=now)
        .returning(AuthSession.id)
        .execution_options(synchronize_session=False)
    )
    return len(ended.all())


async def replace_sign_in(
    *, session: AsyncSession, db_session: AuthSession, successor: AuthSession | None
) -> int:
    """End the sign-in that ``successor`` took the place of in this browser.

    Returns how many other sessions ended with it.

    The same person keeps their everyday apps: these now belong to the browser of the
    new sign-in, so its "Sign out" reaches them. For another person nothing of the old
    one stays. They get a new browser id together, so that the secret of an ended
    session, which still knows the old one, can end nothing here. The route commits."""
    if successor is not None:
        # Both rows are read again behind the lock that changes of them take.
        await session.execute(
            select(User.id).where(User.id == db_session.user_id).with_for_update()
        )
        await session.refresh(successor)
    if successor is None or not is_session_active(successor):
        return await end_sign_in(session=session, db_session=db_session)
    other = successor.user_id != db_session.user_id
    ended = await end_sign_in(session=session, db_session=db_session, this_device=other)
    if other:
        return ended
    await session.execute(
        update(AuthSession)
        .where(or_(_same_browser(db_session), _same_browser(successor)))
        .values(browser_id=uuid.uuid4())
        .execution_options(synchronize_session=False)
    )
    await session.flush()
    return ended


async def revoke_session(
    *, session: AsyncSession, db_session: AuthSession, commit: bool = True
) -> AuthSession:
    """Revoke a persisted session. ``commit=False`` leaves the commit to the caller."""
    now = utc_now()
    if db_session.revoked_at is None:
        db_session.revoked_at = now
    db_session.updated_at = now
    session.add(db_session)
    if not commit:
        return db_session
    await session.commit()
    await session.refresh(db_session)
    return db_session


async def revoke_sessions_for_password_change(
    *,
    session: AsyncSession,
    user_id: uuid.UUID,
    changed_at: datetime,
    keep_session_id: uuid.UUID | None,
) -> None:
    """Revoke the other sessions in the caller's password transaction."""
    statement = update(AuthSession).where(
        AuthSession.user_id == user_id,
        AuthSession.revoked_at.is_(None),
    )
    if keep_session_id is not None:
        statement = statement.where(AuthSession.id != keep_session_id)
    await session.execute(
        statement.values(revoked_at=changed_at, updated_at=changed_at)
    )


async def revoke_user_sessions(
    *,
    session: AsyncSession,
    user_id: uuid.UUID,
) -> int:
    """Revoke every active session owned by a user."""
    # Account before session (src/auth/AGENTS.md, Lock order), as an unlock does.
    await session.execute(select(User.id).where(User.id == user_id).with_for_update())
    statement = (
        select(AuthSession)
        .where(
            AuthSession.user_id == user_id,
            AuthSession.revoked_at.is_(None),
        )
        .limit(500)
    )  # a user shouldn't have more active sessions than this
    result = await session.execute(statement)
    sessions = list(result.scalars().all())
    if not sessions:
        return 0

    now = utc_now()
    revoked_count = 0
    for db_session in sessions:
        db_session.revoked_at = now
        db_session.updated_at = now
        session.add(db_session)
        revoked_count += 1

    await session.commit()
    return revoked_count


async def revoke_user_app_sessions(
    *,
    session: AsyncSession,
    user_id: uuid.UUID,
    app_key: str,
    commit: bool = True,
) -> int:
    """Revoke a user's active sessions in one app, leaving the rest alone.

    ``commit=False`` leaves the commit to the caller, so the revoke can share a
    transaction with other writes (Leave, ADR-0072 decision 1).
    """
    result = await session.execute(
        select(AuthSession).where(
            AuthSession.user_id == user_id,
            AuthSession.app_name == app_key,
            AuthSession.revoked_at.is_(None),
        )
    )
    now = utc_now()
    revoked = 0
    for db_session in result.scalars().all():
        db_session.revoked_at = now
        db_session.updated_at = now
        session.add(db_session)
        revoked += 1
    if revoked and commit:
        await session.commit()
    return revoked


def app_refuses(
    db_session: AuthSession, user: User | None, *, passkey_counts: bool = False
) -> bool:
    """Whether the session's app now refuses it (ADR-0061).

    True when the app's cap has passed since the original sign-in, or when the app
    requires an authenticator and this person no longer has one. ``passkey_counts``
    says a passkey stands in for the authenticator app for this person (ADR-0082
    decision 6, ``second_factor.passkey_counts``).
    """
    app = find_app(db_session.app_name)
    if app is None:
        return False
    if app.max_session_hours is not None:
        started = db_session.signed_in_at or db_session.created_at
        if utc_now() >= started + timedelta(hours=app.max_session_hours):
            return True
    return (
        user is not None
        and app.authenticator_required_of(user)
        and not user.totp_enabled
        and not passkey_counts
    )


async def end_refused_session(
    *, session: AsyncSession, db_session: AuthSession, user: User | None
) -> bool:
    """Revoke the session if its app refuses it now. True when it was refused."""
    passkey = False
    if user is not None and not user.totp_enabled and app_refuses(db_session, user):
        # The only thing left to refuse on may be a missing authenticator: ask whether a
        # passkey stands in for it before ending the session.
        passkey = await passkey_counts(session, user)
    if not app_refuses(db_session, user, passkey_counts=passkey):
        return False
    if db_session.revoked_at is None:
        await revoke_session(session=session, db_session=db_session)
    return True


async def exchange_session_for_access_token(
    *,
    session: AsyncSession,
    session_secret: str,
    user_agent: str | None = None,
    ip_address: str | None = None,
    background: bool = False,
) -> tuple[AuthSession, User, str, Any] | None:
    """Validate a session, refresh its activity metadata, and mint a short-lived access token.

    ``background`` is a poll nobody is looking at (the notification bell): the session
    is checked and a token minted, but the idle clock does not move, so polling cannot
    keep a session alive. A caller can only ever shorten a session by sending it."""
    db_session = await get_active_session_by_secret(
        session=session, session_secret=session_secret, raise_on_lifetime=True
    )
    if not db_session:
        return None

    user = await get_user_by_id(session=session, user_id=db_session.user_id)
    if user is not None:
        await sync_privilege(session=session, db_session=db_session, user=user)
        await end_session_past_lifetime(session=session, db_session=db_session)
    if await end_refused_session(session=session, db_session=db_session, user=user):
        return None
    scoped_app = db_session.app_name if is_app_scoped(db_session.app_name) else None
    if scoped_app is not None:
        eligible = user is not None and await is_eligible_for_app(
            session=session, user=user, app_key=scoped_app
        )
    elif is_registered(db_session.app_name):
        # Staff-app session (GMS Admin): keep the staff gate.
        staff_app = get_app(db_session.app_name or "")
        eligible = (
            user is not None
            and is_staff_eligible(user, superuser_only=staff_app.superuser_only)
            and await staff_app.admits(session=session, user=user)
        )
    else:
        # Account session from auth.barrels.gd: any active account. Its
        # unscoped token still fails every staff route for unapproved users.
        eligible = user is not None and user.is_active
    if not eligible or user is None:
        await revoke_session(session=session, db_session=db_session)
        return None

    if is_registered(db_session.app_name) and (
        not is_app_scoped(db_session.app_name) or db_session.app_name == "cms"
    ):
        from src.auth.privileged_mfa import require_privileged_mfa

        await require_privileged_mfa(
            session,
            user,
            login_session=db_session,
            app_key="cms" if db_session.app_name == "cms" else None,
        )
    if not background:
        # The checks above awaited the database: look once more so the deadline cannot
        # pass in between and the write below revive an ended session.
        await end_session_past_lifetime(session=session, db_session=db_session)
        db_session = await touch_session(
            session=session,
            db_session=db_session,
            user_agent=user_agent,
            ip_address=ip_address,
        )
    access_token, access_token_expires_at = issue_access_token_for_user(
        user=user,
        expires_delta=get_session_access_token_expires_delta(),
        app=scoped_app,
        db_session=db_session,
    )
    return db_session, user, access_token, access_token_expires_at


async def rotate_session(
    *,
    session: AsyncSession,
    db_session: AuthSession,
    user: User,
    user_agent: str | None = None,
    ip_address: str | None = None,
) -> tuple[AuthSession, str]:
    """Rotate an active session by revoking it and minting a replacement.

    The replacement keeps the original sign-in time, so a capped app's session
    (ADR-0061) cannot be extended by refreshing. A session its app now refuses
    (cap passed, or authenticator gone) is revoked and refused, so no access token
    can be minted from it afterwards.
    """
    # Lock order: account, then session (docs/api/auth-decisions.md; src/auth/AGENTS.md).
    await session.refresh(user, with_for_update=True)
    # Lock the old row as well. A concurrent refresh of the same secret waits here,
    # then sees it revoked and gets the 401, so the chain cannot fork (#2193).
    await session.refresh(db_session, with_for_update=True)
    await sync_privilege(
        session=session, db_session=db_session, user=user, commit=False
    )
    # Lifetime first, so an expired session answers with its stable code even when its
    # app's older cap has passed too.
    if db_session.revoked_at is None:
        await end_session_past_lifetime(session=session, db_session=db_session)
    if await end_refused_session(session=session, db_session=db_session, user=user):
        raise AppException("Sign in again", 401)
    if not is_session_active(db_session):
        raise AppException("Sign in again", 401)
    original_sign_in = db_session.signed_in_at or db_session.created_at
    new_session, new_secret = await create_session(
        session=session,
        user=user,
        client_type=db_session.client_type,
        mfa_verified_at=db_session.mfa_verified_at,
        # The timestamp is unchanged, so the step-up window still counts from the code.
        step_up_verified_at=db_session.step_up_verified_at,
        identity_confirmed_at=db_session.identity_confirmed_at,
        mfa_method=db_session.mfa_method,
        mfa_credential_id=db_session.mfa_credential_id,
        step_up_credential_id=db_session.step_up_credential_id,
        step_up_action=db_session.step_up_action,
        sign_in_credential_id=db_session.sign_in_credential_id,
        signed_in_at=original_sign_in,
        privileged_floor=db_session.privileged,
        browser_id=db_session.browser_id,
        app_name=db_session.app_name,
        user_agent=user_agent or db_session.user_agent,
        ip_address=ip_address or db_session.ip_address,
        # Only staff-app sessions require staff approval; a superuser on a
        # superuser-only app does not (ADR-0059 rule 5).
        enforce_approval=is_registered(db_session.app_name)
        and not is_app_scoped(db_session.app_name)
        and not (
            get_app(db_session.app_name or "").superuser_only and user.is_superuser
        ),
        commit=False,
    )
    # Revoke and link the old row in the same commit as its successor, so a replay can
    # always find the chain's live end (#2193).
    now = utc_now()
    db_session.revoked_at = now
    db_session.replaced_by_id = new_session.id
    db_session.updated_at = now
    session.add(db_session)
    await session.commit()
    await session.refresh(new_session)
    return new_session, new_secret


REUSE_AUDIT_ACTION = "session_reuse_detected"
# The chain is walked in pieces of at most this many rows. A longer chain is continued
# from its deepest row, so no chain length can hide its live end (#2193).
MAX_SESSION_CHAIN = 10_000


async def _deepest_in_chain(
    *, session: AsyncSession, start_id: uuid.UUID
) -> AuthSession | None:
    """The deepest row reached from ``start_id`` (at most MAX_SESSION_CHAIN hops)."""
    walk = (
        select(
            AuthSession.id.label("id"),
            AuthSession.replaced_by_id.label("next_id"),
            literal(0).label("depth"),
        )
        .where(AuthSession.id == start_id)
        .cte("session_chain", recursive=True)
    )
    step = (
        select(AuthSession.id, AuthSession.replaced_by_id, walk.c.depth + 1)
        .join(walk, AuthSession.id == walk.c.next_id)
        .where(walk.c.depth < MAX_SESSION_CHAIN)
    )
    chain = walk.union_all(step)
    result = await session.execute(
        select(AuthSession)
        .join(chain, AuthSession.id == chain.c.id)
        .order_by(chain.c.depth.desc())
        .limit(1)
    )
    return result.scalars().first()


async def _chain_live_end(
    *, session: AsyncSession, db_session: AuthSession
) -> AuthSession | None:
    """The last session of ``db_session``'s rotation chain, read without locks."""
    seen = {db_session.id}
    start_id = db_session.id
    while True:
        deepest = await _deepest_in_chain(session=session, start_id=start_id)
        if deepest is None or deepest.replaced_by_id is None or deepest.id in seen:
            return deepest
        seen.add(deepest.id)
        start_id = deepest.id


async def _lock_live_end(
    *, session: AsyncSession, db_session: AuthSession
) -> AuthSession | None:
    """Lock the chain's live end, serialised with rotation of that leaf (#2193).

    A rotation of the leaf locks it, then commits its successor. So after this lock
    the leaf is re-checked: if it was rotated meanwhile, the chain is walked again
    from the replayed row and the new end is locked, until the locked row has no
    successor. The locks are released by the caller's commit or rollback."""
    seen: set[uuid.UUID] = set()
    while True:
        end = await _chain_live_end(session=session, db_session=db_session)
        if end is None:
            return None
        locked = await session.scalar(
            select(AuthSession)
            .where(AuthSession.id == end.id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if locked is None or locked.replaced_by_id is None or end.id in seen:
            return locked
        seen.add(end.id)


logger = logging.getLogger(__name__)
#: deadlock_detected and serialization_failure: safe to run the replay check again.
RETRYABLE_SQLSTATES = frozenset({"40P01", "40001"})
REPLAY_CHECK_ATTEMPTS = 2
#: Outbox topic for a replay check that lock conflicts kept from finishing inline.
REPLAY_CHAIN_END_TOPIC = "auth.session_chain_end"


async def finish_reused_session_chain(
    *, session: AsyncSession, db_session: AuthSession
) -> None:
    """Revoke the live end of the chain ``db_session`` started, if still live (#2193).

    No commit: the caller owns the transaction. Idempotent: an ended chain is left alone,
    and writes no audit row. Lock order is the user row, then the leaf, as in
    rotate_session. The audit row's actor is the system (no presenter is known: the
    secret may have been copied), and its subject is the account."""
    from src.audit import service as audit

    end = await _chain_live_end(session=session, db_session=db_session)
    if end is None or end.revoked_at is not None:
        return
    await session.scalar(
        select(User.id).where(User.id == db_session.user_id).with_for_update()
    )
    live = await _lock_live_end(session=session, db_session=db_session)
    if live is None or live.revoked_at is not None:
        return
    now = utc_now()
    live.revoked_at = now
    live.updated_at = now
    session.add(live)
    audit.set_actor(session, None)
    # audit_entry.action is 20 characters, so the event name is the record type (60).
    await audit.record_change(
        session,
        entity_type="account",
        entity_id=str(db_session.user_id),
        record_type=REUSE_AUDIT_ACTION,
        record_id=str(db_session.id),
        action="detected",
        changes={
            "replayed_session_id": (None, str(db_session.id)),
            "ended_session_id": (None, str(live.id)),
        },
    )


async def end_reused_session_chain(
    *, session: AsyncSession, db_session: AuthSession
) -> None:
    """Handle a rotated secret that was replayed (#2193).

    Inside ``SESSION_REUSE_GRACE_SECONDS`` of the rotation the replay is a retry, so
    nothing happens. After it, the chain's live end is ended (see
    ``finish_reused_session_chain``). The caller still answers 401. A sign-out leaves
    no successor and never gets here."""
    now = utc_now()
    grace = timedelta(seconds=auth_settings.SESSION_REUSE_GRACE_SECONDS)
    if db_session.revoked_at is None or now - db_session.revoked_at < grace:
        return
    await finish_reused_session_chain(session=session, db_session=db_session)
    await session.commit()


async def end_reused_session_chain_with_retry(
    *, session: AsyncSession, secret: str, db_session: AuthSession
) -> None:
    """Run the replay check (#2193), retrying once on a lock conflict.

    A deadlock or serialization failure rolls back and runs again on a fresh read. If
    the second attempt also conflicts, the check is deferred: an outbox row makes the
    worker end the chain, so it is never left live. Only the error type is logged.
    Any other database error propagates."""
    current = db_session
    replayed_id = db_session.id
    for attempt in range(1, REPLAY_CHECK_ATTEMPTS + 1):
        try:
            await end_reused_session_chain(session=session, db_session=current)
            return
        except DBAPIError as exc:
            if getattr(exc.orig, "sqlstate", None) not in RETRYABLE_SQLSTATES:
                raise
            await session.rollback()
            logger.warning(
                "Session reuse check hit a lock conflict",
                extra={"attempt": attempt, "error_type": type(exc.orig).__name__},
            )
        if attempt == REPLAY_CHECK_ATTEMPTS:
            break
        refreshed = await get_session_by_secret(session=session, session_secret=secret)
        if refreshed is None:
            return
        current = refreshed
    await _defer_chain_end(session=session, replayed_id=replayed_id)


async def _defer_chain_end(*, session: AsyncSession, replayed_id: uuid.UUID) -> None:
    """Queue the chain end for the worker and commit the queued row alone.

    The dedupe key holds the replayed id and the chain's live end, so a deferral after
    the chain rotated again is not swallowed by an older row. A dead row for the same
    key does not block either: each dead row adds an attempt counter to the key."""
    from src import outbox
    from src.outbox import Outbox, OutboxStatus

    replayed = await session.get(AuthSession, replayed_id)
    end = (
        await _chain_live_end(session=session, db_session=replayed)
        if replayed is not None
        else None
    )
    base = f"{replayed_id}:{end.id if end is not None else 'none'}"
    existing = (
        await session.execute(
            select(Outbox.dedupe_key, Outbox.status).where(
                Outbox.topic == REPLAY_CHAIN_END_TOPIC,
                Outbox.dedupe_key.like(f"{base}%"),
            )
        )
    ).all()
    if any(status == OutboxStatus.PENDING.value for _key, status in existing):
        # Already queued for this live end: the same-live-end dedupe.
        key = base
    elif not existing:
        key = base
    else:
        # Only finished or dead rows remain (retention may have purged some, an
        # operator re-arm may have moved one): take the next free suffix, where
        # the bare base counts as 0.
        used = [
            int(k.removeprefix(f"{base}:")) if k != base else 0
            for k, _status in existing
            if k == base or k.removeprefix(f"{base}:").isdigit()
        ]
        key = f"{base}:{max(used, default=0) + 1}"
    await outbox.enqueue(
        session,
        topic=REPLAY_CHAIN_END_TOPIC,
        payload={"replayed_session_id": str(replayed_id)},
        dedupe_key=key,
    )
    await session.commit()
    logger.warning("Session reuse check deferred to the worker")
