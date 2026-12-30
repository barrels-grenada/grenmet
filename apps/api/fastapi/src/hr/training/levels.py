"""How far each person came in each lesson, and who may record it (#1890).

Whoever learned a lesson teaches the next colleague, so two kinds of people record a
level, and nobody records their own:

* a holder of ``hr.training_levels.record``, for people in the scope of the role;
* somebody whose own newest level in that lesson is "can teach", for colleagues who
  work in the same department as they do and as the lesson belongs to.

Only the key makes somebody a trainer: the second kind can neither give "can teach" nor
record over it, so the right cannot spread or be taken away between colleagues. The
router commits.
"""

import logging
import uuid
from collections import defaultdict
from collections.abc import Iterable

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.access import load_effective_roles
from src.auth.models import User
from src.exceptions import AppException, NotFoundError
from src.hr.models import EmploymentRecord
from src.hr.organisations import permitted_departments
from src.hr.read_sign.audience import works_here_now
from src.utils.datetime import utc_now
from src.utils.timezones import local_today

from . import checks, lessons, service
from .lesson_schemas import (
    TrainingLevel,
    TrainingLevelInput,
    TrainingLevelPublic,
    TrainingLevelWithdrawInput,
    TrainingProgressCell,
    TrainingProgressPerson,
    TrainingProgressPublic,
)
from .models import TrainingLesson, TrainingLevelEntry

logger = logging.getLogger(__name__)

LEVEL_RECORD_KEY = "hr.training_levels.record"
LEVEL_WITHDRAW_KEY = "hr.training_levels.withdraw"

#: Somebody at one of these no longer needs a trainer.
DONE = frozenset({TrainingLevel.ALONE, TrainingLevel.CAN_TEACH})

#: The last one that is not withdrawn counts.
OLDEST_FIRST = (
    TrainingLevelEntry.taught_on,
    TrainingLevelEntry.recorded_at,
    TrainingLevelEntry.id,
)

type Levels = defaultdict[uuid.UUID, dict[uuid.UUID, TrainingLevelEntry]]


async def current_levels(
    session: AsyncSession,
    *,
    user_ids: Iterable[uuid.UUID],
    lesson_ids: Iterable[uuid.UUID],
    hold: bool = False,
) -> Levels:
    """The newest entry that is not withdrawn, by person and lesson. ``hold`` keeps
    them from being withdrawn until the end of the transaction."""
    query = (
        select(TrainingLevelEntry)
        .where(
            TrainingLevelEntry.user_id.in_(user_ids),
            TrainingLevelEntry.lesson_id.in_(lesson_ids),
            TrainingLevelEntry.withdrawn_at.is_(None),
        )
        .order_by(*OLDEST_FIRST)
    )
    if hold:
        query = query.with_for_update(read=True)
    found: Levels = defaultdict(dict)
    for entry in await session.scalars(query.execution_options(populate_existing=True)):
        found[entry.user_id][entry.lesson_id] = entry
    return found


def _level(entry: TrainingLevelEntry | None) -> TrainingLevel | None:
    return TrainingLevel(entry.level) if entry else None


def may_give(
    *, own: bool, by_key: bool, teaches: bool, learner_level: TrainingLevel | None
) -> list[TrainingLevel]:
    """The levels one person may record for another in one lesson."""
    if own:
        return []
    if by_key:
        return list(TrainingLevel)
    if teaches and learner_level is not TrainingLevel.CAN_TEACH:
        return [
            level for level in TrainingLevel if level is not TrainingLevel.CAN_TEACH
        ]
    return []


