"""Sample staff, duty rosters and HR forms, in a department of their own.

Everything belongs to the ``sample-services`` department of GAA and to eight invented
people called Sample, so no real employee, roster or balance is read or changed.

No form waits for a decision and no course is about to run out, on this day or a later
one: HR's daily reminders would tell the real HR role holders. A tester who wants to
approve something makes a form of their own.

- Rosters: this month's published and next month's as a draft. A later run publishes
  that draft, unless somebody else has worked on it, and adds the next one.
- Leave in every state that needs no answer (approved, cancelled, refused,
  returned and draft), two absence reports, two daily status reports, three courses.

The people have no role: a role holder is told by mail about real staff's forms. Their
addresses are on the do-not-mail list too, for what a tester does with their records.

A run that broke off is completed by the next one: an empty roster is filled, and the
made-up decisions that are missing are added, unless somebody else has decided.
"""

from __future__ import annotations

import calendar
from dataclasses import dataclass
from datetime import date, timedelta
from decimal import Decimal
from typing import TYPE_CHECKING, Final

from sqlalchemy import select

from scripts.sample_data.common import (
    SampleSeedRefusedError,
    acting_as,
    do_not_mail,
    nothing_queued,
    sample_user,
)
from src.auth.models import User
from src.baseline.models import ApprovalPolicy
from src.hr.absentee import service as absentee_service
from src.hr.absentee.models import AbsenceReason, AbsenteeReport
from src.hr.absentee.schemas import AbsenteeReportCreate
from src.hr.dailystatus import service as status_service
from src.hr.dailystatus.models import PersonnelStatus, StatusReport
from src.hr.dailystatus.schemas import StatusReportCreate, StatusReportEntryInput
from src.hr.leave import ledger
from src.hr.leave import service as leave_service
from src.hr.leave.models import LeaveRequest, LeaveType
from src.hr.leave.schemas import LeaveRequestCreate
from src.hr.roster import service as roster_service
from src.hr.roster.models import (
    RosterAssignment,
    RosterPeriod,
    RosterPeriodStatus,
    RosterRevision,
    ShiftCatalog,
)
from src.hr.roster.schemas import (
    RosterAssignmentBulkCreate,
    RosterAssignmentInput,
    RosterPeriodCreate,
)
from src.hr.training import service as training_service
from src.hr.training.models import TrainingRecord
from src.hr.training.schemas import TrainingRecordInput
from src.hr.workflow import department_defaults
from src.hr.workflow import service as workflow_service
from src.hr.workflow.models import (
    ApprovalActionLog,
    WorkflowAction,
    WorkflowInstance,
    WorkflowStatus,
    WorkflowType,
)
from src.hr.workflow.schemas import WorkflowActionRequest
from src.staff.models import (
    Department,
    EmploymentRecord,
    EmploymentType,
    Grade,
    Organisation,
    StaffCredential,
)
from src.utils.timezones import local_today

if TYPE_CHECKING:
    from uuid import UUID

    from sqlalchemy.ext.asyncio import AsyncSession

    from scripts.sample_data.common import Account, Database, SeedResult

ORGANISATION_ID: Final = "gaa"
DEPARTMENT_ID: Final = "sample-services"
DEPARTMENT_NAME: Final = "Sample Services (made-up data)"
MARK: Final = "SAMPLE DATA:"

#: Code, label, rank.
GRADES: Final = (
    ("MANAGER", "Manager", 1),
    ("SUPERVISOR", "Supervisor", 2),
    ("OFFICER", "Officer", 3),
)


@dataclass(frozen=True)
class Person:
    key: str
    first_name: str
    grade: str


PEOPLE: Final = (
    Person("alma", "Alma", "MANAGER"),
    Person("boris", "Boris", "SUPERVISOR"),
    Person("cleo", "Cleo", "OFFICER"),
    Person("dario", "Dario", "OFFICER"),
    Person("edna", "Edna", "OFFICER"),
    Person("felix", "Felix", "OFFICER"),
    Person("greta", "Greta", "OFFICER"),
    Person("hugo", "Hugo", "OFFICER"),
)
LAST_NAME: Final = "Sample"


