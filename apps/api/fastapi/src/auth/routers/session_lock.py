"""The lock of a staff app's session: where it stands, and how it opens again.

Called by the app's own server with the session secret from its cookie, like the
access-token exchange. What it means: ``src/auth/session_lock.py``."""

from typing import Annotated, Any

from fastapi import APIRouter, Depends
from starlette.requests import Request

from src.auth import session_lock
from src.auth.passkeys.schemas import PasskeyOptionsPublic
from src.auth.schemas import (
    SessionLockRequest,
    SessionStatePublic,
    SessionStateRequest,
    SessionUnlockRequest,
)
from src.dependencies import SessionDep
from src.models import ApiError
from src.openapi_responses import RateLimitedBody
from src.rate_limit import limiter, remember_session, session_address

router = APIRouter(prefix="/auth/sessions", tags=["login"])

_REFUSED: dict[int | str, dict[str, Any]] = {
    401: {"model": ApiError, "description": "The session ended: sign in again"},
    404: {"model": ApiError, "description": "Not a staff app's session"},
    409: {"model": ApiError, "description": "Another account is signed in now"},
}
_LIMITED = {"model": RateLimitedBody, "description": "Too many attempts"}


# An app asks from its own server, so its address is shared by everybody at work: each
# limit here counts for one session.
def _state_request(request: Request, body: SessionStateRequest) -> SessionStateRequest:
    remember_session(request, body.session_token)
    return body


def _lock_request(request: Request, body: SessionLockRequest) -> SessionLockRequest:
    remember_session(request, body.session_token)
    return body


def _unlock_request(
    request: Request, body: SessionUnlockRequest
) -> SessionUnlockRequest:
    remember_session(request, body.session_token)
    return body


@router.post(
    "/state",
    response_model=SessionStatePublic,
    status_code=200,
    summary="Where a staff app's session stands",
    description=(
        "Says whether the session is open or locked after the idle timeout, how long "
        "until it locks and until it ends, and what unlocks it. Asking is no activity; "
        "`active` counts what the person does on the page, such as typing. It never "
        "opens a locked session."
    ),
    responses={**_REFUSED, 429: _LIMITED},
)
# Every open page asks up to every ten seconds near the lock: room for fifty pages.
@limiter.limit("300/minute", key_func=session_address)
async def session_state(
    *,
    request: Request,
    session: SessionDep,
    body: Annotated[SessionStateRequest, Depends(_state_request)],
) -> SessionStatePublic:
    _ = request
    return await session_lock.state(session, body)


@router.post(
    "/unlock/options",
    response_model=PasskeyOptionsPublic,
    status_code=200,
    summary="Start a passkey unlock",
    description=(
        "Returns the options for navigator.credentials.get on the locked app's own "
        "page and a single-use ceremony token bound to this session."
    ),
    responses={
        400: {"model": ApiError, "description": "Not locked, or no passkey to use"},
        **_REFUSED,
        429: _LIMITED,
    },
)
@limiter.limit("30/minute", key_func=session_address)
async def session_unlock_options(
    *,
    request: Request,
    session: SessionDep,
    body: Annotated[SessionLockRequest, Depends(_lock_request)],
) -> PasskeyOptionsPublic:
    _ = request
    options = await session_lock.unlock_options(session, body)
    await session.commit()
    return options


@router.post(
    "/unlock",
    response_model=SessionStatePublic,
    status_code=200,
    summary="Unlock a staff app's session",
    description=(
        "Opens a locked session again with the password or a passkey, with every staff "
        "app of the same sign-in. The absolute lifetime does not move and no "
        "confirmation is stamped. A wrong password or passkey counts on the account "
        "lockout (429 when locked) and is audited."
    ),
    responses={
        400: {"model": ApiError, "description": "The password or passkey is wrong"},
        **_REFUSED,
        429: _LIMITED,
    },
)
@limiter.limit("30/minute", key_func=session_address)
async def session_unlock(
    *,
    request: Request,
    session: SessionDep,
    body: Annotated[SessionUnlockRequest, Depends(_unlock_request)],
) -> SessionStatePublic:
    _ = request
    unlocked = await session_lock.unlock(session, body)
    await session.commit()
    return unlocked
