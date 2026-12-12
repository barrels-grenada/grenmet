"""Organisation context for upload routes.

Same denial rules as ``OrgContext`` (400 missing header, 404 non-member or
unknown, 403 suspended or too low a role), but the caller may also hold an
app-scoped session (Events). An app-scoped token may only upload for its own
app; the service enforces that against the request body.
"""

import contextlib
import uuid
from collections.abc import AsyncGenerator
from dataclasses import dataclass
from typing import Annotated

from fastapi import Depends, Header, Request

from src.audit import service as audit_service
from src.auth.app_dependencies import OptionalBearer, unauthorized, user_for_app
from src.auth.browser import BrowserUser
from src.auth.models import User
from src.dependencies import (
    SessionDep,
    get_authenticated_user,
    require_live_token_session,
)
from src.organisations.dependencies import (
    ORGANISATION_HEADER,
    OrgContext,
    decode_bearer,
    resolve_org_context,
)
from src.rate_limit import remember_account
from src.request_context import bind_organisation_id, reset_organisation_id


@dataclass(frozen=True)
class UploadContext:
    org: OrgContext
    #: App key of the caller's app-scoped token; None for a general account token.
    token_app: str | None

    @property
    def user(self) -> User:
        return self.org.user


async def resolve_caller(
    session: SessionDep, credentials: OptionalBearer
) -> tuple[User, str | None]:
    if credentials is None:
        raise unauthorized("Not authenticated")
    payload = decode_bearer(credentials)
    user_id = uuid.UUID(payload.sub or "")
    if payload.app is None:
        await require_live_token_session(session, credentials.credentials)
        user = await get_authenticated_user(session, user_id, allow_unapproved=True)
        return user, None
    user = await user_for_app(session, credentials, payload.app)
    # Same as organisations.dependencies.resolve_org_caller: audited writes in
    # this request name the user (get_authenticated_user does it on the account path).
    audit_service.set_actor(session, user.id)
    return user, payload.app


async def get_upload_context(
    session: SessionDep,
    credentials: OptionalBearer,
    organisation: Annotated[
        str | None,
        Header(
            alias=ORGANISATION_HEADER,
            description="Id of the organisation the upload belongs to (active member).",
        ),
    ] = None,
) -> AsyncGenerator[UploadContext]:
    user, token_app = await resolve_caller(session, credentials)
    context = await resolve_org_context(session, user, organisation)
    token = bind_organisation_id(context.organisation.id)
    try:
        yield UploadContext(org=context, token_app=token_app)
    finally:
        with contextlib.suppress(ValueError):
            reset_organisation_id(token)


UploadMember = Annotated[UploadContext, Depends(get_upload_context)]


async def remember_upload_account(
    request: Request, context: UploadMember
) -> UploadContext:
    """``UploadMember`` that also keys the route's rate limit on the signed-in account
    (``rate_limit.account_address``), not the web host's shared address (#2346)."""
    remember_account(request, context.user.id)
    return context


RateLimitedUploadMember = Annotated[UploadContext, Depends(remember_upload_account)]


async def remember_image_viewer(request: Request, user: BrowserUser) -> User:
    """``BrowserUser`` that also keys the weather-image link limit on the account."""
    remember_account(request, user.id)
    return user


ImageViewer = Annotated[User, Depends(remember_image_viewer)]
