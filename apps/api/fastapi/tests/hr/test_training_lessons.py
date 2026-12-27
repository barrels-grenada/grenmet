"""Lessons that colleagues teach each other: paths, levels and who may record (#1890)."""

import re
import uuid
from dataclasses import dataclass
from datetime import timedelta
from typing import Any

import httpx
import pytest
from fastapi.routing import APIRoute
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.auth.models import RoleAssignmentScope, User
from src.auth.utils import create_access_token
from src.config import settings
from src.feature_flags import service as flags
from src.hr.models import Department, EmploymentRecord, EmploymentStatus
from src.hr.training.lesson_router import router
from src.hr.training.lessons import _free_number
from src.hr.training.models import TrainingLevelEntry
from src.utils.timezones import local_today
from tests.factories import (
    assign_role,
    make_department,
    make_employee,
    make_role_with_permission,
    make_user,
)

API = "/api/v1/hr"
ORG = {"organisation_id": "gaa"}
KEYS = (
    "hr.training.manage",
    "hr.training_course.set",
    "hr.training_course.remove",
    "hr.training_levels.record",
    "hr.training_levels.withdraw",
)


def headers(user: User) -> dict[str, str]:
    token = create_access_token(user.id, expires_delta=timedelta(minutes=5))
    return {"Authorization": f"Bearer {token}"}


@dataclass
class Office:
    client: httpx.AsyncClient
    department: Department
    elsewhere: Department
    manager: User
    trainer: User
    learner: User
    colleague: User
    stranger: User

    async def send(
        self, method: str, path: str, user: User, expect: int, **kwargs: Any
    ) -> Any:
        response = await self.client.request(
            method, f"{API}{path}", headers=headers(user), **kwargs
        )
        assert response.status_code == expect, response.text
        return response.json() if response.content else None

    async def lesson(
        self, number: int = 1, *, expect: int = 201, **changes: Any
    ) -> Any:
        user = changes.pop("by", self.manager)
        return await self.send(
            "POST",
            "/training-lessons",
            user,
            expect,
            json={
                "organisation_id": "gaa",
                "department_id": self.department.id,
                "number": number,
                "title": f"Made-up lesson {number}",
                **changes,
            },
        )

    async def path(self, *, expect: int = 201, **changes: Any) -> Any:
        user = changes.pop("by", self.manager)
        return await self.send(
            "POST",
            "/training-paths",
            user,
            expect,
            json={
                "organisation_id": "gaa",
                "department_id": self.department.id,
                "name": "Basics",
                "everyone": True,
                "lesson_ids": [],
                "member_ids": [],
                **changes,
            },
        )

    async def level(
        self,
        by: User,
        learner: User,
        lesson_id: str,
        level: str,
        *,
        expect: int = 201,
        **changes: Any,
    ) -> Any:
        return await self.send(
            "POST",
            "/training-levels",
            by,
            expect,
            json={
                "organisation_id": "gaa",
                "lesson_id": lesson_id,
                "user_id": str(learner.id),
                "level": level,
                "taught_on": local_today().isoformat(),
                **changes,
            },
        )

    async def progress(self, user: User, **params: Any) -> Any:
        return await self.send(
            "GET",
            "/training-progress",
            user,
            200,
            params={"organisation_id": "gaa", **params},
        )


@pytest.fixture
async def office(async_client: httpx.AsyncClient, db_async: AsyncSession) -> Office:
    department = await make_department(db_async)
    elsewhere = await make_department(db_async)
    people = [await make_user(db_async) for _ in range(5)]
    for user in people[:4]:
        await make_employee(db_async, user=user, department_id=department.id)
    await make_employee(db_async, user=people[4], department_id=elsewhere.id)
    role, _ = await make_role_with_permission(db_async, *KEYS)
    await assign_role(
        db_async,
        user=people[0],
        role=role,
        scope=RoleAssignmentScope.DEPARTMENT,
        department_id=department.id,
    )
    return Office(async_client, department, elsewhere, *people)


def people(body: Any) -> dict[str, dict[str, Any]]:
    """Level by lesson, by person."""
    return {
        person["user_id"]: {
            cell["lesson_id"]: cell["level"] for cell in person["cells"]
        }
        for person in body["data"]
    }


