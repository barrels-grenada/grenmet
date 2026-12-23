"""Which training a department, or one position in it, needs (#1890).

Two keys, each for one action: ``.set`` says what is needed and for how long,
``.remove`` ends it. Both are bounded by the caller's own scope, so a department
manager decides for that department only. The router commits.
"""

import logging
import uuid

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.auth.policy import require_permission
from src.exceptions import AppException, NotFoundError
from src.hr.models import Department, EmploymentRecord, live_employment_clause
from src.hr.organisations import permitted_departments, resolve_organisation
from src.utils.datetime import utc_now
from src.utils.timezones import local_today

from . import service
from .models import TrainingRequirement
from .schemas import (
    TrainingRequirementDepartment,
    TrainingRequirementInput,
    TrainingRequirementList,
    TrainingRequirementPublic,
)
from .validity import text_key

logger = logging.getLogger(__name__)

REQUIREMENT_SET_KEY = "hr.training_requirements.set"
REQUIREMENT_REMOVE_KEY = "hr.training_requirements.remove"


def _public(
    requirement: TrainingRequirement, department_name: str, *, can_remove: bool
) -> TrainingRequirementPublic:
    return TrainingRequirementPublic(
        id=requirement.id,
        organisation_id=requirement.organisation_id,
        department_id=requirement.department_id,
        department_name=department_name,
        position=requirement.position,
        course_name=requirement.course_name,
        valid_months=requirement.valid_months,
        can_remove=can_remove,
    )


async def _can_remove(
    session: AsyncSession, actor: User, organisation_id: str
) -> set[str]:
    return await permitted_departments(
        session, actor, organisation_id, REQUIREMENT_REMOVE_KEY
    )


async def _departments_to_set(
    session: AsyncSession, permitted: set[str]
) -> list[TrainingRequirementDepartment]:
    if not permitted:
        return []
    departments = (
        await session.scalars(
            select(Department)
            .where(Department.id.in_(permitted))
            .order_by(Department.name)
        )
    ).all()
    held = await session.execute(
        select(EmploymentRecord.department_id, EmploymentRecord.position)
        .where(
            EmploymentRecord.department_id.in_(permitted),
            EmploymentRecord.position.is_not(None),
            live_employment_clause(local_today()),
        )
        .distinct()
    )
    # One entry per position, however it was typed.
    positions: dict[str, dict[str, str]] = {}
    for department_id, position in held:
        if key := text_key(position):
            positions.setdefault(department_id, {}).setdefault(
                key, " ".join(position.split())
            )
    return [
        TrainingRequirementDepartment(
            id=department.id,
            name=department.name,
            positions=sorted(positions.get(department.id, {}).values()),
        )
        for department in departments
    ]


async def list_requirements(
    *, session: AsyncSession, actor: User, organisation_id: str, page: int, size: int
) -> TrainingRequirementList:
    access = await service.resolve_access(session, actor, organisation_id)
    may_set = await permitted_departments(
        session, actor, access.organisation_id, REQUIREMENT_SET_KEY
    )
    may_remove = await permitted_departments(
        session, actor, access.organisation_id, REQUIREMENT_REMOVE_KEY
    )
    query = (
        select(TrainingRequirement, Department.name)
        .join(Department, Department.id == TrainingRequirement.department_id)
        .where(
            TrainingRequirement.organisation_id == access.organisation_id,
            TrainingRequirement.department_id.in_(
                access.readable | may_set | may_remove
            ),
            TrainingRequirement.ended_at.is_(None),
        )
    )
    count = await session.scalar(select(func.count()).select_from(query.subquery()))
    rows = await session.execute(
        query.order_by(
            Department.name,
            TrainingRequirement.position_key,
            TrainingRequirement.course_key,
            TrainingRequirement.id,
        )
        .offset((page - 1) * size)
        .limit(size)
    )
    return TrainingRequirementList(
        data=[
            _public(
                requirement, name, can_remove=requirement.department_id in may_remove
            )
            for requirement, name in rows
        ],
        count=count or 0,
        page=page,
        size=size,
        departments=await _departments_to_set(session, may_set),
    )


async def save_requirement(
    *, session: AsyncSession, actor: User, payload: TrainingRequirementInput
) -> TrainingRequirementPublic:
    require_permission(current_user=actor, permission_key=REQUIREMENT_SET_KEY)
    organisation_id = await resolve_organisation(
        session, actor, payload.organisation_id
    )
    permitted = await permitted_departments(
        session, actor, organisation_id, REQUIREMENT_SET_KEY
    )
    # The same answer for a department of another organisation and for none at all.
    if payload.department_id not in permitted:
        raise AppException("You cannot set training for this department", 403)
    course_key, position_key = (
        text_key(payload.course_name),
        text_key(payload.position),
    )
    requirement = await session.scalar(
        select(TrainingRequirement)
        .where(
            TrainingRequirement.department_id == payload.department_id,
            TrainingRequirement.position_key == position_key,
            TrainingRequirement.course_key == course_key,
            TrainingRequirement.ended_at.is_(None),
        )
        .with_for_update()
    )
    if requirement is None:
        requirement = TrainingRequirement(
            organisation_id=organisation_id,
            department_id=payload.department_id,
            position=payload.position,
            position_key=position_key,
            course_name=payload.course_name,
            course_key=course_key,
            valid_months=payload.valid_months,
            created_by=actor.id,
        )
        session.add(requirement)
    else:
        requirement.course_name = payload.course_name
        requirement.valid_months = payload.valid_months
        requirement.updated_at = utc_now()
    try:
        await session.flush()
    except IntegrityError as error:
        raise AppException(
            "This training was set by someone else just now. Open the list again.", 409
        ) from error
    department = await session.get(Department, payload.department_id)
    logger.info(
        "Training requirement saved",
        extra={"actor_id": str(actor.id), "target_id": str(requirement.id)},
    )
    return _public(
        requirement,
        department.name if department else payload.department_id,
        can_remove=payload.department_id
        in await _can_remove(session, actor, organisation_id),
    )


async def remove_requirement(
    *, session: AsyncSession, actor: User, requirement_id: uuid.UUID
) -> None:
    require_permission(current_user=actor, permission_key=REQUIREMENT_REMOVE_KEY)
    requirement = await session.scalar(
        select(TrainingRequirement)
        .where(
            TrainingRequirement.id == requirement_id,
            TrainingRequirement.ended_at.is_(None),
        )
        .with_for_update()
    )
    if (
        requirement is None
        or requirement.department_id
        not in await permitted_departments(
            session, actor, requirement.organisation_id, REQUIREMENT_REMOVE_KEY
        )
    ):
        raise NotFoundError("Training requirement not found")
    requirement.ended_at = requirement.updated_at = utc_now()
    requirement.ended_by = actor.id
    await session.flush()
    logger.info(
        "Training requirement ended",
        extra={"actor_id": str(actor.id), "target_id": str(requirement.id)},
    )
