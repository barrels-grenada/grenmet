"""Who may read issued products in GMS Pro.

Same rule as the models-guidance routes (ADR-0077 forbids importing that product
from here, so the rule is restated on platform modules): a member of an
organisation holding the ``gmsdash`` entitlement, named in ``X-Barrels-Organisation``,
or GMS staff holding ``gmsdash.guidance.view`` with no organisation header.
"""

import contextlib
from collections.abc import AsyncGenerator
from typing import Annotated

from fastapi import Depends, Header, status

from src.auth import policy
from src.auth.app_dependencies import OptionalBearer
from src.auth.models import User
from src.dependencies import SessionDep
from src.exceptions import AppException, AuthenticationError
from src.organisations import service as org_service
from src.organisations.dependencies import ORGANISATION_HEADER, resolve_org_context
from src.request_context import bind_organisation_id, reset_organisation_id
from src.storage.dependencies import resolve_caller

GMSPRO_APP_KEY = "gmsdash"
GMSPRO_VIEW_PERMISSION = "gmsdash.guidance.view"


class GmsProNotEntitledError(AppException):
    def __init__(self) -> None:
        super().__init__(
            "Your organisation does not have GMS Pro access",
            status.HTTP_403_FORBIDDEN,
        )


async def get_gmspro_reader(
    session: SessionDep,
    credentials: OptionalBearer,
    organisation: Annotated[
        str | None,
        Header(
            alias=ORGANISATION_HEADER,
            description=(
                "Organisation entitled to GMS Pro. Omit only when reading as GMS staff."
            ),
        ),
    ] = None,
) -> AsyncGenerator[User]:
    user, token_app = await resolve_caller(session, credentials)
    if not (organisation or "").strip():
        if token_app is not None or user.registration_pending:
            raise GmsProNotEntitledError()
        policy.require_permission(
            current_user=user, permission_key=GMSPRO_VIEW_PERMISSION
        )
        yield user
        return
    if token_app not in (None, GMSPRO_APP_KEY):
        raise AuthenticationError(
            "Sign in to this app to continue", headers={"WWW-Authenticate": "Bearer"}
        )
    context = await resolve_org_context(session, user, organisation)
    if not await org_service.is_app_enabled(
        session, organisation_id=context.organisation_id, app_key=GMSPRO_APP_KEY
    ):
        raise GmsProNotEntitledError()
    token = bind_organisation_id(context.organisation.id)
    try:
        yield user
    finally:
        with contextlib.suppress(ValueError):
            reset_organisation_id(token)


GmsProReader = Annotated[User, Depends(get_gmspro_reader)]
