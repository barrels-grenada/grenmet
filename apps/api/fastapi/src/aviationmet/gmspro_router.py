"""Issued aviation products for GMS Pro (ADR-0025 zone ``me``, owner decision 16 Dec).

The one place outside the ``org`` zone: a signed-in GMS Pro reader (a member of an
organisation holding the ``gmsdash`` entitlement, or GMS staff with
``gmsdash.guidance.view``) reads issued TAFs only. Drafts, checked or amended-in-
progress messages, cancellations and superseded or discarded rows never leave
the archive. Gated by the same dependency as the models-guidance routes.
"""

from typing import Any

from fastapi import APIRouter

from src.dependencies import SessionDep
from src.models_guidance.dependencies import GuidanceReader
from src.openapi_responses import AUTHENTICATED, BAD_REQUEST, NOT_FOUND

from . import service_taf
from .models import TafMessageType
from .schemas_gmspro import GmsProTaf, GmsProTafList

router = APIRouter()


@router.get(
    "/gmspro/tafs/latest",
    response_model=GmsProTafList,
    summary="Latest issued TAF per aerodrome (GMS Pro)",
    description=(
        "The most recently issued TAF or AMD of each aerodrome, issued messages "
        "only. Requires GMS Pro access (`X-Barrels-Organisation` of an entitled "
        "organisation, or GMS staff with `gmsdash.guidance.view`)."
    ),
    operation_id="aviationmetGmsProLatestTafs",
    responses={**AUTHENTICATED, **BAD_REQUEST, **NOT_FOUND},
)
async def latest_tafs(*, session: SessionDep, caller: GuidanceReader) -> Any:
    del caller
    rows = await service_taf.latest_issued_for_gmspro(session)
    return GmsProTafList(
        data=[
            GmsProTaf(
                aerodrome=taf.aerodrome,
                message_type=TafMessageType(taf.message_type),
                issued_at=taf.issued_at,
                valid_from=taf.valid_from,
                valid_to=taf.valid_to,
                text=service_taf.text_of(taf),
            )
            for taf in rows
            if taf.issued_at is not None
        ]
    )
