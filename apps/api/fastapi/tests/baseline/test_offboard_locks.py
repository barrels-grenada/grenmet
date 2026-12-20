"""Offboarding lock behaviour (#3443): the existence and organisation check runs
before any superuser lock, and concurrent offboarding or account edits serialise on
the one global order (active superusers in id order, then the account row)."""

import asyncio
import uuid

import pyotp
import pytest
from cryptography.fernet import Fernet
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.auth import service, superuser_invitation, totp
from src.auth.config import auth_settings
from src.auth.exceptions import LastSuperuserError
from src.auth.models import RoleAssignmentScope, User
from src.auth.schemas import UserUpdate
from src.baseline import service as baseline_service
from src.baseline.console_guard import TRUSTED
from src.database import async_session_factory
from src.exceptions import AppException
from src.hr.models import Department, Grade, Organisation
from src.staff.models import EmploymentRecord, EmploymentStatus, StaffCredential
from src.utils.datetime import utc_now
from tests.factories import (
    assign_role,
    make_department,
    make_role_with_permission,
    make_user,
)
from tests.utils.lock_waits import wait_until_blocked

pytestmark = pytest.mark.asyncio

DEPT = "dept_offboard_locks"
GRADE = "GRADE_OFFBOARD_LOCKS"
FOREIGN_ORG = "org_offboard_foreign"
FOREIGN_DEPT = "dept_offboard_foreign"
FOREIGN_GRADE = "GRADE_OFFBOARD_FOREIGN"


@pytest.fixture(autouse=True)
def encryption(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        auth_settings, "AUTH_TOTP_ENCRYPTION_KEYS", [Fernet.generate_key().decode()]
    )
    monkeypatch.setattr(auth_settings, "AUTH_PRIVILEGED_MFA_MODE", "disabled")


async def _staff_superuser(db: AsyncSession) -> tuple[User, str]:
    """An active superuser with a staff credential, an authenticator and a two-step
    session. Returns the user and the access token of that session."""
    await make_department(db, DEPT)
    if not await db.get(Grade, GRADE):
        db.add(Grade(id=GRADE, department_id=DEPT, code="OL", label="Officer", rank=1))
    user = await make_user(db, superuser=True)
    user.totp_enabled = True
    user.totp_secret = totp.encrypt_secret(pyotp.random_base32())
    db.add(user)
    db.add(
        StaffCredential(
            user_id=user.id,
            department_id=DEPT,
            grade_id=GRADE,
            number=f"OL-{uuid.uuid4().hex[:8]}",
        )
    )
    await db.commit()
    stored, _ = await service.create_session(
        session=db,
        user=user,
        client_type="web",
        app_name="auth",
        mfa_verified_at=utc_now(),
    )
    token, _ = service.issue_access_token_for_user(
        user=user,
        expires_delta=service.get_session_access_token_expires_delta(),
        db_session=stored,
    )
    return user, token


async def _keep_only(db: AsyncSession, keep: list[uuid.UUID]) -> None:
    await db.execute(
        update(User)
        .where(User.is_superuser.is_(True), User.id.not_in(keep))
        .values(is_active=False)
    )
    await db.commit()


async def _active_superusers(db: AsyncSession) -> set[uuid.UUID]:
    rows = await db.scalars(
        select(User.id).where(User.is_superuser.is_(True), User.is_active.is_(True))
    )
    return set(rows.all())


async def _offboard(actor_id: uuid.UUID, target_id: uuid.UUID, token: str) -> str:
    async with async_session_factory() as session:
        actor = await session.get(User, actor_id)
        assert actor is not None
        try:
            await baseline_service.offboard(
                session, actor, target_id, token=token, console_guard=TRUSTED
            )
        except AppException:
            await session.rollback()
            return "refused"
        return "done"


async def _deactivate(user_id: uuid.UUID) -> str:
    async with async_session_factory() as session:
        row = await session.get(User, user_id)
        assert row is not None
        try:
            await service.update_user(
                session=session, db_user=row, user_in=UserUpdate(is_active=False)
            )
        except AppException, LastSuperuserError:
            await session.rollback()
            return "refused"
        return "done"


async def test_unknown_account_is_refused_before_any_superuser_lock(
    db_async: AsyncSession,
) -> None:
    """A missing account is a 404 without waiting on the superuser locks, which
    another change holds here."""
    admin = await make_user(db_async)
    role, _ = await make_role_with_permission(
        db_async, "hr.setup.manage", "hr.staff.offboard"
    )
    await assign_role(
        db_async,
        user=admin,
        role=role,
        scope=RoleAssignmentScope.ALL,
        organisation_id="gaa",
    )
    async with async_session_factory() as holder:
        await superuser_invitation.lock_active_superusers(holder)
        async with async_session_factory() as session:
            actor = await session.get(User, admin.id)
            assert actor is not None
            with pytest.raises(AppException) as raised:
                await asyncio.wait_for(
                    baseline_service.offboard(
                        session,
                        actor,
                        uuid.uuid4(),
                        token="unused",
                        console_guard=TRUSTED,
                    ),
                    5,
                )
        assert raised.value.status_code == 404
        await holder.rollback()