def cell(body: Any, user: User, lesson_id: str) -> Any:
    return next(
        item
        for person in body["data"]
        if person["user_id"] == str(user.id)
        for item in person["cells"]
        if item["lesson_id"] == lesson_id
    )


# ── Lessons and paths ────────────────────────────────────────────────────────


async def test_a_path_shows_its_lessons_in_its_own_order(office: Office) -> None:
    one, two, three = [(await office.lesson(n))["id"] for n in (1, 2, 3)]
    await office.path(lesson_ids=[three, one])
    await office.path(
        name="Observers",
        everyone=False,
        lesson_ids=[two, one],
        member_ids=[str(office.learner.id)],
    )
    mine = await office.progress(office.learner, own_only=True)
    # Every path of the person, each lesson once, in the order of the paths.
    assert [c["lesson_id"] for c in mine["data"][0]["cells"]] == [three, one, two]
    assert mine["data"][0]["paths"] == ["Basics", "Observers"]
    other = await office.progress(office.colleague, own_only=True)
    assert [c["lesson_id"] for c in other["data"][0]["cells"]] == [three, one]


async def test_only_the_key_holder_changes_the_course(office: Office) -> None:
    lesson = await office.lesson()
    path = await office.path(lesson_ids=[lesson["id"]])
    await office.lesson(2, by=office.learner, expect=403)
    await office.path(by=office.learner, name="Mine", expect=403)
    await office.lesson(2, department_id=office.elsewhere.id, expect=403)
    for method, kind, item in (
        ("PUT", "lessons", lesson),
        ("PUT", "paths", path),
        ("DELETE", "lessons", lesson),
        ("DELETE", "paths", path),
    ):
        body = {
            "lessons": {"title": "Changed"},
            "paths": {
                "name": "Changed",
                "everyone": True,
                "lesson_ids": [],
                "member_ids": [],
            },
        }[kind]
        await office.send(
            method,
            f"/training-{kind}/{item['id']}",
            office.learner,
            404,
            **({"json": body} if method == "PUT" else {}),
        )


async def test_a_lesson_changes_and_ends_and_keeps_its_number(
    office: Office,
) -> None:
    lesson = await office.lesson(link_url="https://lessons.example.org/1")
    await office.lesson(1, expect=409)
    changed = await office.send(
        "PUT",
        f"/training-lessons/{lesson['id']}",
        office.manager,
        200,
        json={"number": 5, "title": "Better title", "minutes": 10},
    )
    assert (changed["title"], changed["minutes"], changed["link_url"]) == (
        "Better title",
        10,
        None,
    )
    # A course file finds the lesson by its number, so a change of it is not taken.
    assert changed["number"] == 1
    await office.path(lesson_ids=[lesson["id"]])
    await office.send(
        "DELETE", f"/training-lessons/{lesson['id']}", office.manager, 204
    )
    mine = await office.progress(office.learner, own_only=True)
    assert mine["data"][0]["cells"] == []
    await office.lesson(1, expect=409)
    course = await office.send(
        "GET",
        "/training-course",
        office.manager,
        200,
        params={"organisation_id": "gaa"},
    )
    assert (course["lessons"], course["next_number"]) == ([], 2)


@pytest.mark.parametrize(
    ("used", "free"), [(set(), 1), ({1, 7}, 8), ({1, 999}, 2), (set(range(1000)), None)]
)
def test_the_next_number_was_never_used(used: set[int], free: int | None) -> None:
    assert _free_number(used) == free


@pytest.mark.parametrize(
    "link", ["http://lessons.example.org/1", "javascript:alert(1)", "lessons"]
)
async def test_a_link_is_https(office: Office, link: str) -> None:
    await office.lesson(link_url=link, expect=422)