def _account(person: Person) -> Account:
    return f"person-{person.key}", person.first_name, LAST_NAME


ACCOUNTS: Final = tuple(_account(person) for person in PEOPLE)
OPENING_BALANCES: Final = {
    LeaveType.VACATION: Decimal(20),
    LeaveType.SICK: Decimal(12),
    LeaveType.CASUAL: Decimal(3),
    LeaveType.STUDY: Decimal(5),
}

#: Three shifts, then two days off: the longest run and the shortest rest the roster
#: rules allow.
RUN: Final = 3
CYCLE: Final = 5
SHIFTS: Final = ("M", "E", "N")
OFF: Final = "O"
_EPOCH: Final = date(2026, 1, 1)


def plan() -> list[str]:
    return [
        f"department '{DEPARTMENT_NAME}' with {len(PEOPLE)} invented staff",
        "duty rosters: this month published, next month as a draft",
        f"{len(LEAVE)} leave requests, 2 absence reports, 2 daily status reports and "
        f"{len(COURSES)} training records",
    ]


def databases() -> list[Database | None]:
    """None besides the main one."""
    return []


async def check(session: AsyncSession) -> None:
    """Refuse the run when somebody else has a department with this id."""
    held = await session.get(Department, DEPARTMENT_ID)
    if held is not None and (held.organisation_id, held.code, held.name) != (
        ORGANISATION_ID,
        DEPARTMENT_ID,
        DEPARTMENT_NAME,
    ):
        raise SampleSeedRefusedError(
            f"The department '{DEPARTMENT_ID}' is called '{held.name}': this tool did "
            "not make it, or somebody has changed it since"
        )


async def seed(session: AsyncSession, result: SeedResult) -> None:
    if await session.get(Organisation, ORGANISATION_ID) is None:
        result.skipped.append(f"people: there is no organisation '{ORGANISATION_ID}'")
        return
    missing_setup = await _department(session, result)
    if missing_setup:
        result.skipped.append(f"people: {missing_setup}")
        return
    staff = {person.key: await _member(session, person, result) for person in PEOPLE}
    # The services tell staff about rosters and forms. Here nobody is told.
    with nothing_queued():
        for first_day, publish in _months(local_today()):
            await _roster(session, staff, first_day, result, publish=publish)
        for leave in LEAVE:
            await _leave(session, staff, leave, result)
        await _absences(session, staff, result)
        await _status_reports(session, staff, result)
    await _training(session, staff, result)


async def _department(session: AsyncSession, result: SeedResult) -> str | None:
    """The department, its grades and approval steps. Returns why it can't be used."""
    codes = {*SHIFTS, OFF}
    known = await session.scalars(
        select(ShiftCatalog.code).where(ShiftCatalog.code.in_(codes))
    )
    if missing_codes := codes - set(known):
        return f"the shift catalogue lacks {', '.join(sorted(missing_codes))}"
    is_new = await session.get(Department, DEPARTMENT_ID) is None
    if is_new:
        session.add(
            Department(
                organisation_id=ORGANISATION_ID,
                id=DEPARTMENT_ID,
                code=DEPARTMENT_ID,
                name=DEPARTMENT_NAME,
            )
        )
        await session.flush()
    for code, label, rank in GRADES:
        if await session.get(Grade, _grade_id(code)) is None:
            session.add(
                Grade(
                    id=_grade_id(code),
                    department_id=DEPARTMENT_ID,
                    code=code,
                    label=label,
                    rank=rank,
                )
            )
    await session.flush()
    missing, conflicts = await department_defaults.preview(session, DEPARTMENT_ID)
    if conflicts:
        await session.rollback()
        return "; ".join(conflicts)
    await department_defaults.apply(session, DEPARTMENT_ID, missing)
    for kind in WorkflowType:
        key = f"hr:{DEPARTMENT_ID}:{kind.value}"
        if await session.get(ApprovalPolicy, key) is None:
            session.add(ApprovalPolicy(key=key))
    await session.commit()
    if is_new:
        result.created.append(f"department:{DEPARTMENT_ID}")
    return None


