"""The record of one person's lessons that an audit asks for (#1890)."""

import uuid
from datetime import timedelta
from typing import Any

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import RoleAssignmentScope, User
from src.config import settings
from src.feature_flags import service as flags
from src.hr.models import EmploymentRecord, Organisation
from src.hr.training.models import TrainingCheckResult
from src.utils.timezones import local_today
from tests.factories import (
    assign_role,
    make_department,
    make_role_with_permission,
    make_user,
)
from tests.hr.test_training_lessons import Office, office

__all__ = ["office"]

TODAY = local_today()
YESTERDAY = (TODAY - timedelta(days=1)).isoformat()


@pytest.mark.parametrize("only_a_check", [False, True])
async def test_employee_search_only_uses_lesson_history_when_switched_on(
    office: Office,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    only_a_check: bool,
) -> None:
    lesson = (await office.lesson())["id"]
    if only_a_check:
        db_async.add(
            TrainingCheckResult(
                organisation_id="gaa",
                lesson_id=uuid.UUID(lesson),
                user_id=office.learner.id,
                correct=1,
                total=1,
                questions_version="0" * 64,
            )
        )
    else:
        await office.level(office.manager, office.learner, lesson, "alone")
    await move(db_async, office.learner, office.elsewhere.id)
    assert office.learner.id in await listed(office, office.manager)
    monkeypatch.setattr(settings, "ENVIRONMENT", "production")
    flags.clear_cache()
    assert office.learner.id not in await listed(office, office.manager)
    assert office.colleague.id in await listed(office, office.manager)


async def record(
    office: Office, by: User, about: User | None = None, *, expect: int = 200
) -> Any:
    params = {"organisation_id": "gaa"}
    if about:
        params["user_id"] = str(about.id)
    return await office.send(
        "GET", "/training-lesson-record", by, expect, params=params
    )


async def listed(office: Office, by: User) -> set[uuid.UUID]:
    people = await office.send(
        "GET", "/training-employees", by, 200, params={"organisation_id": "gaa"}
    )
    return {uuid.UUID(item["user_id"]) for item in people["data"]}


async def move(db: AsyncSession, user: User, department_id: str) -> None:
    employment = await db.scalar(
        select(EmploymentRecord).where(EmploymentRecord.user_id == user.id)
    )
    assert employment
    employment.department_id = department_id
    await db.commit()


async def supervisor_of(db: AsyncSession, department_id: str) -> User:
    user = await make_user(db)
    role, _ = await make_role_with_permission(db, "hr.training.read.department")
    await assign_role(
        db,
        user=user,
        role=role,
        scope=RoleAssignmentScope.DEPARTMENT,
        department_id=department_id,
    )
    return user


async def test_it_keeps_every_level_and_who_signed_it_off(office: Office) -> None:
    one, two = [(await office.lesson(n))["id"] for n in (1, 2)]
    await office.path(lesson_ids=[one, two])
    await office.level(
        office.manager,
        office.learner,
        one,
        "with_help",
        taught_on=YESTERDAY,
        trained_by=str(office.trainer.id),
    )
    wrong = await office.level(office.manager, office.learner, one, "can_teach")
    await office.send(
        "POST",
        f"/training-levels/{wrong['id']}/withdraw",
        office.manager,
        200,
        json={"organisation_id": "gaa", "reason": "Wrong person, said a colleague"},
    )
    await office.send("DELETE", f"/training-lessons/{one}", office.manager, 204)

    mine = await record(office, office.learner)
    assert mine == {
        **(await record(office, office.manager, office.learner)),
        "covers": None,
        "made_at": mine["made_at"],
        "made_by_name": mine["name"],
    }
    first, second = mine["lessons"]
    # The web app reads a time only with its zone.
    times = [mine["made_at"], first["entries"][1]["withdrawn_at"]]
    times += [entry["recorded_at"] for entry in first["entries"]]
    assert all(time.endswith("Z") for time in times), times
    # An ended lesson stays, and what was withdrawn does not count.
    assert (first["ended"], first["needed"], first["level"]) == (
        True,
        False,
        "with_help",
    )
    assert [entry["level"] for entry in first["entries"]] == ["with_help", "can_teach"]
    helped, withdrawn = first["entries"]
    names = [
        f"{user.first_name} {user.last_name}"
        for user in (office.trainer, office.manager)
    ]
    assert [helped["trained_by_name"], helped["recorded_by_name"]] == names
    assert helped["withdrawn_at"] is None
    assert withdrawn["withdrawn_by_name"] == names[1]
    assert "Wrong person" not in str(mine)
    assert (second["needed"], second["level"], second["entries"]) == (True, None, [])


