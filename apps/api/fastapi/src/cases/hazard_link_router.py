"""Hazard links to cases and the overdue list (ADR-0069 decision 7, issue #1878).

This router is included before the hazard router, so that ``/hazards/overdue`` is not
read as a hazard id. Reading needs ``<programme>.hazards.read``, linking
``<programme>.hazards.write``. Routers commit; service functions flush.
"""

from typing import Annotated, Any

from fastapi import APIRouter, Depends, status

from src.dependencies import SessionDep
from src.openapi_responses import AUTHENTICATED, BAD_REQUEST, CONFLICT, NOT_FOUND
from src.pagination import PaginationDep

from . import hazard_links, service
from .dependencies import CaseContext, require_case_permission
from .hazard_common import HazardId
from .hazard_router import hazard_detail
from .hazard_schemas import (
    HazardCaseLinkCreate,
    HazardDetail,
    OverdueItemPublic,
    OverduePage,
)

router = APIRouter(tags=["cases"])

HazardReader = Annotated[CaseContext, Depends(require_case_permission("hazards.read"))]
HazardWriter = Annotated[CaseContext, Depends(require_case_permission("hazards.write"))]

READ_ERRORS = {**AUTHENTICATED, **BAD_REQUEST, **NOT_FOUND}
WRITE_ERRORS = {**AUTHENTICATED, **BAD_REQUEST, **NOT_FOUND, **CONFLICT}


@router.get(
    "/hazards/overdue",
    response_model=OverduePage,
    summary="List overdue hazard reviews and control checks",
    description=(
        "Reviews of open hazards and checks of controls in use whose date has passed, "
        "oldest first, with the responsible person. `days_overdue` counts whole days "
        "from the due date to today (the date in Grenada)."
    ),
    operation_id="casesListOverdueHazardWork",
    responses=READ_ERRORS,
)
async def list_overdue(
    *, session: SessionDep, context: HazardReader, pagination: PaginationDep
) -> Any:
    rows, count = await hazard_links.overdue(
        session,
        organisation_id=context.organisation_id,
        programme=context.programme,
        pagination=pagination,
    )
    names = await service.names(session, {row.owner_user_id for row in rows})
    size = pagination.size
    return OverduePage(
        data=[
            OverdueItemPublic(
                kind=row.kind,
                due_date=row.due_date,
                days_overdue=row.days_overdue,
                hazard_id=row.hazard_id,
                hazard_reference=row.hazard_reference,
                hazard_title=row.hazard_title,
                control_id=row.control_id,
                control_description=row.control_description,
                owner_user_id=row.owner_user_id,
                owner_name=names.get(row.owner_user_id),
            )
            for row in rows
        ],
        count=count,
        page=pagination.page,
        size=size,
        total_pages=(count + size - 1) // size if count > 0 else 1,
    )


@router.post(
    "/hazards/{hazard_id}/cases",
    response_model=HazardDetail,
    status_code=status.HTTP_201_CREATED,
    summary="Link a case to a hazard",
    description=(
        "Only a case of the same organisation and programme; any other id answers 404. "
        "A hazard can have several cases and a case several hazards. Linking twice "
        "answers 409, a retired hazard 409. The case's own detail lists its hazards "
        "to readers of hazards."
    ),
    operation_id="casesLinkHazardCase",
    responses=WRITE_ERRORS,
)
async def link_hazard_case(
    *,
    session: SessionDep,
    context: HazardWriter,
    hazard_id: HazardId,
    payload: HazardCaseLinkCreate,
) -> Any:
    hazard = await hazard_links.link_case(
        session,
        organisation_id=context.organisation_id,
        programme=context.programme,
        hazard_id=hazard_id,
        case_id=payload.case_id,
        actor=context.org.user,
    )
    await session.commit()
    return await hazard_detail(session, context, hazard)