def _grade_id(code: str) -> str:
    return f"{DEPARTMENT_ID}_{code}"


async def staff_account(
    session: AsyncSession, account: Account, result: SeedResult
) -> User:
    user = await sample_user(session, *account, result)
    await do_not_mail(session, user)
    return user


async def _member(session: AsyncSession, person: Person, result: SeedResult) -> User:
    user = await staff_account(session, _account(person), result)
    employment = await session.scalar(
        select(EmploymentRecord).where(EmploymentRecord.user_id == user.id)
    )
    if employment is None:
        session.add(
            EmploymentRecord(
                user_id=user.id,
                organisation_id=ORGANISATION_ID,
                department_id=DEPARTMENT_ID,
                grade_id=_grade_id(person.grade),
                employee_number=f"SAMPLE-{person.key.upper()}",
                roster_name=f"{person.first_name[0]}. {LAST_NAME}",
                position=f"Sample {person.grade.title()}",
                employment_type=EmploymentType.FULL_TIME,
                start_date=date(2020, 1, 6),
            )
        )
        result.created.append(f"staff:{person.key}")
    if await session.get(StaffCredential, user.id) is None:
        session.add(
            StaffCredential(
                user_id=user.id,
                department_id=DEPARTMENT_ID,
                grade_id=_grade_id(person.grade),
            )
        )
    for leave_type, days in OPENING_BALANCES.items():
        if not await ledger.has_entry(session, user.id, leave_type.value):
            await ledger.set_to(
                session,
                user_id=user.id,
                leave_type=leave_type.value,
                target=days,
                reason=f"{MARK} made-up opening balance",
                actor_id=user.id,
            )
    await session.commit()
    return user


# ── Rosters ──────────────────────────────────────────────────────────────────


def _months(today: date) -> list[tuple[date, bool]]:
    """The first day of this month and of the next, and whether it is published."""
    this_month = today.replace(day=1)
    return [(this_month, True), (_month_end(this_month) + timedelta(days=1), False)]


def _month_end(first_day: date) -> date:
    return first_day.replace(
        day=calendar.monthrange(first_day.year, first_day.month)[1]
    )


def shift_on(position: int, day: date) -> str:
    """The shift of the person in this row of the roster: fixed by the date, so that
    one month follows on from the last."""
    cycle, step = divmod((day - _EPOCH).days + 2 * position, CYCLE)
    return OFF if step >= RUN else SHIFTS[(cycle + position) % len(SHIFTS)]


async def _roster(
    session: AsyncSession,
    staff: dict[str, User],
    first_day: date,
    result: SeedResult,
    *,
    publish: bool,
) -> None:
    last_day = _month_end(first_day)
    manager = acting_as(staff["alma"])
    period = await session.scalar(
        select(RosterPeriod)
        .where(
            RosterPeriod.department_id == DEPARTMENT_ID,
            RosterPeriod.period_start <= last_day,
            RosterPeriod.period_end >= first_day,
        )
        .limit(1)
    )
    filled = False
    if period is not None:
        filled = bool(
            await session.scalar(
                select(RosterAssignment.id)
                .where(RosterAssignment.roster_period_id == period.id)
                .limit(1)
            )
        )
        unpublished = publish and period.status == RosterPeriodStatus.DRAFT
        if filled and not unpublished:
            return
        # A draft of last month, or a run that broke off. It is finished only while
        # nobody else has touched it.
        touched_by = set(
            await session.scalars(
                select(RosterRevision.changed_by_user_id).where(
                    RosterRevision.roster_period_id == period.id
                )
            )
        ) | {period.created_by_user_id}
        if not touched_by <= {user.id for user in staff.values()}:
            result.skipped.append(
                f"roster:{first_day:%Y-%m}: somebody else has worked on it"
            )
            return
    else:
        period = await roster_service.create_roster_period(
            session=session,
            current_user=manager,
            period_in=RosterPeriodCreate(
                department_id=DEPARTMENT_ID, period_start=first_day, period_end=last_day
            ),
        )
    if not filled:
        await _fill(session, staff, manager, period)
    if publish:
        await roster_service.publish_roster_period(
            session=session,
            current_user=manager,
            period_id=period.id,
            rule_override_reason=f"{MARK} a made-up roster",
        )
    state = "published" if publish else "draft"
    result.created.append(f"roster:{first_day:%Y-%m} ({state})")