async def test_a_lesson_text_is_read_in_the_department_and_written_with_the_key(
    office: Office,
) -> None:
    lesson = await office.lesson(recording_url="https://recordings.example.org/1")
    assert (lesson["has_text"], lesson["recording_url"]) == (
        False,
        "https://recordings.example.org/1",
    )
    url = f"/training-lessons/{lesson['id']}"
    text = {"body": "  ## Steps\n\n1. Open the made-up page.\n"}
    await office.send("PUT", f"{url}/text", office.trainer, 404, json=text)
    await office.send("PUT", f"{url}/text", office.manager, 200, json=text)

    read = await office.send("GET", url, office.learner, 200, params=ORG)
    assert read["body"] == "## Steps\n\n1. Open the made-up page."
    assert (read["has_text"], read["can_set"]) == (True, False)
    assert (await office.send("GET", url, office.manager, 200, params=ORG))[
        "can_set"
    ] is True
    # Another department gets the same answer as for a lesson that does not exist.
    await office.send("GET", url, office.stranger, 404, params=ORG)
    await office.send(
        "GET", f"/training-lessons/{uuid.uuid4()}", office.learner, 404, params=ORG
    )


async def test_changing_a_lesson_keeps_its_text(office: Office) -> None:
    lesson = await office.lesson()
    url = f"/training-lessons/{lesson['id']}"
    await office.send(
        "PUT", f"{url}/text", office.manager, 200, json={"body": "Made-up text"}
    )
    changed = await office.send(
        "PUT", url, office.manager, 200, json={"number": 2, "title": "New title"}
    )
    assert changed["has_text"] is True
    listed = await office.progress(office.learner)
    assert listed["lessons"][0]["has_text"] is True
    # The long text is only in the lesson itself, never in a list.
    assert "body" not in listed["lessons"][0]

    emptied = await office.send(
        "PUT", f"{url}/text", office.manager, 200, json={"body": "   "}
    )
    assert (emptied["body"], emptied["has_text"]) == (None, False)


async def test_an_ended_lesson_cannot_be_read_or_written(office: Office) -> None:
    lesson = await office.lesson()
    url = f"/training-lessons/{lesson['id']}"
    await office.send("DELETE", url, office.manager, 204)
    await office.send("GET", url, office.manager, 404, params=ORG)
    await office.send("PUT", f"{url}/text", office.manager, 404, json={"body": "Text"})


async def test_a_recording_is_an_https_link(office: Office) -> None:
    await office.lesson(recording_url="javascript:alert(1)", expect=422)


async def test_a_path_takes_only_lessons_and_people_of_its_department(
    office: Office,
) -> None:
    await office.path(lesson_ids=[str(uuid.uuid4())], expect=400)
    await office.path(everyone=False, member_ids=[str(office.stranger.id)], expect=400)
    await office.path(member_ids=[str(office.learner.id)], expect=422)
    await office.path()
    await office.path(name=" basics ", expect=409)


async def test_a_path_is_replaced_as_a_whole(office: Office) -> None:
    one, two = [(await office.lesson(n))["id"] for n in (1, 2)]
    path = await office.path(
        everyone=False,
        lesson_ids=[one, two],
        member_ids=[str(office.learner.id), str(office.colleague.id)],
    )
    await office.send(
        "PUT",
        f"/training-paths/{path['id']}",
        office.manager,
        200,
        json={
            "name": "Forecasters",
            "everyone": False,
            "lesson_ids": [two],
            "member_ids": [str(office.colleague.id)],
        },
    )
    body = people(await office.progress(office.manager))
    assert body[str(office.learner.id)] == {}
    assert body[str(office.colleague.id)] == {two: None}


async def test_the_history_names_who_was_put_on_or_taken_off_a_path(
    office: Office, db_async: AsyncSession
) -> None:
    one, two = [(await office.lesson(n))["id"] for n in (1, 2)]
    learner, colleague = str(office.learner.id), str(office.colleague.id)
    path = await office.path(everyone=False, lesson_ids=[one], member_ids=[learner])

    async def change(lesson_ids: list[str]) -> None:
        await office.send(
            "PUT",
            f"/training-paths/{path['id']}",
            office.manager,
            200,
            json={
                "name": "Basics",
                "everyone": False,
                "lesson_ids": lesson_ids,
                "member_ids": [colleague],
            },
        )

    await change([two, one])
    await change([two, one])
    entries = [
        entry
        for entry in await db_async.scalars(
            select(AuditEntry)
            .where(
                AuditEntry.entity_type == "training_path",
                AuditEntry.entity_id == path["id"],
            )
            .order_by(AuditEntry.created_at)
        )
        if any(item["field"] == "lesson_ids" for item in entry.changes)
    ]
    assert [entry.actor_user_id for entry in entries] == [office.manager.id] * 2
    # The second, equal save adds nothing.
    first, second = [
        {item["field"]: (item["old"], item["new"]) for item in entry.changes}
        for entry in entries
    ]
    assert first == {"lesson_ids": ([], [one]), "people_put_on": (None, [learner])}
    assert second == {
        "lesson_ids": ([one], [two, one]),
        "people_put_on": (None, [colleague]),
        "people_taken_off": ([learner], None),
    }


