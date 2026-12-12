"""Integration events janitorial publishes (#2892, ADR-0078, ADR-0079 decision 6).

``janitorial.visit_recorded`` (a cleaner's area scan) and
``janitorial.problem_reported`` (a report from a cleaner or a public QR label).
Event names start with the manifest's domain name, so these are the
``cleaning.visit.recorded`` and ``cleaning.problem.reported`` of the issue.

Janitorial has its own database, while the platform outbox is in the main one,
so an event cannot commit in the janitorial transaction. It is published right
after that commit, in its own main-database transaction, and never fails the
cleaner's request: a failure is logged (ids only) and the next publish of the
same occurrence, a retried request, adds it. The occurrence key is the record's
id, so publishing twice adds nothing.

Payloads hold ids and public labels only: no description text, no staff, no
reporter. ``supervisor_ids`` are the users holding an active building grant for
the area's building (the ones who may see the report under the #3225 audience
rules); the consumer still checks they hold ``janitorial.shifts.manage``.
"""

import logging
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src import integration_events
from src.models import BaseModel, UtcDateTime

from .models import Area, Building, BuildingGrant, Problem, Visit

logger = logging.getLogger(__name__)

PUBLISHER = "janitorial"
VISIT_RECORDED = "janitorial.visit_recorded"
PROBLEM_REPORTED = "janitorial.problem_reported"


class VisitRecorded(BaseModel):
    visit_id: str
    area_id: int
    area_code: str
    building_id: int
    shift_assignment_id: str
    started_at: UtcDateTime


class ProblemReported(BaseModel):
    problem_id: str
    area_id: int
    area_code: str
    area_name: str
    building_id: int
    category: str
    source: str
    reported_at: UtcDateTime
    supervisor_ids: list[str]


async def _supervisors(session: AsyncSession, building_id: int) -> list[str]:
    rows = await session.scalars(
        select(BuildingGrant.user_id)
        .where(
            BuildingGrant.building_id == building_id,
            BuildingGrant.revoked_at.is_(None),
        )
        .distinct()
    )
    return sorted(str(user_id) for user_id in rows)


async def _rollback(main: AsyncSession) -> None:
    try:
        await main.rollback()
    except Exception:
        logger.warning("Could not roll back the main session", exc_info=True)


async def publish_visit(
    janitorial: AsyncSession, main: AsyncSession, visit_id: UUID
) -> None:
    """Publish ``janitorial.visit_recorded`` for a committed visit; never raises."""
    try:
        found = (
            await janitorial.execute(
                select(Visit, Area)
                .join(Area, Area.id == Visit.area_id)
                .where(Visit.id == visit_id)
            )
        ).first()
        if found is None:
            return
        visit, area = found
        await integration_events.publish(
            main,
            publisher=PUBLISHER,
            event=VISIT_RECORDED,
            data=VisitRecorded(
                visit_id=str(visit.id),
                area_id=area.id,
                area_code=area.code,
                building_id=area.building_id,
                shift_assignment_id=str(visit.shift_assignment_id),
                started_at=visit.started_at,
            ),
            key=str(visit.id),
            occurred_at=visit.started_at,
        )
        await main.commit()
    except Exception:
        await _rollback(main)
        logger.warning("Could not publish janitorial.visit_recorded", exc_info=True)


async def publish_problem(
    janitorial: AsyncSession, main: AsyncSession, problem_id: UUID
) -> None:
    """Publish ``janitorial.problem_reported`` for a committed report; never raises."""
    try:
        found = (
            await janitorial.execute(
                select(Problem, Area)
                .join(Area, Area.id == Problem.area_id)
                .join(Building, Building.id == Area.building_id)
                .where(Problem.id == problem_id)
            )
        ).first()
        if found is None:
            return
        problem, area = found
        await integration_events.publish(
            main,
            publisher=PUBLISHER,
            event=PROBLEM_REPORTED,
            data=ProblemReported(
                problem_id=str(problem.id),
                area_id=area.id,
                area_code=area.code,
                area_name=area.name,
                building_id=area.building_id,
                category=problem.category,
                source=problem.source,
                reported_at=problem.created_at,
                supervisor_ids=await _supervisors(janitorial, area.building_id),
            ),
            key=str(problem.id),
            occurred_at=problem.created_at,
        )
        await main.commit()
    except Exception:
        await _rollback(main)
        logger.warning("Could not publish janitorial.problem_reported", exc_info=True)
