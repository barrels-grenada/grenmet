"""Sign-in, lockout, password and session events in the audit trail (#2916).

One ``audit_entry`` per event, written under the account the event is about
(``entity_type`` ``account``, ``record_type`` ``account_security``), the same shape as
``account_security.record_security``. Each row says who (the actor is the account),
when (``created_at``), the action, and in ``changes``: ``method`` (password, email
code, authenticator), ``outcome`` (``ok`` or ``failed``), the app when the sign-in is
an app's, and the request id. Never a password, code, token, address or full email.

A failure to write the row never breaks the sign-in: the write runs in a savepoint,
a failure is logged (user id only; the action names hold "password" and stay out of logs) and the request carries on. Failed
sign-ins of an address with no account write nothing, so the trail holds no
attacker-chosen text and nothing for a guess at a stranger's address.
"""

import logging
import uuid
from types import TracebackType
from typing import TYPE_CHECKING, Final

from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.listener import ACTOR_KEY
from src.auth.user_queries import get_user_by_email
from src.exceptions import AppException
from src.request_context import current_organisation_id, current_request_id

if TYPE_CHECKING:
    from src.auth.models import User

logger = logging.getLogger(__name__)

# ``audit_entry.action`` is varchar(20).
PASSWORD_SIGN_IN: Final = "password_sign_in"
SIGN_IN_FAILED: Final = "sign_in_failed"
SIGN_IN_LOCKED: Final = "sign_in_locked"
FACTOR_FAILED: Final = "factor_failed"
GOOGLE_SIGN_IN: Final = "google_sign_in"
HANDOFF_SIGN_IN: Final = "handoff_sign_in"
PASSWORD_CHANGED: Final = "password_changed"
PASSWORD_RESET: Final = "password_reset"
SESSION_REVOKED: Final = "session_revoked"
SESSIONS_REVOKED_ALL: Final = "sessions_revoked_all"

OK: Final = "ok"
FAILED: Final = "failed"


async def record_auth_event(
    session: AsyncSession,
    user: User,
    action: str,
    *,
    method: str | None = None,
    outcome: str = OK,
    app: str | None = None,
    session_id: uuid.UUID | None = None,
    commit: bool = False,
) -> None:
    """Write one event for ``user``; never raises.

    With ``commit=False`` the row joins the caller's transaction (it commits or rolls
    back with it). ``commit=True`` is for failure paths that end in an error response,
    where nothing else would commit it."""
    from src.audit import service as audit

    user_id = user.id
    previous_actor = session.info.get(ACTOR_KEY)
    try:
        async with session.begin_nested():
            audit.set_actor(session, user_id)
            await audit.record_change(
                session,
                entity_type="account",
                entity_id=str(user_id),
                record_type="account_security",
                record_id=str(user_id),
                action=action,
                organisation_id=current_organisation_id(),
                changes={
                    field: (None, value)
                    for field, value in (
                        ("security", action),
                        ("method", method),
                        ("outcome", outcome),
                        ("app", app),
                        ("session_id", str(session_id) if session_id else None),
                        ("request_id", current_request_id()),
                    )
                    if value is not None
                },
            )
    except Exception:
        # The savepoint is already rolled back; the caller's session is untouched.
        session.info[ACTOR_KEY] = previous_actor
        logger.warning(
            "Audit write failed for an auth event",
            extra={"user_id": str(user_id)},
            exc_info=True,
        )
        return
    # The actor names this row only: later writes in the request keep their own.
    session.info[ACTOR_KEY] = previous_actor
    if commit:
        await _commit(session, user_id)


async def _commit(session: AsyncSession, user_id: object) -> None:
    try:
        await session.commit()
    except Exception:
        logger.warning(
            "Audit commit failed for an auth event",
            extra={"user_id": str(user_id)},
            exc_info=True,
        )
        await session.rollback()


async def record_failed_sign_in(
    session: AsyncSession,
    email: str,
    *,
    method: str,
    locked: bool = False,
    app: str | None = None,
) -> None:
    """A wrong password for an existing account, and the lock it set, if any.

    An address with no account writes nothing (see the module docstring)."""
    try:
        user = await get_user_by_email(session=session, email=email)
    except Exception as exc:
        # No exc_info: a database error quotes its bound parameters, and the
        # parameter here is the address being looked up (#3160).
        logger.warning("Audit lookup failed for an auth event (%s)", type(exc).__name__)
        return
    if user is None:
        return
    await record_auth_event(
        session, user, SIGN_IN_FAILED, method=method, outcome=FAILED, app=app
    )
    if locked:
        await record_auth_event(
            session, user, SIGN_IN_LOCKED, method=method, outcome=FAILED, app=app
        )
    await _commit(session, user.id)


class RefusedSignInAudit:
    """Writes a failed sign-in row when the block it guards refuses the sign-in (#3139).

    Used for Google and the app handoff, where the account is known only from a
    consumed challenge. Set ``user_id`` as soon as it is known: until then, and for an
    account that does not exist, nothing is written. The refusal itself is always
    re-raised, and a failure to write the row never replaces it."""

    def __init__(
        self, session: AsyncSession, *, method: str, app: str | None = None
    ) -> None:
        self.session = session
        self.method = method
        self.app = app
        self.user_id: uuid.UUID | None = None

    async def __aenter__(self) -> RefusedSignInAudit:
        return self

    async def __aexit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        traceback: TracebackType | None,
    ) -> None:
        if exc is None or not isinstance(exc, AppException) or self.user_id is None:
            return
        from src.auth.models import User

        try:
            user = await self.session.get(User, self.user_id)
        except Exception as lookup_error:
            logger.warning(
                "Audit lookup failed for an auth event (%s)",
                type(lookup_error).__name__,
            )
            return
        if user is None:
            return
        await record_auth_event(
            self.session,
            user,
            SIGN_IN_FAILED,
            method=self.method,
            outcome=FAILED,
            app=self.app,
        )
        await _commit(self.session, user.id)