async def test_the_course_page_shows_people_only_to_who_may_change_it(
    office: Office,
) -> None:
    lesson = await office.lesson()
    await office.path(
        everyone=False,
        lesson_ids=[lesson["id"]],
        member_ids=[str(office.learner.id)],
    )
    params = {"organisation_id": "gaa"}
    full = await office.send(
        "GET", "/training-course", office.manager, 200, params=params
    )
    assert (full["can_set"], full["can_remove"]) == (True, True)
    assert full["paths"][0]["member_ids"] == [str(office.learner.id)]
    assert str(office.colleague.id) in {p["user_id"] for p in full["people"]}
    plain = await office.send(
        "GET", "/training-course", office.colleague, 200, params=params
    )
    assert [item["id"] for item in plain["lessons"]] == [lesson["id"]]
    assert (plain["can_set"], plain["can_remove"]) == (False, False)
    assert plain["paths"][0]["member_ids"] == plain["people"] == []
    await office.send(
        "GET",
        "/training-course",
        office.stranger,
        403,
        params={**params, "department_id": office.department.id},
    )


# ── Who may record a level ───────────────────────────────────────────────────


async def test_whoever_can_teach_a_lesson_records_colleagues(office: Office) -> None:
    one, two = [(await office.lesson(n))["id"] for n in (1, 2)]
    await office.level(office.trainer, office.learner, one, "alone", expect=403)
    await office.level(office.manager, office.trainer, one, "can_teach")
    saved = await office.level(office.trainer, office.learner, one, "with_help")
    assert saved["trained_by"] == saved["recorded_by"] == str(office.trainer.id)
    # Only the lesson they can teach.
    await office.level(office.trainer, office.learner, two, "seen", expect=403)


async def test_only_the_key_holder_makes_somebody_a_trainer(office: Office) -> None:
    lesson = (await office.lesson())["id"]
    await office.level(office.manager, office.trainer, lesson, "can_teach")
    await office.level(office.trainer, office.learner, lesson, "can_teach", expect=403)
    # Nor may one trainer take the right from another.
    await office.level(office.manager, office.colleague, lesson, "can_teach")
    await office.level(office.trainer, office.colleague, lesson, "seen", expect=403)


async def test_nobody_records_themselves(office: Office) -> None:
    lesson = (await office.lesson())["id"]
    await office.level(office.manager, office.manager, lesson, "alone", expect=403)
    await office.level(office.manager, office.trainer, lesson, "can_teach")
    await office.level(office.trainer, office.trainer, lesson, "alone", expect=403)
    await office.level(
        office.manager,
        office.learner,
        lesson,
        "alone",
        trained_by=str(office.learner.id),
        expect=400,
    )


async def test_a_trainer_reaches_only_their_own_department(
    office: Office, db_async: AsyncSession
) -> None:
    lesson = (await office.lesson())["id"]
    await office.level(office.manager, office.trainer, lesson, "can_teach")
    await office.level(office.trainer, office.stranger, lesson, "seen", expect=403)
    # The right ends with the work in the department.
    record = await db_async.scalar(
        select(EmploymentRecord).where(EmploymentRecord.user_id == office.trainer.id)
    )
    assert record is not None
    record.department_id = office.elsewhere.id
    await db_async.commit()
    await office.level(office.trainer, office.learner, lesson, "seen", expect=403)
    old = await office.progress(office.trainer, department_id=office.department.id)
    assert old["data"] == []


async def test_the_key_reaches_only_its_department(office: Office) -> None:
    lesson = (await office.lesson())["id"]
    await office.level(office.manager, office.stranger, lesson, "seen", expect=403)


