"""Hazard register routes (ADR-0069 decision 7, issue #1878), under
``/cases/org/{programme}`` beside the case routes.

Keys, all with the programme first: ``<programme>.hazards.read``, ``.hazards.write``,
``.hazards.retire`` and, for the class list, ``<programme>.settings.manage``. Owners and
admins hold them; other people through the hazard roles. Routers commit; service
functions flush.
"""

from typing import Annotated, Any

from fastapi import APIRouter, Depends, Path, Query, status

from src.dependencies import SessionDep
from src.openapi_responses import AUTHENTICATED, BAD_REQUEST, CONFLICT, NOT_FOUND
from src.pagination import PaginationDep

from . import hazard_controls, hazard_links, hazards, service
from .dependencies import CaseContext, has_key, require_case_permission
from .hazard_common import HazardId, public_control
from .hazard_models import (
    DEFAULT_HAZARD_CLASSES,
    Hazard,
    HazardAssessment,
    HazardAssessmentKind,
    HazardClass,
    HazardStatus,
)
from .hazard_schemas import (
    HazardAssessmentPublic,
    HazardClassCreate,
    HazardClassPublic,
    HazardClassUpdate,
    HazardCreate,
    HazardDetail,
    HazardPage,
    HazardPublic,
    HazardReviewCreate,
    HazardStatusReason,
    HazardUpdate,
    LinkedCasePublic,
)
from .models import CaseRiskBand, CaseStatus

router = APIRouter(tags=["cases"])

HazardReader = Annotated[CaseContext, Depends(require_case_permission("hazards.read"))]
HazardWriter = Annotated[CaseContext, Depends(require_case_permission("hazards.write"))]
HazardRetirer = Annotated[
    CaseContext, Depends(require_case_permission("hazards.retire"))
]
CaseSettings = Annotated[
    CaseContext, Depends(require_case_permission("settings.manage"))
]

READ_ERRORS = {**AUTHENTICATED, **BAD_REQUEST, **NOT_FOUND}
WRITE_ERRORS = {**AUTHENTICATED, **BAD_REQUEST, **NOT_FOUND, **CONFLICT}

#: A class id as the service issues it: ``hzc_`` and 16 hex characters.
ClassId = Annotated[
    str,
    Path(pattern=r"^hzc_[0-9a-f]{16}$", max_length=20, description="A class id."),
]


def _class(row: HazardClass) -> HazardClassPublic:
    return HazardClassPublic(
        id=row.id, name=row.name, is_active=row.is_active, updated_at=row.updated_at
    )


def _suggestion(name: str) -> HazardClassPublic:
    return HazardClassPublic(
        id=None,
        name=name,
        is_active=True,
        is_default_suggestion=True,
        updated_at=None,
    )


def _public(
    hazard: Hazard,
    *,
    class_name: str | None,
    band: CaseRiskBand | None,
    index: str | None,
    owner_name: str | None,
) -> HazardPublic:
    return HazardPublic(
        id=hazard.id,
        programme=hazard.programme,
        reference=hazard.reference,
        title=hazard.title,
        description=hazard.description,
        class_id=hazard.class_id,
        class_name=class_name,
        place=hazard.place,
        activity=hazard.activity,
        equipment=hazard.equipment,
        suggested_remedy=hazard.suggested_remedy,
        owner_user_id=hazard.owner_user_id,
        owner_name=owner_name,
        review_date=hazard.review_date,
        review_overdue=(
            hazard.status == HazardStatus.OPEN.value
            and hazard.review_date < hazards.today()
        ),
        status=HazardStatus(hazard.status),
        status_reason=hazard.status_reason,
        latest_band=band,
        latest_index=index,
        created_at=hazard.created_at,
        updated_at=hazard.updated_at,
    )


def _assessment(
    row: HazardAssessment, names: dict[Any, str | None]
) -> HazardAssessmentPublic:
    return HazardAssessmentPublic(
        id=row.id,
        kind=HazardAssessmentKind(row.kind),
        likelihood=row.likelihood,
        likelihood_label=row.likelihood_label,
        severity=row.severity,
        severity_label=row.severity_label,
        index=f"{row.likelihood}{row.severity}",
        band=CaseRiskBand(row.band),
        remark=row.remark,
        copied_forward=row.copied_forward,
        assessed_by=row.assessed_by,
        assessed_by_name=names.get(row.assessed_by),
        created_at=row.created_at,
    )


