from typing import Annotated

from fastapi import Depends

from src.dependencies import CurrentUser, SessionDep
from src.feature_flags.dependencies import require_flag
from src.feature_flags.releases import STAFF_TICKETS

from . import access

_on = Depends(require_flag(STAFF_TICKETS.key))


async def get_context(
    session: SessionDep, current_user: CurrentUser, _on: Annotated[None, _on]
) -> access.Context:
    """Signed in first, then switched on (404), then employed (403)."""
    return await access.context_for(session, current_user)


TicketContext = Annotated[access.Context, Depends(get_context)]
