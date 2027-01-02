from typing import Annotated

from fastapi import Depends, Header

from src.dependencies import CurrentUser, SessionDep
from src.organisations.dependencies import (
    ORGANISATION_HEADER,
    OrgContext,
    require_org_any_permission,
    require_org_permission,
)

from . import access, purchases


async def get_context(session: SessionDep, current_user: CurrentUser) -> access.Context:
    return await access.context_for(session, current_user)


StoresContext = Annotated[access.Context, Depends(get_context)]
BudgetPageOrganisation = Annotated[
    str | None,
    Header(
        alias=ORGANISATION_HEADER,
        description="When supplied, must match the caller's current employer.",
    ),
]


async def get_budget_context(
    ctx: StoresContext, organisation: BudgetPageOrganisation = None
) -> access.Context:
    access.require_budget_page(ctx, organisation)
    return ctx


BudgetContext = Annotated[access.Context, Depends(get_budget_context)]


PurchaseReader = Annotated[OrgContext, Depends(require_org_permission(purchases.READ))]
PurchaseWriter = Annotated[OrgContext, Depends(require_org_permission(purchases.WRITE))]
PurchaseSender = Annotated[
    OrgContext, Depends(require_org_permission(purchases.SUBMIT))
]
PurchaseWithdrawer = Annotated[
    OrgContext, Depends(require_org_permission(purchases.WITHDRAW))
]
PurchaseSigner = Annotated[
    OrgContext, Depends(require_org_permission(purchases.DECIDE))
]
PurchaseReturner = Annotated[
    OrgContext,
    Depends(require_org_any_permission((purchases.DECIDE, purchases.RECOVER))),
]
PurchaseManager = Annotated[
    OrgContext, Depends(require_org_permission(purchases.CONFIGURE))
]
