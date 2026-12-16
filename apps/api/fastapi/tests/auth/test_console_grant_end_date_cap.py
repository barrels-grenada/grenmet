"""A console grant never outlives the person's scheduled employment end (#3628)."""

from datetime import date, time, timedelta

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.auth.assignments import create_user_role_assignment
from src.auth.models import Role
from src.auth.schemas import UserRoleAssignmentCreate
from src.utils.datetime import utc_now
from src.utils.timezones import GRENADA, local_to_utc
from tests.factories import make_department, make_employee, make_user

END = date(2099, 6, 30)
# Roles end at midnight Grenada time after the last day.
CAP = local_to_utc(END + timedelta(days=1), time(0, 0), GRENADA)


async def _grant(db: AsyncSession, *, end: date | None, role_name: str, effective_to):
    role = Role(name=role_name, description="test")
    db.add(role)
    department = await make_department(db, f"cap-{role_name}")
    user = await make_user(db)
    employment = await make_employee(db, user=user, department_id=department.id)
    employment.end_date = end
    await db.commit()
    return await create_user_role_assignment(
        session=db,
        assignment_in=UserRoleAssignmentCreate(
            user_id=user.id, role_id=role.id, effective_to=effective_to
        ),
    )


async def _cap_audits(db: AsyncSession, assignment) -> list[AuditEntry]:
    return list(
        (
            await db.scalars(
                select(AuditEntry).where(
                    AuditEntry.record_id == str(assignment.id),
                    AuditEntry.action == "CAP_TO_END_DATE",
                )
            )
        ).all()
    )


async def test_open_ended_console_grant_is_capped(db_async: AsyncSession) -> None:
    grant = await _grant(
        db_async, end=END, role_name="console-cap-a", effective_to=None
    )
    assert grant.effective_to == CAP
    assert len(await _cap_audits(db_async, grant)) == 1


async def test_later_console_grant_is_capped(db_async: AsyncSession) -> None:
    later = CAP + timedelta(days=30)
    grant = await _grant(
        db_async, end=END, role_name="console-cap-b", effective_to=later
    )
    assert grant.effective_to == CAP
    assert len(await _cap_audits(db_async, grant)) == 1


async def test_earlier_console_grant_is_unchanged(db_async: AsyncSession) -> None:
    earlier = utc_now() + timedelta(days=5)
    grant = await _grant(
        db_async, end=END, role_name="console-cap-c", effective_to=earlier
    )
    assert grant.effective_to == earlier
    assert await _cap_audits(db_async, grant) == []


async def test_no_end_date_is_unchanged(db_async: AsyncSession) -> None:
    grant = await _grant(
        db_async, end=None, role_name="console-cap-d", effective_to=None
    )
    assert grant.effective_to is None
    assert await _cap_audits(db_async, grant) == []


async def test_non_console_role_is_not_capped(db_async: AsyncSession) -> None:
    grant = await _grant(db_async, end=END, role_name="plain-cap-e", effective_to=None)
    assert grant.effective_to is None
