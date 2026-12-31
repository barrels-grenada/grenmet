"""The sample people, rosters and HR forms: their own department, and nobody is told."""

from collections import Counter
from datetime import date, timedelta
from typing import Any

import pytest
from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from scripts import seed_sample
from scripts.sample_data import common, people
from src.auth.models import Role, RoleAssignmentScope, User, UserRoleAssignment
from src.auth.permissions import seed_permissions_and_roles
from src.hr import notifications as hr_notifications
from src.hr.absentee.models import AbsenteeReport
from src.hr.dailystatus.models import PersonnelStatus, StatusReport, StatusReportEntry
from src.hr.leave.models import LeaveRequest
from src.hr.models import RequestStatus
from src.hr.roster import service as roster_service
from src.hr.roster.models import (
    RosterAssignment,
    RosterPeriod,
    RosterPeriodStatus,
    RosterRevision,
    RosterRevisionAction,
    ShiftCatalog,
    ShiftCategory,
)
from src.hr.training.models import TrainingRecord
from src.hr.workflow import department_defaults
from src.hr.workflow import service as workflow_service
from src.hr.workflow.models import (
    ApprovalActionLog,
    WorkflowAction,
    WorkflowInstance,
    WorkflowStatus,
)
from src.notifications import scheduler
from src.notifications import service as notification_service
from src.notifications.models import Notification, OutboundEmail
from src.outbox import Outbox
from src.staff.models import Department, EmploymentRecord
from tests.factories import assign_role, make_department, make_ready_staff, make_user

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


async def hr_officer(db: AsyncSession) -> User:
    """A real person with the HR role over the whole organisation."""
    officer = await make_user(db)
    role = await db.scalar(select(Role).where(Role.name == "hr-admin"))
    assert role is not None
    await assign_role(db, user=officer, role=role, scope=RoleAssignmentScope.ALL)
    return officer


@pytest.mark.parametrize("days", [0, 6, 14, 60, 330])
async def test_no_reminder_ever_falls_due(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch, days: int
) -> None:
    officer = await hr_officer(db_async)
    await load(db_async)
    # A course of somebody real shows that the reminders themselves do run.
    real = await make_department(db_async, "real-dept")
    employee = await make_user(db_async)
    await make_ready_staff(db_async, employee, real.id)
    later = hr_notifications.today() + timedelta(days=days)
    db_async.add(
        TrainingRecord(
            organisation_id="gaa",
            department_id=real.id,
            user_id=employee.id,
            course_name="Real course",
            provider="School",
            completed_on=later - timedelta(days=100),
            result="completed",
            expires_on=later + timedelta(days=5),
            created_by=officer.id,
        )
    )
    # The approval reminders measure from the last action, so it moves back instead.
    await db_async.execute(
        update(ApprovalActionLog).values(
            created_at=ApprovalActionLog.created_at - timedelta(days=days)
        )
    )
    await db_async.commit()
    monkeypatch.setattr(hr_notifications, "today", lambda: later)

    # The worker has a session of its own, without the guard of the load.
    async with AsyncSession(db_async.bind, expire_on_commit=False) as worker:
        await scheduler.run_sweeps(worker)

    titles = list(await db_async.scalars(select(Notification.title)))
    assert len(titles) == 2
    assert all(title.startswith("Real course") for title in titles)


async def test_no_form_waits_for_a_decision(db_async: AsyncSession) -> None:
    await load(db_async)
    waiting = await db_async.scalars(
        select(WorkflowInstance.entity_type).where(
            WorkflowInstance.status == WorkflowStatus.PENDING
        )
    )
    assert list(waiting) == []


