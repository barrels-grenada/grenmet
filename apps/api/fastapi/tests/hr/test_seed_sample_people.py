"""The sample people, rosters and HR forms: their own department, and nobody is told."""

from collections import Counter
from datetime import date, timedelta

import pytest
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from scripts import seed_sample
from scripts.sample_data import common, people
from src.auth.models import User, UserRoleAssignment
from src.auth.permissions import seed_permissions_and_roles
from src.hr.absentee.models import AbsenteeReport
from src.hr.dailystatus.models import StatusReport
from src.hr.leave.models import LeaveRequest
from src.hr.models import RequestStatus
from src.hr.roster.models import (
    RosterAssignment,
    RosterPeriod,
    RosterPeriodStatus,
    ShiftCatalog,
    ShiftCategory,
)
from src.hr.training.models import TrainingRecord
from src.notifications import service as notification_service
from src.notifications.models import Notification, OutboundEmail
from src.outbox import Outbox
from src.staff.models import Department, EmploymentRecord
from tests.factories import make_department, make_ready_staff, make_user

ROWS = (
    User,
    EmploymentRecord,
    RosterPeriod,
    RosterAssignment,
    LeaveRequest,
    AbsenteeReport,
    StatusReport,
    TrainingRecord,
)


@pytest.fixture(autouse=True)
async def catalogues(db_async: AsyncSession) -> None:
    """The roles and shift types, which every environment has once it has started."""
    await db_async.run_sync(seed_permissions_and_roles)
    for code, label, start, end in (
        ("M", "Morning", "05:30", "14:00"),
        ("E", "Evening", "14:00", "22:30"),
        ("N", "Night", "22:30", "06:00"),
        ("O", "Off Duty", None, None),
    ):
        db_async.add(
            ShiftCatalog(
                code=code,
                label=label,
                category=ShiftCategory.WORK if start else ShiftCategory.OFF,
                start_time=start,
                end_time=end,
                ends_next_day=code == "N",
                break_minutes=30 if code in ("M", "E") else 0,
                counts_as_work_hours=start is not None,
            )
        )
    await db_async.commit()


async def load(db: AsyncSession) -> common.SeedResult:
    result = common.SeedResult()
    common.forbid_outgoing(db)
    await people.seed(db, result)
    return result


async def counts(db: AsyncSession, models: tuple[type, ...] = ROWS) -> dict[str, int]:
    return {
        model.__name__: await db.scalar(select(func.count()).select_from(model)) or 0
        for model in models
    }


async def test_adds_the_people_once_and_tells_nobody(db_async: AsyncSession) -> None:
    notify = notification_service.notify
    first = await load(db_async)
    before = await counts(db_async)
    second = await load(db_async)

    assert first.skipped == []
    assert len(first.created) > len(people.PEOPLE)
    assert second.created == []
    assert await counts(db_async) == before
    queued = await counts(db_async, (Outbox, OutboundEmail, Notification))
    assert set(queued.values()) == {0}
    assert notification_service.notify is notify


async def test_everything_is_in_the_sample_department(db_async: AsyncSession) -> None:
    """A real department and its staff look the same before and after."""
    real = await make_department(db_async, "real-dept")
    employee = await make_user(db_async)
    await make_ready_staff(db_async, employee, real.id)
    await load(db_async)
    for model in (RosterPeriod, LeaveRequest, AbsenteeReport, StatusReport):
        used = await db_async.scalars(select(model.department_id).distinct())
        assert set(used) == {people.DEPARTMENT_ID}
    staff = await db_async.scalars(
        select(EmploymentRecord.user_id).where(
            EmploymentRecord.department_id == real.id
        )
    )
    assert list(staff) == [employee.id]


async def test_the_people_are_invented_have_no_role_and_get_no_mail(
    db_async: AsyncSession,
) -> None:
    await load(db_async)
    accounts = list(
        await db_async.scalars(
            select(User)
            .join(EmploymentRecord, EmploymentRecord.user_id == User.id)
            .where(EmploymentRecord.department_id == people.DEPARTMENT_ID)
        )
    )
    assert len(accounts) == len(people.PEOPLE)
    for account in accounts:
        assert account.email.endswith("@example.com")
        assert account.last_name == "Sample"
        assert not account.is_superuser
        assert await notification_service.is_suppressed(
            session=db_async, email=account.email
        )
    held = await db_async.scalars(
        select(UserRoleAssignment).where(
            UserRoleAssignment.user_id.in_([account.id for account in accounts])
        )
    )
    assert list(held) == []


async def test_leave_is_in_every_state(db_async: AsyncSession) -> None:
    await load(db_async)
    states = Counter(await db_async.scalars(select(LeaveRequest.status)))
    assert states == {
        RequestStatus.SUBMITTED: 2,
        RequestStatus.APPROVED: 1,
        RequestStatus.REJECTED: 1,
        RequestStatus.RETURNED: 1,
        RequestStatus.DRAFT: 1,
    }


@pytest.mark.parametrize(
    "today", [date(2026, 12, 24), date(2026, 1, 31), date(2024, 2, 1)]
)
async def test_works_on_any_day_and_adds_only_the_new_month_later(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch, today: date
) -> None:
    monkeypatch.setattr(people, "local_today", lambda: today)
    await load(db_async)
    next_month = (today.replace(day=1) + timedelta(days=40)).replace(day=1)
    monkeypatch.setattr(people, "local_today", lambda: next_month)
    again = await load(db_async)
    assert [line.split(":")[0] for line in again.created] == ["roster"]
    states = Counter(await db_async.scalars(select(RosterPeriod.status)))
    assert states == {RosterPeriodStatus.PUBLISHED: 1, RosterPeriodStatus.DRAFT: 2}


def test_the_roster_keeps_to_three_shifts_and_two_days_off() -> None:
    days = [date(2026, 12, 1) + timedelta(days=n) for n in range(90)]
    for position in range(len(people.PEOPLE)):
        row = "".join(people.shift_on(position, day) for day in days)
        worked = [block for block in row.split(people.OFF * people.CYCLE) if block]
        assert worked
        assert max(len(run) for run in row.split(people.OFF)) == people.RUN
        assert "OOO" not in row
    for day in days:
        assert {people.shift_on(n, day) for n in range(8)} >= {people.OFF}


async def test_one_account_of_somebody_else_stops_the_run_before_it_writes(
    db_async: AsyncSession,
) -> None:
    person = await make_user(db_async)
    person.username = "sample_person_hugo"
    await db_async.commit()
    before = await db_async.scalar(select(func.count()).select_from(User))
    with pytest.raises(common.SampleSeedRefusedError, match="sample_person_hugo"):
        await seed_sample.run(apply=True, only=[])
    assert await db_async.scalar(select(func.count()).select_from(User)) == before
    assert await db_async.get(Department, people.DEPARTMENT_ID) is None


async def test_an_unknown_organisation_is_skipped(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(people, "ORGANISATION_ID", "nowhere")
    result = await load(db_async)
    assert result.created == []
    assert "nowhere" in result.skipped[0]
    assert await db_async.get(Department, people.DEPARTMENT_ID) is None


async def test_a_missing_shift_type_adds_nothing(db_async: AsyncSession) -> None:
    await db_async.execute(delete(ShiftCatalog).where(ShiftCatalog.code == "N"))
    result = await load(db_async)
    assert result.created == []
    assert "shift catalogue lacks N" in result.skipped[0]
