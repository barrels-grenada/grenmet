"""#797: a department transfer re-assigns everything in that organisation.

A transfer ends the person's live non-baseline roles in the organisation (the
baseline SELF-scope staff role stays) and an administrator re-grants at the
destination. A transfer of someone who holds live organisation-wide (ALL-scope)
roles needs organisation-wide HR employment authority (#794); otherwise it is
refused and nothing changes.
"""

from datetime import timedelta

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.auth.models import (
    Role,
    RoleAssignmentScope,
    User,
    UserRoleAssignment,
    UserRoleLink,
)
from src.auth.permissions import EMPLOYMENT_SPLIT_KEYS
from src.auth.policy import STAFF_ROLE, _active_assignments
from src.baseline import service as baseline_service
from src.baseline.console_guard import TRUSTED
from src.baseline.schemas import StaffInput
from src.exceptions import AuthorizationError
from src.hr import service
from src.hr.models import (
    Department,
    EmploymentRecord,
    EmploymentStatus,
    Grade,
    Organisation,
)
from src.hr.schemas import EmploymentUpdate
from src.utils.datetime import utc_now
from tests.factories import (
    assign_role,
    make_department,
    make_employee,
    make_role_with_permission,
    make_user,
)


async def _live_ids(db: AsyncSession, user_id) -> set:
    return {a.id for a in await _active_assignments(session=db, user_id=user_id)}


async def _staff_role(db: AsyncSession) -> Role:
    role = await db.scalar(select(Role).where(Role.name == STAFF_ROLE))
    if role is None:
        role, _ = await make_role_with_permission(
            db, "leave.request.create", role_name=STAFF_ROLE
        )
    return role


async def _two_departments(
    db: AsyncSession, prefix: str
) -> tuple[Department, Department]:
    origin = await make_department(db, f"{prefix}_from")
    destination = await make_department(db, f"{prefix}_to")
    return origin, destination


async def _hr_admin(
    db: AsyncSession, *, scope: RoleAssignmentScope, departments: list[Department]
) -> User:
    """An administrator with hr.employment.manage at the given scope and departments."""
    admin = await make_user(db)
    await make_employee(db, user=admin, department_id=departments[0].id)
    role, _ = await make_role_with_permission(
        db, "hr.employment.manage", *EMPLOYMENT_SPLIT_KEYS
    )
    for department in departments:
        await assign_role(
            db,
            user=admin,
            role=role,
            scope=scope,
            department_id=department.id
            if scope == RoleAssignmentScope.DEPARTMENT
            else None,
        )
    return admin


async def _transfer(
    db: AsyncSession, actor: User, user: User, destination: Department, **extra
):
    return await service.update_employment_for_user(
        session=db,
        current_user=actor,
        target_user_id=user.id,
        employment_update=EmploymentUpdate(department_id=destination.id, **extra),
        console_guard=TRUSTED,
    )


async def test_superuser_transfer_ends_every_non_baseline_role_with_audit(
    db_async: AsyncSession,
) -> None:
    origin, destination = await _two_departments(db_async, "transfer_all")
    superuser = await make_user(db_async, superuser=True)
    user = await make_user(db_async)
    await make_employee(db_async, user=user, department_id=origin.id)
    role, _ = await make_role_with_permission(db_async, "cap.alert.approve")
    wide = await assign_role(
        db_async, user=user, role=role, scope=RoleAssignmentScope.ALL
    )
    local = await assign_role(
        db_async,
        user=user,
        role=role,
        scope=RoleAssignmentScope.DEPARTMENT,
        department_id=origin.id,
    )
    own = await assign_role(db_async, user=user, role=role)
    baseline = await assign_role(db_async, user=user, role=await _staff_role(db_async))

    await _transfer(db_async, superuser, user, destination)

    live = await _live_ids(db_async, user.id)
    assert {wide.id, local.id, own.id}.isdisjoint(live)
    assert baseline.id in live
    for grant in (wide, local, own):
        await db_async.refresh(grant)
        assert grant.effective_to is not None
        entries = (
            await db_async.scalars(
                select(AuditEntry).where(
                    AuditEntry.record_type == "role_assignment",
                    AuditEntry.record_id == str(grant.id),
                    AuditEntry.action == "UPDATE",
                )
            )
        ).all()
        assert entries
    record = await db_async.scalar(
        select(EmploymentRecord).where(EmploymentRecord.user_id == user.id)
    )
    assert record is not None
    await db_async.refresh(record)
    assert record.department_id == destination.id


