"""The staff directory's read API: a person's employment record and whether they are set up (#2873).

Moved from baseline. Imports only the kernel and this module's models.
"""

import uuid

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.exceptions import AppException
from src.staff.models import (
    Department,
    EmploymentRecord,
    EmploymentStatus,
    Grade,
    StaffCredential,
)


def employment_complete(employment: EmploymentRecord | None) -> bool:
    return bool(
        employment
        and employment.status == EmploymentStatus.ACTIVE
        and employment.employee_number
        and employment.employment_type
        and employment.start_date
    )


async def employment_for(
    session: AsyncSession,
    user_id: uuid.UUID,
    organisation_id: str | None = None,
) -> EmploymentRecord | None:
    """The person's employment record; in ``organisation_id`` when one is given.

    Without an organisation a person employed in several gets an arbitrary one,
    so a caller that knows the organisation (from a department) must pass it.
    """
    stmt = select(EmploymentRecord).where(EmploymentRecord.user_id == user_id)
    if organisation_id is not None:
        stmt = stmt.where(EmploymentRecord.organisation_id == organisation_id)
    return (await session.execute(stmt)).scalars().first()


async def require_ready(
    session: AsyncSession,
    user_id: uuid.UUID,
    department_id: str,
    *,
    own_prior_department: bool = False,
) -> None:
    """Refuse unless the employee is set up and active in ``department_id``.

    ``own_prior_department`` is only for an employee acting on their own record of
    attendance rostered under a department they were transferred out of: the
    department may then differ from the employment one if both belong to the same
    organisation, and the grade check follows the current employment department.
    Callers only: with this flag ``department_id`` MUST come from a roster-backed
    attendance record or its workflow, never from client input.
    """
    credential = await session.get(StaffCredential, user_id)
    if credential is None:
        raise AppException("Complete staff onboarding before using HR workflows", 409)
    department = await session.get(Department, department_id)
    employment = await employment_for(
        session, user_id, department.organisation_id if department else None
    )
    expected_department = department_id
    if (
        own_prior_department
        and employment is not None
        and employment.department_id != department_id
    ):
        prior = await session.get(Department, department_id)
        if prior is not None and prior.organisation_id == employment.organisation_id:
            expected_department = employment.department_id
    grade = (
        await session.get(Grade, employment.grade_id)
        if employment and employment.grade_id
        else None
    )
    if (
        grade is None
        or not grade.is_active
        or grade.department_id != expected_department
        or credential.revoked_at
        or not employment
        or not employment_complete(employment)
        or employment.status != EmploymentStatus.ACTIVE
        or employment.department_id != expected_department
    ):
        raise AppException(
            "Complete active employment setup in this department before using HR workflows",
            409,
        )
