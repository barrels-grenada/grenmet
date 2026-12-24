"""People against the training they need (#1890).

Read only, and worked out on every read: no status is stored, so a changed
requirement, a new record or a new day shows at once. People who left are not in the
matrix; their training records stay. The staff of one organisation is small, so the
whole selection is worked out in memory, which is what makes the totals and the
"needs action" filter right across pages.
"""

import uuid
from collections import defaultdict

from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.hr import notifications as hr_notifications
from src.hr.models import Department, EmploymentRecord
from src.hr.read_sign.audience import works_here_now
from src.utils.timezones import local_today

from . import service
from .models import TrainingRecord, TrainingRequirement
from .schemas import (
    TrainingMatrixCell,
    TrainingMatrixCourse,
    TrainingMatrixDepartment,
    TrainingMatrixPerson,
    TrainingMatrixPublic,
    TrainingMatrixTotals,
)
from .validity import (
    NEEDS_ACTION,
    TrainingStatus,
    best_record,
    needs_for,
    status_of,
    text_key,
)


async def active_requirements(
    session: AsyncSession, organisation_id: str
) -> list[TrainingRequirement]:
    return list(
        (
            await session.scalars(
                select(TrainingRequirement)
                .where(
                    TrainingRequirement.organisation_id == organisation_id,
                    TrainingRequirement.ended_at.is_(None),
                )
                .order_by(TrainingRequirement.created_at, TrainingRequirement.id)
            )
        ).all()
    )


async def _records_by_person(
    session: AsyncSession, organisation_id: str, user_ids: set[uuid.UUID]
) -> dict[uuid.UUID, dict[str, list[TrainingRecord]]]:
    found: dict[uuid.UUID, dict[str, list[TrainingRecord]]] = defaultdict(
        lambda: defaultdict(list)
    )
    if user_ids:
        rows = await session.scalars(
            select(TrainingRecord).where(
                TrainingRecord.organisation_id == organisation_id,
                TrainingRecord.user_id.in_(user_ids),
                TrainingRecord.result == "completed",
                TrainingRecord.archived_at.is_(None),
            )
        )
        for record in rows:
            found[record.user_id][text_key(record.course_name)].append(record)
    return found


async def read_matrix(
    *,
    session: AsyncSession,
    actor: User,
    organisation_id: str,
    department_id: str | None,
    search: str,
    needs_action: bool,
    own_only: bool,
    page: int,
    size: int,
) -> TrainingMatrixPublic:
    access = await service.resolve_access(session, actor, organisation_id)
    today = local_today()
    readable = set() if own_only else access.readable
    query = (
        select(
            User.id,
            User.first_name,
            User.last_name,
            EmploymentRecord.department_id,
            Department.name,
            EmploymentRecord.position,
        )
        .join(EmploymentRecord, EmploymentRecord.user_id == User.id)
        .join(Department, Department.id == EmploymentRecord.department_id)
        .where(
            EmploymentRecord.organisation_id == access.organisation_id,
            works_here_now(today),
            or_(User.id == actor.id, EmploymentRecord.department_id.in_(readable)),
        )
        .order_by(User.last_name, User.first_name, User.id)
    )
    if department_id:
        query = query.where(EmploymentRecord.department_id == department_id)
    if search.strip():
        query = query.where(
            func.concat(User.first_name, " ", User.last_name).icontains(
                search.strip(), autoescape=True
            )
        )
    people = (await session.execute(query)).all()
    requirements = await active_requirements(session, access.organisation_id)
    records = await _records_by_person(
        session, access.organisation_id, {person[0] for person in people}
    )

    courses: dict[str, str] = {}
    totals: dict[TrainingStatus, int] = defaultdict(int)
    rows: list[tuple[TrainingMatrixPerson, dict[str, TrainingMatrixCell]]] = []
    for user_id, first, last, own_department, department_name, position in people:
        needs = needs_for(requirements, department_id=own_department, position=position)
        cells: dict[str, TrainingMatrixCell] = {}
        for key, need in needs.items():
            held = best_record(records[user_id][key], need.valid_months)
            status = status_of(held, today)
            totals[status] += 1
            courses.setdefault(key, need.course_name)
            cells[key] = TrainingMatrixCell(
                course_key=key,
                status=status,
                ends_on=held.ends_on if held else None,
            )
        if needs_action and not any(
            cell.status in NEEDS_ACTION for cell in cells.values()
        ):
            continue
        rows.append(
            (
                TrainingMatrixPerson(
                    user_id=user_id,
                    name=f"{first or ''} {last or ''}".strip() or "Unnamed employee",
                    department_id=own_department,
                    department_name=department_name,
                    position=position,
                    cells=[],
                ),
                cells,
            )
        )

    columns = sorted(courses.items(), key=lambda item: item[0])
    shown = rows[(page - 1) * size : page * size]
    for person, cells in shown:
        person.cells = [
            cells.get(key)
            or TrainingMatrixCell(course_key=key, status=TrainingStatus.NOT_NEEDED)
            for key, _name in columns
        ]
    departments = await session.execute(
        select(Department.id, Department.name)
        .where(Department.id.in_(readable))
        .order_by(Department.name)
    )
    return TrainingMatrixPublic(
        courses=[TrainingMatrixCourse(key=key, name=name) for key, name in columns],
        data=[person for person, _cells in shown],
        count=len(rows),
        page=page,
        size=size,
        totals=TrainingMatrixTotals(
            valid=totals[TrainingStatus.VALID],
            ends_soon=totals[TrainingStatus.ENDS_SOON],
            ended=totals[TrainingStatus.ENDED],
            missing=totals[TrainingStatus.MISSING],
        ),
        departments=[
            TrainingMatrixDepartment(id=key, name=name) for key, name in departments
        ],
        reminder_days=await hr_notifications.training_reminder_days(
            session, access.organisation_id
        ),
    )