async def test_transfer_to_the_same_department_ends_nothing(
    db_async: AsyncSession,
) -> None:
    origin, _ = await _two_departments(db_async, "transfer_same")
    superuser = await make_user(db_async, superuser=True)
    user = await make_user(db_async)
    await make_employee(db_async, user=user, department_id=origin.id)
    role, _ = await make_role_with_permission(db_async, "cap.alert.approve")
    wide = await assign_role(
        db_async, user=user, role=role, scope=RoleAssignmentScope.ALL
    )
    local = await assign_role(
        db_async,
        user=user,
        role=role,
        scope=RoleAssignmentScope.DEPARTMENT,
        department_id=origin.id,
    )

    await service.update_employment_for_user(
        session=db_async,
        current_user=superuser,
        target_user_id=user.id,
        employment_update=EmploymentUpdate(
            department_id=origin.id, position="Senior Officer"
        ),
        console_guard=TRUSTED,
    )

    live = await _live_ids(db_async, user.id)
    assert wide.id in live
    assert local.id in live


async def test_department_admin_cannot_transfer_someone_with_organisation_wide_roles(
    db_async: AsyncSession,
) -> None:
    """#794: refused with 403, and the record and its roles are unchanged."""
    origin, destination = await _two_departments(db_async, "transfer_refuse")
    admin = await _hr_admin(
        db_async,
        scope=RoleAssignmentScope.DEPARTMENT,
        departments=[origin, destination],
    )
    user = await make_user(db_async)
    record = await make_employee(db_async, user=user, department_id=origin.id)
    role, _ = await make_role_with_permission(db_async, "cap.alert.approve")
    wide = await assign_role(
        db_async, user=user, role=role, scope=RoleAssignmentScope.ALL
    )
    local = await assign_role(
        db_async,
        user=user,
        role=role,
        scope=RoleAssignmentScope.DEPARTMENT,
        department_id=origin.id,
    )

    with pytest.raises(AuthorizationError) as raised:
        await _transfer(db_async, admin, user, destination)

    assert raised.value.status_code == 403
    assert "organisation-wide" in raised.value.message
    await db_async.refresh(record)
    assert record.department_id == origin.id
    live = await _live_ids(db_async, user.id)
    assert wide.id in live
    assert local.id in live


async def test_refused_transfer_also_leaves_a_status_change_unapplied(
    db_async: AsyncSession,
) -> None:
    origin, destination = await _two_departments(db_async, "transfer_refuse2")
    admin = await _hr_admin(
        db_async,
        scope=RoleAssignmentScope.DEPARTMENT,
        departments=[origin, destination],
    )
    user = await make_user(db_async)
    record = await make_employee(db_async, user=user, department_id=origin.id)
    role, _ = await make_role_with_permission(db_async, "cap.alert.approve")
    await assign_role(db_async, user=user, role=role, scope=RoleAssignmentScope.ALL)

    with pytest.raises(AuthorizationError):
        await _transfer(
            db_async, admin, user, destination, status=EmploymentStatus.TERMINATED
        )

    await db_async.refresh(record)
    assert record.status == EmploymentStatus.ACTIVE
    assert record.department_id == origin.id


async def test_organisation_wide_hr_admin_may_transfer_someone_with_organisation_wide_roles(
    db_async: AsyncSession,
) -> None:
    origin, destination = await _two_departments(db_async, "transfer_org_admin")
    admin = await _hr_admin(
        db_async, scope=RoleAssignmentScope.ALL, departments=[origin]
    )
    user = await make_user(db_async)
    await make_employee(db_async, user=user, department_id=origin.id)
    role, _ = await make_role_with_permission(db_async, "cap.alert.approve")
    wide = await assign_role(
        db_async, user=user, role=role, scope=RoleAssignmentScope.ALL
    )

    await _transfer(db_async, admin, user, destination)

    await db_async.refresh(wide)
    assert wide.effective_to is not None


