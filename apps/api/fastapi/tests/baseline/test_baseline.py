import json
from pathlib import Path

import pytest
from fastapi.concurrency import run_in_threadpool
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from src.auth.models import Role, User, UserRoleAssignment
from src.auth.permissions import seed_permissions_and_roles_async
from src.baseline.console_guard import TRUSTED
from src.baseline.seed import seed_baseline
from src.database import engine
from src.staff.models import StaffCredential

PROFILE = Path(__file__).resolve().parents[5] / "scripts/gms-roster/profiles/gms.json"


def seed(apply):
    with Session(engine) as session:
        result = seed_baseline(session, json.loads(PROFILE.read_text()), apply=apply)
        session.commit() if apply else session.rollback()
        return result


@pytest.mark.asyncio
async def test_preview_creates_nothing_and_repeat_preserves_online_edits(db_async):
    await seed_permissions_and_roles_async(db_async)
    assert (await run_in_threadpool(seed, False))["status"] == "preview"
    assert not (await db_async.execute(select(StaffCredential))).scalars().all()
    assert (await run_in_threadpool(seed, True))["status"] == "initialised"
    credentials = (await db_async.execute(select(StaffCredential))).scalars().all()
    assert len(credentials) == 21
    user = (
        (await db_async.execute(select(User).where(User.username == "ewhint")))
        .scalars()
        .one()
    )
    assert user.is_superuser
    assert not user.is_active
    assert user.password_setup_pending
    number = (await db_async.get(StaffCredential, user.id)).number
    user.first_name = "Online edit"
    db_async.add(user)
    assignment = (
        (
            await db_async.execute(
                select(UserRoleAssignment).where(UserRoleAssignment.user_id == user.id)
            )
        )
        .scalars()
        .first()
    )
    await db_async.delete(assignment)
    await db_async.commit()
    assert (await run_in_threadpool(seed, True))["status"] == "already_initialised"
    await db_async.refresh(user)
    assert user.first_name == "Online edit"
    assert (await db_async.get(StaffCredential, user.id)).number == number
    assert await db_async.get(UserRoleAssignment, assignment.id) is None


@pytest.mark.asyncio
async def test_permission_seed_preserves_removed_permissions_and_deleted_role(db_async):
    await seed_permissions_and_roles_async(db_async)
    from sqlalchemy.orm import selectinload

    role = (
        (
            await db_async.execute(
                select(Role)
                .where(Role.name == "cap-publisher")
                .options(selectinload(Role.permissions))
            )
        )
        .scalars()
        .one()
    )
    role.permissions.clear()
    await db_async.commit()
    await seed_permissions_and_roles_async(db_async)
    await db_async.refresh(role, ["permissions"])
    assert role.permissions == []
    await db_async.delete(role)
    await db_async.commit()
    await seed_permissions_and_roles_async(db_async)
    assert (
        await db_async.execute(select(Role).where(Role.name == "cap-publisher"))
    ).scalars().first() is None


@pytest.mark.asyncio
async def test_pending_staff_grade_edit_updates_profile_source_and_preserves_login(
    db_async,
):
    from src.baseline import service
    from src.baseline.schemas import StaffInput
    from src.hr.models import Grade
    from src.staff import service as staff_service

    await seed_permissions_and_roles_async(db_async)
    await run_in_threadpool(seed, True)
    user = (
        (await db_async.execute(select(User).where(User.username == "ewhint")))
        .scalars()
        .one()
    )
    user.is_active = True
    user.email_verification_required = False
    db_async.add(user)
    await db_async.commit()
    employment = await staff_service.employment_for(db_async, user.id)
    original_grade = employment.grade_id
    grade = (
        (await db_async.execute(select(Grade).where(Grade.id != original_grade)))
        .scalars()
        .first()
    )
    await service.save_staff(
        db_async,
        user,
        user.id,
        StaffInput(
            department_id=grade.department_id, grade_id=grade.id, mailbox_ready=True
        ),
        console_guard=TRUSTED,
    )
    await db_async.refresh(employment)
    assert employment.grade_id == grade.id
    assert employment.employee_number is None
    assert user.is_active
    assert not user.email_verification_required
    staff = next(
        row for row in await service.list_staff(db_async) if row.user_id == user.id
    )
    assert staff.grade_id == grade.id
    assert not staff.employment_ready
    assert staff.status == "draft"
    assert (await service.card_for(db_async, user)).grade == grade.label


