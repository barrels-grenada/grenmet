"""Hazard control routes (ADR-0069 decision 7, issue #1878), under
``/cases/org/{programme}/hazards/{hazard_id}/controls``.

Adding, changing and checking a control need ``<programme>.hazards.write``; ending a
control is a close-type action and needs ``<programme>.hazards.retire``, like retiring a
hazard. Routers commit; service functions flush.
"""

from typing import Annotated, Any

from fastapi import APIRouter, Depends, status

from src.dependencies import SessionDep
from src.openapi_responses import AUTHENTICATED, BAD_REQUEST, CONFLICT, NOT_FOUND

from . import hazard_controls, service
from .dependencies import CaseContext, require_case_permission
from .hazard_common import ControlId, HazardId, public_control
from .hazard_schemas import (
    HazardControlCheckCreate,
    HazardControlCheckDone,
    HazardControlCheckPublic,
    HazardControlCreate,
    HazardControlEnd,
    HazardControlPublic,
    HazardControlUpdate,
)

router = APIRouter(tags=["cases"])

HazardWriter = Annotated[CaseContext, Depends(require_case_permission("hazards.write"))]
HazardRetirer = Annotated[
    CaseContext, Depends(require_case_permission("hazards.retire"))
]

WRITE_ERRORS = {**AUTHENTICATED, **BAD_REQUEST, **NOT_FOUND, **CONFLICT}


async def _one(session: SessionDep, control: Any) -> HazardControlPublic:
    row = await hazard_controls.row_of(session, control)
    names = await hazard_controls.names_of(session, [row])
    return public_control(row, names)


@router.post(
    "/hazards/{hazard_id}/controls",
    response_model=HazardControlPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Add a control to a hazard",
    description=(
        "A measure that keeps the hazard in check. The responsible person must be an "
        "active member and the next check date may not be in the past. A retired hazard "
        "answers 409."
    ),
    operation_id="casesCreateHazardControl",
    responses=WRITE_ERRORS,
)
async def create_hazard_control(
    *,
    session: SessionDep,
    context: HazardWriter,
    hazard_id: HazardId,
    payload: HazardControlCreate,
) -> Any:
    control = await hazard_controls.add_control(
        session,
        organisation_id=context.organisation_id,
        programme=context.programme,
        hazard_id=hazard_id,
        actor=context.org.user,
        payload=payload,
    )
    await session.commit()
    return await _one(session, control)


@router.patch(
    "/hazards/{hazard_id}/controls/{control_id}",
    response_model=HazardControlPublic,
    summary="Change a control",
    description="Only the fields sent change. An ended control, or one of a retired hazard, is locked (409).",
    operation_id="casesUpdateHazardControl",
    responses=WRITE_ERRORS,
)
async def update_hazard_control(
    *,
    session: SessionDep,
    context: HazardWriter,
    hazard_id: HazardId,
    control_id: ControlId,
    payload: HazardControlUpdate,
) -> Any:
    control = await hazard_controls.update_control(
        session,
        organisation_id=context.organisation_id,
        programme=context.programme,
        hazard_id=hazard_id,
        control_id=control_id,
        payload=payload,
    )
    await session.commit()
    return await _one(session, control)


@router.post(
    "/hazards/{hazard_id}/controls/{control_id}/checks",
    response_model=HazardControlCheckDone,
    status_code=status.HTTP_201_CREATED,
    summary="Record a check of a control",
    description=(
        "Who looked, when, whether the control is still effective, a remark and the "
        "next check date (not in the past). A control found not effective stays marked "
        "so on the hazard until the next check. Checks are never changed."
    ),
    operation_id="casesCheckHazardControl",
    responses=WRITE_ERRORS,
)
async def check_hazard_control(
    *,
    session: SessionDep,
    context: HazardWriter,
    hazard_id: HazardId,
    control_id: ControlId,
    payload: HazardControlCheckCreate,
) -> Any:
    control, check = await hazard_controls.check_control(
        session,
        organisation_id=context.organisation_id,
        programme=context.programme,
        hazard_id=hazard_id,
        control_id=control_id,
        actor=context.org.user,
        payload=payload,
    )
    await session.commit()
    base = await _one(session, control)
    people = await service.names(session, {check.checked_by})
    return HazardControlCheckDone(
        **base.model_dump(),
        check=HazardControlCheckPublic(
            id=check.id,
            checked_by=check.checked_by,
            checked_by_name=people.get(check.checked_by),
            checked_at=check.checked_at,
            effective=check.effective,
            remark=check.remark,
            next_check_date=check.next_check_date,
        ),
    )


@router.post(
    "/hazards/{hazard_id}/controls/{control_id}/end",
    response_model=HazardControlPublic,
    summary="End a control",
    description=(
        "Needs a reason. An ended control stays on the hazard and is locked. Needs the "
        "retire key, as ending a hazard's control closes off a measure."
    ),
    operation_id="casesEndHazardControl",
    responses=WRITE_ERRORS,
)
async def end_hazard_control(
    *,
    session: SessionDep,
    context: HazardRetirer,
    hazard_id: HazardId,
    control_id: ControlId,
    payload: HazardControlEnd,
) -> Any:
    control = await hazard_controls.end_control(
        session,
        organisation_id=context.organisation_id,
        programme=context.programme,
        hazard_id=hazard_id,
        control_id=control_id,
        actor=context.org.user,
        reason=payload.reason,
    )
    await session.commit()
    return await _one(session, control)