async def test_department_admin_transfers_someone_without_organisation_wide_roles(
    db_async: AsyncSession,
) -> None:
    origin, destination = await _two_departments(db_async, "transfer_dept_ok")
    admin = await _hr_admin(
        db_async,
        scope=RoleAssignmentScope.DEPARTMENT,
        departments=[origin, destination],
    )
    user = await make_user(db_async)
    await make_employee(db_async, user=user, department_id=origin.id)
    role, _ = await make_role_with_permission(db_async, "cap.alert.approve")
    local = await assign_role(
        db_async,
        user=user,
        role=role,
        scope=RoleAssignmentScope.DEPARTMENT,
        department_id=origin.id,
    )
    own = await assign_role(db_async, user=user, role=role)
    baseline = await assign_role(db_async, user=user, role=await _staff_role(db_async))

    profile = await _transfer(db_async, admin, user, destination)

    live = await _live_ids(db_async, user.id)
    assert local.id not in live
    assert own.id not in live
    assert baseline.id in live
    assert profile.employment.department is not None
    assert profile.employment.department.id == destination.id


async def test_expired_organisation_wide_grant_does_not_block_a_department_transfer(
    db_async: AsyncSession,
) -> None:
    origin, destination = await _two_departments(db_async, "transfer_expired")
    admin = await _hr_admin(
        db_async,
        scope=RoleAssignmentScope.DEPARTMENT,
        departments=[origin, destination],
    )
    user = await make_user(db_async)
    await make_employee(db_async, user=user, department_id=origin.id)
    role, _ = await make_role_with_permission(db_async, "cap.alert.approve")
    expired = await assign_role(
        db_async, user=user, role=role, scope=RoleAssignmentScope.ALL
    )
    expired.effective_to = utc_now() - timedelta(days=1)
    db_async.add(expired)
    await db_async.commit()

    await _transfer(db_async, admin, user, destination)

    await db_async.refresh(expired)
    assert expired.effective_to is not None


async def test_transfer_leaves_roles_in_another_organisation_alone(
    db_async: AsyncSession,
) -> None:
    origin, destination = await _two_departments(db_async, "transfer_other_org")
    superuser = await make_user(db_async, superuser=True)
    other = await db_async.get(Organisation, "transfer_other_org_org")
    if other is None:
        db_async.add(
            Organisation(
                id="transfer_other_org_org", code="TRANSFERORG", name="Other employer"
            )
        )
        await db_async.commit()
    user = await make_user(db_async)
    await make_employee(db_async, user=user, department_id=origin.id)
    role, _ = await make_role_with_permission(db_async, "cap.alert.approve")
    elsewhere = await assign_role(
        db_async,
        user=user,
        role=role,
        scope=RoleAssignmentScope.ALL,
        organisation_id="transfer_other_org_org",
    )

    await _transfer(db_async, superuser, user, destination)

    assert elsewhere.id in await _live_ids(db_async, user.id)
    persisted = await db_async.scalar(
        select(UserRoleAssignment).where(UserRoleAssignment.id == elsewhere.id)
    )
    assert persisted is not None
    await db_async.refresh(persisted)
    assert persisted.effective_to is None


async def test_department_admin_transfer_with_no_roles_only_moves_the_record(
    db_async: AsyncSession,
) -> None:
    origin, destination = await _two_departments(db_async, "transfer_bare")
    admin = await _hr_admin(
        db_async,
        scope=RoleAssignmentScope.DEPARTMENT,
        departments=[origin, destination],
    )
    user = await make_user(db_async)
    await make_employee(db_async, user=user, department_id=origin.id)

    profile = await _transfer(db_async, admin, user, destination)

    assert profile.employment.department is not None
    assert profile.employment.department.id == destination.id
    assert await _live_ids(db_async, user.id) == set()


async def _grade_in(db: AsyncSession, department: Department) -> Grade:
    grade = Grade(
        id=f"{department.id}_staff",
        department_id=department.id,
        code="STAFF",
        label="Staff",
        rank=1,
    )
    db.add(grade)
    await db.commit()
    return grade


