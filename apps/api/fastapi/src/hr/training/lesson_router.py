"""Lessons, paths and levels; included by ``router.py`` under ``/hr``."""

import uuid
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Query

from src.dependencies import CurrentUser, SessionDep
from src.feature_flags.dependencies import require_flag
from src.feature_flags.releases import TRAINING_COURSE
from src.models import ApiError
from src.openapi_responses import AUTHENTICATED, NOT_FOUND
from src.pagination import PaginationDep
from src.utils.query_types import SqlText

from . import checks, course_file, lesson_record, lessons, levels
from .lesson_schemas import (
    CheckAnswersInput,
    CheckedAnswers,
    CourseFileInput,
    CourseFileReport,
    LessonRecordPublic,
    TrainingCoursePublic,
    TrainingLessonChange,
    TrainingLessonDetail,
    TrainingLessonInput,
    TrainingLessonPublic,
    TrainingLessonTextInput,
    TrainingLevelInput,
    TrainingLevelPublic,
    TrainingLevelWithdrawInput,
    TrainingPathChange,
    TrainingPathInput,
    TrainingPathPublic,
    TrainingProgressPublic,
)
from .models import TrainingLesson, TrainingPath

router = APIRouter()

# The last parameter of every route, so authentication answers first.
CourseOn = Annotated[None, Depends(require_flag(TRAINING_COURSE.key))]

OrganisationId = Annotated[SqlText, Query(min_length=1, max_length=100)]
DepartmentId = Annotated[
    SqlText | None,
    Query(max_length=100, description="Left out, the caller's own department."),
]
REFUSED: dict[int | str, dict[str, Any]] = {
    403: {"model": ApiError, "description": "Department access denied"}
}
INVALID: dict[int | str, dict[str, Any]] = {
    400: {"model": ApiError, "description": "Not possible for this department"}
}
TAKEN: dict[int | str, dict[str, Any]] = {
    409: {"model": ApiError, "description": "Number or name already used"}
}
STALE: dict[int | str, dict[str, Any]] = {
    409: {"model": ApiError, "description": "Somebody else changed it"}
}


@router.get(
    "/training-course",
    response_model=TrainingCoursePublic,
    status_code=200,
    summary="Read the lessons and paths of a department",
    description="For everybody who works in the department and for whoever may read its training. Who is on a path is shown only to a caller who may change it.",
    responses={**REFUSED, **NOT_FOUND},
)
async def read_training_course(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    organisation_id: OrganisationId,
    department_id: DepartmentId = None,
    _on: CourseOn,
) -> Any:
    return await lessons.read_course(
        session=session,
        actor=current_user,
        organisation_id=organisation_id,
        department_id=department_id,
    )


@router.post(
    "/training-course/load",
    response_model=CourseFileReport,
    status_code=200,
    summary="Load lessons and check questions from a file",
    description="Requires hr.training_course.set for the department. Lessons are matched by number, and the number of an ended lesson is a problem; what the file leaves out stays. Check first, then send checked from that report with save. If the file, title choice or lessons changed, check again.",
    responses={
        **NOT_FOUND,
        **REFUSED,
        409: {
            "model": ApiError,
            "description": "Check the file again or choose a free number",
        },
    },
)
async def load_training_course(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    payload: CourseFileInput,
    _on: CourseOn,
) -> Any:
    report = await course_file.load(
        session=session, actor=current_user, payload=payload
    )
    if report.saved:
        await session.commit()
    return report


@router.post(
    "/training-lessons",
    response_model=TrainingLessonPublic,
    status_code=201,
    summary="Add a lesson to a department",
    description="Requires hr.training_course.set for the department.",
    responses={**NOT_FOUND, **REFUSED, **TAKEN},
)
async def create_training_lesson(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    payload: TrainingLessonInput,
    _on: CourseOn,
) -> Any:
    saved = await lessons.add_lesson(
        session=session, actor=current_user, payload=payload
    )
    await session.commit()
    return saved


