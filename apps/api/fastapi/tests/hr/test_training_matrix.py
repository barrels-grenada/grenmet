"""Required training, the matrix and the reminders before an end date (#1890)."""

from dataclasses import dataclass
from datetime import date, timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import RoleAssignmentScope, User
from src.auth.utils import create_access_token
from src.hr import notifications as hr_notifications
from src.hr.models import Department, EmploymentRecord, EmploymentStatus, Organisation
from src.hr.training.models import TrainingRecord
from src.hr.training.validity import (
    Held,
    TrainingStatus,
    add_months,
    best_record,
    status_of,
    text_key,
)
from src.notifications.models import Notification
from src.utils.timezones import local_today
from tests.factories import (
    assign_role,
    make_department,
    make_employee,
    make_role_with_permission,
    make_user,
)

API = "/api/v1/hr"
MANAGER_KEYS = (
    "hr.training.manage",
    "hr.training_requirements.set",
    "hr.training_requirements.remove",
)


def headers(user: User) -> dict[str, str]:
    token = create_access_token(user.id, expires_delta=timedelta(minutes=5))
    return {"Authorization": f"Bearer {token}"}


@dataclass
class Team:
    department: Department
    elsewhere: Department
    manager: User
    staff: User
    colleague: User
    stranger: User


@pytest.fixture
async def team(db_async: AsyncSession) -> Team:
    """Two people under one manager, and one person in another department."""
    department = await make_department(db_async)
    elsewhere = await make_department(db_async)
    manager, staff, colleague, stranger = [await make_user(db_async) for _ in range(4)]
    for user, dept, position in (
        (manager, department, "Manager"),
        (staff, department, "Duty Officer"),
        (colleague, department, "Clerk"),
        (stranger, elsewhere, "Duty Officer"),
    ):
        await make_employee(
            db_async, user=user, department_id=dept.id, position=position
        )
    role, _ = await make_role_with_permission(db_async, *MANAGER_KEYS)
    await assign_role(
        db_async,
        user=manager,
        role=role,
        scope=RoleAssignmentScope.DEPARTMENT,
        department_id=department.id,
    )
    return Team(department, elsewhere, manager, staff, colleague, stranger)


async def completed(
    db: AsyncSession, user: User, department: Department, **changes: Any
) -> TrainingRecord:
    record = TrainingRecord(
        **{
            "organisation_id": department.organisation_id,
            "department_id": department.id,
            "user_id": user.id,
            "course_name": "Fire safety",
            "provider": "Training provider",
            "completed_on": local_today() - timedelta(days=30),
            "result": "completed",
            "created_by": user.id,
            **changes,
        }
    )
    db.add(record)
    await db.commit()
    return record


async def require(
    client: httpx.AsyncClient, user: User, department: Department, **changes: Any
) -> httpx.Response:
    return await client.post(
        f"{API}/training-requirements",
        headers=headers(user),
        json={
            "organisation_id": "gaa",
            "department_id": department.id,
            "course_name": "Fire safety",
            **changes,
        },
    )


async def matrix(client: httpx.AsyncClient, user: User, **params: Any) -> Any:
    response = await client.get(
        f"{API}/training-matrix",
        headers=headers(user),
        params={"organisation_id": "gaa", **params},
    )
    assert response.status_code == 200, response.text
    return response.json()


def statuses(body: Any) -> dict[str, dict[str, str]]:
    return {
        person["user_id"]: {
            cell["course_key"]: cell["status"] for cell in person["cells"]
        }
        for person in body["data"]
    }


# ── How long training counts ─────────────────────────────────────────────────


def test_months_end_on_the_last_day_of_a_shorter_month() -> None:
    assert add_months(date(2027, 1, 31), 1) == date(2027, 2, 28)
    assert add_months(date(2024, 2, 29), 12) == date(2025, 2, 28)
    assert add_months(date(2026, 12, 15), 24) == date(2028, 12, 15)


@pytest.mark.parametrize(
    ("days_left", "status"),
    [
        (-1, TrainingStatus.ENDED),
        (0, TrainingStatus.ENDS_SOON),
        (60, TrainingStatus.ENDS_SOON),
        (61, TrainingStatus.VALID),
    ],
)
def test_the_last_day_still_counts(days_left: int, status: TrainingStatus) -> None:
    today = date(2027, 1, 14)
    held = Held(TrainingRecord(), today + timedelta(days=days_left))
    assert status_of(held, today) == status


