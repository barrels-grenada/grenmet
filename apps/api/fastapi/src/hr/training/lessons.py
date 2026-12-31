"""The lessons of a department and the paths of its people through them (#1890).

One department has one course. ``.set`` adds and changes lessons and paths, ``.remove``
ends them, both within the scope of the role that holds the key. Everybody who works in
the department may read the lessons; who is on a path is shown only to whoever may
change it, and by name to whoever may read the training of the department. The router
commits.
"""

import logging
import uuid
from collections.abc import Iterable
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta

from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.service import record_change
from src.auth.access import load_effective_roles
from src.auth.models import User
from src.exceptions import AppException, NotFoundError
from src.hr.models import Department, EmploymentRecord
from src.hr.organisations import permitted_departments
from src.hr.read_sign.audience import works_here_now
from src.utils.datetime import utc_now
from src.utils.timezones import local_today

from . import checks, service
from .lesson_schemas import (
    CheckQuestionPublic,
    TrainingCoursePublic,
    TrainingLessonChange,
    TrainingLessonDepartment,
    TrainingLessonDetail,
    TrainingLessonInput,
    TrainingLessonPerson,
    TrainingLessonPublic,
    TrainingLessonTextInput,
    TrainingPathChange,
    TrainingPathInput,
    TrainingPathPublic,
)
from .models import (
    TrainingLesson,
    TrainingLevelEntry,
    TrainingPath,
    TrainingPathLesson,
    TrainingPathMember,
)
from .validity import text_key

logger = logging.getLogger(__name__)

COURSE_SET_KEY = "hr.training_course.set"
COURSE_REMOVE_KEY = "hr.training_course.remove"
LAST_NUMBER = 999
#: Either one lets its holder read a department's training (``service.resolve_access``).
READ_KEYS = ("hr.training.read.department", "hr.training.manage")


@dataclass
class Path:
    row: TrainingPath
    lesson_ids: list[uuid.UUID] = field(default_factory=list)
    member_ids: set[uuid.UUID] = field(default_factory=set)

    def is_for(self, user_id: uuid.UUID) -> bool:
        return self.row.everyone or user_id in self.member_ids


@dataclass
class Course:
    lessons: list[TrainingLesson]
    paths: list[Path]


def person_name(user: User) -> str:
    return f"{user.first_name or ''} {user.last_name or ''}".strip() or (
        "Unnamed employee"
    )


async def own_department(
    session: AsyncSession, user_id: uuid.UUID, organisation_id: str
) -> str | None:
    """Where somebody works today, in this organisation."""
    department: str | None = await session.scalar(
        select(EmploymentRecord.department_id).where(
            EmploymentRecord.user_id == user_id,
            EmploymentRecord.organisation_id == organisation_id,
            works_here_now(local_today()),
        )
    )
    return department


async def people_of(session: AsyncSession, department_id: str) -> list[User]:
    return list(
        await session.scalars(
            select(User)
            .join(EmploymentRecord, EmploymentRecord.user_id == User.id)
            .where(
                EmploymentRecord.department_id == department_id,
                works_here_now(local_today()),
            )
            .order_by(User.last_name, User.first_name, User.id)
        )
    )


async def choose_department(
    session: AsyncSession, allowed: set[str], own: str | None, wanted: str | None
) -> tuple[TrainingLessonDepartment | None, list[TrainingLessonDepartment]]:
    """The department asked for, else the caller's own, else the first one."""
    rows = (
        await session.execute(
            select(Department.id, Department.name)
            .where(Department.id.in_(allowed))
            .order_by(Department.name, Department.id)
        )
    ).all()
    departments = [TrainingLessonDepartment(id=key, name=name) for key, name in rows]
    by_id = {department.id: department for department in departments}
    if wanted is not None:
        return by_id.get(wanted), departments
    first = departments[0] if departments else None
    return by_id.get(own or "", first), departments


async def lock_course(session: AsyncSession, department_id: str) -> None:
    # FOR NO KEY UPDATE serializes course edits and allows foreign key checks.
    await session.execute(
        select(Department.id)
        .where(Department.id == department_id)
        .with_for_update(key_share=True)
    )