async def hazard_detail(
    session: SessionDep, context: CaseContext, hazard: Hazard
) -> HazardDetail:
    view = await hazards.view_of(session, hazard)
    base = _public(
        hazard,
        class_name=view.class_name,
        band=view.latest_band,
        index=view.latest_index,
        owner_name=view.names.get(hazard.owner_user_id),
    )
    linked = None
    if await has_key(session, context, "cases.read"):
        linked = [
            LinkedCasePublic(
                id=c.id,
                reference=c.reference,
                title=c.title,
                status=CaseStatus(c.status),
            )
            for c in await hazard_links.cases_of_hazard(session, hazard)
        ]
    control_rows = await hazard_controls.controls_of(session, hazard)
    control_names = await hazard_controls.names_of(session, control_rows)
    return HazardDetail(
        **base.model_dump(),
        assessments=[_assessment(a, view.names) for a in view.assessments],
        controls=[public_control(row, control_names) for row in control_rows],
        cases=linked,
    )


# --- classes ------------------------------------------------------------------------


@router.get(
    "/hazard-classes",
    response_model=list[HazardClassPublic],
    summary="List the hazard classes",
    description=(
        "The programme's list, retired entries included (`is_active` false). Until the "
        "organisation first writes a class or a hazard, the list is the starting "
        "suggestions (natural, technical, human, organisational, environmental): items "
        "with `is_default_suggestion` true and no `id`. They cannot be chosen. This "
        "route never writes."
    ),
    operation_id="casesListHazardClasses",
    responses=READ_ERRORS,
)
async def list_hazard_classes(*, session: SessionDep, context: HazardReader) -> Any:
    seeded = await hazards.is_seeded(
        session,
        organisation_id=context.organisation_id,
        programme=context.programme,
    )
    if not seeded:
        return [_suggestion(name) for name in DEFAULT_HAZARD_CLASSES]
    rows = await hazards.list_classes(
        session,
        organisation_id=context.organisation_id,
        programme=context.programme,
    )
    return [_class(row) for row in rows]


@router.post(
    "/hazard-classes",
    response_model=HazardClassPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Add a hazard class",
    description=(
        "Names are unique within the programme, ignoring case. The first write seeds "
        "the starting list before this class is added."
    ),
    operation_id="casesCreateHazardClass",
    responses=WRITE_ERRORS,
)
async def create_hazard_class(
    *, session: SessionDep, context: CaseSettings, payload: HazardClassCreate
) -> Any:
    row = await hazards.create_class(
        session,
        organisation_id=context.organisation_id,
        programme=context.programme,
        actor=context.org.user,
        payload=payload,
    )
    await session.commit()
    return _class(row)


@router.patch(
    "/hazard-classes/{class_id}",
    response_model=HazardClassPublic,
    summary="Change a hazard class",
    description=(
        "Rename or retire (`is_active` false). A retired class stays on the hazards "
        "that have it but cannot be newly chosen."
    ),
    operation_id="casesUpdateHazardClass",
    responses=WRITE_ERRORS,
)
async def update_hazard_class(
    *,
    session: SessionDep,
    context: CaseSettings,
    class_id: ClassId,
    payload: HazardClassUpdate,
) -> Any:
    row = await hazards.update_class(
        session,
        organisation_id=context.organisation_id,
        programme=context.programme,
        class_id=class_id,
        payload=payload,
    )
    await session.commit()
    return _class(row)


# --- hazards ------------------------------------------------------------------------


@router.get(
    "/hazards",
    response_model=HazardPage,
    summary="List hazards",
    description=(
        "Open hazards first, then by review date. `q` searches the title and "
        "reference; `band` is the band of the latest assessment."
    ),
    operation_id="casesListHazards",
    responses=READ_ERRORS,
)
async def list_hazards(
    *,
    session: SessionDep,
    context: HazardReader,
    pagination: PaginationDep,
    status_filter: Annotated[HazardStatus | None, Query(alias="status")] = None,
    band: Annotated[CaseRiskBand | None, Query()] = None,
    class_id: Annotated[str | None, Query(max_length=100)] = None,
    q: Annotated[str | None, Query(max_length=200)] = None,
) -> Any:
    rows, count = await hazards.list_hazards(
        session,
        organisation_id=context.organisation_id,
        programme=context.programme,
        status=status_filter,
        band=band,
        class_id=class_id,
        q=q,
        pagination=pagination,
    )
    owners = await service.names(session, {row.hazard.owner_user_id for row in rows})
    size = pagination.size
    return HazardPage(
        data=[
            _public(
                row.hazard,
                class_name=row.class_name,
                band=row.latest_band,
                index=row.latest_index,
                owner_name=owners.get(row.hazard.owner_user_id),
            )
            for row in rows
        ],
        count=count,
        page=pagination.page,
        size=size,
        total_pages=(count + size - 1) // size if count > 0 else 1,
    )