async def _fill(
    session: AsyncSession, staff: dict[str, User], manager: User, period: RosterPeriod
) -> None:
    length = (period.period_end - period.period_start).days + 1
    days = [period.period_start + timedelta(days=n) for n in range(length)]
    await roster_service.bulk_upsert_roster_assignments(
        session=session,
        current_user=manager,
        payload=RosterAssignmentBulkCreate(
            roster_period_id=period.id,
            assignments=[
                RosterAssignmentInput(
                    user_id=staff[person.key].id,
                    assignment_date=day,
                    shift_code=shift_on(position, day),
                )
                for position, person in enumerate(PEOPLE)
                for day in days
            ],
        ),
    )


# ── Leave ────────────────────────────────────────────────────────────────────


@dataclass(frozen=True)
class Leave:
    who: str
    leave_type: LeaveType
    #: Days from the first of next month, whose roster is still a draft.
    starts_after: int
    days: int
    reason: str
    #: Who decides, in order, and what. A request that was sent needs a last word here.
    decisions: tuple[tuple[str, WorkflowAction], ...] = ()
    draft: bool = False


AGREED: Final = (("boris", WorkflowAction.APPROVE), ("alma", WorkflowAction.APPROVE))
LEAVE: Final = (
    Leave("cleo", LeaveType.CASUAL, 5, 1, "a family matter, approved", AGREED),
    Leave(
        "dario",
        LeaveType.VACATION,
        9,
        3,
        "no longer needed, cancelled",
        (("boris", WorkflowAction.CANCEL),),
    ),
    Leave("edna", LeaveType.VACATION, 12, 4, "a trip, approved", AGREED),
    Leave(
        "felix",
        LeaveType.VACATION,
        12,
        2,
        "refused, too many people away",
        (("boris", WorkflowAction.REJECT),),
    ),
    Leave(
        "greta",
        LeaveType.STUDY,
        18,
        2,
        "sent back for more detail",
        (("boris", WorkflowAction.RETURN),),
    ),
    Leave("hugo", LeaveType.SICK, 20, 1, "a draft, not sent", draft=True),
)


async def _leave(
    session: AsyncSession, staff: dict[str, User], leave: Leave, result: SeedResult
) -> None:
    requester = acting_as(staff[leave.who])
    reason = f"{MARK} {leave.reason}"
    existing = await session.scalar(
        select(LeaveRequest).where(
            LeaveRequest.user_id == requester.id, LeaveRequest.reason == reason
        )
    )
    if existing is not None:
        await _finish(
            session,
            staff,
            existing.workflow_instance_id,
            leave.decisions,
            f"leave:{leave.who}",
            result,
        )
        return
    next_month = _months(local_today())[1][0]
    first_day = next_month + timedelta(days=leave.starts_after)
    request = await leave_service.create_leave_request(
        session=session,
        current_user=requester,
        payload=LeaveRequestCreate(
            department_id=DEPARTMENT_ID,
            leave_type=leave.leave_type,
            start_date=first_day,
            end_date=first_day + timedelta(days=leave.days - 1),
            days_requested=Decimal(leave.days),
            days_with_pay=Decimal(leave.days),
            reason=reason,
            as_draft=leave.draft,
        ),
    )
    await _decide(session, staff, request.workflow_instance_id, leave.decisions)
    await _report_waiting(
        session, request.workflow_instance_id, f"leave:{leave.who}", result
    )
    result.created.append(f"leave:{leave.who} ({leave.reason})")


async def _finish(
    session: AsyncSession,
    staff: dict[str, User],
    workflow_id: UUID | None,
    decisions: tuple[tuple[str, WorkflowAction], ...],
    name: str,
    result: SeedResult,
) -> None:
    """A form of an earlier run: add what is missing, or report that it waits."""
    if await _decide(session, staff, workflow_id, decisions):
        result.created.append(f"{name} (missing decisions)")
    await _report_waiting(session, workflow_id, name, result)


