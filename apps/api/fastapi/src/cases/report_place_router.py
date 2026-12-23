"""Report place and report settings routes (staff), under ``/cases/org/{programme}``.

All need ``<programme>.report_places.manage``. Routers commit; service functions flush.
"""

from typing import Annotated, Any

from fastapi import APIRouter, Depends, Path, status

from src.dependencies import SessionDep
from src.openapi_responses import AUTHENTICATED, BAD_REQUEST, CONFLICT, NOT_FOUND

from . import report_places
from .dependencies import CaseContext, require_case_permission
from .hazard_models import ReportPlace, ReportSettings
from .report_schemas import (
    ReportPlaceCreate,
    ReportPlacePublic,
    ReportPlaceUpdate,
    ReportSettingsPublic,
    ReportSettingsUpdate,
)

router = APIRouter(tags=["cases"])

PlaceManager = Annotated[
    CaseContext, Depends(require_case_permission("report_places.manage"))
]

READ_ERRORS = {**AUTHENTICATED, **BAD_REQUEST, **NOT_FOUND}
WRITE_ERRORS = {**AUTHENTICATED, **BAD_REQUEST, **NOT_FOUND, **CONFLICT}

#: A place id as the service issues it: ``rpl_`` and 16 hex characters.
PlaceId = Annotated[
    str,
    Path(pattern=r"^rpl_[0-9a-f]{16}$", max_length=20, description="A place id."),
]


def _place(place: ReportPlace) -> ReportPlacePublic:
    return ReportPlacePublic(
        id=place.id,
        name=place.name,
        code=place.code,
        is_active=place.is_active,
        created_at=place.created_at,
        updated_at=place.updated_at,
    )


def _settings(row: ReportSettings | None) -> ReportSettingsPublic:
    if row is None:
        return ReportSettingsPublic(
            allow_public=False,
            allow_anonymous=False,
            contact_kept_months=report_places.DEFAULT_KEPT_MONTHS,
            updated_at=None,
        )
    return ReportSettingsPublic(
        allow_public=row.allow_public,
        allow_anonymous=row.allow_anonymous,
        contact_kept_months=row.contact_kept_months,
        updated_at=row.updated_at,
    )


@router.get(
    "/report-settings",
    response_model=ReportSettingsPublic,
    summary="Read the settings of reports without sign-in",
    description="Both settings are off until the organisation turns them on.",
    operation_id="casesGetReportSettings",
    responses=READ_ERRORS,
)
async def get_report_settings(*, session: SessionDep, context: PlaceManager) -> Any:
    row = await report_places.get_settings(
        session, organisation_id=context.organisation_id, programme=context.programme
    )
    return _settings(row)


@router.put(
    "/report-settings",
    response_model=ReportSettingsPublic,
    summary="Set the settings of reports without sign-in",
    description=(
        "`allow_public` lets people report through a place's address without signing "
        "in; `allow_anonymous` lets them stay anonymous. When anonymous reports are "
        "not allowed, a name and a contact are required."
    ),
    operation_id="casesSetReportSettings",
    responses=WRITE_ERRORS,
)
async def set_report_settings(
    *, session: SessionDep, context: PlaceManager, payload: ReportSettingsUpdate
) -> Any:
    row = await report_places.set_settings(
        session,
        organisation_id=context.organisation_id,
        programme=context.programme,
        actor=context.org.user,
        payload=payload,
    )
    await session.commit()
    return _settings(row)


@router.get(
    "/report-places",
    response_model=list[ReportPlacePublic],
    summary="List the report places",
    description="By name. At most 200 per programme. Each carries the code of its address and label.",
    operation_id="casesListReportPlaces",
    responses=READ_ERRORS,
)
async def list_report_places(*, session: SessionDep, context: PlaceManager) -> Any:
    rows = await report_places.list_places(
        session, organisation_id=context.organisation_id, programme=context.programme
    )
    return [_place(row) for row in rows]


@router.post(
    "/report-places",
    response_model=ReportPlacePublic,
    status_code=status.HTTP_201_CREATED,
    summary="Add a report place",
    description=(
        "A place gets a random code of 128 bits for its address and printed label. "
        "A programme holds at most 200 places (409)."
    ),
    operation_id="casesCreateReportPlace",
    responses=WRITE_ERRORS,
)
async def create_report_place(
    *, session: SessionDep, context: PlaceManager, payload: ReportPlaceCreate
) -> Any:
    place = await report_places.create_place(
        session,
        organisation_id=context.organisation_id,
        programme=context.programme,
        actor=context.org.user,
        payload=payload,
    )
    await session.commit()
    return _place(place)


@router.patch(
    "/report-places/{place_id}",
    response_model=ReportPlacePublic,
    summary="Rename a report place or switch it off or on",
    description=(
        "Only the fields sent change. A place that is switched off answers the public "
        "form like one that does not exist."
    ),
    operation_id="casesUpdateReportPlace",
    responses=WRITE_ERRORS,
)
async def update_report_place(
    *,
    session: SessionDep,
    context: PlaceManager,
    place_id: PlaceId,
    payload: ReportPlaceUpdate,
) -> Any:
    place = await report_places.update_place(
        session,
        organisation_id=context.organisation_id,
        programme=context.programme,
        place_id=place_id,
        payload=payload,
    )
    await session.commit()
    return _place(place)


@router.post(
    "/report-places/{place_id}/new-code",
    response_model=ReportPlacePublic,
    summary="Replace the code of a report place",
    description=(
        "The old address and printed label stop working at once; print the new label."
    ),
    operation_id="casesRenewReportPlaceCode",
    responses=WRITE_ERRORS,
)
async def renew_report_place_code(
    *, session: SessionDep, context: PlaceManager, place_id: PlaceId
) -> Any:
    place = await report_places.renew_code(
        session,
        organisation_id=context.organisation_id,
        programme=context.programme,
        place_id=place_id,
    )
    await session.commit()
    return _place(place)
