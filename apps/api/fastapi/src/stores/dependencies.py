from typing import Annotated

from fastapi import Depends, Header

from src.dependencies import CurrentUser, SessionDep
from src.organisations.dependencies import ORGANISATION_HEADER

from . import access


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