def test_the_earlier_end_holds_and_the_longest_record_wins() -> None:
    first = TrainingRecord(
        completed_on=date(2026, 1, 1), expires_on=date(2030, 1, 1), result="completed"
    )
    second = TrainingRecord(
        completed_on=date(2026, 6, 1), expires_on=date(2026, 9, 1), result="completed"
    )
    held = best_record([first, second], 12)
    assert held is not None
    assert (held.record, held.ends_on) == (first, date(2027, 1, 1))


def test_an_old_record_without_an_end_gives_way_to_a_newer_one_that_ends() -> None:
    old = TrainingRecord(completed_on=date(2019, 5, 1), result="completed")
    renewed = TrainingRecord(
        completed_on=date(2026, 1, 20), expires_on=date(2027, 1, 20), result="completed"
    )
    for records in ([old, renewed], [renewed, old]):
        held = best_record(records, None)
        assert held is not None
        assert (held.record, held.ends_on) == (renewed, date(2027, 1, 20))
    # The other way round the newer record has no end, and that one counts.
    open_ended = TrainingRecord(completed_on=date(2026, 6, 1), result="completed")
    held = best_record([renewed, open_ended], None)
    assert held is not None
    assert (held.record, held.ends_on) == (open_ended, None)


async def test_a_renewed_certificate_that_ends_soon_shows_and_reminds(
    async_client: httpx.AsyncClient, db_async: AsyncSession, team: Team
) -> None:
    await require(async_client, team.manager, team.department, course_name="First aid")
    await completed(
        db_async,
        team.staff,
        team.department,
        course_name="First aid",
        completed_on=date(2019, 5, 1),
    )
    await completed(
        db_async,
        team.staff,
        team.department,
        course_name="First aid",
        completed_on=local_today() - timedelta(days=345),
        expires_on=local_today() + timedelta(days=20),
    )
    body = await matrix(async_client, team.staff)
    assert statuses(body)[str(team.staff.id)] == {"first aid": "ends_soon"}
    await hr_notifications.sweep_training_expiry(db_async)
    await db_async.commit()
    told = await db_async.scalar(
        select(func.count())
        .select_from(Notification)
        .where(
            Notification.recipient_user_id == team.staff.id,
            Notification.event_key == "training.expiring",
        )
    )
    assert told == 1


def test_attended_or_failed_is_not_completed() -> None:
    records = [
        TrainingRecord(completed_on=date(2026, 1, 1), result=result)
        for result in ("attended", "failed")
    ]
    assert best_record(records, None) is None


def test_case_and_spaces_do_not_make_another_course() -> None:
    assert text_key("  Fire   SAFETY ") == text_key("fire safety")


# ── Required training and the matrix ─────────────────────────────────────────


async def test_the_matrix_shows_each_person_against_what_they_need(
    async_client: httpx.AsyncClient, db_async: AsyncSession, team: Team
) -> None:
    for course, months in (("Fire safety", 12), ("First aid", None)):
        saved = await require(
            async_client,
            team.manager,
            team.department,
            course_name=course,
            valid_months=months,
        )
        assert saved.status_code == 201, saved.text
    # Only for one position, typed in another way than on the staff record.
    await require(
        async_client,
        team.manager,
        team.department,
        course_name="Radio",
        position="duty  OFFICER",
    )
    await completed(db_async, team.staff, team.department, course_name="fire  Safety")
    await completed(
        db_async,
        team.colleague,
        team.department,
        completed_on=local_today() - timedelta(days=400),
    )
    body = await matrix(async_client, team.manager)
    shown = statuses(body)
    assert shown[str(team.staff.id)] == {
        "fire safety": "valid",
        "first aid": "missing",
        "radio": "missing",
    }
    assert shown[str(team.colleague.id)] == {
        "fire safety": "ended",
        "first aid": "missing",
        "radio": "not_needed",
    }
    assert str(team.stranger.id) not in shown
    assert body["totals"] == {"valid": 1, "ends_soon": 0, "ended": 1, "missing": 5}
    assert [item["id"] for item in body["departments"]] == [team.department.id]


