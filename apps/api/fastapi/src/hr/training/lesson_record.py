"""What one person learned, as an auditor asks for it (#1890).

Unlike the progress list it also holds ended lessons, earlier levels, withdrawn entries
and people who moved or left. Only for the person and for whoever may read the training
of the lesson's department: a trainer sees the lessons they teach in the progress list.
"""

import logging
import uuid
from collections import defaultdict

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.exceptions import AppException
from src.hr.models import Department, EmploymentRecord
from src.utils.datetime import utc_now

from . import checks, lessons, levels, service
from .lesson_schemas import (
    LessonRecordEntry,
    LessonRecordLesson,
    LessonRecordPublic,
    TrainingLevel,
)
from .models import TrainingCheckResult, TrainingLesson, TrainingLevelEntry

logger = logging.getLogger(__name__)


async def _learned_in(
    session: AsyncSession, user_id: uuid.UUID, organisation_id: str
) -> bool:
    for model in (TrainingLevelEntry, TrainingCheckResult):
        if await session.scalar(
            select(model.id)
            .where(model.user_id == user_id, model.organisation_id == organisation_id)
            .limit(1)
        ):
            return True
    return False


async def read_record(
    *,
    session: AsyncSession,
    actor: User,
    organisation_id: str,
    user_id: uuid.UUID | None,
) -> LessonRecordPublic:
    person_id = user_id or actor.id
    is_own = person_id == actor.id
    readable: set[str] = set()
    # Their own record stays open to somebody who works for another organisation now.
    if not (is_own and await _learned_in(session, person_id, organisation_id)):
        access = await service.resolve_access(session, actor, organisation_id)
        readable = access.readable
    departments = dict(
        (
            await session.execute(
                select(Department.id, Department.name)
                .where(Department.organisation_id == organisation_id)
                .order_by(Department.name, Department.id)
            )
        )
        .tuples()
        .all()
    )
    visible = set(departments) if is_own else readable

    person = await session.get(User, person_id)
    employment = await session.scalar(
        select(EmploymentRecord).where(
            EmploymentRecord.user_id == person_id,
            EmploymentRecord.organisation_id == organisation_id,
        )
    )
    entries: dict[uuid.UUID, list[TrainingLevelEntry]] = defaultdict(list)
    for entry in await session.scalars(
        select(TrainingLevelEntry)
        .join(TrainingLesson, TrainingLesson.id == TrainingLevelEntry.lesson_id)
        .where(
            TrainingLevelEntry.user_id == person_id,
            TrainingLesson.organisation_id == organisation_id,
            TrainingLesson.department_id.in_(visible),
        )
        .order_by(*levels.OLDEST_FIRST)
    ):
        entries[entry.lesson_id].append(entry)
    works_in = await lessons.own_department(session, person_id, organisation_id)
    needed: set[uuid.UUID] = set()
    if works_in in visible:
        course = await lessons.load_course(session, works_in)
        needed = set(lessons.lessons_needed(course, person_id)[1])
    rows = list(
        await session.scalars(
            select(TrainingLesson).where(
                TrainingLesson.organisation_id == organisation_id,
                TrainingLesson.department_id.in_(visible),
                or_(
                    TrainingLesson.id.in_(needed | entries.keys()),
                    TrainingLesson.id.in_(
                        select(TrainingCheckResult.lesson_id).where(
                            TrainingCheckResult.user_id == person_id
                        )
                    ),
                ),
            )
        )
    )
    if person is None or (
        not is_own
        and not rows
        and (employment is None or employment.department_id not in visible)
    ):
        # One answer for a person who does not exist and one outside the scope.
        raise AppException("You cannot see the lesson record of this person", 403)

    # Where somebody works is shown only within the reader's own scope.
    job = employment if employment and employment.department_id in visible else None
    results = await checks.newest_results(
        session, user_ids=[person_id], lesson_ids=[row.id for row in rows]
    )
    names = await levels.names(
        session,
        {
            key
            for items in entries.values()
            for entry in items
            for key in (entry.trained_by, entry.recorded_by, entry.withdrawn_by)
            if key is not None
        },
    )
    order = {key: place for place, key in enumerate(departments)}
    rows.sort(key=lambda row: (order[row.department_id], row.number, row.created_at))
    if not is_own:
        logger.info(
            "Training lesson record read",
            extra={"actor_id": str(actor.id), "target_id": str(person_id)},
        )
    return LessonRecordPublic(
        user_id=person_id,
        name=lessons.person_name(person),
        department_name=departments[job.department_id] if job else None,
        position=job.position if job else None,
        works_here=works_in is not None,
        job_hidden=employment is not None and job is None,
        covers=None
        if visible >= departments.keys()
        else [name for key, name in departments.items() if key in visible],
        made_at=utc_now(),
        made_by_name=lessons.person_name(actor),
        lessons=[
            LessonRecordLesson(
                lesson_id=row.id,
                number=row.number,
                title=row.title,
                department_name=departments[row.department_id],
                ended=row.ended_at is not None,
                needed=row.id in needed,
                level=next(
                    (
                        TrainingLevel(entry.level)
                        for entry in reversed(entries[row.id])
                        if entry.withdrawn_at is None
                    ),
                    None,
                ),
                check=results.get((person_id, row.id)),
                entries=[
                    LessonRecordEntry(
                        id=entry.id,
                        level=TrainingLevel(entry.level),
                        taught_on=entry.taught_on,
                        trained_by_name=names[entry.trained_by],
                        recorded_by_name=names[entry.recorded_by],
                        recorded_at=entry.recorded_at,
                        withdrawn_at=entry.withdrawn_at,
                        withdrawn_by_name=names[entry.withdrawn_by]
                        if entry.withdrawn_by
                        else None,
                    )
                    for entry in entries[row.id]
                ],
            )
            for row in rows
        ],
    )