async def test_two_offboardings_at_once_leave_one_superuser(
    db_async: AsyncSession,
) -> None:
    first, first_token = await _staff_superuser(db_async)
    second, second_token = await _staff_superuser(db_async)
    await _keep_only(db_async, [first.id, second.id])

    outcomes = await asyncio.wait_for(
        asyncio.gather(
            _offboard(first.id, second.id, first_token),
            _offboard(second.id, first.id, second_token),
        ),
        30,
    )

    assert sorted(outcomes) == ["done", "refused"]
    assert len(await _active_superusers(db_async)) == 1


async def test_offboarding_against_update_user_leaves_one_superuser(
    db_async: AsyncSession,
) -> None:
    admin, admin_token = await _staff_superuser(db_async)
    target, _ = await _staff_superuser(db_async)
    await _keep_only(db_async, [admin.id, target.id])

    outcomes = await asyncio.wait_for(
        asyncio.gather(
            _offboard(admin.id, target.id, admin_token), _deactivate(admin.id)
        ),
        30,
    )

    assert sorted(outcomes) == ["done", "refused"]
    assert len(await _active_superusers(db_async)) == 1


async def test_offboard_uses_employment_changed_while_it_waited(
    db_async: AsyncSession,
) -> None:
    """HR reinstates a terminated person while an offboarding waits on the lock. The
    offboarding must decide on the reinstated record, end it again once, and leave the
    account and the employment consistent."""
    admin, admin_token = await _staff_superuser(db_async)
    target, _ = await _staff_superuser(db_async)
    target_id = target.id
    target.is_superuser = False
    db_async.add(target)
    await db_async.commit()
    department = await db_async.get(Department, DEPT)
    assert department is not None
    db_async.add(
        EmploymentRecord(
            user_id=target_id,
            department_id=DEPT,
            organisation_id=department.organisation_id,
            status=EmploymentStatus.TERMINATED,
        )
    )
    await db_async.commit()

    async with async_session_factory() as hr:
        # HR holds the account row, as its employment PATCH does, and reinstates.
        await hr.execute(select(User.id).where(User.id == target_id).with_for_update())
        record = (
            await hr.scalars(
                select(EmploymentRecord).where(EmploymentRecord.user_id == target_id)
            )
        ).one()
        task = asyncio.create_task(_offboard(admin.id, target_id, admin_token))
        await wait_until_blocked()
        assert not task.done()
        record.status = EmploymentStatus.ACTIVE
        hr.add(record)
        await hr.commit()
        assert await asyncio.wait_for(task, 20) == "done"

    db_async.expire_all()
    final = (
        await db_async.scalars(
            select(EmploymentRecord).where(EmploymentRecord.user_id == target_id)
        )
    ).one()
    assert final.status == EmploymentStatus.TERMINATED
    assert (await db_async.get(User, target_id)).is_active is False
    audits = await db_async.scalar(
        select(func.count())
        .select_from(AuditEntry)
        .where(
            AuditEntry.entity_type == "setup",
            AuditEntry.entity_id == str(target_id),
            AuditEntry.record_type == "staff.offboard",
        )
    )
    assert audits == 1


async def test_out_of_scope_account_is_refused_before_any_superuser_lock(
    db_async: AsyncSession,
) -> None:
    """Staff of another organisation get the 404 without waiting on the locks."""
    if not await db_async.get(Organisation, FOREIGN_ORG):
        db_async.add(Organisation(id=FOREIGN_ORG, code=FOREIGN_ORG, name="Foreign"))
        await db_async.flush()
    await make_department(db_async, FOREIGN_DEPT, organisation_id=FOREIGN_ORG)
    if not await db_async.get(Grade, FOREIGN_GRADE):
        db_async.add(
            Grade(
                id=FOREIGN_GRADE,
                department_id=FOREIGN_DEPT,
                code="FO",
                label="Foreign",
                rank=1,
            )
        )
    admin = await make_user(db_async)
    role, _ = await make_role_with_permission(
        db_async, "hr.setup.manage", "hr.staff.offboard"
    )
    await assign_role(
        db_async,
        user=admin,
        role=role,
        scope=RoleAssignmentScope.ALL,
        organisation_id="gaa",
    )
    foreign = await make_user(db_async)
    db_async.add(
        StaffCredential(
            user_id=foreign.id,
            department_id=FOREIGN_DEPT,
            grade_id=FOREIGN_GRADE,
            number=f"FO-{uuid.uuid4().hex[:8]}",
        )
    )
    await db_async.commit()
    async with async_session_factory() as holder:
        await superuser_invitation.lock_active_superusers(holder)
        async with async_session_factory() as session:
            actor = await session.get(User, admin.id)
            assert actor is not None
            with pytest.raises(AppException) as raised:
                await asyncio.wait_for(
                    baseline_service.offboard(
                        session,
                        actor,
                        foreign.id,
                        token="unused",
                        console_guard=TRUSTED,
                    ),
                    5,
                )
        assert raised.value.status_code == 404
        await holder.rollback()
