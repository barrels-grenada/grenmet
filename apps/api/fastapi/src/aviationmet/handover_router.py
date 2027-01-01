"""Met Office shift handover (ADR-0025 zone ``org``).

Keys (organisation binding, entitlement ``aviationmet``): ``aviationmet.handovers.read``,
``.write``, ``.accept`` and ``.remove``. They are the Met Office's own: the airport's log readers
share the organisation and hold none. Writing and accepting are signatures: they need the
shift role itself, also from an owner or administrator. Handovers are added, corrected by a newer one,
and accepted; the API never deletes one. The only edit is to take words about a person
out, by an administrator and on record.
"""

import logging
from collections.abc import Awaitable, Callable
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Path, Query, Response, status

from src.dependencies import SessionDep
from src.feature_flags.dependencies import require_flag
from src.feature_flags.releases import MET_SHIFT_PAGE
from src.openapi_responses import AUTHENTICATED, BAD_REQUEST, CONFLICT, NOT_FOUND
from src.organisations import grants
from src.organisations.dependencies import (
    OrgContext,
    require_org_any_permission,
    require_org_permission,
)
from src.organisations.exceptions import OrganisationPermissionError
from src.pagination import MAX_PAGE, PaginationParams

from . import service_handover as service
from . import service_shift_records
from .schemas_handover import (
    HandoverAccept,
    HandoverCorrection,
    HandoverCreate,
    HandoverPage,
    HandoverPublic,
    HandoverRemoval,
    HandoverRemovalResult,
    ShiftRecords,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/aviationmet", tags=["aviationmet"])

WRITE_KEY = "aviationmet.handovers.write"
ACCEPT_KEY = "aviationmet.handovers.accept"
REMOVE_KEY = "aviationmet.handovers.remove"


def _signer(*keys: str) -> Callable[..., Awaitable[OrgContext]]:
    """The key through a role grant. An owner or administrator of the organisation holds
    every key without one, but a handover is signed by the people who work the shift."""

    permission = (
        require_org_permission(keys[0])
        if len(keys) == 1
        else require_org_any_permission(keys)
    )

    async def dependency(
        session: SessionDep,
        context: Annotated[OrgContext, Depends(permission)],
    ) -> OrgContext:
        held = await grants.granted_keys(session, membership=context.membership)
        if not any(key in held for key in keys):
            logger.warning(
                "Handover signature refused: no shift role",
                extra={
                    "user_id": str(context.user.id),
                    "organisation_id": context.organisation_id,
                    "permission_key": " or ".join(keys),
                },
            )
            raise OrganisationPermissionError()
        return context

    return dependency


Reader = Annotated[
    OrgContext, Depends(require_org_permission("aviationmet.handovers.read"))
]
Writer = Annotated[OrgContext, Depends(_signer(WRITE_KEY))]
Accepter = Annotated[OrgContext, Depends(_signer(ACCEPT_KEY))]
Corrector = Annotated[OrgContext, Depends(_signer(WRITE_KEY, ACCEPT_KEY))]
Remover = Annotated[OrgContext, Depends(require_org_permission(REMOVE_KEY))]
#: Off until the shift page is complete. Last in a route, so that the sign-in and the
#: key answer first (docs/agents/landing-switched-off.md).
ShiftPageOn = Annotated[None, Depends(require_flag(MET_SHIFT_PAGE.key))]
HandoverId = Annotated[str, Path(pattern=r"^avh_[0-9a-f]{16}$")]
READ_ERRORS = {**AUTHENTICATED, **BAD_REQUEST, **NOT_FOUND}
WRITE_ERRORS = {**READ_ERRORS, **CONFLICT}


@router.post(
    "/org/handovers",
    response_model=HandoverPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Write a shift handover",
    description=(
        "Hands a Met Office shift over, or corrects the newest handover. Every fault "
        "and action still open in the handover before has to be answered for. The "
        "handover cannot be edited afterwards."
    ),
    operation_id="aviationmetCreateHandover",
    responses=WRITE_ERRORS,
)
async def create_handover(
    *, session: SessionDep, org: Writer, payload: HandoverCreate, _on: ShiftPageOn
) -> Any:
    made = await service.create_handover(
        session, organisation_id=org.organisation_id, author=org.user, payload=payload
    )
    await session.commit()
    return made


@router.get(
    "/org/handovers",
    response_model=HandoverPage,
    summary="List shift handovers",
    description="Newest first, with the corrected ones.",
    operation_id="aviationmetListHandovers",
    responses=READ_ERRORS,
)
async def list_handovers(
    *,
    session: SessionDep,
    org: Reader,
    page: Annotated[int, Query(ge=1, le=MAX_PAGE)] = 1,
    # Below the usual limit: one handover can be long.
    size: Annotated[int, Query(ge=1, le=50)] = 20,
    _on: ShiftPageOn,
) -> Any:
    rows, count = await service.list_handovers(
        session,
        organisation_id=org.organisation_id,
        reader_id=org.user.id,
        pagination=PaginationParams(page=page, size=size),
    )
    held = await grants.effective_keys(session, membership=org.membership)
    signs = await grants.granted_keys(session, membership=org.membership)
    return HandoverPage(
        data=rows,
        count=count,
        page=page,
        size=size,
        total_pages=(count + size - 1) // size if count > 0 else 1,
        can_write=WRITE_KEY in signs,
        can_accept=ACCEPT_KEY in signs,
        can_remove=REMOVE_KEY in held,
    )


@router.get(
    "/org/handovers/{handover_id}",
    response_model=HandoverPublic,
    summary="Read a shift handover",
    description="Returns one handover of the caller's organisation.",
    operation_id="aviationmetGetHandover",
    responses=READ_ERRORS,
)
async def get_handover(
    *, session: SessionDep, org: Reader, handover_id: HandoverId, _on: ShiftPageOn
) -> Any:
    return await service.get_handover(
        session,
        organisation_id=org.organisation_id,
        handover_id=handover_id,
        reader_id=org.user.id,
    )


@router.post(
    "/org/handovers/{handover_id}/accept",
    response_model=HandoverPublic,
    summary="Accept a shift handover",
    description=(
        "The incoming person signs that they take over. Not the person who wrote it, "
        "and once only."
    ),
    operation_id="aviationmetAcceptHandover",
    responses=WRITE_ERRORS,
)
async def accept_handover(
    *,
    session: SessionDep,
    org: Accepter,
    handover_id: HandoverId,
    payload: HandoverAccept,
    _on: ShiftPageOn,
) -> Any:
    accepted = await service.accept_handover(
        session,
        organisation_id=org.organisation_id,
        handover_id=handover_id,
        user=org.user,
        remark=payload.remark,
        seen_removals=payload.seen_removals,
    )
    await session.commit()
    return accepted


@router.post(
    "/org/handovers/{handover_id}/corrections",
    response_model=HandoverPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Add a correction to a signed handover",
    description=(
        "Shift staff may add up to 50 dated corrections after both people sign. "
        "The original stays as signed. Read it again if either count has changed."
    ),
    operation_id="aviationmetAddHandoverCorrection",
    responses=WRITE_ERRORS,
)
async def add_handover_correction(
    *,
    session: SessionDep,
    org: Corrector,
    handover_id: HandoverId,
    payload: HandoverCorrection,
    _on: ShiftPageOn,
) -> Any:
    shown = await service.add_correction(
        session,
        organisation_id=org.organisation_id,
        handover_id=handover_id,
        user=org.user,
        payload=payload,
    )
    await session.commit()
    return shown


@router.post(
    "/org/handovers/{handover_id}/removals",
    response_model=HandoverRemovalResult,
    summary="Remove a person's details from a shift handover",
    description=(
        "Takes the given words out of this handover, its corrections, their remarks, and "
        "the copies of its faults and actions in other handovers. It cannot be undone. "
        "Each handover changed records who did it, when and why, but not the words. "
        "The answer lists the other handovers where the words still stand."
    ),
    operation_id="aviationmetRemoveFromHandover",
    responses=READ_ERRORS,
)
# Not behind the switch: what was written while it was on can still name somebody.
async def remove_from_handover(
    *,
    session: SessionDep,
    org: Remover,
    handover_id: HandoverId,
    payload: HandoverRemoval,
) -> Any:
    changed = await service.remove_words(
        session,
        organisation_id=org.organisation_id,
        handover_id=handover_id,
        user=org.user,
        payload=payload,
    )
    await session.commit()
    return changed


@router.get(
    "/org/shift-records",
    response_model=ShiftRecords,
    summary="Where the shift's records stand",
    description=(
        "What a shift handover fills in, from two days ago until tomorrow: which "
        "forecasts and TAFs are saved and issued, which hourly observations are done, the "
        "newest METAR, the issued aviation warnings still to end and the shift hours. "
        "States only, for shift staff who may not open the records themselves."
    ),
    operation_id="aviationmetGetShiftRecords",
    responses={**AUTHENTICATED, **NOT_FOUND},
)
async def get_shift_records(
    *, session: SessionDep, org: Reader, response: Response, _on: ShiftPageOn
) -> Any:
    response.headers["Cache-Control"] = "private, no-store"
    return await service_shift_records.shift_records(
        session, organisation_id=org.organisation_id
    )
