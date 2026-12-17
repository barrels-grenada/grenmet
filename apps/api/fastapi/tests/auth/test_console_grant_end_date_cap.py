"""A console grant never outlives the person's scheduled employment end (#3628)."""

from datetime import UTC, date, datetime, time, timedelta

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.auth.assignments import (
    create_user_role_assignment,
    update_user_role_assignment,
)
from src.auth.models import Role
from src.auth.schemas import UserRoleAssignmentCreate, UserRoleAssignmentUpdate
from src.staff.models import EmploymentRecord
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


async def test_cap_is_the_literal_grenada_midnight(db_async: AsyncSession) -> None:
    grant = await _grant(
        db_async,
        end=date(2099, 6, 30),
        role_name="console-cap-f",
        effective_to=None,
    )
    assert grant.effective_to == datetime(2099, 7, 1, 4, 0, tzinfo=UTC).replace(
        tzinfo=None
    )


async def test_audit_records_the_requested_expiry(db_async: AsyncSession) -> None:
    later = CAP + timedelta(days=30)
    grant = await _grant(
        db_async, end=END, role_name="console-cap-g", effective_to=later
    )
    (entry,) = await _cap_audits(db_async, grant)
    assert entry.changes[0]["old"] == str(later)
    assert entry.changes[0]["new"] == str(CAP)
    open_ended = await _grant(
        db_async, end=END, role_name="console-cap-h", effective_to=None
    )
    (entry,) = await _cap_audits(db_async, open_ended)
    assert entry.changes[0]["old"] is None


async def test_end_date_already_past_expires_the_grant(
    db_async: AsyncSession,
) -> None:
    past = date(2020, 1, 1)
    grant = await _grant(
        db_async, end=past, role_name="console-cap-i", effective_to=None
    )
    assert grant.effective_to == datetime(2020, 1, 2, 4, 0, tzinfo=UTC).replace(
        tzinfo=None
    )
    assert grant.effective_to < utc_now()


async def test_update_to_open_ended_or_later_is_capped(
    db_async: AsyncSession,
) -> None:
    early = utc_now() + timedelta(days=5)
    grant = await _grant(
        db_async, end=None, role_name="console-cap-j", effective_to=early
    )
    employment = await db_async.scalar(
        select(EmploymentRecord).where(EmploymentRecord.user_id == grant.user_id)
    )
    assert employment is not None
    employment.end_date = END
    await db_async.commit()
    updated = await update_user_role_assignment(
        session=db_async,
        db_assignment=grant,
        assignment_in=UserRoleAssignmentUpdate(effective_to=None),
    )
    assert updated.effective_to == CAP
    (entry,) = await _cap_audits(db_async, updated)
    assert entry.changes[0]["old"] is None
    later = CAP + timedelta(days=9)
    updated = await update_user_role_assignment(
        session=db_async,
        db_assignment=updated,
        assignment_in=UserRoleAssignmentUpdate(effective_to=later),
    )
    assert updated.effective_to == CAP
    sooner = utc_now() + timedelta(days=2)
    updated = await update_user_role_assignment(
        session=db_async,
        db_assignment=updated,
        assignment_in=UserRoleAssignmentUpdate(effective_to=sooner),
    )
    assert updated.effective_to == sooner


async def test_delegated_console_grant_is_refused_and_superuser_is_capped(
    db_async: AsyncSession,
) -> None:
    from src.auth.models import RoleAssignmentScope
    from src.auth.permissions import seed_permissions_and_roles_async
    from src.exceptions import AppException
    from tests.factories import assign_role

    await seed_permissions_and_roles_async(db_async)
    manager = await db_async.scalar(
        select(Role).where(Role.name == "department-manager")
    )
    role = Role(name="console-cap-k", description="test")
    db_async.add(role)
    department = await make_department(db_async, "cap-delegated")
    actor = await make_user(db_async)
    target = await make_user(db_async)
    await make_employee(db_async, user=actor, department_id=department.id)
    employment = await make_employee(db_async, user=target, department_id=department.id)
    employment.end_date = END
    await db_async.commit()
    assert manager is not None
    await assign_role(
        db_async,
        user=actor,
        role=manager,
        scope=RoleAssignmentScope.DEPARTMENT,
        department_id=department.id,
    )
    with pytest.raises(AppException):
        await create_user_role_assignment(
            session=db_async,
            current_user=actor,
            assignment_in=UserRoleAssignmentCreate(user_id=target.id, role_id=role.id),
        )
    admin = await make_user(db_async, superuser=True)
    grant = await create_user_role_assignment(
        session=db_async,
        current_user=admin,
        assignment_in=UserRoleAssignmentCreate(user_id=target.id, role_id=role.id),
    )
    assert grant.effective_to == CAP
    assert len(await _cap_audits(db_async, grant)) == 1