@router.put(
    "/training-lessons/{lesson_id}",
    response_model=TrainingLessonPublic,
    status_code=200,
    summary="Change a lesson",
    description="Requires hr.training_course.set for the department. Replaces title, minutes and both links; the number, the text and the levels that people reached stay. Send the updated_at that was shown.",
    responses={**AUTHENTICATED, **NOT_FOUND, **STALE},
)
async def update_training_lesson(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    lesson_id: uuid.UUID,
    payload: TrainingLessonChange,
    _on: CourseOn,
) -> Any:
    saved = await lessons.change_lesson(
        session=session, actor=current_user, lesson_id=lesson_id, payload=payload
    )
    await session.commit()
    return saved


@router.get(
    "/training-lessons/{lesson_id}",
    response_model=TrainingLessonDetail,
    status_code=200,
    summary="Read a lesson with its text",
    description="For everybody who works in the lesson's department and for whoever may read its training.",
    responses={**AUTHENTICATED, **NOT_FOUND},
)
async def read_training_lesson(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    lesson_id: uuid.UUID,
    organisation_id: OrganisationId,
    _on: CourseOn,
) -> Any:
    return await lessons.read_lesson(
        session=session,
        actor=current_user,
        organisation_id=organisation_id,
        lesson_id=lesson_id,
    )


@router.put(
    "/training-lessons/{lesson_id}/text",
    response_model=TrainingLessonDetail,
    status_code=200,
    summary="Write the text of a lesson",
    description="Requires hr.training_course.set for the department. Replaces the whole text; the change history keeps the one before it. Send the updated_at that was shown.",
    responses={**AUTHENTICATED, **NOT_FOUND, **STALE},
)
async def write_training_lesson_text(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    lesson_id: uuid.UUID,
    payload: TrainingLessonTextInput,
    _on: CourseOn,
) -> Any:
    saved = await lessons.write_text(
        session=session, actor=current_user, lesson_id=lesson_id, payload=payload
    )
    await session.commit()
    return saved


@router.post(
    "/training-lessons/{lesson_id}/answers",
    response_model=CheckedAnswers,
    status_code=200,
    summary="Answer the check questions of a lesson",
    description="For people who work in the lesson's department. Every question once. Keeps how many were right for the caller, their trainers and whoever may read their training, and then shows the answers. It gives no level.",
    responses={
        **REFUSED,
        **NOT_FOUND,
        409: {"model": ApiError, "description": "The questions have changed"},
    },
)
async def answer_training_lesson(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    lesson_id: uuid.UUID,
    payload: CheckAnswersInput,
    _on: CourseOn,
) -> Any:
    checked = await checks.answer(
        session=session, actor=current_user, lesson_id=lesson_id, payload=payload
    )
    await session.commit()
    return checked


@router.delete(
    "/training-lessons/{lesson_id}",
    status_code=204,
    summary="End a lesson",
    description="Requires hr.training_course.remove for the department. The lesson leaves every path; it and its levels are kept.",
    responses={**AUTHENTICATED, **NOT_FOUND},
)
async def remove_training_lesson(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    lesson_id: uuid.UUID,
    _on: CourseOn,
) -> None:
    await lessons.end(
        session=session, actor=current_user, model=TrainingLesson, row_id=lesson_id
    )
    await session.commit()


@router.post(
    "/training-paths",
    response_model=TrainingPathPublic,
    status_code=201,
    summary="Add a path through the lessons of a department",
    description="Requires hr.training_course.set for the department. For everybody in the department or for chosen people who work there.",
    responses={**NOT_FOUND, **INVALID, **REFUSED, **TAKEN},
)
async def create_training_path(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    payload: TrainingPathInput,
    _on: CourseOn,
) -> Any:
    saved = await lessons.add_path(session=session, actor=current_user, payload=payload)
    await session.commit()
    return saved