async def _report_waiting(
    session: AsyncSession, workflow_id: UUID | None, name: str, result: SeedResult
) -> None:
    """The daily reminders tell real HR staff about a form that waits."""
    if workflow_id is not None and await session.scalar(
        select(WorkflowInstance.id).where(
            WorkflowInstance.id == workflow_id,
            WorkflowInstance.status == WorkflowStatus.PENDING,
        )
    ):
        result.skipped.append(
            f"{name}: it still waits for a decision. Somebody else decided a part, or "
            "the department has more approval steps than the samples know"
        )


async def _decide(
    session: AsyncSession,
    staff: dict[str, User],
    workflow_id: UUID | None,
    decisions: tuple[tuple[str, WorkflowAction], ...],
) -> bool:
    """Add the decisions that are missing. False when none is, or somebody else has
    decided: nobody can sign in as the sample staff, so theirs are this tool's."""
    if not decisions:
        return False
    assert workflow_id is not None, "a submitted form always has a workflow"
    taken = await session.execute(
        select(ApprovalActionLog.actor_user_id, ApprovalActionLog.action)
        .where(
            ApprovalActionLog.workflow_instance_id == workflow_id,
            ApprovalActionLog.action != WorkflowAction.SUBMIT,
        )
        .order_by(ApprovalActionLog.created_at)
    )
    done = [(actor, action) for actor, action in taken]
    expected = [(staff[who].id, action) for who, action in decisions]
    if done != expected[: len(done)] or len(done) == len(expected):
        return False
    for who, action in decisions[len(done) :]:
        await workflow_service.apply_workflow_action(
            session=session,
            current_user=acting_as(staff[who]),
            workflow_instance_id=workflow_id,
            action_in=WorkflowActionRequest(
                action=action,
                comments=f"{MARK} a made-up decision",
                rule_override_reason=f"{MARK} a made-up roster",
            ),
        )
    return True


# ── Absence and daily status ─────────────────────────────────────────────────


async def _presence(
    session: AsyncSession, staff: dict[str, User], day: date
) -> tuple[str, list[StatusReportEntryInput]]:
    """The first shift of the day with anybody on the roster, and whether each of them
    came: a person with an absence report for that day did not."""
    rostered = await session.execute(
        select(RosterAssignment.user_id, RosterAssignment.shift_code).where(
            RosterAssignment.user_id.in_([user.id for user in staff.values()]),
            RosterAssignment.assignment_date == day,
        )
    )
    shifts = dict(rostered.tuples().all()) or {
        # The day before the first roster: what it would have been.
        staff[person.key].id: shift_on(position, day)
        for position, person in enumerate(PEOPLE)
    }
    shift = next((code for code in SHIFTS if code in shifts.values()), SHIFTS[0])
    on_shift = [user_id for user_id, code in shifts.items() if code == shift]
    absent = set(
        await session.scalars(
            select(AbsenteeReport.user_id).where(
                AbsenteeReport.user_id.in_(on_shift), AbsenteeReport.report_date == day
            )
        )
    )
    return shift, [
        StatusReportEntryInput(
            user_id=user_id,
            personnel_status=PersonnelStatus.ABSENT
            if user_id in absent
            else PersonnelStatus.PRESENT,
        )
        for user_id in sorted(on_shift)
    ]