async def record_level(
    *, session: AsyncSession, actor: User, payload: TrainingLevelInput
) -> TrainingLevelPublic:
    refused = AppException("You cannot record this level for this person", 403)
    query = select(TrainingLesson).where(
        TrainingLesson.id == payload.lesson_id,
        TrainingLesson.organisation_id == payload.organisation_id,
        TrainingLesson.ended_at.is_(None),
    )
    department = await session.scalar(
        query.with_only_columns(TrainingLesson.department_id)
    )
    if department is None or payload.user_id == actor.id:
        raise refused
    by_key_before_wait = department in await permitted_departments(
        session, actor, payload.organisation_id, LEVEL_RECORD_KEY
    )

    # A submission can be retried with different content, even for a different learner
    # or lesson. Use the separate two-key lock space to serialize it first.
    await session.execute(
        select(
            func.pg_advisory_xact_lock(
                func.hashtext(f"training-submission:{actor.id}"),
                func.hashtext(str(payload.submission_id)),
            )
        )
    )
    people_to_lock = {payload.user_id}
    if not by_key_before_wait:
        people_to_lock.add(actor.id)
    for person_id in sorted(people_to_lock):
        await session.execute(
            select(
                func.pg_advisory_xact_lock(
                    func.hashtext(f"training-level:{payload.lesson_id}:{person_id}")
                )
            )
        )

    # Read the facts again after waiting. Keep them stable until the route commits.
    lesson = await session.scalar(
        query.with_for_update(read=True).execution_options(populate_existing=True)
    )
    if lesson is None:
        raise refused
    department = lesson.department_id
    trained_by = payload.trained_by or actor.id
    # Match transfers: take the entry's user FK locks before employment locks.
    await session.execute(
        select(User.id)
        .where(User.id.in_({actor.id, payload.user_id, trained_by}))
        .order_by(User.id)
        .with_for_update(read=True, key_share=True)
    )
    rows = await session.execute(
        select(
            EmploymentRecord.user_id,
            EmploymentRecord.department_id,
            works_here_now(local_today()),
        )
        .where(
            EmploymentRecord.user_id.in_({actor.id, payload.user_id}),
            EmploymentRecord.organisation_id == lesson.organisation_id,
        )
        .order_by(EmploymentRecord.user_id)
        .with_for_update(read=True)
    )
    employment = {
        user_id: department_id
        for user_id, department_id, working in rows.tuples()
        if working
    }
    if employment.get(payload.user_id) != department:
        raise refused
    recorder = await session.get(User, actor.id, populate_existing=True)
    if recorder is None or not recorder.is_active:
        raise refused
    # Reading the person again put back only the roles stored on the person.
    await load_effective_roles(session, recorder)
    by_key = department in await permitted_departments(
        session, recorder, lesson.organisation_id, LEVEL_RECORD_KEY
    )
    # If a key was lost while waiting, this request has no lock on the trainer's level.
    if not by_key and (by_key_before_wait or employment.get(actor.id) != department):
        raise refused
    if not by_key:
        trainer_levels = await current_levels(
            session, user_ids={actor.id}, lesson_ids={lesson.id}, hold=True
        )
        if (
            _level(trainer_levels[actor.id].get(lesson.id))
            is not TrainingLevel.CAN_TEACH
        ):
            raise refused

    first = await session.scalar(
        select(TrainingLevelEntry).where(
            TrainingLevelEntry.recorded_by == actor.id,
            TrainingLevelEntry.submission_id == payload.submission_id,
        )
    )
    if first is not None:
        if (
            first.lesson_id != lesson.id
            or first.user_id != payload.user_id
            or first.level != payload.level.value
            or first.taught_on != payload.taught_on
            or first.trained_by != trained_by
        ):
            raise AppException(
                "This submission was already used for another recording.", 409
            )
        return TrainingLevelPublic.model_validate(first, from_attributes=True)

    held = await current_levels(
        session, user_ids={payload.user_id}, lesson_ids={lesson.id}, hold=True
    )
    newest = held[payload.user_id].get(lesson.id)
    if payload.level not in may_give(
        own=False, by_key=by_key, teaches=not by_key, learner_level=_level(newest)
    ):
        raise refused
    if trained_by != actor.id:
        if not by_key:
            raise refused
        # A former colleague may have taught it, so any employment here will do.
        known = await session.scalar(
            select(EmploymentRecord.id)
            .where(
                EmploymentRecord.user_id == trained_by,
                EmploymentRecord.organisation_id == lesson.organisation_id,
            )
            .with_for_update(read=True)
        )
        if known is None or trained_by == payload.user_id:
            raise AppException("Choose a colleague who taught the lesson", 400)
    if payload.taught_on > local_today():
        raise AppException("A lesson cannot be dated in the future", 400)
    if newest and payload.taught_on < newest.taught_on:
        # It would be saved and change nothing, which nobody would notice.
        raise AppException(
            f"A level is already recorded for {newest.taught_on.isoformat()}. "
            "Choose that day or a later one, or withdraw that level first",
            400,
        )
    entry = TrainingLevelEntry(
        organisation_id=lesson.organisation_id,
        lesson_id=lesson.id,
        user_id=payload.user_id,
        level=payload.level.value,
        taught_on=payload.taught_on,
        trained_by=trained_by,
        recorded_by=actor.id,
        submission_id=payload.submission_id,
    )
    session.add(entry)
    await session.flush()
    logger.info(
        "Training level recorded",
        extra={"actor_id": str(actor.id), "target_id": str(entry.id)},
    )
    return TrainingLevelPublic.model_validate(entry, from_attributes=True)


