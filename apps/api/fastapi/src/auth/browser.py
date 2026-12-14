"""Opt-in browser authentication; existing bearer-only endpoints are unchanged."""

import hashlib
import hmac
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Request, Response
from fastapi.security import APIKeyCookie, HTTPAuthorizationCredentials, HTTPBearer

from src.auth.exceptions import SignInAgainError
from src.auth.session_policy import is_background_request
from src.config import settings
from src.dependencies import (
    SessionDep,
    get_authenticated_user,
    get_current_user,
    require_fresh_staff_session,
)
from src.exceptions import AuthenticationError, AuthorizationError
from src.models import BaseModel
from src.openapi_responses import UNAUTHENTICATED

from . import apps, service
from .config import auth_settings
from .models import User

cookie_scheme = APIKeyCookie(
    name=auth_settings.BROWSER_SESSION_COOKIE_NAME, auto_error=False
)
bearer_scheme = HTTPBearer(auto_error=False)
CookieSecret = Annotated[str | None, Depends(cookie_scheme)]
BearerCredential = Annotated[
    HTTPAuthorizationCredentials | None, Depends(bearer_scheme)
]
router = APIRouter(tags=["browser-auth"])


def csrf_token(secret: str) -> str:
    return hmac.new(
        auth_settings.SECRET_KEY.get_secret_value().encode(),
        ("browser-csrf:" + secret).encode(),
        hashlib.sha256,
    ).hexdigest()


async def get_cookie_user(
    request: Request, session: SessionDep, secret: CookieSecret
) -> User:
    if not secret:
        raise SignInAgainError()
    stored = await service.get_active_session_by_secret(
        session=session, session_secret=secret, raise_on_lifetime=True
    )
    # App-scoped sessions (ADR-0016) only work on their own app's routes,
    # mirroring get_current_user's refusal of app-claim tokens.
    if stored is None or apps.is_app_scoped(stored.app_name):
        raise SignInAgainError()
    # Cookie routes are staff routes: an account session (not a staff app's own)
    # counts only within 10 minutes of its sign-in, as on ``CurrentUser`` (#3842).
    require_fresh_staff_session(stored)
    if request.method not in {"GET", "HEAD", "OPTIONS"}:
        supplied = request.headers.get("x-csrf-token", "")
        if not hmac.compare_digest(supplied.encode(), csrf_token(secret).encode()):
            raise AuthorizationError("Invalid CSRF token")
        origin = request.headers.get("origin")
        if origin is not None and origin not in settings.all_cors_origins:
            raise AuthorizationError("Untrusted request origin")
    user = await get_authenticated_user(session, stored.user_id)
    await service.sync_privilege(session=session, db_session=stored, user=user)
    await service.end_session_past_lifetime(session=session, db_session=stored)
    from src.auth.privileged_mfa import require_privileged_mfa

    await require_privileged_mfa(session, user, login_session=stored)
    await service.record_activity(
        session=session, db_session=stored, background=is_background_request(request)
    )
    return user


async def get_browser_or_token_user(
    request: Request,
    session: SessionDep,
    secret: CookieSecret,
    bearer: BearerCredential,
) -> User:
    # Never downgrade a supplied invalid Authorization header to cookie credentials.
    if "authorization" in request.headers:
        if bearer is None:
            raise AuthenticationError("Invalid authorization header")
        return await get_current_user(session, bearer.credentials)
    return await get_cookie_user(request, session, secret)


BrowserUser = Annotated[User, Depends(get_browser_or_token_user)]
CookieUser = Annotated[User, Depends(get_cookie_user)]


class BrowserSession(BaseModel):
    userId: UUID
    csrfToken: str


@router.get(
    "/auth/browser/session",
    response_model=BrowserSession,
    responses={**UNAUTHENTICATED},
)
async def browser_session(
    user: CookieUser, secret: CookieSecret, response: Response
) -> BrowserSession:
    """Validate the cookie and return a session-bound CSRF token, never the session secret."""
    response.headers["Cache-Control"] = "no-store"
    response.headers["Vary"] = "Cookie"
    assert secret is not None
    return BrowserSession(userId=user.id, csrfToken=csrf_token(secret))
