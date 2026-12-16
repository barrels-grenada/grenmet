"""Aviation briefing record and SIGMET coordination log (ADR-0025 zone ``org``, #4103).

Keys (organisation binding, entitlement ``aviationmet``): ``aviationmet.briefings.read``
and ``.write``, ``aviationmet.sigmet_log.read`` and ``.write``. Records are added, never
edited or deleted through the API; the database refuses UPDATE and refuses DELETE
until two years after the event. Routers commit; service functions flush.
"""

from datetime import datetime
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Query, status

from src.dependencies import SessionDep
from src.openapi_responses import AUTHENTICATED, BAD_REQUEST, NOT_FOUND
from src.organisations.dependencies import OrgContext, require_org_permission
from src.pagination import PaginationDep

from . import service_briefing as service
from .schemas_briefing import (
    BriefingCreate,
    BriefingPage,
    BriefingPublic,
    CoordinationCreate,
    CoordinationPage,
    CoordinationPublic,
)

router = APIRouter(prefix="/aviationmet", tags=["aviationmet"])

BriefingReader = Annotated[
    OrgContext, Depends(require_org_permission("aviationmet.briefings.read"))
]
BriefingWriter = Annotated[
    OrgContext, Depends(require_org_permission("aviationmet.briefings.write"))
]
LogReader = Annotated[
    OrgContext, Depends(require_org_permission("aviationmet.sigmet_log.read"))
]
LogWriter = Annotated[
    OrgContext, Depends(require_org_permission("aviationmet.sigmet_log.write"))
]
ERRORS = {**AUTHENTICATED, **BAD_REQUEST, **NOT_FOUND}


def _pages(rows: Any, count: int, pagination: Any, model: Any, page_model: Any) -> Any:
    size = pagination.size
    return page_model(
        data=[model.model_validate(r, from_attributes=True) for r in rows],
        count=count,
        page=pagination.page,
        size=size,
        total_pages=(count + size - 1) // size if count > 0 else 1,
    )


@router.post(
    "/org/briefings",
    response_model=BriefingPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Record a briefing",
    description=(
        "Records a formal briefing to a pilot, airline, ATC or airport: who, when and "
        "a summary. The record is kept at least two years and cannot be edited."
    ),
    operation_id="aviationmetCreateBriefing",
    responses=ERRORS,
)
async def create_briefing(
    *, session: SessionDep, org: BriefingWriter, payload: BriefingCreate
) -> Any:
    row = await service.create_briefing(
        session, organisation_id=org.organisation_id, author=org.user, payload=payload
    )
    await session.commit()
    return BriefingPublic.model_validate(row, from_attributes=True)


@router.get(
    "/org/briefings",
    response_model=BriefingPage,
    summary="List briefings",
    description="Newest briefing first; filter by aerodrome and by briefing time.",
    operation_id="aviationmetListBriefings",
    responses=ERRORS,
)
async def list_briefings(
    *,
    session: SessionDep,
    org: BriefingReader,
    pagination: PaginationDep,
    aerodrome: Annotated[str | None, Query(min_length=4, max_length=4)] = None,
    since: datetime | None = None,
    until: datetime | None = None,
) -> Any:
    rows, count = await service.list_briefings(
        session,
        organisation_id=org.organisation_id,
        aerodrome=aerodrome,
        since=since,
        until=until,
        pagination=pagination,
    )
    return _pages(rows, count, pagination, BriefingPublic, BriefingPage)


@router.get(
    "/org/briefings/{briefing_id}",
    response_model=BriefingPublic,
    summary="Read a briefing",
    description="Returns one recorded briefing of the caller's organisation.",
    operation_id="aviationmetGetBriefing",
    responses=ERRORS,
)
async def get_briefing(
    *, session: SessionDep, org: BriefingReader, briefing_id: str
) -> Any:
    row = await service.get_briefing(
        session, organisation_id=org.organisation_id, briefing_id=briefing_id
    )
    return BriefingPublic.model_validate(row, from_attributes=True)


@router.post(
    "/org/sigmet-coordination",
    response_model=CoordinationPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Log a SIGMET coordination step",
    description=(
        "Records one coordination step on a SIGMET (with the ACC, an adjacent MWO or "
        "the airport). The entry cannot be edited."
    ),
    operation_id="aviationmetCreateSigmetCoordination",
    responses=ERRORS,
)
async def create_coordination(
    *, session: SessionDep, org: LogWriter, payload: CoordinationCreate
) -> Any:
    row = await service.create_coordination(
        session, organisation_id=org.organisation_id, author=org.user, payload=payload
    )
    await session.commit()
    return CoordinationPublic.model_validate(row, from_attributes=True)


@router.get(
    "/org/sigmet-coordination",
    response_model=CoordinationPage,
    summary="List SIGMET coordination entries",
    description="Newest first; filter by SIGMET designator or FIR.",
    operation_id="aviationmetListSigmetCoordination",
    responses=ERRORS,
)
async def list_coordination(
    *,
    session: SessionDep,
    org: LogReader,
    pagination: PaginationDep,
    sigmet_ref: Annotated[str | None, Query(max_length=40)] = None,
    fir: Annotated[str | None, Query(min_length=4, max_length=4)] = None,
) -> Any:
    rows, count = await service.list_coordination(
        session,
        organisation_id=org.organisation_id,
        sigmet_ref=sigmet_ref,
        fir=fir,
        pagination=pagination,
    )
    return _pages(rows, count, pagination, CoordinationPublic, CoordinationPage)


@router.get(
    "/org/sigmet-coordination/{coordination_id}",
    response_model=CoordinationPublic,
    summary="Read a SIGMET coordination entry",
    description="Returns one SIGMET coordination log entry of the caller's organisation.",
    operation_id="aviationmetGetSigmetCoordination",
    responses=ERRORS,
)
async def get_coordination(
    *, session: SessionDep, org: LogReader, coordination_id: str
) -> Any:
    row = await service.get_coordination(
        session, organisation_id=org.organisation_id, coordination_id=coordination_id
    )
    return CoordinationPublic.model_validate(row, from_attributes=True)
