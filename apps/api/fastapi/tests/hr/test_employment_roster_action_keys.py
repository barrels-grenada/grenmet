"""Transfer, end, publish and close have their own keys (#3424, D3 and D4).

The broad keys ``hr.employment.manage`` and ``roster.manage`` stay for editing; the
four actions need their own key too. Default roles holding a broad key hold the
split keys, and migration ``hremploymentrostersplits20261217`` copies existing roles.
"""

from datetime import date

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import RoleAssignmentScope
from src.auth.permissions import (
    DEFAULT_ROLES,
    EMPLOYMENT_SPLIT_KEYS,
    LATE_BUNDLE_KEYS,
    ROSTER_SPLIT_KEYS,
)
from src.baseline.console_guard import TRUSTED
from src.exceptions import AppException
from src.hr import service
from src.hr.models import EmploymentStatus
from src.hr.roster import service as roster_service
from src.hr.roster.models import RosterPeriodStatus
from src.hr.roster.schemas import RosterPeriodCreate
from src.hr.schemas import EmploymentUpdate
from tests.factories import (
    assign_role,
    make_department,
    make_employee,
    make_role_with_permission,
    make_user,
)

FAR_FUTURE = date(2099, 1, 1)
BROAD = {
    "hr.employment.manage": EMPLOYMENT_SPLIT_KEYS,
    "roster.manage": ROSTER_SPLIT_KEYS,
}


def _bundle_keys() -> dict[str, set[str]]:
    keys = {name: set(bundle) for name, (_d, bundle) in DEFAULT_ROLES.items()}
    for role_name, key in LATE_BUNDLE_KEYS:
        keys[role_name].add(key)
    return keys


@pytest.mark.parametrize("broad", sorted(BROAD))
def test_every_default_role_holding_the_broad_key_holds_its_split_keys(
    broad: str,
) -> None:
    holders = {n: k for n, k in _bundle_keys().items() if broad in k}
    assert "hr-admin" in holders
    for name, keys in holders.items():
        assert set(BROAD[broad]) <= keys, name


@pytest.mark.parametrize("broad", sorted(BROAD))
def test_no_default_role_holds_a_split_key_without_the_broad_key(broad: str) -> None:
    for name, keys in _bundle_keys().items():
        if keys & set(BROAD[broad]):
            assert broad in keys, name


async def _manager(db: AsyncSession, department_id: str, *keys: str):
    manager = await make_user(db)
    await make_employee(db, user=manager, department_id=department_id)
    role, _ = await make_role_with_permission(db, *keys)
    await assign_role(
        db,
        user=manager,
        role=role,
        scope=RoleAssignmentScope.DEPARTMENT,
        department_id=department_id,
    )
    return manager


async def _update(db: AsyncSession, actor, user, **fields):
    return await service.update_employment_for_user(
        session=db,
        current_user=actor,
        target_user_id=user.id,
        employment_update=EmploymentUpdate.model_validate(fields),
        console_guard=TRUSTED,
    )


async def test_ending_needs_the_end_key(db_async: AsyncSession) -> None:
    department = await make_department(db_async, "act_keys_end")
    person = await make_user(db_async)
    record = await make_employee(db_async, user=person, department_id=department.id)
    editor = await _manager(db_async, department.id, "hr.employment.manage")

    for fields in (
        {"end_date": FAR_FUTURE},
        {"status": EmploymentStatus.INACTIVE},
    ):
        with pytest.raises(AppException) as refused:
            await _update(db_async, editor, person, **fields)
        assert refused.value.status_code == 403
    await db_async.refresh(record)
    assert record.end_date is None
    assert record.status == EmploymentStatus.ACTIVE

    ender = await _manager(
        db_async, department.id, "hr.employment.manage", "hr.employment.end"
    )
    await _update(db_async, ender, person, end_date=FAR_FUTURE)
    await db_async.refresh(record)
    assert record.end_date is not None


async def test_editing_other_fields_needs_neither_split_key(
    db_async: AsyncSession,
) -> None:
    department = await make_department(db_async, "act_keys_edit")
    person = await make_user(db_async)
    await make_employee(db_async, user=person, department_id=department.id)
    editor = await _manager(db_async, department.id, "hr.employment.manage")

    await _update(db_async, editor, person, job_title="Officer")


async def test_transfer_needs_the_transfer_key(db_async: AsyncSession) -> None:
    origin = await make_department(db_async, "act_keys_from")
    destination = await make_department(db_async, "act_keys_to")
    person = await make_user(db_async)
    record = await make_employee(db_async, user=person, department_id=origin.id)
    editor = await _manager(db_async, origin.id, "hr.employment.manage")

    with pytest.raises(AppException) as refused:
        await _update(db_async, editor, person, department_id=destination.id)
    assert refused.value.status_code == 403
    await db_async.refresh(record)
    assert record.department_id == origin.id


async def _period(db: AsyncSession, actor, department_id: str):
    return await roster_service.create_roster_period(
        session=db,
        current_user=actor,
        period_in=RosterPeriodCreate(
            department_id=department_id,
            period_start=date(2026, 7, 1),
            period_end=date(2026, 7, 31),
        ),
    )


async def test_publish_and_close_need_their_own_keys(db_async: AsyncSession) -> None:
    department = await make_department(db_async, "act_keys_roster")
    editor = await _manager(db_async, department.id, "roster.manage")
    period = await _period(db_async, editor, department.id)

    with pytest.raises(AppException) as refused:
        await roster_service.publish_roster_period(
            session=db_async, current_user=editor, period_id=period.id
        )
    assert refused.value.status_code == 403
    await db_async.refresh(period)
    assert period.status == RosterPeriodStatus.DRAFT

    publisher = await _manager(
        db_async, department.id, "roster.manage", "roster.period.publish"
    )
    await roster_service.publish_roster_period(
        session=db_async, current_user=publisher, period_id=period.id
    )
    await db_async.refresh(period)
    assert period.status == RosterPeriodStatus.PUBLISHED

    with pytest.raises(AppException) as refused:
        await roster_service.close_roster_period(
            session=db_async, current_user=publisher, period_id=period.id
        )
    assert refused.value.status_code == 403

    closer = await _manager(
        db_async, department.id, "roster.manage", "roster.period.close"
    )
    await roster_service.close_roster_period(
        session=db_async, current_user=closer, period_id=period.id
    )
    await db_async.refresh(period)
    assert period.status == RosterPeriodStatus.CLOSED
