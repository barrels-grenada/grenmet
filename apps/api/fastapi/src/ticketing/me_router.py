"""Printix self routes (ADR-0060 organiser amendment, ADR-0025 zone ``me``).

Names no organisation: the signed-in person sees which organisations they may run
Printix organiser routes for, so the screen can hide what they cannot do. Needs a
``printix`` app session that passed the authenticator.
"""

from typing import Any

from fastapi import APIRouter

from src.auth.constants import SCANNER_APP_NAME
from src.dependencies import SessionDep
from src.openapi_responses import AUTHENTICATED

from . import service
from .dependencies import TicketingAppUser
from .legacy_routes import add_retired_aliases
from .schemas import TicketingOrganiserOrganisation

router = APIRouter(prefix="/ticketing/me", tags=["ticketing-me"])


@router.get(
    "/organisations",
    response_model=list[TicketingOrganiserOrganisation],
    summary=f"List the organisations I can run {SCANNER_APP_NAME} for",
    description=(
        "The organisations where the signed-in person is an active member, the "
        "organisation is entitled to printix, and they hold ticketing.events.manage or "
        "ticketing.gates.manage. Each item says which of the two keys they hold. Needs a "
        "printix app session that passed the authenticator."
    ),
    responses=AUTHENTICATED,
)
async def list_my_organiser_organisations_endpoint(
    *, session: SessionDep, user: TicketingAppUser
) -> Any:
    return await service.organiser_organisations(session, user.id)


add_retired_aliases(router)