async def load_course(
    session: AsyncSession,
    department_id: str,
    *,
    hold: bool = False,
    include_ended: bool = False,
) -> Course:
    query = (
        select(TrainingLesson)
        .where(TrainingLesson.department_id == department_id)
        .order_by(TrainingLesson.number)
    )
    if not include_ended:
        query = query.where(TrainingLesson.ended_at.is_(None))
    if hold:
        query = query.with_for_update().execution_options(populate_existing=True)
    lessons = list(await session.scalars(query))
    paths = {
        row.id: Path(row)
        for row in await session.scalars(
            select(TrainingPath)
            .where(
                TrainingPath.department_id == department_id,
                TrainingPath.ended_at.is_(None),
            )
            .order_by(TrainingPath.everyone.desc(), TrainingPath.name_key)
        )
    }
    active = {lesson.id for lesson in lessons if lesson.ended_at is None}
    for link in await session.scalars(
        select(TrainingPathLesson)
        .where(TrainingPathLesson.path_id.in_(paths))
        .order_by(TrainingPathLesson.sort_order)
    ):
        if link.lesson_id in active:
            paths[link.path_id].lesson_ids.append(link.lesson_id)
    for member in await session.scalars(
        select(TrainingPathMember).where(TrainingPathMember.path_id.in_(paths))
    ):
        paths[member.path_id].member_ids.add(member.user_id)
    return Course(lessons, list(paths.values()))


def lesson_public(lesson: TrainingLesson) -> TrainingLessonPublic:
    return TrainingLessonPublic.model_validate(lesson, from_attributes=True)


def _free_number(used: set[int]) -> int | None:
    after = max(used, default=0) + 1
    if after <= LAST_NUMBER:
        return after
    return next((n for n in range(1, LAST_NUMBER) if n not in used), None)


async def read_course(
    *,
    session: AsyncSession,
    actor: User,
    organisation_id: str,
    department_id: str | None,
) -> TrainingCoursePublic:
    access = await service.resolve_access(session, actor, organisation_id)
    may_set, may_remove = [
        await permitted_departments(session, actor, access.organisation_id, key)
        for key in (COURSE_SET_KEY, COURSE_REMOVE_KEY)
    ]
    own = await own_department(session, actor.id, access.organisation_id)
    allowed = access.readable | may_set | may_remove | ({own} if own else set())
    department, departments = await choose_department(
        session, allowed, own, department_id
    )
    if department is None:
        if department_id is not None:
            raise AppException("You cannot see the lessons of this department", 403)
        return TrainingCoursePublic(
            department=None,
            departments=[],
            lessons=[],
            paths=[],
            people=[],
            can_set=False,
            can_remove=False,
            next_number=1,
        )
    course = await load_course(session, department.id)
    can_set = department.id in may_set
    people = await people_of(session, department.id) if can_set else []
    here = {person.id for person in people}
    used = set(
        await session.scalars(
            select(TrainingLesson.number).where(
                TrainingLesson.department_id == department.id
            )
        )
    )
    return TrainingCoursePublic(
        department=department,
        departments=departments,
        lessons=[lesson_public(lesson) for lesson in course.lessons],
        paths=[
            TrainingPathPublic(
                id=path.row.id,
                updated_at=path.row.updated_at,
                name=path.row.name,
                everyone=path.row.everyone,
                lesson_ids=path.lesson_ids,
                # Somebody who left or moved is no longer on it, and cannot be kept.
                member_ids=sorted(path.member_ids & here),
            )
            for path in course.paths
        ],
        people=[
            TrainingLessonPerson(user_id=person.id, name=person_name(person))
            for person in people
        ],
        can_set=can_set,
        can_remove=department.id in may_remove,
        next_number=_free_number(used),
    )


async def organisation_to_set(
    session: AsyncSession, actor: User, organisation_id: str, department_id: str
) -> str:
    access = await service.resolve_access(session, actor, organisation_id)
    # The same answer for a department of another organisation and for none at all.
    if department_id not in await permitted_departments(
        session, actor, access.organisation_id, COURSE_SET_KEY
    ):
        raise AppException("You cannot change the lessons of this department", 403)
    return access.organisation_id


async def reload_actor(
    session: AsyncSession, actor: User, refused: AppException
) -> User:
    # Effective roles can already be cached, including roles held only by assignment.
    for role in actor.roles:
        session.expire(role, ["permissions"])
    editor = await session.get(User, actor.id, populate_existing=True)
    if editor is None or not editor.is_active:
        raise refused
    await load_effective_roles(session, editor)
    return editor


