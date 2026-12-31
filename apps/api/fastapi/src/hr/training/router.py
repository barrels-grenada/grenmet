import uuid
from typing import Annotated, Any

from fastapi import APIRouter, Query

from src.dependencies import CurrentUser, SessionDep
from src.models import ApiError
from src.openapi_responses import AUTHENTICATED, NOT_FOUND
from src.pagination import PaginationDep
from src.utils.query_types import SqlText

from . import matrix, requirements, service
from .lesson_router import router as lesson_router
from .schemas import (
    TrainingArchiveInput,
    TrainingEmployeeList,
    TrainingMatrixPublic,
    TrainingRecordInput,
    TrainingRecordList,
    TrainingRecordPublic,
    TrainingRequirementInput,
    TrainingRequirementList,
    TrainingRequirementPublic,
)

router = APIRouter(prefix="/hr", tags=["hr-training"])
router.include_router(lesson_router)


@router.get(
    "/training-records",
    response_model=TrainingRecordList,
    status_code=200,
    summary="Read employee training history",
    description="Own history or history within active training read/manage grants. Scope is applied before pagination.",
    responses={403: {"model": ApiError, "description": "Organisation access denied"}},
)
async def read_training_records(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    pagination: PaginationDep,
    organisation_id: SqlText,
    user_id: uuid.UUID | None = None,
    include_archived: bool = False,
) -> Any:
    return await service.list_records(
        session=session,
        actor=current_user,
        organisation_id=organisation_id,
        user_id=user_id,
        include_archived=include_archived,
        page=pagination.page,
        size=pagination.size,
    )


@router.get(
    "/training-employees",
    response_model=TrainingEmployeeList,
    status_code=200,
    summary="Find employees within training access",
    description="Scoped employee search for training history. Employees can find themselves; managers can find employees within their active grants.",
    responses={403: {"model": ApiError, "description": "Organisation access denied"}},
)
async def read_training_employees(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    pagination: PaginationDep,
    organisation_id: SqlText,
    search: Annotated[SqlText, Query(max_length=100)] = "",
) -> Any:
    return await service.list_employees(
        session=session,
        actor=current_user,
        organisation_id=organisation_id,
        search=search,
        page=pagination.page,
        size=pagination.size,
    )


@router.post(
    "/training-records",
    response_model=TrainingRecordPublic,
    status_code=201,
    summary="Record an employee training outcome",
    description="Requires an active hr.training.manage grant for the employee's department. A completion record does not certify competency.",
    responses={
        400: {"model": ApiError, "description": "Invalid training date"},
        403: {"model": ApiError, "description": "Training management access denied"},
    },
)
async def create_training_record(
    *, session: SessionDep, current_user: CurrentUser, payload: TrainingRecordInput
) -> Any:
    record = await service.create_record(
        session=session, actor=current_user, payload=payload
    )
    return TrainingRecordPublic.model_validate(record, from_attributes=True).model_copy(
        update={"can_manage": True}
    )


@router.post(
    "/training-records/{record_id}/archive",
    response_model=TrainingRecordPublic,
    status_code=200,
    summary="Archive an incorrect training record",
    description="Retains history and records an archive reason. Corrections are entered as replacement records.",
    responses={
        403: {"model": ApiError, "description": "Organisation access denied"},
        404: {
            "model": ApiError,
            "description": "Training record not found or inaccessible",
        },
    },
)
async def archive_training_record(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    record_id: uuid.UUID,
    payload: TrainingArchiveInput,
) -> Any:
    record = await service.archive_record(
        session=session, actor=current_user, record_id=record_id, payload=payload
    )
    return TrainingRecordPublic.model_validate(record, from_attributes=True).model_copy(
        update={"can_manage": True}
    )


OrganisationId = Annotated[SqlText, Query(min_length=1, max_length=100)]


@router.get(
    "/training-matrix",
    response_model=TrainingMatrixPublic,
    status_code=200,
    summary="Read people against the training they need",
    description="People now employed within the caller's training access, or only the caller, with the status of each needed course. needs_action keeps the people with a course that is missing, ended or ends within 60 days. Totals cover the whole selection, not one page.",
    responses={403: {"model": ApiError, "description": "Organisation access denied"}},
)
async def read_training_matrix(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    pagination: PaginationDep,
    organisation_id: OrganisationId,
    department_id: Annotated[SqlText | None, Query(max_length=100)] = None,
    search: Annotated[SqlText, Query(max_length=100)] = "",
    needs_action: bool = False,
    own_only: bool = False,
) -> Any:
    return await matrix.read_matrix(
        session=session,
        actor=current_user,
        organisation_id=organisation_id,
        department_id=department_id,
        search=search,
        needs_action=needs_action,
        own_only=own_only,
        page=pagination.page,
        size=pagination.size,
    )


@router.get(
    "/training-requirements",
    response_model=TrainingRequirementList,
    status_code=200,
    summary="List the training each department and position needs",
    description="Requirements in force in the departments within the caller's training access, and the departments the caller may set them for.",
    responses={403: {"model": ApiError, "description": "Organisation access denied"}},
)
async def read_training_requirements(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    pagination: PaginationDep,
    organisation_id: OrganisationId,
) -> Any:
    return await requirements.list_requirements(
        session=session,
        actor=current_user,
        organisation_id=organisation_id,
        page=pagination.page,
        size=pagination.size,
    )


@router.post(
    "/training-requirements",
    response_model=TrainingRequirementPublic,
    status_code=201,
    summary="Say which training a department or position needs",
    description="Requires hr.training_requirements.set for the department. Sending a course that is already required there changes how long it counts. Medical checks are not training and do not belong here.",
    responses={
        403: {"model": ApiError, "description": "Department access denied"},
        409: {"model": ApiError, "description": "Saved by someone else just now"},
    },
)
async def create_training_requirement(
    *, session: SessionDep, current_user: CurrentUser, payload: TrainingRequirementInput
) -> Any:
    saved = await requirements.save_requirement(
        session=session, actor=current_user, payload=payload
    )
    await session.commit()
    return saved


@router.delete(
    "/training-requirements/{requirement_id}",
    status_code=204,
    summary="Stop requiring a course",
    description="Requires hr.training_requirements.remove for the department. The requirement is ended and kept; training records stay as they are.",
    responses={**AUTHENTICATED, **NOT_FOUND},
)
async def remove_training_requirement(
    *, session: SessionDep, current_user: CurrentUser, requirement_id: uuid.UUID
) -> None:
    await requirements.remove_requirement(
        session=session, actor=current_user, requirement_id=requirement_id
    )
    await session.commit()