async def test_hr_setup_department_move_ends_roles_and_keeps_staff(
    db_async: AsyncSession,
) -> None:
    """#1055: moving someone in HR Setup > Staff ends their roles like the HR route."""
    origin, destination = await _two_departments(db_async, "setup_move")
    grade = await _grade_in(db_async, destination)
    superuser = await make_user(db_async, superuser=True)
    user = await make_user(db_async)
    await make_employee(db_async, user=user, department_id=origin.id)
    role, _ = await make_role_with_permission(db_async, "cap.alert.approve")
    wide = await assign_role(
        db_async, user=user, role=role, scope=RoleAssignmentScope.ALL
    )
    local = await assign_role(
        db_async,
        user=user,
        role=role,
        scope=RoleAssignmentScope.DEPARTMENT,
        department_id=origin.id,
    )
    own = await assign_role(db_async, user=user, role=role)
    baseline = await assign_role(db_async, user=user, role=await _staff_role(db_async))

    await baseline_service.save_staff(
        db_async,
        superuser,
        user.id,
        StaffInput(department_id=destination.id, grade_id=grade.id),
        console_guard=TRUSTED,
    )

    live = await _live_ids(db_async, user.id)
    assert {wide.id, local.id, own.id}.isdisjoint(live)
    assert baseline.id in live
    for grant in (wide, local, own):
        await db_async.refresh(grant)
        assert grant.effective_to is not None
    record = await db_async.scalar(
        select(EmploymentRecord).where(EmploymentRecord.user_id == user.id)
    )
    assert record is not None
    assert record.department_id == destination.id


async def test_hr_setup_save_in_the_same_department_ends_nothing(
    db_async: AsyncSession,
) -> None:
    origin, _ = await _two_departments(db_async, "setup_same")
    grade = await _grade_in(db_async, origin)
    superuser = await make_user(db_async, superuser=True)
    user = await make_user(db_async)
    await make_employee(db_async, user=user, department_id=origin.id)
    role, _ = await make_role_with_permission(db_async, "cap.alert.approve")
    local = await assign_role(
        db_async,
        user=user,
        role=role,
        scope=RoleAssignmentScope.DEPARTMENT,
        department_id=origin.id,
    )
    own = await assign_role(db_async, user=user, role=role)

    await baseline_service.save_staff(
        db_async,
        superuser,
        user.id,
        StaffInput(department_id=origin.id, grade_id=grade.id),
        console_guard=TRUSTED,
    )

    live = await _live_ids(db_async, user.id)
    assert local.id in live
    assert own.id in live


async def test_hr_setup_first_placement_ends_nothing(db_async: AsyncSession) -> None:
    """A person with no employment record yet is placed, not transferred."""
    origin, _ = await _two_departments(db_async, "setup_first")
    grade = await _grade_in(db_async, origin)
    superuser = await make_user(db_async, superuser=True)
    user = await make_user(db_async)
    role, _ = await make_role_with_permission(db_async, "cap.alert.approve")
    own = await assign_role(db_async, user=user, role=role)

    await baseline_service.save_staff(
        db_async,
        superuser,
        user.id,
        StaffInput(department_id=origin.id, grade_id=grade.id),
        console_guard=TRUSTED,
    )

    assert own.id in await _live_ids(db_async, user.id)


async def _status_update(
    db: AsyncSession, actor: User, user: User, status: EmploymentStatus
):
    return await service.update_employment_for_user(
        session=db,
        current_user=actor,
        target_user_id=user.id,
        employment_update=EmploymentUpdate(status=status),
        console_guard=TRUSTED,
    )


@pytest.mark.parametrize(
    ("start", "target"),
    [
        (EmploymentStatus.ACTIVE, EmploymentStatus.INACTIVE),
        (EmploymentStatus.INACTIVE, EmploymentStatus.ACTIVE),
    ],
)
async def test_department_admin_cannot_change_status_of_organisation_wide_holder(
    db_async: AsyncSession, start: EmploymentStatus, target: EmploymentStatus
) -> None:
    """#3352: INACTIVE and reinstatement are refused like a transfer; nothing changes."""
    origin, _ = await _two_departments(db_async, f"status_refuse_{target.value}")
    admin = await _hr_admin(
        db_async, scope=RoleAssignmentScope.DEPARTMENT, departments=[origin]
    )
    user = await make_user(db_async)
    record = await make_employee(db_async, user=user, department_id=origin.id)
    record.status = start
    db_async.add(record)
    await db_async.commit()
    role, _ = await make_role_with_permission(db_async, "cap.alert.approve")
    wide = await assign_role(
        db_async, user=user, role=role, scope=RoleAssignmentScope.ALL
    )

    with pytest.raises(AuthorizationError) as raised:
        await _status_update(db_async, admin, user, target)

    assert raised.value.status_code == 403
    assert "organisation-wide" in raised.value.message
    await db_async.refresh(record)
    await db_async.refresh(wide)
    assert record.status == start
    assert wide.effective_to is None