@router.put(
    "/training-paths/{path_id}",
    response_model=TrainingPathPublic,
    status_code=200,
    summary="Change a path",
    description="Requires hr.training_course.set for the department. Replaces the name, the lessons in order and the people. Send the updated_at that was shown.",
    responses={
        **INVALID,
        **AUTHENTICATED,
        **NOT_FOUND,
        409: {
            "model": ApiError,
            "description": "Somebody else changed it or the name is already used",
        },
    },
)
async def update_training_path(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    path_id: uuid.UUID,
    payload: TrainingPathChange,
    _on: CourseOn,
) -> Any:
    saved = await lessons.change_path(
        session=session, actor=current_user, path_id=path_id, payload=payload
    )
    await session.commit()
    return saved


@router.delete(
    "/training-paths/{path_id}",
    status_code=204,
    summary="End a path",
    description="Requires hr.training_course.remove for the department. Lessons and levels stay.",
    responses={**AUTHENTICATED, **NOT_FOUND},
)
async def remove_training_path(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    path_id: uuid.UUID,
    _on: CourseOn,
) -> None:
    await lessons.end(
        session=session, actor=current_user, model=TrainingPath, row_id=path_id
    )
    await session.commit()


@router.get(
    "/training-progress",
    response_model=TrainingProgressPublic,
    status_code=200,
    summary="Read how far people are in their lessons",
    description="People who work in one department now, furthest behind first. A caller with training access sees every lesson, a trainer the lessons they can teach, everybody else only themselves. behind_only keeps people with a lesson not yet done alone.",
    responses={**REFUSED, **NOT_FOUND},
)
async def read_training_progress(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    pagination: PaginationDep,
    organisation_id: OrganisationId,
    department_id: DepartmentId = None,
    behind_only: bool = False,
    own_only: bool = False,
    _on: CourseOn,
) -> Any:
    return await levels.read_progress(
        session=session,
        actor=current_user,
        organisation_id=organisation_id,
        department_id=department_id,
        behind_only=behind_only,
        own_only=own_only,
        page=pagination.page,
        size=pagination.size,
    )


@router.get(
    "/training-lesson-record",
    response_model=LessonRecordPublic,
    status_code=200,
    summary="Read everything recorded about one person's lessons",
    description="For an audit: every level with who taught and who signed it off, ended lessons and withdrawn entries too, and the newest check results. For the person, and for a holder of hr.training.read.department or hr.training.manage within the lesson's department; not for trainers.",
    responses={**REFUSED, **NOT_FOUND},
)
async def read_lesson_record(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    organisation_id: OrganisationId,
    user_id: Annotated[
        uuid.UUID | None, Query(description="Left out, the caller.")
    ] = None,
    _on: CourseOn,
) -> Any:
    return await lesson_record.read_record(
        session=session,
        actor=current_user,
        organisation_id=organisation_id,
        user_id=user_id,
    )


@router.post(
    "/training-levels",
    response_model=TrainingLevelPublic,
    status_code=201,
    summary="Record how far a colleague came in a lesson",
    description="For a holder of hr.training_levels.record in the department, or for somebody who can teach this lesson and works there; never for oneself. Only the key gives or replaces the level can_teach, and only it names another trainer. Refused for a day before the newest entry that counts. Sending the same submission_id with the same details returns the first entry.",
    responses={
        **NOT_FOUND,
        **INVALID,
        **REFUSED,
        409: {
            "model": ApiError,
            "description": "Submission already used for another recording",
        },
    },
)
async def create_training_level(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    payload: TrainingLevelInput,
    _on: CourseOn,
) -> Any:
    saved = await levels.record_level(
        session=session, actor=current_user, payload=payload
    )
    await session.commit()
    return saved


@router.post(
    "/training-levels/{entry_id}/withdraw",
    response_model=TrainingLevelPublic,
    status_code=200,
    summary="Withdraw a wrongly recorded level",
    description="Requires hr.training_levels.withdraw for the lesson's department; never for an entry about oneself. The entry is kept with the reason and no longer counts.",
    responses={**AUTHENTICATED, **NOT_FOUND},
)
async def withdraw_training_level(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    entry_id: uuid.UUID,
    payload: TrainingLevelWithdrawInput,
    _on: CourseOn,
) -> Any:
    saved = await levels.withdraw_level(
        session=session, actor=current_user, entry_id=entry_id, payload=payload
    )
    await session.commit()
    return saved