async def lock_course_to_set(
    session: AsyncSession, actor: User, organisation_id: str, department_id: str
) -> str:
    organisation_id = await organisation_to_set(
        session, actor, organisation_id, department_id
    )
    await lock_course(session, department_id)
    editor = await reload_actor(
        session,
        actor,
        AppException("You cannot change the lessons of this department", 403),
    )
    return await organisation_to_set(session, editor, organisation_id, department_id)


async def flush_or_conflict(session: AsyncSession, message: str) -> None:
    try:
        await session.flush()
    except IntegrityError as error:
        raise AppException(message, 409) from error


async def _locked[Row: TrainingLesson | TrainingPath](
    session: AsyncSession,
    actor: User,
    model: type[Row],
    row_id: uuid.UUID,
    key: str,
    *,
    hold_course: bool = False,
) -> Row:
    """The row, held for this change; not found also when it is out of scope."""
    refused = NotFoundError(
        "Lesson not found" if model is TrainingLesson else "Path not found"
    )
    query = select(model).where(model.id == row_id, model.ended_at.is_(None))
    if hold_course:
        location = (
            await session.execute(
                query.with_only_columns(model.department_id, model.organisation_id)
            )
        ).one_or_none()
        if (
            location is None
            or location.department_id
            not in await permitted_departments(
                session, actor, location.organisation_id, key
            )
        ):
            raise refused
        await lock_course(session, location.department_id)
    row = await session.scalar(
        query.with_for_update().execution_options(populate_existing=True)
    )
    if row is not None:
        # The key can have been taken away while this waited for the row.
        actor = await reload_actor(session, actor, refused)
    if row is None or row.department_id not in await permitted_departments(
        session, actor, row.organisation_id, key
    ):
        raise refused
    return row


def _check_version(row: TrainingLesson | TrainingPath, shown: datetime) -> None:
    if shown.tzinfo is not None:
        shown = shown.astimezone(UTC).replace(tzinfo=None)
    if row.updated_at != shown:
        raise AppException("Somebody else changed this. Refresh the page.", 409)


def next_version(previous: datetime) -> datetime:
    return max(utc_now(), previous + timedelta(microseconds=1))


def _log(action: str, actor: User, target_id: uuid.UUID) -> None:
    logger.info(action, extra={"actor_id": str(actor.id), "target_id": str(target_id)})


_PATH_FIELDS = {"name", "everyone", "lesson_ids", "member_ids"}
NUMBER_TAKEN = (
    "Another lesson of this department has or had this number. Choose a new one"
)
NAME_TAKEN = "Another path of this department has this name"


#: A lesson record names a lesson as it is called now, so a new title changes what
#: everybody with a level in it can do on paper.
OWN_LEVEL_TITLE = (
    "You have a level in this lesson, so somebody else must change its title"
)


async def has_level_in(
    session: AsyncSession, user_id: uuid.UUID, lesson_ids: Iterable[uuid.UUID]
) -> set[uuid.UUID]:
    """The lessons in which somebody has a level that is not withdrawn."""
    return set(
        await session.scalars(
            select(TrainingLevelEntry.lesson_id).where(
                TrainingLevelEntry.user_id == user_id,
                TrainingLevelEntry.lesson_id.in_(lesson_ids),
                TrainingLevelEntry.withdrawn_at.is_(None),
            )
        )
    )


async def add_lesson(
    *, session: AsyncSession, actor: User, payload: TrainingLessonInput
) -> TrainingLessonPublic:
    organisation_id = await lock_course_to_set(
        session, actor, payload.organisation_id, payload.department_id
    )
    lesson = TrainingLesson(
        **payload.model_dump(exclude={"organisation_id"}),
        organisation_id=organisation_id,
        created_by=actor.id,
    )
    session.add(lesson)
    await flush_or_conflict(session, NUMBER_TAKEN)
    _log("Training lesson added", actor, lesson.id)
    return lesson_public(lesson)


async def change_lesson(
    *,
    session: AsyncSession,
    actor: User,
    lesson_id: uuid.UUID,
    payload: TrainingLessonChange,
) -> TrainingLessonPublic:
    lesson = await _locked(session, actor, TrainingLesson, lesson_id, COURSE_SET_KEY)
    _check_version(lesson, payload.updated_at)
    if payload.title != lesson.title and await has_level_in(
        session, actor.id, {lesson.id}
    ):
        raise AppException(OWN_LEVEL_TITLE, 403)
    for name, value in payload.model_dump(exclude={"updated_at"}).items():
        setattr(lesson, name, value)
    lesson.updated_at = next_version(lesson.updated_at)
    await session.flush()
    _log("Training lesson changed", actor, lesson.id)
    return lesson_public(lesson)


