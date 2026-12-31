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
from src.models import TokenPayload
from src.rate_limit import remember_account
from src.transport.exceptions import TimetableUnavailableError

from . import database


async def get_session() -> AsyncGenerator[AsyncSession]:
    session = database.create_session()
    if session is None:
        raise TimetableUnavailableError()
    try:
        async with session:
            yield session
    except SQLAlchemyError, OSError, TimeoutError:
        raise TimetableUnavailableError() from None


TransportSession = Annotated[AsyncSession, Depends(get_session)]


BUS_APP = "bus"


def _token_app(token: str) -> str | None:
    try:
        return TokenPayload(**decode_access_token(token)).app
    except InvalidTokenError, ValidationError, ValueError:
        return None


async def get_bus_user(
    request: Request,
    session: SessionDep,
    secret: CookieSecret,
    bearer: BearerCredential,
) -> User:
    """Who is driving or riding: a Bus app token, or what ``BrowserUser`` accepts.

    The same rule as the Janitor app's cleaners (ADR-0016, ADR-0079): only the
    ``bus`` claim is let through, ``user_for_app`` checks the live session and
    ``app.bus.access``, and any other token falls to the browser rule, which
    refuses app tokens. Only the ``/me`` routes of the staff bus use this.
    """
    if bearer is not None and _token_app(bearer.credentials) == BUS_APP:
        # user_for_app checks the session too; the explicit call keeps this path
        # visible to tests/auth/test_bearer_paths_check_session.py.
        await require_live_token_session(session, bearer.credentials)
        user = await user_for_app(session, bearer, BUS_APP)
        # Roles are loaded here; the transport keys are checked on them.
        user = await get_authenticated_user(
            session, user.id, allow_unapproved=True, session_app=BUS_APP
        )
        await require_privileged_mfa(
            session, user, token=bearer.credentials, app_key=BUS_APP
        )
        return user
    return await get_browser_or_token_user(request, session, secret, bearer)


BusUser = Annotated[User, Depends(get_bus_user)]


async def remember_rider_limit(request: Request, user: BusUser) -> User:
    """``BusUser`` that also keys the route's rate limit on the account
    (``rate_limit.account_address``)."""
    remember_account(request, user.id)
    return user


RateLimitedBusUser = Annotated[User, Depends(remember_rider_limit)]