async def withdraw_level(
    *,
    session: AsyncSession,
    actor: User,
    entry_id: uuid.UUID,
    payload: TrainingLevelWithdrawInput,
) -> TrainingLevelPublic:
    row = (
        await session.execute(
            select(TrainingLevelEntry, TrainingLesson.department_id)
            .join(TrainingLesson, TrainingLesson.id == TrainingLevelEntry.lesson_id)
            .where(
                TrainingLevelEntry.id == entry_id,
                TrainingLevelEntry.organisation_id == payload.organisation_id,
            )
            .with_for_update(of=TrainingLevelEntry)
        )
    ).one_or_none()
    refused = NotFoundError("Lesson level not found")
    if row is None:
        raise refused
    # The key can have been taken away while this waited for the row.
    actor = await lessons.reload_actor(session, actor, refused)
    # Nobody withdraws an entry about themselves: an earlier "can teach" could count again.
    if row[0].user_id == actor.id or row[1] not in await permitted_departments(
        session, actor, row[0].organisation_id, LEVEL_WITHDRAW_KEY
    ):
        raise refused
    entry = row[0]
    if entry.withdrawn_at is None:
        entry.withdrawn_at = utc_now()
        entry.withdrawn_by = actor.id
        entry.withdraw_reason = payload.reason
        await session.flush()
        logger.info(
            "Training level withdrawn",
            extra={"actor_id": str(actor.id), "target_id": str(entry.id)},
        )
    return TrainingLevelPublic.model_validate(entry, from_attributes=True)


async def read_progress(
    *,
    session: AsyncSession,
    actor: User,
    organisation_id: str,
    department_id: str | None,
    behind_only: bool,
    own_only: bool,
    page: int,
    size: int,
) -> TrainingProgressPublic:
    """People of one department against the lessons on their paths, furthest behind
    first. A reader sees everything, a trainer the lessons they teach, everybody
    else only themselves."""
    access = await service.resolve_access(session, actor, organisation_id)
    organisation_id = access.organisation_id
    recordable, withdrawable = [
        await permitted_departments(session, actor, organisation_id, key)
        for key in (LEVEL_RECORD_KEY, LEVEL_WITHDRAW_KEY)
    ]
    own = await lessons.own_department(session, actor.id, organisation_id)
    readable = access.readable | recordable | withdrawable
    department, departments = await lessons.choose_department(
        session, readable | ({own} if own else set()), own, department_id
    )
    if department is None and department_id is not None:
        raise AppException("You cannot see the lessons of this department", 403)
    result = TrainingProgressPublic(
        department=department,
        departments=departments,
        lessons=[],
        data=[],
        count=0,
        page=page,
        size=size,
    )
    if department is None:
        return result

    course = await lessons.load_course(session, department.id)
    result.lessons = [lessons.lesson_public(lesson) for lesson in course.lessons]
    if own_only and own != department.id:
        return result
    people = [actor] if own_only else await lessons.people_of(session, department.id)
    levels = await current_levels(
        session,
        user_ids={person.id for person in people} | {actor.id},
        lesson_ids=[lesson.id for lesson in course.lessons],
    )
    results = await checks.newest_results(
        session,
        user_ids=[person.id for person in people],
        lesson_ids=[lesson.id for lesson in course.lessons],
    )
    teaches = (
        {
            lesson_id
            for lesson_id, entry in levels[actor.id].items()
            if _level(entry) is TrainingLevel.CAN_TEACH
        }
        if own == department.id
        else set()
    )
    sees_all = department.id in readable
    trainers = await names(
        session, {entry.trained_by for by in levels.values() for entry in by.values()}
    )

    rows: list[TrainingProgressPerson] = []
    for person in people:
        is_own = person.id == actor.id
        paths, needed = lessons.lessons_needed(course, person.id)
        if not (is_own or sees_all):
            needed = [lesson_id for lesson_id in needed if lesson_id in teaches]
            if not needed:
                continue
        cells = []
        for lesson_id in needed:
            entry = levels[person.id].get(lesson_id)
            cells.append(
                TrainingProgressCell(
                    lesson_id=lesson_id,
                    check=results.get((person.id, lesson_id)),
                    level=_level(entry),
                    entry_id=entry.id if entry else None,
                    taught_on=entry.taught_on if entry else None,
                    trained_by_name=trainers.get(entry.trained_by) if entry else None,
                    may_give=may_give(
                        own=is_own,
                        by_key=department.id in recordable,
                        teaches=lesson_id in teaches,
                        learner_level=_level(entry),
                    ),
                    can_withdraw=bool(entry)
                    and not is_own
                    and department.id in withdrawable,
                )
            )
        left = sum(cell.level not in DONE for cell in cells)
        if behind_only and left == 0:
            continue
        rows.append(
            TrainingProgressPerson(
                user_id=person.id,
                name=lessons.person_name(person),
                paths=paths if is_own or sees_all else [],
                can_open_record=is_own or department.id in access.readable,
                left=left,
                cells=cells,
            )
        )
    rows.sort(key=lambda row: -row.left)  # stable: by name within the same number
    result.count = len(rows)
    result.data = rows[(page - 1) * size : page * size]
    return result


async def names(session: AsyncSession, ids: set[uuid.UUID]) -> dict[uuid.UUID, str]:
    if not ids:
        return {}
    return {
        user.id: lessons.person_name(user)
        for user in await session.scalars(select(User).where(User.id.in_(ids)))
    }