async def _absences(
    session: AsyncSession, staff: dict[str, User], result: SeedResult
) -> None:
    """Two people who missed a shift: one report agreed, one refused."""
    today = local_today()
    reports: tuple[tuple[str, str, tuple[tuple[str, WorkflowAction], ...]], ...] = (
        ("cleo", "missed a shift, refused", (("boris", WorkflowAction.REJECT),)),
        ("hugo", "missed a shift, agreed", AGREED),
    )
    positions = {person.key: n for n, person in enumerate(PEOPLE)}
    for who, text, decisions in reports:
        notes = f"{MARK} {text}"
        existing = await session.scalar(
            select(AbsenteeReport).where(
                AbsenteeReport.user_id == staff[who].id, AbsenteeReport.notes == notes
            )
        )
        if existing is not None:
            await _finish(
                session,
                staff,
                existing.workflow_instance_id,
                decisions,
                f"absence:{who}",
                result,
            )
            continue
        day = next(
            day
            for day in (today - timedelta(days=n) for n in range(1, CYCLE + 1))
            if shift_on(positions[who], day) != OFF
        )
        report = await absentee_service.create_absentee_report(
            session=session,
            current_user=acting_as(staff[who]),
            payload=AbsenteeReportCreate(
                user_id=staff[who].id,
                department_id=DEPARTMENT_ID,
                report_date=day,
                expected_shift_code=shift_on(positions[who], day),
                reason=AbsenceReason.TIME_OFF,
                notes=notes,
                contact_attempted=True,
                contact_method="Phone",
            ),
        )
        await _decide(session, staff, report.workflow_instance_id, decisions)
        await _report_waiting(
            session, report.workflow_instance_id, f"absence:{who}", result
        )
        result.created.append(f"absence:{who} ({text})")


async def _status_reports(
    session: AsyncSession, staff: dict[str, User], result: SeedResult
) -> None:
    """A shift of yesterday, approved, and one of today as a draft."""
    today = local_today()
    for day, draft in ((today - timedelta(days=1), False), (today, True)):
        remarks = f"{MARK} {'a draft' if draft else 'an approved report'}"
        decisions = () if draft else AGREED
        existing = await session.scalar(
            select(StatusReport).where(
                StatusReport.department_id == DEPARTMENT_ID,
                StatusReport.general_remarks == remarks,
            )
        )
        if existing is not None:
            await _finish(
                session,
                staff,
                existing.workflow_instance_id,
                decisions,
                "status-report",
                result,
            )
            continue
        shift, entries = await _presence(session, staff, day)
        all_there = all(e.personnel_status == PersonnelStatus.PRESENT for e in entries)
        report, _ = await status_service.create_status_report(
            session=session,
            current_user=acting_as(staff["cleo"]),
            payload=StatusReportCreate(
                department_id=DEPARTMENT_ID,
                report_date=day,
                shift_code=shift,
                all_personnel_reported_on_time=all_there,
                personnel_explanation=None
                if all_there
                else "Made-up absence: see the absence report",
                affected_operations=False,
                all_equipment_operational=False,
                equipment_issue_reason="Made-up fault: the spare printer jams",
                equipment_remedy_action="Made-up action: a technician is booked",
                incident_reports_submitted=True,
                weather_summary="Made-up weather: fair",
                general_remarks=remarks,
                entries=entries,
                as_draft=draft,
            ),
        )
        await _decide(session, staff, report.workflow_instance_id, decisions)
        await _report_waiting(
            session, report.workflow_instance_id, "status-report", result
        )
        state = "draft" if draft else "approved"
        result.created.append(f"status-report:{day} ({state})")


# ── Training ─────────────────────────────────────────────────────────────────

#: Who, course, days since it ended, days since it ran out (None: it never does). A
#: date still to come would one day be inside the reminder window.
COURSES: Final[tuple[tuple[str, str, int, int | None], ...]] = (
    ("cleo", "Sample first aid", 400, None),
    ("dario", "Sample fire safety", 750, 20),
    ("edna", "Sample customer care", 90, None),
)


async def _training(
    session: AsyncSession, staff: dict[str, User], result: SeedResult
) -> None:
    today = local_today()
    for who, course, ended, expired in COURSES:
        existing = await session.scalar(
            select(TrainingRecord.id).where(
                TrainingRecord.user_id == staff[who].id,
                TrainingRecord.course_name == course,
            )
        )
        if existing is not None:
            continue
        await training_service.create_record(
            session=session,
            actor=acting_as(staff["alma"]),
            payload=TrainingRecordInput(
                organisation_id=ORGANISATION_ID,
                user_id=staff[who].id,
                course_name=course,
                provider="Sample Training School",
                completed_on=today - timedelta(days=ended),
                result="completed",
                expires_on=None if expired is None else today - timedelta(days=expired),
                notes=f"{MARK} a made-up course",
            ),
        )
        result.created.append(f"training:{who} ({course})")