@dataclass
class OpenLesson:
    lesson: TrainingLesson
    works_there: bool
    can_set: bool


async def open_lesson(
    session: AsyncSession,
    actor: User,
    organisation_id: str,
    lesson_id: uuid.UUID,
    *,
    hold: bool = False,
) -> OpenLesson:
    """A lesson, for whoever may open the course of its department."""
    query = select(TrainingLesson).where(
        TrainingLesson.id == lesson_id,
        TrainingLesson.organisation_id == organisation_id,
        TrainingLesson.ended_at.is_(None),
    )
    if hold:
        query = query.with_for_update(read=True).execution_options(
            populate_existing=True
        )
    lesson = await session.scalar(query)
    if lesson is None:
        raise NotFoundError("Lesson not found")
    department = lesson.department_id
    can_set, *others = [
        department in await permitted_departments(session, actor, organisation_id, key)
        for key in (COURSE_SET_KEY, COURSE_REMOVE_KEY, *READ_KEYS)
    ]
    works_there = department == await own_department(session, actor.id, organisation_id)
    if not (works_there or can_set or any(others)):
        # The same answer as for a lesson that does not exist.
        raise NotFoundError("Lesson not found")
    return OpenLesson(lesson, works_there, can_set)


async def read_lesson(
    *, session: AsyncSession, actor: User, organisation_id: str, lesson_id: uuid.UUID
) -> TrainingLessonDetail:
    """One lesson with its text and its questions, never with their answers."""
    opened = await open_lesson(session, actor, organisation_id, lesson_id)
    lesson = opened.lesson
    results = await checks.newest_results(
        session, user_ids={actor.id}, lesson_ids={lesson.id}
    )
    name = await session.scalars(
        select(Department.name).where(Department.id == lesson.department_id)
    )
    return TrainingLessonDetail(
        **lesson_public(lesson).model_dump(),
        body=lesson.body,
        questions=[CheckQuestionPublic.model_validate(q) for q in lesson.questions],
        questions_version=checks.questions_version(lesson.questions),
        can_answer=opened.works_there,
        my_check=results.get((actor.id, lesson.id)),
        department=TrainingLessonDepartment(id=lesson.department_id, name=name.one()),
        can_set=opened.can_set,
    )


async def write_text(
    *,
    session: AsyncSession,
    actor: User,
    lesson_id: uuid.UUID,
    payload: TrainingLessonTextInput,
) -> TrainingLessonDetail:
    lesson = await _locked(session, actor, TrainingLesson, lesson_id, COURSE_SET_KEY)
    _check_version(lesson, payload.updated_at)
    lesson.body = payload.body or None
    lesson.updated_at = next_version(lesson.updated_at)
    await session.flush()
    _log("Training lesson text changed", actor, lesson.id)
    return await read_lesson(
        session=session,
        actor=actor,
        organisation_id=lesson.organisation_id,
        lesson_id=lesson.id,
    )


def _ids(ids: Iterable[uuid.UUID]) -> list[str]:
    return [str(item) for item in ids]