async def test_only_the_person_and_who_reads_their_training(
    office: Office, db_async: AsyncSession
) -> None:
    lesson = (await office.lesson())["id"]
    await office.path(lesson_ids=[lesson])
    await office.level(office.manager, office.trainer, lesson, "can_teach")
    await office.level(office.trainer, office.learner, lesson, "seen")
    supervisor = await supervisor_of(db_async, office.department.id)
    other = await supervisor_of(db_async, office.elsewhere.id)
    nobody = User(id=uuid.uuid4())

    assert len((await record(office, supervisor, office.learner))["lessons"]) == 1
    for by, about in (
        (office.trainer, office.learner),
        (office.colleague, office.learner),
        (other, office.learner),
        (office.manager, office.stranger),
        (office.manager, nobody),
    ):
        await record(office, by, about, expect=403)

    # The trainer sees the learner's level in the list, but cannot open the record.
    shown = (await office.progress(office.trainer))["data"]
    assert {
        person["user_id"]: person["can_open_record"]
        for person in shown
        if person["user_id"] != str(office.colleague.id)
    } == {
        str(office.trainer.id): True,
        str(office.learner.id): False,
        str(office.manager.id): False,
    }


@pytest.mark.parametrize("leaves", [False, True])
async def test_somebody_who_moved_or_left_keeps_the_record(
    office: Office, db_async: AsyncSession, leaves: bool
) -> None:
    lesson = (await office.lesson())["id"]
    await office.level(office.manager, office.learner, lesson, "alone")
    if leaves:
        employment = await db_async.scalar(
            select(EmploymentRecord).where(
                EmploymentRecord.user_id == office.learner.id
            )
        )
        assert employment
        employment.end_date = TODAY - timedelta(days=1)
        await db_async.commit()
    else:
        await move(db_async, office.learner, office.elsewhere.id)
    kept = await record(office, office.manager, office.learner)
    assert [item["level"] for item in kept["lessons"]] == ["alone"]
    assert kept["works_here"] is not leaves
    # The new department is outside what this manager may read.
    assert kept["department_name"] == (office.department.name if leaves else None)
    assert kept["job_hidden"] is not leaves
    assert kept["covers"] == [office.department.name]
    # The list of people still leads to it.
    assert office.learner.id in await listed(office, office.manager)
    assert len((await record(office, office.learner))["lessons"]) == 1

    new = await supervisor_of(db_async, office.elsewhere.id)
    if not leaves:
        # Their new supervisor may open the record; the old department is not in it.
        assert (await record(office, new, office.learner))["lessons"] == []


async def test_the_list_leads_to_a_check_result_only_in_its_department(
    office: Office, db_async: AsyncSession
) -> None:
    lesson = (await office.lesson())["id"]
    db_async.add(
        TrainingCheckResult(
            organisation_id="gaa",
            lesson_id=uuid.UUID(lesson),
            user_id=office.learner.id,
            correct=1,
            total=2,
            questions_version="0" * 64,
        )
    )
    await move(db_async, office.learner, office.elsewhere.id)
    assert office.learner.id in await listed(office, office.manager)
    unrelated = await supervisor_of(db_async, (await make_department(db_async)).id)
    assert office.learner.id not in await listed(office, unrelated)


@pytest.mark.parametrize("only_a_check", [False, True])
async def test_somebody_who_changed_organisation_opens_their_own_record(
    office: Office, db_async: AsyncSession, only_a_check: bool
) -> None:
    lesson = (await office.lesson())["id"]
    if only_a_check:
        db_async.add(
            TrainingCheckResult(
                organisation_id="gaa",
                lesson_id=uuid.UUID(lesson),
                user_id=office.learner.id,
                correct=1,
                total=2,
                questions_version="0" * 64,
            )
        )
    else:
        await office.level(office.manager, office.learner, lesson, "alone")
    db_async.add(Organisation(id="other", code="OTHER", name="Other organisation"))
    await db_async.flush()
    department = await make_department(db_async, organisation_id="other")
    for user in (office.learner, office.colleague):
        employment = await db_async.scalar(
            select(EmploymentRecord).where(EmploymentRecord.user_id == user.id)
        )
        assert employment
        employment.organisation_id = "other"
        employment.department_id = department.id
    await db_async.commit()

    mine = await record(office, office.learner)
    assert [item["level"] for item in mine["lessons"]] == [
        None if only_a_check else "alone"
    ]
    assert (mine["works_here"], mine["department_name"]) == (False, None)
    # Only that: nobody else's record, and nothing for who learned nothing there.
    await record(office, office.learner, office.trainer, expect=403)
    await record(office, office.colleague, expect=403)
    await office.send(
        "GET",
        "/training-course",
        office.learner,
        403,
        params={"organisation_id": "gaa"},
    )