async def test_a_run_that_broke_off_is_completed(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """It stops after the roster period, before publishing, and between decisions."""

    async def stop(**_kwargs: object) -> None:
        raise RuntimeError("stopped")

    with monkeypatch.context() as patch:
        patch.setattr(roster_service, "bulk_upsert_roster_assignments", stop)
        with pytest.raises(RuntimeError, match="stopped"):
            await load(db_async)
    assert (await counts(db_async, (RosterPeriod,)))["RosterPeriod"] == 1

    with monkeypatch.context() as patch:
        patch.setattr(roster_service, "publish_roster_period", stop)
        with pytest.raises(RuntimeError, match="stopped"):
            await load(db_async)

    real = workflow_service.apply_workflow_action
    calls = 0

    async def stop_at_the_fourth(**kwargs: Any) -> object:
        nonlocal calls
        calls += kwargs["action_in"].action == WorkflowAction.APPROVE
        if calls == 4:  # the manager, for Edna
            raise RuntimeError("stopped")
        return await real(**kwargs)

    with monkeypatch.context() as patch:
        patch.setattr(workflow_service, "apply_workflow_action", stop_at_the_fourth)
        with pytest.raises(RuntimeError, match="stopped"):
            await load(db_async)

    result = await load(db_async)
    assert "leave:edna (missing decisions)" in result.created
    states = Counter(await db_async.scalars(select(RosterPeriod.status)))
    assert states == {RosterPeriodStatus.PUBLISHED: 1, RosterPeriodStatus.DRAFT: 1}
    empty = await db_async.scalars(
        select(RosterPeriod.id).where(
            RosterPeriod.id.not_in(select(RosterAssignment.roster_period_id))
        )
    )
    assert list(empty) == []
    assert await leave_states(db_async) == LEAVE_STATES
    assert (await load(db_async)).created == []


async def test_a_form_somebody_else_decided_in_part_is_reported(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    real = workflow_service.apply_workflow_action
    approvals = 0

    async def stop_after_the_first(**kwargs: Any) -> object:
        nonlocal approvals
        approvals += kwargs["action_in"].action == WorkflowAction.APPROVE
        if approvals == 2:
            raise RuntimeError("stopped")
        return await real(**kwargs)

    with monkeypatch.context() as patch:
        patch.setattr(workflow_service, "apply_workflow_action", stop_after_the_first)
        with pytest.raises(RuntimeError, match="stopped"):
            await load(db_async)
    tester = await make_user(db_async)
    await db_async.execute(
        update(ApprovalActionLog)
        .where(ApprovalActionLog.action == WorkflowAction.APPROVE)
        .values(actor_user_id=tester.id)
    )
    await db_async.commit()

    result = await load(db_async)
    [line] = result.skipped
    assert "still waits for a decision" in line


async def test_a_form_that_waits_after_both_decisions_is_reported(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """As when the department has one approval step more: here the last one is lost."""
    real = workflow_service.apply_workflow_action

    async def lose_the_last(**kwargs: Any) -> object:
        if kwargs["current_user"].username.endswith("alma"):
            return None
        return await real(**kwargs)

    monkeypatch.setattr(workflow_service, "apply_workflow_action", lose_the_last)
    result = await load(db_async)
    waiting = await db_async.scalar(
        select(func.count())
        .select_from(WorkflowInstance)
        .where(WorkflowInstance.status == WorkflowStatus.PENDING)
    )
    assert waiting
    assert len(result.skipped) == waiting


async def test_conflicting_approval_steps_are_reported_and_nothing_is_kept(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def preview(*_args: object) -> tuple[list[object], list[str]]:
        return [], ["the steps differ"]

    monkeypatch.setattr(department_defaults, "preview", preview)
    result = await load(db_async)
    assert result.created == []
    assert result.skipped == ["people: the steps differ"]
    assert await db_async.get(Department, people.DEPARTMENT_ID) is None


async def leave_states(db: AsyncSession) -> Counter[RequestStatus]:
    return Counter(await db.scalars(select(LeaveRequest.status)))


LEAVE_STATES = {
    RequestStatus.APPROVED: 2,
    RequestStatus.CANCELLED: 1,
    RequestStatus.REJECTED: 1,
    RequestStatus.RETURNED: 1,
    RequestStatus.DRAFT: 1,
}


async def test_leave_is_in_every_state(db_async: AsyncSession) -> None:
    await load(db_async)
    assert await leave_states(db_async) == LEAVE_STATES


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
    assert [line.rsplit(" ", 1)[1] for line in again.created] == [
        "(published)",
        "(draft)",
    ]
    assert again.skipped == []
    states = Counter(await db_async.scalars(select(RosterPeriod.status)))
    assert states == {RosterPeriodStatus.PUBLISHED: 2, RosterPeriodStatus.DRAFT: 1}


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


async def test_a_department_of_somebody_else_stops_the_run_before_it_writes(
    db_async: AsyncSession,
) -> None:
    db_async.add(
        Department(
            id=people.DEPARTMENT_ID,
            organisation_id=people.ORGANISATION_ID,
            code=people.DEPARTMENT_ID,
            name="Sample laboratory",
        )
    )
    await db_async.commit()
    before = await counts(db_async)
    with pytest.raises(common.SampleSeedRefusedError, match="Sample laboratory"):
        await seed_sample.run(apply=True, only=[])
    assert await counts(db_async) == before


async def test_a_draft_somebody_worked_on_is_reported_and_left(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    tester = await make_user(db_async)
    monkeypatch.setattr(people, "local_today", lambda: date(2026, 11, 20))
    await load(db_async)
    draft = await db_async.scalar(
        select(RosterPeriod).where(RosterPeriod.status == RosterPeriodStatus.DRAFT)
    )
    assert draft is not None
    db_async.add(
        RosterRevision(
            roster_period_id=draft.id,
            revision_number=99,
            action=RosterRevisionAction.ASSIGNMENTS_UPDATED,
            changed_by_user_id=tester.id,
        )
    )
    await db_async.commit()
    monkeypatch.setattr(people, "local_today", lambda: date(2026, 12, 2))
    result = await load(db_async)
    assert result.skipped == ["roster:2026-12: somebody else has worked on it"]
    await db_async.refresh(draft)
    assert draft.status == RosterPeriodStatus.DRAFT


@pytest.mark.parametrize("day", range(1, 6))
async def test_nobody_is_absent_and_present_on_one_shift(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch, day: int
) -> None:
    """Five days in a row: every place in the shift cycle."""
    monkeypatch.setattr(people, "local_today", lambda: date(2026, 12, day))
    await load(db_async)
    absent = set(
        await db_async.execute(
            select(AbsenteeReport.user_id, AbsenteeReport.report_date)
        )
    )
    entries = await db_async.execute(
        select(StatusReportEntry, StatusReport).join(
            StatusReport, StatusReport.id == StatusReportEntry.status_report_id
        )
    )
    seen = 0
    for entry, report in entries:
        missed = (entry.user_id, report.report_date) in absent
        assert (entry.personnel_status == PersonnelStatus.ABSENT) == missed
        assert not (missed and report.all_personnel_reported_on_time)
        seen += 1
    assert seen > 0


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