async def test_the_matrix_names_the_reminder_days_of_the_organisation(
    async_client: httpx.AsyncClient, team: Team, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert (await matrix(async_client, team.staff))["reminder_days"] == [60, 30, 7]

    async def leads(*_args: Any) -> list[int]:
        return [14, 90]

    monkeypatch.setattr(hr_notifications, "_leads", leads)
    assert (await matrix(async_client, team.staff))["reminder_days"] == [90, 14]


async def test_a_staff_member_sees_only_their_own_row(
    async_client: httpx.AsyncClient, team: Team
) -> None:
    await require(async_client, team.manager, team.department)
    body = await matrix(async_client, team.staff)
    assert list(statuses(body)) == [str(team.staff.id)]
    assert body["departments"] == []
    listed = await async_client.get(
        f"{API}/training-requirements",
        headers=headers(team.staff),
        params={"organisation_id": "gaa"},
    )
    assert listed.status_code == 200
    assert (listed.json()["data"], listed.json()["departments"]) == ([], [])


async def test_a_manager_reads_their_own_training_apart_from_the_team(
    async_client: httpx.AsyncClient, team: Team
) -> None:
    body = await matrix(async_client, team.manager, own_only=True)
    assert list(statuses(body)) == [str(team.manager.id)]


async def test_somebody_who_left_leaves_the_matrix_and_keeps_the_record(
    async_client: httpx.AsyncClient, db_async: AsyncSession, team: Team
) -> None:
    await require(async_client, team.manager, team.department)
    await completed(db_async, team.staff, team.department)
    employment = await db_async.scalar(
        select(EmploymentRecord).where(EmploymentRecord.user_id == team.staff.id)
    )
    assert employment is not None
    employment.status = EmploymentStatus.TERMINATED
    employment.end_date = local_today() - timedelta(days=1)
    await db_async.commit()
    assert str(team.staff.id) not in statuses(await matrix(async_client, team.manager))
    records = await async_client.get(
        f"{API}/training-records",
        headers=headers(team.manager),
        params={"organisation_id": "gaa", "user_id": str(team.staff.id)},
    )
    assert records.status_code == 200, records.text
    assert records.json()["count"] == 1


async def test_needs_action_keeps_the_totals_and_leaves_out_who_is_in_order(
    async_client: httpx.AsyncClient, db_async: AsyncSession, team: Team
) -> None:
    await require(async_client, team.manager, team.department, valid_months=24)
    await completed(db_async, team.staff, team.department)
    body = await matrix(async_client, team.manager, needs_action=True)
    assert str(team.staff.id) not in statuses(body)
    assert body["count"] == 2
    assert body["totals"]["valid"] == 1


async def test_a_manager_sets_training_for_their_own_department_only(
    async_client: httpx.AsyncClient, team: Team
) -> None:
    refused = await require(async_client, team.manager, team.elsewhere)
    unknown = await async_client.post(
        f"{API}/training-requirements",
        headers=headers(team.manager),
        json={
            "organisation_id": "gaa",
            "department_id": "no-such-department",
            "course_name": "Fire safety",
        },
    )
    assert refused.status_code == unknown.status_code == 403
    assert refused.json() == unknown.json()
    assert (await require(async_client, team.staff, team.department)).status_code == 403


async def test_saving_again_changes_the_period_and_removing_ends_it(
    async_client: httpx.AsyncClient, team: Team
) -> None:
    first = await require(async_client, team.manager, team.department, valid_months=12)
    again = await require(
        async_client,
        team.manager,
        team.department,
        course_name="FIRE safety",
        valid_months=24,
    )
    assert again.json()["id"] == first.json()["id"]
    listed = await async_client.get(
        f"{API}/training-requirements",
        headers=headers(team.manager),
        params={"organisation_id": "gaa"},
    )
    [item] = listed.json()["data"]
    assert (item["valid_months"], item["can_remove"]) == (24, True)
    [offered] = listed.json()["departments"]
    assert offered["positions"] == ["Clerk", "Duty Officer", "Manager"]

    path = f"{API}/training-requirements/{item['id']}"
    hidden = await async_client.delete(path, headers=headers(team.staff))
    assert hidden.status_code == 403
    removed = await async_client.delete(path, headers=headers(team.manager))
    assert removed.status_code == 204
    twice = await async_client.delete(path, headers=headers(team.manager))
    assert twice.status_code == 404
    assert (await matrix(async_client, team.manager))["courses"] == []
    # Ended is not taken: the same course can be required again.
    back = await require(async_client, team.manager, team.department)
    assert back.status_code == 201


async def test_another_organisation_sees_and_guesses_nothing(
    async_client: httpx.AsyncClient, db_async: AsyncSession, team: Team
) -> None:
    db_async.add(Organisation(id="other-tr", code="OTHERTR", name="Other"))
    await db_async.commit()
    department = await make_department(db_async, organisation_id="other-tr")
    outsider = await make_user(db_async)
    await make_employee(db_async, user=outsider, department_id=department.id)
    role, _ = await make_role_with_permission(db_async, *MANAGER_KEYS)
    await assign_role(
        db_async,
        user=outsider,
        role=role,
        scope=RoleAssignmentScope.ALL,
        organisation_id="other-tr",
    )
    requirement = await require(async_client, team.manager, team.department)
    for path in ("training-matrix", "training-requirements"):
        refused = await async_client.get(
            f"{API}/{path}",
            headers=headers(outsider),
            params={"organisation_id": "gaa"},
        )
        assert refused.status_code == 403
    removed = await async_client.delete(
        f"{API}/training-requirements/{requirement.json()['id']}",
        headers=headers(outsider),
    )
    assert removed.status_code == 404


async def test_recording_training_puts_it_in_the_matrix_and_archiving_takes_it_out(
    async_client: httpx.AsyncClient, team: Team
) -> None:
    await require(async_client, team.manager, team.department)
    employees = await async_client.get(
        f"{API}/training-employees",
        headers=headers(team.manager),
        params={"organisation_id": "gaa"},
    )
    assert employees.status_code == 200, employees.text
    created = await async_client.post(
        f"{API}/training-records",
        headers=headers(team.manager),
        json={
            "organisation_id": "gaa",
            "user_id": str(team.staff.id),
            "course_name": "Fire safety",
            "provider": "Training provider",
            "completed_on": local_today().isoformat(),
            "result": "completed",
        },
    )
    assert created.status_code == 201, created.text
    shown = statuses(await matrix(async_client, team.manager))
    assert shown[str(team.staff.id)] == {"fire safety": "valid"}
    archived = await async_client.post(
        f"{API}/training-records/{created.json()['id']}/archive",
        headers=headers(team.manager),
        json={"reason": "Entered twice"},
    )
    assert archived.status_code == 200, archived.text
    shown = statuses(await matrix(async_client, team.manager))
    assert shown[str(team.staff.id)] == {"fire safety": "missing"}


# ── Reminders ────────────────────────────────────────────────────────────────


async def reminders(db: AsyncSession, user: User) -> int:
    return (
        await db.scalar(
            select(func.count())
            .select_from(Notification)
            .where(
                Notification.recipient_user_id == user.id,
                Notification.event_key == "training.expiring",
            )
        )
        or 0
    )


async def sweep(db: AsyncSession) -> None:
    await hr_notifications.sweep_training_expiry(db)
    await db.commit()


async def test_the_person_and_the_supervisor_hear_once_at_60_30_and_7_days(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    team: Team,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    employment = await db_async.scalar(
        select(EmploymentRecord).where(EmploymentRecord.user_id == team.staff.id)
    )
    assert employment is not None
    employment.supervisor_id = team.manager.id
    await db_async.commit()
    # The certificate has no end of its own: the required period gives it one.
    await require(async_client, team.manager, team.department, valid_months=12)
    done = local_today()
    end = add_months(done, 12)
    await completed(db_async, team.staff, team.department, completed_on=done)
    heard = 0
    # 45 days left: the 60-day job was missed, so the current reminder goes out late.
    # The day after 7 days left nothing new is said.
    for days_left, expected in ((61, 0), (45, 1), (30, 2), (7, 3), (6, 3), (-1, 3)):
        day = end - timedelta(days=days_left)
        monkeypatch.setattr(hr_notifications, "today", lambda day=day: day)
        await sweep(db_async)
        await sweep(db_async)
        heard = await reminders(db_async, team.staff)
        assert heard == expected, days_left
        assert await reminders(db_async, team.manager) == expected, days_left


async def test_newer_training_and_leaving_stop_the_reminders(
    db_async: AsyncSession, team: Team
) -> None:
    soon = local_today() + timedelta(days=10)
    for user in (team.staff, team.colleague):
        await completed(db_async, user, team.department, expires_on=soon)
    await completed(
        db_async,
        team.staff,
        team.department,
        completed_on=local_today(),
        expires_on=local_today() + timedelta(days=700),
    )
    employment = await db_async.scalar(
        select(EmploymentRecord).where(EmploymentRecord.user_id == team.colleague.id)
    )
    assert employment is not None
    employment.end_date = local_today() - timedelta(days=1)
    await db_async.commit()
    await sweep(db_async)
    assert await reminders(db_async, team.staff) == 0
    assert await reminders(db_async, team.colleague) == 0


@pytest.mark.parametrize(
    ("starts_in", "counts"),
    [
        pytest.param(1, False, id="starts-tomorrow"),
        pytest.param(0, True, id="starts-today"),
        pytest.param(None, True, id="no-start-date"),
    ],
)
async def test_training_is_asked_of_people_from_their_first_day(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    team: Team,
    starts_in: int | None,
    counts: bool,
) -> None:
    await require(async_client, team.manager, team.department)
    await completed(
        db_async,
        team.staff,
        team.department,
        expires_on=local_today() + timedelta(days=10),
    )
    employment = await db_async.scalar(
        select(EmploymentRecord).where(EmploymentRecord.user_id == team.staff.id)
    )
    assert employment is not None
    employment.start_date = (
        None if starts_in is None else local_today() + timedelta(days=starts_in)
    )
    await db_async.commit()
    body = await matrix(async_client, team.manager)
    assert (str(team.staff.id) in statuses(body)) is counts
    assert body["totals"]["ends_soon"] == int(counts)
    await sweep(db_async)
    assert await reminders(db_async, team.staff) == int(counts)


@pytest.mark.parametrize("own_pages", [False, True])
@pytest.mark.parametrize("way_in", ["supervisor", "role", "both"])
@pytest.mark.parametrize(
    ("starts_in", "told"),
    [
        pytest.param(1, 0, id="starts-tomorrow"),
        pytest.param(0, 1, id="starts-today"),
        pytest.param(None, 1, id="no-start-date"),
    ],
)
async def test_nobody_is_told_of_training_before_their_own_first_day(
    db_async: AsyncSession,
    team: Team,
    monkeypatch: pytest.MonkeyPatch,
    starts_in: int | None,
    told: int,
    way_in: str,
    own_pages: bool,
) -> None:
    """The supervisor and the HR role are two ways in, and each can have its own link."""
    if own_pages:

        async def link(
            _db: Any, _org: Any, path: str, *, page: str | None = None
        ) -> str:
            return page or path

        monkeypatch.setattr(hr_notifications, "hr_link", link)
    officer = await make_user(db_async)
    record = await make_employee(
        db_async, user=officer, department_id=team.department.id
    )
    record.start_date = (
        None if starts_in is None else local_today() + timedelta(days=starts_in)
    )
    hr_role, _ = await make_role_with_permission(db_async, role_name="hr-admin")
    # An administrator without an employment record has no first day to wait for.
    administrator = await make_user(db_async)
    for user in (
        (administrator, officer) if way_in != "supervisor" else (administrator,)
    ):
        await assign_role(
            db_async, user=user, role=hr_role, scope=RoleAssignmentScope.ALL
        )
    if way_in != "role":
        employment = await db_async.scalar(
            select(EmploymentRecord).where(EmploymentRecord.user_id == team.staff.id)
        )
        assert employment is not None
        employment.supervisor_id = officer.id
    await completed(
        db_async,
        team.staff,
        team.department,
        expires_on=local_today() + timedelta(days=10),
    )
    await db_async.commit()
    await sweep(db_async)
    assert await reminders(db_async, officer) == told
    assert await reminders(db_async, administrator) == 1
    assert await reminders(db_async, team.staff) == 1


@pytest.mark.parametrize("own_pages", [False, True])
@pytest.mark.parametrize(
    ("starts_in", "told"),
    [
        pytest.param(1, 0, id="starts-tomorrow"),
        pytest.param(0, 1, id="starts-today"),
        pytest.param(None, 1, id="no-start-date"),
    ],
)
async def test_somebody_added_while_the_reminders_run_waits_for_their_first_day(
    db_async: AsyncSession,
    team: Team,
    monkeypatch: pytest.MonkeyPatch,
    starts_in: int | None,
    told: int,
    own_pages: bool,
) -> None:
    officer = await make_user(db_async)
    hr_role, _ = await make_role_with_permission(db_async, role_name="hr-admin")
    await completed(
        db_async,
        team.staff,
        team.department,
        expires_on=local_today() + timedelta(days=10),
    )
    await db_async.commit()
    real_leads = hr_notifications._leads

    async def leads(db: AsyncSession, *args: Any) -> list[int]:
        """HR enters the officer after the job has read who works here."""
        record = await make_employee(db, user=officer, department_id=team.department.id)
        record.start_date = (
            None if starts_in is None else local_today() + timedelta(days=starts_in)
        )
        await assign_role(db, user=officer, role=hr_role, scope=RoleAssignmentScope.ALL)
        employment = await db.scalar(
            select(EmploymentRecord).where(EmploymentRecord.user_id == team.staff.id)
        )
        assert employment is not None
        employment.supervisor_id = officer.id
        await db.flush()
        return await real_leads(db, *args)

    async def link(_db: Any, _org: Any, path: str, *, page: str | None = None) -> str:
        return (page if own_pages else None) or path

    monkeypatch.setattr(hr_notifications, "_leads", leads)
    monkeypatch.setattr(hr_notifications, "hr_link", link)
    await sweep(db_async)
    assert await reminders(db_async, officer) == told
    assert await reminders(db_async, team.staff) == 1


@pytest.mark.parametrize("own_pages", [False, True])
async def test_a_role_given_between_two_notices_does_not_bring_the_owners_notice(
    db_async: AsyncSession,
    team: Team,
    monkeypatch: pytest.MonkeyPatch,
    own_pages: bool,
) -> None:
    """The list of people is read once: whoever gets the HR role after it is not told,
    and the person's own page goes to that person alone."""
    hr_role, _ = await make_role_with_permission(db_async, role_name="hr-admin")
    administrator = await make_user(db_async)
    await assign_role(
        db_async, user=administrator, role=hr_role, scope=RoleAssignmentScope.ALL
    )
    late = await make_user(db_async)
    await completed(
        db_async,
        team.staff,
        team.department,
        expires_on=local_today() + timedelta(days=10),
    )
    await db_async.commit()
    real_notify = hr_notifications.notification_service.notify
    calls = 0

    async def notify(db: AsyncSession, **kwargs: Any) -> int:
        nonlocal calls
        calls += 1
        if calls == 1:
            await assign_role(
                db, user=late, role=hr_role, scope=RoleAssignmentScope.ALL
            )
        return await real_notify(db, **kwargs)

    async def link(_db: Any, _org: Any, path: str, *, page: str | None = None) -> str:
        return (page if own_pages else None) or path

    monkeypatch.setattr(hr_notifications.notification_service, "notify", notify)
    monkeypatch.setattr(hr_notifications, "hr_link", link)
    await sweep(db_async)
    told = await db_async.execute(
        select(Notification.recipient_user_id, Notification.link_path).where(
            Notification.event_key == "training.expiring"
        )
    )
    links = dict(told.tuples().all())
    assert links == {
        team.staff.id: "/me/training" if own_pages else "/hr/training",
        administrator.id: "/hr/training",
    }


@pytest.mark.parametrize("own_pages", [False, True])
@pytest.mark.parametrize(
    ("supervises", "told"),
    [
        pytest.param(False, 0, id="only-the-role"),
        pytest.param(True, 1, id="also-the-supervisor"),
    ],
)
async def test_a_role_taken_away_just_before_the_officers_notice_ends_it(
    db_async: AsyncSession,
    team: Team,
    monkeypatch: pytest.MonkeyPatch,
    supervises: bool,
    told: int,
    own_pages: bool,
) -> None:
    """With one shared link the officers' notice is the first, otherwise the second."""
    hr_role, _ = await make_role_with_permission(db_async, role_name="hr-admin")
    administrator = await make_user(db_async)
    await assign_role(
        db_async, user=administrator, role=hr_role, scope=RoleAssignmentScope.ALL
    )
    officer = await make_user(db_async)
    await make_employee(db_async, user=officer, department_id=team.department.id)
    grant = await assign_role(
        db_async, user=officer, role=hr_role, scope=RoleAssignmentScope.ALL
    )
    if supervises:
        employment = await db_async.scalar(
            select(EmploymentRecord).where(EmploymentRecord.user_id == team.staff.id)
        )
        assert employment is not None
        employment.supervisor_id = officer.id
    await completed(
        db_async,
        team.staff,
        team.department,
        expires_on=local_today() + timedelta(days=10),
    )
    await db_async.commit()
    real_notify = hr_notifications.notification_service.notify
    calls = 0

    async def notify(db: AsyncSession, **kwargs: Any) -> int:
        nonlocal calls
        calls += 1
        if calls == (2 if own_pages else 1):
            await db.delete(grant)
            await db.flush()
        return await real_notify(db, **kwargs)

    async def link(_db: Any, _org: Any, path: str, *, page: str | None = None) -> str:
        return (page if own_pages else None) or path

    monkeypatch.setattr(hr_notifications.notification_service, "notify", notify)
    monkeypatch.setattr(hr_notifications, "hr_link", link)
    await sweep(db_async)
    assert await reminders(db_async, officer) == told
    assert await reminders(db_async, administrator) == 1
    assert await reminders(db_async, team.staff) == 1
