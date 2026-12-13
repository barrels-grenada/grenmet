"""Permission dependencies for commerce routes (ADR-0044, ADR-0063).

Organisation-bound keys are resolved through ``grants.has_org_permission``, which
intersects the member's keys with the organisation's entitlements. The global
``require_permission`` denies these keys on purpose, and superusers get nothing
here. ``require_org_permission`` is not used because it insists the key's product
is a registered entitlement in ``entitlements.PRODUCTS``; commerce is one now
(#3616) but keeps its own check here (see ``constants.APP_KEY``).
"""

import logging
from collections.abc import AsyncGenerator, Awaitable, Callable
from dataclasses import replace
from typing import Annotated

from fastapi import Depends, Header
from fastapi.security import HTTPAuthorizationCredentials

from src.auth.app_dependencies import unauthorized
from src.commerce.constants import (
    CATALOGUE_MANAGE_KEY,
    CATALOGUE_READ_KEY,
    COMMERCE_APPS,
    SALES_VOID_KEY,
    SALESBUS_APP,
    SELL_KEY,
    SETTINGS_MANAGE_KEY,
    SHOPKEEPER_APP,
)
from src.dependencies import SessionDep, TokenDep
from src.organisations import grants, service
from src.organisations.dependencies import (
    ORGANISATION_HEADER,
    OrgContext,
    bound_organisation,
    resolve_org_caller,
    resolve_org_context,
)
from src.organisations.exceptions import OrganisationPermissionError

logger = logging.getLogger(__name__)


async def get_commerce_org_context(
    session: SessionDep,
    token: TokenDep,
    organisation: Annotated[
        str | None,
        Header(
            alias=ORGANISATION_HEADER,
            description=(
                "Id of the organisation the request acts for. The caller must be "
                "an active member, signed in with an account, Shop Keeper or Salesbus."
            ),
        ),
    ] = None,
) -> AsyncGenerator[OrgContext]:
    """``get_org_context`` that also admits a Shop Keeper or Salesbus app session (ADR-0063).

    An app session is refused unless the organisation is entitled to that
    app as well as to commerce (checked after membership, so outsiders learn nothing).
    Any other app's token stays 401 (``resolve_org_caller``). Account sessions behave
    as before.
    """
    credentials = HTTPAuthorizationCredentials(scheme="Bearer", credentials=token)
    user, token_app = await resolve_org_caller(session, credentials, COMMERCE_APPS)
    context = await resolve_org_context(session, user, organisation)
    if token_app is not None:
        await service.require_app_enabled(
            session, organisation_id=context.organisation_id, app_key=token_app
        )
    context = replace(context, session_app=token_app)
    with bound_organisation(context.organisation.id):
        yield context


def require_commerce_permission(
    *permission_keys: str, apps: frozenset[str]
) -> Callable[..., Awaitable[OrgContext]]:
    """Admits a member holding any of ``permission_keys``.

    ``apps`` is required and default-deny: the app sessions allowed on the route.
    An account session always passes this check; an app session whose app is not in
    ``apps`` is 401 even if the person holds the key (ADR-0063)."""
    if not permission_keys:
        raise ValueError("At least one permission key is needed")
    for key in permission_keys:
        if not grants.is_product_key(key):
            raise ValueError(f"Not an organisation-bound key: {key}")

    async def dependency(
        session: SessionDep,
        context: Annotated[OrgContext, Depends(get_commerce_org_context)],
    ) -> OrgContext:
        if context.session_app is not None and context.session_app not in apps:
            raise unauthorized("This sign-in is limited to another app")
        held = await grants.effective_keys(session, membership=context.membership)
        if not held.intersection(permission_keys):
            logger.warning(
                "Organisation permission denied",
                extra={
                    "user_id": str(context.user.id),
                    "organisation_id": context.organisation_id,
                    "permission_key": permission_keys[0],
                },
            )
            raise OrganisationPermissionError()
        return context

    return dependency


_SHOP = frozenset({SHOPKEEPER_APP})
_VAN = frozenset({SALESBUS_APP})

CommerceSeller = Annotated[
    OrgContext, Depends(require_commerce_permission(SELL_KEY, apps=_SHOP))
]
#: Product, price and unit reads: the till and the van driver both need them.
CommerceCatalogueReader = Annotated[
    OrgContext,
    Depends(
        require_commerce_permission(SELL_KEY, CATALOGUE_READ_KEY, apps=_SHOP | _VAN)
    ),
]
CommerceCatalogueManager = Annotated[
    OrgContext,
    Depends(require_commerce_permission(CATALOGUE_MANAGE_KEY, apps=_SHOP)),
]
CommerceSettingsManager = Annotated[
    OrgContext,
    Depends(require_commerce_permission(SETTINGS_MANAGE_KEY, apps=_SHOP)),
]
CommerceSaleVoider = Annotated[
    OrgContext, Depends(require_commerce_permission(SALES_VOID_KEY, apps=_SHOP))
]
