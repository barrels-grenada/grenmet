from collections.abc import AsyncGenerator, Awaitable, Callable
from typing import Annotated

from fastapi import Depends, Request
from jwt.exceptions import InvalidTokenError
from pydantic import ValidationError
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import step_up
from src.auth.app_dependencies import user_for_app
from src.auth.browser import (
    BearerCredential,
    BrowserUser,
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
from .people.schemas import ContractorCreate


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


async def require_access_step_up(
    user: BrowserUser, main: SessionDep, bearer: BearerCredential
) -> None:
    """Route dependency for a change to who sees records (ADR-0070 section 3).

    The rule of ``POST /auth/role-assignments``: a superuser needs a recent code on their
    console, GMS portal or Operations session, and a key holder who is not a superuser is not asked.
    A cookie session has no token to carry a code, so a superuser is refused there."""
    if bearer is not None:
        await step_up.require_step_up_on_console(
            main, user, bearer.credentials, include_ops=True
        )
    elif user.is_superuser:
        raise step_up.StepUpRequiredError()


async def require_contractor_step_up(
    payload: ContractorCreate,
    user: BrowserUser,
    main: SessionDep,
    bearer: BearerCredential,
) -> None:
    """The same for a new contractor that arrives with its organisation. One without
    gives nobody access until it is linked, so it needs no code."""
    if payload.organisationSlug is not None:
        await require_access_step_up(user, main, bearer)


#: Raises (403) when the change needs a recent code and there is none.
AccessCheck = Callable[[], Awaitable[None]]


async def access_check(
    user: BrowserUser, main: SessionDep, bearer: BearerCredential
) -> AccessCheck:
    """The same for an edit that changes access only when some fields change. The service
    calls it, because it compares what was sent with the row it has locked."""

    async def check() -> None:
        await require_access_step_up(user, main, bearer)

    return check


AccessCheckDep = Annotated[AccessCheck, Depends(access_check)]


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
