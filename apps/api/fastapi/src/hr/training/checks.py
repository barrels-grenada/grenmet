"""The check questions of a lesson and what people answered (#1890).

The answers leave the API only after somebody has answered every question. A result
says how many were right; it gives no level, because a trainer decides on that.
"""

import hashlib
import json
import logging
import uuid
from collections.abc import Iterable
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.exceptions import AppException

from . import lessons
from .lesson_schemas import (
    CheckAnswersInput,
    CheckedAnswer,
    CheckedAnswers,
    CheckQuestion,
    CheckResult,
)
from .models import TrainingCheckResult, TrainingLesson

logger = logging.getLogger(__name__)


def questions_version(questions: Iterable[dict[str, Any]]) -> str:
    """Changes with what the learner sees. The answers are left out: from a version made
    of them somebody could try out which one is right."""
    seen = [[item[key] for key in ("id", "question", "options")] for item in questions]
    return hashlib.sha256(json.dumps(seen).encode()).hexdigest()


def marked_version(questions: Iterable[dict[str, Any]]) -> str:
    """Kept with a result: changes with everything the marking depends on. It covers the
    answers too, so it stays inside the API. The order of the questions is no change."""
    keys = ("id", "question", "options", "correct_index")
    marked = sorted([item[key] for key in keys] for item in questions)
    return hashlib.sha256(json.dumps(marked).encode()).hexdigest()


async def newest_results(
    session: AsyncSession,
    *,
    user_ids: Iterable[uuid.UUID],
    lesson_ids: Iterable[uuid.UUID],
) -> dict[tuple[uuid.UUID, uuid.UUID], CheckResult]:
    """By person and lesson."""
    each = (TrainingCheckResult.user_id, TrainingCheckResult.lesson_id)
    rows = await session.execute(
        select(TrainingCheckResult, func.count().over(partition_by=each))
        .where(
            TrainingCheckResult.user_id.in_(user_ids),
            TrainingCheckResult.lesson_id.in_(lesson_ids),
        )
        .distinct(*each)
        .order_by(*each, TrainingCheckResult.taken_at.desc(), TrainingCheckResult.id)
    )
    newest = rows.tuples().all()
    now = {
        lesson_id: marked_version(questions)
        for lesson_id, questions in (
            await session.execute(
                select(TrainingLesson.id, TrainingLesson.questions).where(
                    TrainingLesson.id.in_({row.lesson_id for row, _ in newest})
                )
            )
        ).tuples()
    }
    return {
        (row.user_id, row.lesson_id): CheckResult(
            correct=row.correct,
            total=row.total,
            taken_at=row.taken_at,
            tries=tries,
            questions_changed=row.questions_version != now[row.lesson_id],
        )
        for row, tries in newest
    }


async def answer(
    *,
    session: AsyncSession,
    actor: User,
    lesson_id: uuid.UUID,
    payload: CheckAnswersInput,
) -> CheckedAnswers:
    opened = await lessons.open_lesson(
        session, actor, payload.organisation_id, lesson_id, hold=True
    )
    lesson = opened.lesson
    if not opened.works_there:
        raise AppException("Only people of this department answer the questions", 403)
    questions = [CheckQuestion.model_validate(item) for item in lesson.questions]
    chosen = {item.question_id: item.option for item in payload.answers}
    if (
        payload.questions_version != questions_version(lesson.questions)
        or len(chosen) != len(payload.answers)
        or set(chosen) != {question.id for question in questions}
        or any(chosen[item.id] >= len(item.options) for item in questions)
    ):
        raise AppException(
            "The questions have changed. Refresh the page and answer them again", 409
        )
    checked = [
        CheckedAnswer(
            question_id=question.id,
            right=chosen[question.id] == question.correct_index,
            correct_index=question.correct_index,
            why=question.why,
        )
        for question in questions
    ]
    entry = TrainingCheckResult(
        organisation_id=lesson.organisation_id,
        lesson_id=lesson.id,
        user_id=actor.id,
        correct=sum(item.right for item in checked),
        total=len(checked),
        questions_version=marked_version(lesson.questions),
    )
    session.add(entry)
    await session.flush()
    logger.info(
        "Training check answered",
        extra={"actor_id": str(actor.id), "target_id": str(lesson.id)},
    )
    tries = (
        await session.execute(
            select(func.count())
            .select_from(TrainingCheckResult)
            .where(
                TrainingCheckResult.user_id == actor.id,
                TrainingCheckResult.lesson_id == lesson.id,
            )
        )
    ).scalar_one()
    return CheckedAnswers(
        result=CheckResult(
            correct=entry.correct,
            total=entry.total,
            taken_at=entry.taken_at,
            tries=tries,
            questions_changed=False,
        ),
        answers=checked,
    )