async def test_organisation_wide_admin_and_superuser_may_change_status(
    db_async: AsyncSession,
) -> None:
    origin, _ = await _two_departments(db_async, "status_allowed")
    admin = await _hr_admin(
        db_async, scope=RoleAssignmentScope.ALL, departments=[origin]
    )
    user = await make_user(db_async)
    record = await make_employee(db_async, user=user, department_id=origin.id)
    role, _ = await make_role_with_permission(db_async, "cap.alert.approve")
    await assign_role(db_async, user=user, role=role, scope=RoleAssignmentScope.ALL)

    await _status_update(db_async, admin, user, EmploymentStatus.INACTIVE)
    await db_async.refresh(record)
    assert record.status == EmploymentStatus.INACTIVE

    superuser = await make_user(db_async, superuser=True)
    await _status_update(db_async, superuser, user, EmploymentStatus.ACTIVE)
    await db_async.refresh(record)
    assert record.status == EmploymentStatus.ACTIVE


async def test_department_admin_changes_status_without_organisation_wide_roles(
    db_async: AsyncSession,
) -> None:
    origin, _ = await _two_departments(db_async, "status_dept_ok")
    admin = await _hr_admin(
        db_async, scope=RoleAssignmentScope.DEPARTMENT, departments=[origin]
    )
    user = await make_user(db_async)
    record = await make_employee(db_async, user=user, department_id=origin.id)

    await _status_update(db_async, admin, user, EmploymentStatus.INACTIVE)

    await db_async.refresh(record)
    assert record.status == EmploymentStatus.INACTIVE


@pytest.mark.parametrize(
    ("start", "target"),
    [
        (EmploymentStatus.ACTIVE, EmploymentStatus.INACTIVE),
        (EmploymentStatus.ACTIVE, EmploymentStatus.TERMINATED),
        (EmploymentStatus.INACTIVE, EmploymentStatus.ACTIVE),
    ],
)
async def test_department_admin_cannot_pause_or_restore_global_role_links(
    db_async: AsyncSession, start: EmploymentStatus, target: EmploymentStatus
) -> None:
    """#3627: a plain global user_role link is organisation-wide too; refused, unchanged."""
    origin, _ = await _two_departments(
        db_async, f"status_link_{start.value}_{target.value}"
    )
    admin = await _hr_admin(
        db_async, scope=RoleAssignmentScope.DEPARTMENT, departments=[origin]
    )
    user = await make_user(db_async)
    record = await make_employee(db_async, user=user, department_id=origin.id)
    record.status = start
    db_async.add(record)
    role, _ = await make_role_with_permission(db_async, "cap.alert.approve")
    db_async.add(UserRoleLink(user_id=user.id, role_id=role.id))
    await db_async.commit()

    with pytest.raises(AuthorizationError) as raised:
        await _status_update(db_async, admin, user, target)

    assert raised.value.status_code == 403
    assert "organisation-wide" in raised.value.message
    await db_async.refresh(record)
    assert record.status == start


async def test_organisation_wide_admin_may_change_status_of_global_link_holder(
    db_async: AsyncSession,
) -> None:
    origin, _ = await _two_departments(db_async, "status_link_allowed")
    admin = await _hr_admin(
        db_async, scope=RoleAssignmentScope.ALL, departments=[origin]
    )
    user = await make_user(db_async)
    record = await make_employee(db_async, user=user, department_id=origin.id)
    role, _ = await make_role_with_permission(db_async, "cap.alert.approve")
    db_async.add(UserRoleLink(user_id=user.id, role_id=role.id))
    await db_async.commit()

    await _status_update(db_async, admin, user, EmploymentStatus.INACTIVE)

    await db_async.refresh(record)
    assert record.status == EmploymentStatus.INACTIVE