@pytest.mark.asyncio
async def test_seed_reuses_existing_department_identity(db_async):
    from src.hr.models import Department, Grade

    await seed_permissions_and_roles_async(db_async)
    db_async.add(
        Department(
            organisation_id="gaa",
            code="meteorological_department",
            id="meteorological_department",
            name="Meteorological Department",
        )
    )
    await db_async.commit()
    await run_in_threadpool(seed, True)
    assert await db_async.get(Department, "gms") is None
    grade = await db_async.get(Grade, "GMS_MANAGER")
    assert grade.department_id == "meteorological_department"


@pytest.mark.asyncio
async def test_seed_rejects_conflicting_existing_employment_before_writes(db_async):
    from src.hr.models import Department, EmploymentRecord

    await seed_permissions_and_roles_async(db_async)
    db_async.add(
        Department(
            organisation_id="gaa",
            code="gms",
            id="gms",
            name="Meteorological Department",
        )
    )
    user = User(
        username="ewhint",
        email="ewhint@weather.gd",
        first_name="Existing",
        last_name="Administrator",
        hashed_password="unused",
        is_superuser=True,
    )
    db_async.add(user)
    await db_async.flush()
    db_async.add(
        EmploymentRecord(
            organisation_id="gaa", user_id=user.id, department_id="gms", grade_id=None
        )
    )
    await db_async.commit()
    for apply in (False, True):
        with pytest.raises(ValueError, match="Employment conflict"):
            await run_in_threadpool(seed, apply)
    assert not (await db_async.execute(select(StaffCredential))).scalars().all()


def seed_profile(profile, apply):
    with Session(engine) as session:
        result = seed_baseline(session, profile, apply=apply)
        session.commit() if apply else session.rollback()
        return result


@pytest.mark.asyncio
async def test_roster_usernames_are_stored_trimmed(db_async):
    # The database refuses a username with outer whitespace (#2693), so the seed
    # stores the same form every other create path stores.
    await seed_permissions_and_roles_async(db_async)
    profile = json.loads(PROFILE.read_text())
    for person in profile["people"]:
        person["username"] = f"  {person['username']}\t"

    result = await run_in_threadpool(seed_profile, profile, True)

    assert result["status"] == "initialised"
    rows = (await db_async.execute(select(User.username, User.email))).all()
    names = {row.username for row in rows}
    assert "ewhint" in names
    assert all(name == name.strip() for name in names)
    assert "ewhint@weather.gd" in {row.email for row in rows}
    assert len((await db_async.execute(select(StaffCredential))).scalars().all()) == 21


@pytest.mark.asyncio
async def test_an_existing_account_in_other_letter_case_is_not_a_conflict(db_async):
    # An account from before the username rules can hold capitals. The seed stores
    # lower-case names (#2693) and must still recognise that account as its own.
    await seed_permissions_and_roles_async(db_async)
    profile = json.loads(PROFILE.read_text())
    person = next(p for p in profile["people"] if p["username"] != "ewhint")
    lower = person["username"]
    legacy = lower.capitalize()
    assert legacy != lower
    person["username"] = legacy
    existing = User(
        username=legacy,
        email=f"{legacy}@weather.gd",
        first_name="Existing",
        last_name="Person",
        hashed_password="unused",
    )
    db_async.add(existing)
    await db_async.commit()
    existing_id = existing.id

    preview = await run_in_threadpool(seed_profile, profile, False)
    applied = await run_in_threadpool(seed_profile, profile, True)

    assert preview["status"] == "preview"
    assert applied["status"] == "initialised"
    same_name = (
        await db_async.execute(
            select(User.id, User.username).where(func.lower(User.username) == lower)
        )
    ).all()
    # Still one account, under the name it had: nothing was duplicated or renamed.
    assert [tuple(row) for row in same_name] == [(existing_id, legacy)]
    assert await db_async.get(StaffCredential, existing_id) is not None
    assert len((await db_async.execute(select(StaffCredential))).scalars().all()) == 21