async def test_a_manager_names_who_taught(office: Office) -> None:
    lesson = (await office.lesson())["id"]
    saved = await office.level(
        office.manager,
        office.learner,
        lesson,
        "alone",
        trained_by=str(office.trainer.id),
        taught_on=(local_today() - timedelta(days=3)).isoformat(),
    )
    assert saved["trained_by"] == str(office.trainer.id)
    assert saved["recorded_by"] == str(office.manager.id)
    await office.level(office.manager, office.trainer, lesson, "can_teach")
    # A trainer records only their own teaching.
    await office.level(
        office.trainer,
        office.learner,
        lesson,
        "alone",
        trained_by=str(office.colleague.id),
        expect=403,
    )
    await office.level(
        office.manager,
        office.learner,
        lesson,
        "alone",
        trained_by=str(uuid.uuid4()),
        expect=400,
    )


async def test_a_level_is_not_dated_ahead(office: Office) -> None:
    lesson = (await office.lesson())["id"]
    await office.level(
        office.manager,
        office.learner,
        lesson,
        "seen",
        taught_on=(local_today() + timedelta(days=1)).isoformat(),
        expect=400,
    )


async def test_somebody_who_left_or_starts_later_takes_no_level(
    office: Office, db_async: AsyncSession
) -> None:
    lesson = (await office.lesson())["id"]
    record = await db_async.scalar(
        select(EmploymentRecord).where(EmploymentRecord.user_id == office.learner.id)
    )
    assert record is not None
    record.start_date = local_today() + timedelta(days=1)
    await db_async.commit()
    await office.level(office.manager, office.learner, lesson, "seen", expect=403)
    record.start_date = None
    record.status = EmploymentStatus.TERMINATED
    await db_async.commit()
    await office.level(office.manager, office.learner, lesson, "seen", expect=403)


# ── What counts ──────────────────────────────────────────────────────────────


async def test_the_newest_level_counts_and_a_withdrawn_one_does_not(
    office: Office, db_async: AsyncSession
) -> None:
    lesson = (await office.lesson())["id"]
    await office.path(lesson_ids=[lesson])
    earlier = (local_today() - timedelta(days=5)).isoformat()
    await office.level(
        office.manager, office.learner, lesson, "seen", taught_on=earlier
    )
    alone = await office.level(office.manager, office.learner, lesson, "alone")
    body = await office.progress(office.manager)
    assert cell(body, office.learner, lesson)["level"] == "alone"
    url = f"/training-levels/{alone['id']}/withdraw"
    reason = {"organisation_id": "gaa", "reason": "Wrong person"}
    await office.send("POST", url, office.trainer, 404, json=reason)
    await office.send("POST", url, office.manager, 200, json=reason)
    body = await office.progress(office.manager)
    assert cell(body, office.learner, lesson)["level"] == "seen"
    kept = await db_async.scalar(
        select(func.count())
        .select_from(TrainingLevelEntry)
        .where(TrainingLevelEntry.user_id == office.learner.id)
    )
    assert kept == 2


async def test_a_level_before_the_newest_day_is_refused_not_ignored(
    office: Office,
) -> None:
    lesson = (await office.lesson())["id"]
    await office.level(office.manager, office.trainer, lesson, "can_teach")
    yesterday = (local_today() - timedelta(days=1)).isoformat()
    # Taking the right to teach away for an earlier day would change nothing.
    await office.level(
        office.manager,
        office.trainer,
        lesson,
        "seen",
        taught_on=yesterday,
        expect=400,
    )


async def test_nobody_withdraws_an_entry_about_themselves(
    office: Office, db_async: AsyncSession
) -> None:
    lesson = (await office.lesson())["id"]
    await office.path(lesson_ids=[lesson])
    role, _ = await make_role_with_permission(db_async, *KEYS)
    await assign_role(
        db_async,
        user=office.colleague,
        role=role,
        scope=RoleAssignmentScope.DEPARTMENT,
        department_id=office.department.id,
    )
    await db_async.commit()
    await office.level(office.manager, office.colleague, lesson, "can_teach")
    lower = await office.level(office.manager, office.colleague, lesson, "seen")
    # Withdrawing it would make "can teach" count again.
    await office.send(
        "POST",
        f"/training-levels/{lower['id']}/withdraw",
        office.colleague,
        404,
        json={"organisation_id": "gaa", "reason": "Not agreed"},
    )
    body = await office.progress(office.colleague)
    assert cell(body, office.colleague, lesson)["can_withdraw"] is False
    assert cell(body, office.colleague, lesson)["level"] == "seen"