@router.post(
    "/hazards",
    response_model=HazardDetail,
    status_code=status.HTTP_201_CREATED,
    summary="Enter a hazard",
    description=(
        "References run per organisation, programme and year, such as "
        "`HAZ-2026-0001`. The responsible person must be an active member and the "
        "review date may not be in the past. A first assessment (`risk`) is optional."
    ),
    operation_id="casesCreateHazard",
    responses=WRITE_ERRORS,
)
async def create_hazard(
    *, session: SessionDep, context: HazardWriter, payload: HazardCreate
) -> Any:
    hazard = await hazards.create_hazard(
        session,
        organisation_id=context.organisation_id,
        programme=context.programme,
        actor=context.org.user,
        payload=payload,
    )
    await session.commit()
    return await hazard_detail(session, context, hazard)


@router.get(
    "/hazards/{hazard_id}",
    response_model=HazardDetail,
    summary="Read a hazard",
    description="With its assessments, oldest first.",
    operation_id="casesGetHazard",
    responses=READ_ERRORS,
)
async def get_hazard(
    *, session: SessionDep, context: HazardReader, hazard_id: HazardId
) -> Any:
    hazard = await hazards.get_hazard(
        session,
        organisation_id=context.organisation_id,
        programme=context.programme,
        hazard_id=hazard_id,
    )
    return await hazard_detail(session, context, hazard)


@router.patch(
    "/hazards/{hazard_id}",
    response_model=HazardDetail,
    summary="Change a hazard",
    description="Only the fields sent change. A retired hazard is locked (409).",
    operation_id="casesUpdateHazard",
    responses=WRITE_ERRORS,
)
async def update_hazard(
    *,
    session: SessionDep,
    context: HazardWriter,
    hazard_id: HazardId,
    payload: HazardUpdate,
) -> Any:
    hazard = await hazards.update_hazard(
        session,
        organisation_id=context.organisation_id,
        programme=context.programme,
        hazard_id=hazard_id,
        payload=payload,
    )
    await session.commit()
    return await hazard_detail(session, context, hazard)


@router.post(
    "/hazards/{hazard_id}/reviews",
    response_model=HazardDetail,
    status_code=status.HTTP_201_CREATED,
    summary="Review a hazard",
    description=(
        "Adds an assessment and sets the next review date (not in the past). Without "
        "`risk` the latest assessment is copied forward and rated again on the "
        "organisation's present grid; with `risk` the new values are taken. Earlier "
        "assessments are never changed. A retired hazard answers 409."
    ),
    operation_id="casesReviewHazard",
    responses=WRITE_ERRORS,
)
async def review_hazard(
    *,
    session: SessionDep,
    context: HazardWriter,
    hazard_id: HazardId,
    payload: HazardReviewCreate,
) -> Any:
    await hazards.review_hazard(
        session,
        organisation_id=context.organisation_id,
        programme=context.programme,
        hazard_id=hazard_id,
        actor=context.org.user,
        payload=payload,
    )
    hazard = await hazards.get_hazard(
        session,
        organisation_id=context.organisation_id,
        programme=context.programme,
        hazard_id=hazard_id,
    )
    await session.commit()
    return await hazard_detail(session, context, hazard)


@router.post(
    "/hazards/{hazard_id}/retire",
    response_model=HazardDetail,
    summary="Retire a hazard",
    description=(
        "Needs a reason. A retired hazard is locked until it is reopened; it keeps its "
        "history."
    ),
    operation_id="casesRetireHazard",
    responses=WRITE_ERRORS,
)
async def retire_hazard(
    *,
    session: SessionDep,
    context: HazardRetirer,
    hazard_id: HazardId,
    payload: HazardStatusReason,
) -> Any:
    hazard = await hazards.change_status(
        session,
        organisation_id=context.organisation_id,
        programme=context.programme,
        hazard_id=hazard_id,
        actor=context.org.user,
        target=HazardStatus.RETIRED,
        reason=payload.reason,
    )
    await session.commit()
    return await hazard_detail(session, context, hazard)


@router.post(
    "/hazards/{hazard_id}/reopen",
    response_model=HazardDetail,
    summary="Reopen a retired hazard",
    description="Needs a reason.",
    operation_id="casesReopenHazard",
    responses=WRITE_ERRORS,
)
async def reopen_hazard(
    *,
    session: SessionDep,
    context: HazardRetirer,
    hazard_id: HazardId,
    payload: HazardStatusReason,
) -> Any:
    hazard = await hazards.change_status(
        session,
        organisation_id=context.organisation_id,
        programme=context.programme,
        hazard_id=hazard_id,
        actor=context.org.user,
        target=HazardStatus.OPEN,
        reason=payload.reason,
    )
    await session.commit()
    return await hazard_detail(session, context, hazard)