async def _fill_path(
    session: AsyncSession,
    path: TrainingPath,
    payload: TrainingPathChange | TrainingPathInput,
) -> TrainingPathPublic:
    """Put exactly these lessons and people on the path."""
    lessons = set(
        await session.scalars(
            select(TrainingLesson.id)
            .where(
                TrainingLesson.department_id == path.department_id,
                TrainingLesson.ended_at.is_(None),
                TrainingLesson.id.in_(payload.lesson_ids),
            )
            .order_by(TrainingLesson.id)
            .with_for_update(read=True, key_share=True)
        )
    )
    if not set(payload.lesson_ids) <= lessons:
        raise AppException("Choose lessons of this department", 400)
    if payload.member_ids:
        # Transfers lock the user before employment. Take the membership FK locks
        # in that order too, before holding the selected employment rows stable.
        await session.execute(
            select(User.id)
            .where(User.id.in_(payload.member_ids))
            .order_by(User.id)
            .with_for_update(read=True, key_share=True)
        )
        here = set(
            await session.scalars(
                select(EmploymentRecord.user_id)
                .where(
                    EmploymentRecord.user_id.in_(payload.member_ids),
                    EmploymentRecord.department_id == path.department_id,
                    works_here_now(local_today()),
                )
                .order_by(EmploymentRecord.user_id)
                .with_for_update(read=True)
            )
        )
        if not set(payload.member_ids) <= here:
            raise AppException("Choose people who work in this department", 400)
    before_lessons = list(
        await session.scalars(
            select(TrainingPathLesson.lesson_id)
            .where(TrainingPathLesson.path_id == path.id)
            .order_by(TrainingPathLesson.sort_order)
        )
    )
    before_members = set(
        await session.scalars(
            select(TrainingPathMember.user_id).where(
                TrainingPathMember.path_id == path.id
            )
        )
    )
    members = set(payload.member_ids)
    # The rows below are replaced as a whole, which the change history cannot see.
    changes = {
        name: (old, new)
        for name, old, new in (
            ("lesson_ids", _ids(before_lessons), _ids(payload.lesson_ids)),
            ("people_put_on", None, _ids(sorted(members - before_members)) or None),
            ("people_taken_off", _ids(sorted(before_members - members)) or None, None),
        )
        if old != new
    }
    if changes:
        await record_change(
            session,
            entity_type="training_path",
            entity_id=str(path.id),
            record_type="training_path",
            record_id=str(path.id),
            organisation_id=path.organisation_id,
            action="update",
            changes=changes,
        )
    for model in (TrainingPathLesson, TrainingPathMember):
        await session.execute(delete(model).where(model.path_id == path.id))
    session.add_all(
        [
            TrainingPathLesson(path_id=path.id, lesson_id=lesson_id, sort_order=order)
            for order, lesson_id in enumerate(payload.lesson_ids)
        ]
        + [
            TrainingPathMember(path_id=path.id, user_id=user_id)
            for user_id in payload.member_ids
        ]
    )
    await session.flush()
    return TrainingPathPublic(
        id=path.id,
        updated_at=path.updated_at,
        **payload.model_dump(include=_PATH_FIELDS),
    )


async def add_path(
    *, session: AsyncSession, actor: User, payload: TrainingPathInput
) -> TrainingPathPublic:
    organisation_id = await lock_course_to_set(
        session, actor, payload.organisation_id, payload.department_id
    )
    path = TrainingPath(
        organisation_id=organisation_id,
        department_id=payload.department_id,
        name=payload.name,
        name_key=text_key(payload.name),
        everyone=payload.everyone,
        created_by=actor.id,
    )
    session.add(path)
    await flush_or_conflict(session, NAME_TAKEN)
    saved = await _fill_path(session, path, payload)
    _log("Training path added", actor, path.id)
    return saved


async def change_path(
    *,
    session: AsyncSession,
    actor: User,
    path_id: uuid.UUID,
    payload: TrainingPathChange,
) -> TrainingPathPublic:
    path = await _locked(
        session, actor, TrainingPath, path_id, COURSE_SET_KEY, hold_course=True
    )
    _check_version(path, payload.updated_at)
    path.name, path.name_key = payload.name, text_key(payload.name)
    path.everyone = payload.everyone
    path.updated_at = next_version(path.updated_at)
    await flush_or_conflict(session, NAME_TAKEN)
    saved = await _fill_path(session, path, payload)
    _log("Training path changed", actor, path.id)
    return saved


async def end(
    *,
    session: AsyncSession,
    actor: User,
    model: type[TrainingLesson] | type[TrainingPath],
    row_id: uuid.UUID,
) -> None:
    row = await _locked(
        session, actor, model, row_id, COURSE_REMOVE_KEY, hold_course=True
    )
    row.ended_at = row.updated_at = utc_now()
    row.ended_by = actor.id
    await session.flush()
    _log("Training lesson or path ended", actor, row.id)


def lessons_needed(
    course: Course, user_id: uuid.UUID
) -> tuple[list[str], list[uuid.UUID]]:
    """The names of somebody's paths and their lessons, each once, in order."""
    mine = [path for path in course.paths if path.is_for(user_id)]
    ordered = dict.fromkeys(lesson for path in mine for lesson in path.lesson_ids)
    return [path.row.name for path in mine], list(ordered)