async def test_a_withdrawn_right_to_teach_ends_at_once(office: Office) -> None:
    lesson = (await office.lesson())["id"]
    right = await office.level(office.manager, office.trainer, lesson, "can_teach")
    await office.send(
        "POST",
        f"/training-levels/{right['id']}/withdraw",
        office.manager,
        200,
        json={"organisation_id": "gaa", "reason": "Entered by mistake"},
    )
    await office.level(office.trainer, office.learner, lesson, "seen", expect=403)


# ── Who is behind ────────────────────────────────────────────────────────────


async def test_the_list_starts_with_who_is_furthest_behind(office: Office) -> None:
    one, two = [(await office.lesson(n))["id"] for n in (1, 2)]
    await office.path(lesson_ids=[one, two])
    await office.level(office.manager, office.learner, one, "alone")
    await office.level(office.manager, office.trainer, one, "can_teach")
    await office.level(office.manager, office.trainer, two, "alone")
    await office.level(office.manager, office.colleague, one, "with_help")
    body = await office.progress(office.manager)
    left = {person["user_id"]: person["left"] for person in body["data"]}
    assert left == {
        str(office.manager.id): 2,
        str(office.colleague.id): 2,
        str(office.learner.id): 1,
        str(office.trainer.id): 0,
    }
    assert [person["left"] for person in body["data"]] == [2, 2, 1, 0]
    behind = await office.progress(office.manager, behind_only=True)
    assert str(office.trainer.id) not in people(behind)
    assert behind["count"] == 3


async def test_a_trainer_sees_colleagues_only_in_the_lessons_they_teach(
    office: Office,
) -> None:
    one, two = [(await office.lesson(n))["id"] for n in (1, 2)]
    await office.path(lesson_ids=[one, two])
    await office.level(office.manager, office.trainer, one, "can_teach")
    await office.level(office.manager, office.learner, two, "seen")
    seen = people(await office.progress(office.trainer))
    assert seen[str(office.learner.id)] == {one: None}
    # Their own row is whole.
    assert seen[str(office.trainer.id)] == {one: "can_teach", two: None}
    # Somebody who teaches nothing sees only themselves.
    assert set(people(await office.progress(office.colleague))) == {
        str(office.colleague.id)
    }


async def test_the_page_offers_only_levels_that_can_be_given(office: Office) -> None:
    lesson = (await office.lesson())["id"]
    await office.path(lesson_ids=[lesson])
    await office.level(office.manager, office.trainer, lesson, "can_teach")
    three = ["seen", "with_help", "alone"]
    body = await office.progress(office.trainer)
    assert cell(body, office.learner, lesson)["may_give"] == three
    assert cell(body, office.trainer, lesson)["may_give"] == []
    body = await office.progress(office.manager)
    assert cell(body, office.learner, lesson)["may_give"] == [*three, "can_teach"]
    assert cell(body, office.manager, lesson)["may_give"] == []
    assert cell(body, office.trainer, lesson)["can_withdraw"]


async def test_another_department_is_not_shown(office: Office) -> None:
    await office.path(lesson_ids=[(await office.lesson())["id"]])
    body = await office.progress(office.stranger, department_id=office.department.id)
    assert body["data"] == []


async def test_every_route_is_off_in_production(
    office: Office, monkeypatch: pytest.MonkeyPatch
) -> None:
    lesson = await office.lesson()
    monkeypatch.setattr(settings, "ENVIRONMENT", "production")
    flags.clear_cache()
    routes = [route for route in router.routes if isinstance(route, APIRoute)]
    assert routes
    for route in routes:
        path = API + re.sub(r"\{\w+\}", lesson["id"], route.path)
        for method in route.methods:
            nobody = await office.client.request(method, path)
            assert nobody.status_code == 401, (method, path)
            off = await office.client.request(
                method,
                path,
                headers=headers(office.manager),
                params={"organisation_id": "gaa"},
            )
            assert off.status_code == 404, (method, path)
            assert off.json()["detail"] == "Not found", (method, path)
