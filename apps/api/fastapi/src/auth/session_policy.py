"""Session lifetimes in one place (#2915, NIST SP 800-63B-4 reauthentication).

Every session has an absolute lifetime, counted from the original sign-in, and an
idle timeout, counted from its last activity:

- **Privileged** sessions (staff-scope apps, privileged people on any app, and
  CMS): ``SESSION_PRIVILEGED_ABSOLUTE_HOURS`` (12) and
  ``SESSION_PRIVILEGED_IDLE_MINUTES`` (60). An idle session of a staff app is locked
  and opens again with a passkey or a password (``session_lock``); it is not ended.
- **Ordinary** sessions (account, self-service apps): ``SESSION_EXPIRE_DAYS`` (30)
  and ``SESSION_IDLE_DAYS`` (14).
- An app's own ``max_session_hours`` (ADR-0061) and ``max_idle_minutes`` can only
  shorten the absolute lifetime and the idle timeout. No registered app sets either
  (owner decision, 15 Dec 2026, #3757): every app follows the two rules above.

``rotate_session`` carries ``signed_in_at`` through each refresh, so refreshing
never extends the absolute lifetime. The idle clock is ``last_used_at``, set by
the server on every access-token exchange and refresh, and for typing that a staff
app reports; nothing resets it once the timeout has passed but an unlock.
The decision is computed from the stored row, so sessions issued before this
policy are held to it as well.
"""

from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Final, Literal

from src.auth.apps import find_app
from src.auth.config import auth_settings
from src.exceptions import AuthenticationError
from src.utils.datetime import utc_now

if TYPE_CHECKING:
    from fastapi import Request

    from src.auth.models import Session as AuthSession

EndReason = Literal["expired", "idle"]
RefusalReason = Literal["expired", "idle", "locked"]

#: Stable ``code`` in the 401 body, next to the sentence in ``detail``.
SESSION_EXPIRED_CODE: Final = "session_expired"
SESSION_IDLE_CODE: Final = "session_idle"
#: Idle, but the person can go on after a quick unlock (``session_lock``).
SESSION_LOCKED_CODE: Final = "session_locked"

_MESSAGES: Final[dict[RefusalReason, tuple[str, str]]] = {
    "expired": (SESSION_EXPIRED_CODE, "Your session has expired. Sign in again."),
    "idle": (
        SESSION_IDLE_CODE,
        "You were signed out after a period of inactivity. Sign in again.",
    ),
    "locked": (
        SESSION_LOCKED_CODE,
        "Your session is locked after a period of inactivity. Unlock it to go on.",
    ),
}


@dataclass(frozen=True)
class SessionPolicy:
    absolute: timedelta
    idle: timedelta


def session_policy(app_name: str | None, privileged: bool = False) -> SessionPolicy:
    """The lifetimes for a session of this app and person.

    Privileged when the person is (``privileged``, stamped on the session from
    ``privileged_mfa.is_privileged``: a superuser or a holder of a privileged
    permission, in any app including the auth.barrels.gd account session), or the app
    is a staff-scope or CMS app. Otherwise ordinary. ``privileged_members`` is about
    authenticator enrolment only and does not change lifetimes (#3757)."""
    app = find_app(app_name)
    if privileged or (app is not None and (app.scope == "staff" or app.key == "cms")):
        absolute = timedelta(hours=auth_settings.SESSION_PRIVILEGED_ABSOLUTE_HOURS)
        idle = timedelta(minutes=auth_settings.SESSION_PRIVILEGED_IDLE_MINUTES)
    else:
        absolute = timedelta(days=auth_settings.SESSION_EXPIRE_DAYS)
        idle = timedelta(days=auth_settings.SESSION_IDLE_DAYS)
    if app is not None and app.max_session_hours is not None:
        absolute = min(absolute, timedelta(hours=app.max_session_hours))
    if app is not None and app.max_idle_minutes is not None:
        idle = min(idle, timedelta(minutes=app.max_idle_minutes))
    return SessionPolicy(absolute=absolute, idle=idle)


def absolute_end(
    app_name: str | None, signed_in_at: datetime, privileged: bool = False
) -> datetime:
    """When a session that began at ``signed_in_at`` must end, however often refreshed."""
    return signed_in_at + session_policy(app_name, privileged).absolute


def end_reason(
    db_session: AuthSession, now: datetime | None = None
) -> EndReason | None:
    """Why a not-revoked session is over by lifetime, or None while it is live."""
    current = now or utc_now()
    if db_session.expires_at <= current:
        return "expired"
    policy = session_policy(db_session.app_name, db_session.privileged)
    started = db_session.signed_in_at or db_session.created_at
    if current >= started + policy.absolute:
        return "expired"
    if current >= db_session.last_used_at + policy.idle:
        return "idle"
    return None


def can_unlock(db_session: AuthSession) -> bool:
    """Whether an idle session of this kind is locked, not ended: a staff app's own."""
    app = find_app(db_session.app_name)
    return app is not None and app.scope == "staff"


class SessionLifetimeError(AuthenticationError):
    """401 for a session past its absolute lifetime or idle timeout."""

    def __init__(self, reason: RefusalReason) -> None:
        code, message = _MESSAGES[reason]
        super().__init__(message, headers={"WWW-Authenticate": "Bearer"})
        self.extra = {"code": code}
        self.reason = reason


#: Sent by pollers (the notification bell) so a request nobody made does not count as
#: activity. Honouring it can only shorten a session: the idle clock stays where it was.
BACKGROUND_HEADER: Final = "x-background-request"


def is_background_request(request: Request) -> bool:
    return request.headers.get(BACKGROUND_HEADER) == "1"