async def test_department_admin_may_move_between_non_live_statuses_with_links(
    db_async: AsyncSession,
) -> None:
    """INACTIVE to TERMINATED changes nothing the links see, so it is not refused."""
    origin, _ = await _two_departments(db_async, "status_link_nonlive")
    admin = await _hr_admin(
        db_async, scope=RoleAssignmentScope.DEPARTMENT, departments=[origin]
    )
    user = await make_user(db_async)
    record = await make_employee(db_async, user=user, department_id=origin.id)
    record.status = EmploymentStatus.INACTIVE
    db_async.add(record)
    role, _ = await make_role_with_permission(db_async, "cap.alert.approve")
    db_async.add(UserRoleLink(user_id=user.id, role_id=role.id))
    await db_async.commit()

    await _status_update(db_async, admin, user, EmploymentStatus.TERMINATED)

    await db_async.refresh(record)
    assert record.status == EmploymentStatus.TERMINATED


async def _link_holder(db: AsyncSession, prefix: str, status=EmploymentStatus.ACTIVE):
    origin, _ = await _two_departments(db, prefix)
    user = await make_user(db)
    record = await make_employee(db, user=user, department_id=origin.id)
    record.status = status
    role, _ = await make_role_with_permission(db, "cap.alert.approve")
    db.add(record)
    db.add(UserRoleLink(user_id=user.id, role_id=role.id))
    await db.commit()
    return origin, user, record


async def _dept_admin(db: AsyncSession, origin: Department) -> User:
    return await _hr_admin(
        db, scope=RoleAssignmentScope.DEPARTMENT, departments=[origin]
    )


async def _end_update(db: AsyncSession, actor: User, user: User, **fields):
    return await service.update_employment_for_user(
        session=db,
        current_user=actor,
        target_user_id=user.id,
        employment_update=EmploymentUpdate(**fields),
        console_guard=TRUSTED,
    )


@pytest.mark.parametrize("offset_days", [-1, 30])
async def test_department_admin_cannot_set_end_date_for_global_link_holder(
    db_async: AsyncSession, offset_days: int
) -> None:
    from src.utils.timezones import local_today

    origin, user, record = await _link_holder(db_async, f"endlink_set_{offset_days}")
    admin = await _dept_admin(db_async, origin)
    with pytest.raises(AuthorizationError):
        await _end_update(
            db_async,
            admin,
            user,
            end_date=local_today() + timedelta(days=offset_days),
        )
    await db_async.refresh(record)
    assert record.end_date is None


async def test_department_admin_cannot_clear_end_date_for_global_link_holder(
    db_async: AsyncSession,
) -> None:
    from src.utils.timezones import local_today

    origin, user, record = await _link_holder(db_async, "endlink_clear")
    record.end_date = local_today() - timedelta(days=1)
    db_async.add(record)
    await db_async.commit()
    admin = await _dept_admin(db_async, origin)
    with pytest.raises(AuthorizationError):
        await _end_update(db_async, admin, user, end_date=None)
    await db_async.refresh(record)
    assert record.end_date is not None


async def test_status_and_end_date_together_refused_for_global_link_holder(
    db_async: AsyncSession,
) -> None:
    from src.utils.timezones import local_today

    origin, user, record = await _link_holder(db_async, "endlink_both")
    admin = await _dept_admin(db_async, origin)
    with pytest.raises(AuthorizationError):
        await _end_update(
            db_async,
            admin,
            user,
            status=EmploymentStatus.INACTIVE,
            end_date=local_today() + timedelta(days=5),
        )
    await db_async.refresh(record)
    assert record.status == EmploymentStatus.ACTIVE
    assert record.end_date is None


async def test_active_record_with_past_end_date_cannot_go_inactive_via_dept_admin(
    db_async: AsyncSession,
) -> None:
    from src.utils.timezones import local_today

    origin, user, record = await _link_holder(db_async, "endlink_past_active")
    record.end_date = local_today() - timedelta(days=1)
    db_async.add(record)
    await db_async.commit()
    admin = await _dept_admin(db_async, origin)
    with pytest.raises(AuthorizationError):
        await _status_update(db_async, admin, user, EmploymentStatus.INACTIVE)


async def test_organisation_wide_admin_may_set_end_date_for_global_link_holder(
    db_async: AsyncSession,
) -> None:
    from src.utils.timezones import local_today

    origin, user, record = await _link_holder(db_async, "endlink_orgwide")
    admin = await _hr_admin(
        db_async, scope=RoleAssignmentScope.ALL, departments=[origin]
    )
    await _end_update(db_async, admin, user, end_date=local_today() + timedelta(days=5))
    await db_async.refresh(record)
    assert record.end_date == local_today() + timedelta(days=5)
