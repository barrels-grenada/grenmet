"""Load lessons and their check questions from one file (#1890).

Lessons are matched by number, which never changes and is never given to another
lesson; a file with another title for one asks first whether it is the same. A lesson that is not in the file is
left alone, and so is everything the file does not say about one that is. The questions
of a lesson are replaced as a whole when the file has some for it. The same call first
only reports what would change, and saves nothing while there is a problem.
"""

import hashlib
import json
import logging
from collections import Counter, defaultdict
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.service import record_change
from src.auth.models import User
from src.exceptions import AppException

from . import lessons
from .lesson_schemas import (
    CheckQuestion,
    CourseFileInput,
    CourseFileReport,
)
from .models import TrainingLesson

logger = logging.getLogger(__name__)

MAX_QUESTIONS = 20


def _problems(payload: CourseFileInput) -> list[str]:
    found = []
    numbers = Counter(lesson.number for lesson in payload.lessons)
    found += [f"Lesson {n} is in the file twice." for n, c in numbers.items() if c > 1]
    drafts = {lesson.number for lesson in payload.lessons if lesson.draft}
    questions = [
        question for question in payload.questions if question.lesson not in drafts
    ]
    ids = Counter(question.id for question in questions)
    found += [
        f"Question {key} is in the file twice." for key, c in ids.items() if c > 1
    ]
    for question in questions:
        if question.lesson not in numbers:
            found.append(
                f"Question {question.id} is for lesson {question.lesson}, "
                "which is not in the file."
            )
        if question.correct_index >= len(question.options):
            found.append(
                f"Question {question.id} has no option {question.correct_index}, "
                "counted from 0."
            )
        if len(set(question.options)) != len(question.options):
            found.append(f"Question {question.id} has the same option twice.")
    per_lesson = Counter(question.lesson for question in questions)
    found += [
        f"Lesson {n} has {c} questions; at most {MAX_QUESTIONS} fit."
        for n, c in per_lesson.items()
        if c > MAX_QUESTIONS
    ]
    return found


def _changed_ids(
    before: list[dict[str, Any]], after: list[dict[str, Any]]
) -> list[str]:
    """The questions that were added, taken away or changed, their answers included."""
    old = {item["id"]: item for item in before}
    new = {item["id"]: item for item in after}
    return sorted(
        key for key in old.keys() | new.keys() if old.get(key) != new.get(key)
    )


def _checked(payload: CourseFileInput, current: list[TrainingLesson]) -> str:
    content = {
        "organisation_id": payload.organisation_id,
        "department_id": payload.department_id,
        "file_lessons": [
            dict(item.model_dump(mode="json", exclude_unset=True), draft=item.draft)
            for item in payload.lessons
        ],
        "file_questions": [item.model_dump(mode="json") for item in payload.questions],
        "new_titles": payload.new_titles,
        "lessons": [
            {
                **lessons.lesson_public(lesson).model_dump(mode="json"),
                "body": lesson.body,
                "questions": lesson.questions,
                "ended_at": lesson.ended_at.isoformat() if lesson.ended_at else None,
            }
            for lesson in current
        ],
    }
    return hashlib.sha256(json.dumps(content, sort_keys=True).encode()).hexdigest()


async def load(
    *, session: AsyncSession, actor: User, payload: CourseFileInput
) -> CourseFileReport:
    authorise = (
        lessons.lock_course_to_set if payload.save else lessons.organisation_to_set
    )
    organisation_id = await authorise(
        session, actor, payload.organisation_id, payload.department_id
    )
    course = await lessons.load_course(
        session, payload.department_id, hold=payload.save, include_ended=True
    )
    wanted = {item.number for item in payload.lessons if not item.draft}
    ended = [
        f"Lesson {lesson.number} was ended here. Take it out of the file, or give a new "
        "lesson a new number."
        for lesson in course.lessons
        if lesson.ended_at is not None and lesson.number in wanted
    ]
    report = CourseFileReport(
        checked=None,
        saved=False,
        problems=_problems(payload) + ended,
        added=[],
        changed=[],
        unchanged=0,
        drafts=[],
        questions=0,
    )
    questions: defaultdict[int, list[dict[str, object]]] = defaultdict(list)
    for question in payload.questions:
        questions[question.lesson].append(
            CheckQuestion(**question.model_dump(exclude={"lesson"})).model_dump()
        )
    asked_anew: list[tuple[TrainingLesson, list[str]]] = []
    by_number = {
        lesson.number: lesson for lesson in course.lessons if lesson.ended_at is None
    }
    if not payload.new_titles:
        report.problems += [
            f'Lesson {item.number} is called "{lesson.title}" here and "{item.title}" '
            "in the file. Allow new titles if it is still the same lesson; people keep "
            "the levels they have in it."
            for item in payload.lessons
            if not item.draft
            and (lesson := by_number.get(item.number))
            and lesson.title != item.title
        ]
    retitled = {
        lesson.id: lesson.number
        for item in payload.lessons
        if not item.draft
        and (lesson := by_number.get(item.number))
        and lesson.title != item.title
    }
    report.problems += [
        f"Lesson {number}: {lessons.OWN_LEVEL_TITLE}."
        for number in sorted(
            retitled[lesson_id]
            for lesson_id in await lessons.has_level_in(session, actor.id, retitled)
        )
    ]
    if not report.problems:
        report.checked = _checked(payload, course.lessons)
    if payload.save and (report.checked is None or payload.checked != report.checked):
        raise AppException("Check the file again before loading it.", 409)
    for item in sorted(payload.lessons, key=lambda lesson: lesson.number):
        name = f"{item.number}. {item.title}"
        if item.draft:
            report.drafts.append(name)
            continue
        values = item.model_dump(exclude={"draft", "number"}, exclude_unset=True)
        if "body" in values:
            values["body"] = values["body"] or None
        if questions[item.number]:
            values["questions"] = questions[item.number]
            report.questions += len(questions[item.number])
        lesson = by_number.get(item.number)
        if lesson is None:
            report.added.append(name)
        elif any(getattr(lesson, key) != value for key, value in values.items()):
            report.changed.append(name)
        else:
            report.unchanged += 1
            continue
        if not payload.save or report.problems:
            continue
        before = lesson.questions if lesson else []
        if lesson is None:
            lesson = TrainingLesson(
                organisation_id=organisation_id,
                department_id=payload.department_id,
                number=item.number,
                created_by=actor.id,
                **values,
            )
            session.add(lesson)
        else:
            for key, value in values.items():
                setattr(lesson, key, value)
            lesson.updated_at = lessons.next_version(lesson.updated_at)
        if changed := _changed_ids(before, values.get("questions", before)):
            asked_anew.append((lesson, changed))
    if payload.save and not report.problems:
        await lessons.flush_or_conflict(session, lessons.NUMBER_TAKEN)
        for lesson, changed in asked_anew:
            # The history leaves the questions out, because they hold the answers.
            await record_change(
                session,
                entity_type="training_lesson",
                entity_id=str(lesson.id),
                record_type="training_lesson",
                record_id=str(lesson.id),
                organisation_id=organisation_id,
                action="update",
                changes={"changed_question_ids": (None, changed)},
            )
        report.saved = True
        logger.info(
            "Training course file loaded",
            extra={"actor_id": str(actor.id), "target_id": payload.department_id},
        )
    return report
