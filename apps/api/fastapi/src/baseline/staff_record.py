"""Organisation-zone staff reads for HR staff on hr.barrels.gd (#3790).

``GET /hr/org/staff`` and ``GET /hr/org/staff/{user_id}`` need ``hr.staff.read`` held
organisation-wide in the organisation named by the request, the same rule as the
other HR setup keys (``service.require_setup_organisation``). A person in another
organisation, or an unknown id, gets the same 404 as an unknown organisation.
"""

import uuid

from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.baseline import service
from src.baseline.schemas import StaffRecord, StaffSetup
from src.exceptions import NotFoundError
from src.staff.models import Department, Grade
from src.staff.service import employment_for

READ_KEY = "hr.staff.read"
NOT_FOUND = "Staff record not found"


async def list_for_organisation(
    session: AsyncSession, actor: User, organisation_id: str
) -> list[StaffSetup]:
    await service.require_setup_organisation(
        session, actor, organisation_id, key=READ_KEY
    )
    return await service.list_staff(session, organisation_id)


async def record_for_organisation(
    session: AsyncSession, actor: User, organisation_id: str, user_id: uuid.UUID
) -> StaffRecord:
    await service.require_setup_organisation(
        session, actor, organisation_id, key=READ_KEY
    )
    found = await service.list_staff(session, organisation_id, user_id=user_id)
    if not found:
        raise NotFoundError(NOT_FOUND)
    member = found[0]
    department = await session.get(Department, member.department_id)
    grade = await session.get(Grade, member.grade_id) if member.grade_id else None
    supervisor = await _supervisor(session, organisation_id, member)
    employment = await employment_for(session, user_id, organisation_id)
    return StaffRecord(
        **member.model_dump(),
        department_name=department.name if department else None,
        grade_label=grade.label if grade else None,
        supervisor_name=supervisor,
        end_date=employment.end_date if employment else None,
        employment_status=employment.status if employment else None,
    )


async def _supervisor(
    session: AsyncSession, organisation_id: str, member: StaffSetup
) -> str | None:
    """The supervisor's name, only when they are on this organisation's staff."""
    if member.supervisor_id is None:
        return None
    colleague = await service.list_staff(
        session, organisation_id, user_id=member.supervisor_id
    )
    return colleague[0].name if colleague else None
