from collections.abc import AsyncGenerator
from typing import Annotated

from fastapi import Depends, Request
from jwt.exceptions import InvalidTokenError
from pydantic import ValidationError
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.app_dependencies import user_for_app
from src.auth.browser import (
    BearerCredential,
    CookieSecret,
    get_browser_or_token_user,
)
from src.auth.models import User
from src.auth.privileged_mfa import require_privileged_mfa
from src.auth.utils import decode_access_token
from src.dependencies import (
    SessionDep,
    get_authenticated_user,
    require_live_token_session,
)
from src.janitorial.exceptions import CatalogueUnavailableError
from src.models import TokenPayload

from . import database


async def get_session() -> AsyncGenerator[AsyncSession]:
    session = database.create_session()
    if session is None:
        raise CatalogueUnavailableError()
    try:
        async with session:
            yield session
    except SQLAlchemyError, OSError, TimeoutError:
        raise CatalogueUnavailableError() from None


JanitorialSession = Annotated[AsyncSession, Depends(get_session)]


JANITOR_APP = "janitor"


def _token_app(token: str) -> str | None:
    try:
        return TokenPayload(**decode_access_token(token)).app
    except InvalidTokenError, ValidationError, ValueError:
        return None


async def get_cleaner_user(
    request: Request,
    session: SessionDep,
    secret: CookieSecret,
    bearer: BearerCredential,
) -> User:
    """Who the cleaner is: a Janitor app token, or what ``BrowserUser`` accepts.

    The Janitor phone app signs in with an app-scoped token (ADR-0016), which
    ``get_current_user`` refuses. Only the ``janitor`` claim is let through here,
    and ``user_for_app`` checks the live session and ``app.janitor.access``. A
    token for any other app, and a supplied invalid header, fall to the browser
    rule and are refused; they never downgrade to cookie credentials.
    """
    if bearer is not None and _token_app(bearer.credentials) == JANITOR_APP:
        # user_for_app checks the session too; the explicit call keeps this path
        # visible to tests/auth/test_bearer_paths_check_session.py.
        await require_live_token_session(session, bearer.credentials)
        user = await user_for_app(session, bearer, JANITOR_APP)
        # user_for_app leaves roles unloaded; ``janitorial.work`` is checked on them.
        # The approval gate does not apply to app sessions (see app_dependencies).
        user = await get_authenticated_user(
            session, user.id, allow_unapproved=True, session_app=JANITOR_APP
        )
        # The same privileged-MFA gate as the account and cookie paths (#2303):
        # user_for_app runs it for the CMS only.
        await require_privileged_mfa(
            session, user, token=bearer.credentials, app_key=JANITOR_APP
        )
        return user
    return await get_browser_or_token_user(request, session, secret, bearer)


CleanerUser = Annotated[User, Depends(get_cleaner_user)]
