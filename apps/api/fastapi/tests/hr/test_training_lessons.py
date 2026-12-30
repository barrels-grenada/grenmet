"""Lessons that colleagues teach each other: paths, levels and who may record (#1890)."""

import asyncio
import re
import uuid
from dataclasses import dataclass
from datetime import date, timedelta
from typing import Any
from unittest.mock import AsyncMock

import httpx
import pytest
from fastapi.routing import APIRoute
from pydantic import ValidationError
from sqlalchemy import delete, func, select, update
from sqlalchemy.dialects import postgresql
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import registry
from src.audit.models import AuditEntry
from src.auth.models import (
    Permission,
    RoleAssignmentScope,
    RolePermissionLink,
    User,
    UserRoleAssignment,
)
from src.auth.utils import create_access_token
from src.baseline.console_guard import TRUSTED
from src.config import settings
from src.feature_flags import service as flags
from src.hr import service as hr_service
from src.hr.models import Department, EmploymentRecord, EmploymentStatus
from src.hr.schemas import EmploymentUpdate
from src.hr.training import checks, lessons, levels
from src.hr.training.lesson_router import router
from src.hr.training.lesson_schemas import TrainingLevelInput
from src.hr.training.models import TrainingLesson, TrainingLevelEntry, TrainingPath
from src.utils.datetime import utc_now
from src.utils.timezones import local_today
from tests.factories import (
    assign_role,
    make_department,
    make_employee,
    make_role_with_permission,
    make_user,
)
from tests.utils.lock_waits import wait_until_blocked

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
                "submission_id": str(uuid.uuid4()),
                **changes,
            },
        )

    async def progress(self, user: User, *, expect: int = 200, **params: Any) -> Any:
        return await self.send(
            "GET",
            "/training-progress",
            user,
            expect,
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


async def test_course_lock_compiles_to_for_no_key_update() -> None:
    session = AsyncMock(spec=AsyncSession)
    await lessons.lock_course(session, "ops")
    (statement,) = session.execute.await_args.args
    assert str(statement.compile(dialect=postgresql.dialect())).endswith(
        "FOR NO KEY UPDATE"
    )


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


@pytest.fixture
async def assigned_editor(office: Office, db_async: AsyncSession) -> User:
    # ``assign_role`` also stores the role on the person, which real grants do not.
    editor = await make_user(db_async)
    role, _ = await make_role_with_permission(db_async, *KEYS)
    db_async.add(
        UserRoleAssignment(
            organisation_id="gaa",
            user_id=editor.id,
            role_id=role.id,
            scope=RoleAssignmentScope.DEPARTMENT,
            department_id=office.department.id,
        )
    )
    await db_async.commit()
    return editor


async def test_a_role_held_only_by_assignment_may_record_a_level(
    office: Office, assigned_editor: User
) -> None:
    lesson = (await office.lesson(by=assigned_editor))["id"]
    await office.level(assigned_editor, office.learner, lesson, "can_teach")


async def test_an_assigned_role_may_read_and_manage_lessons(
    office: Office, assigned_editor: User
) -> None:
    lesson = await office.lesson()
    lesson_id = lesson["id"]
    await office.path(lesson_ids=[lesson_id])
    entry = await office.level(office.manager, office.learner, lesson_id, "seen")

    course = await office.send(
        "GET", "/training-course", assigned_editor, 200, params=ORG
    )
    assert course["can_set"]
    assert course["lessons"][0]["id"] == lesson_id
    progress = await office.progress(assigned_editor)
    assert cell(progress, office.learner, lesson_id)["can_withdraw"]
    changed = await office.send(
        "PUT",
        f"/training-lessons/{lesson_id}",
        assigned_editor,
        200,
        json={"title": "Revised", "updated_at": lesson["updated_at"]},
    )
    assert changed["title"] == "Revised"
    await office.send(
        "POST",
        f"/training-levels/{entry['id']}/withdraw",
        assigned_editor,
        200,
        json={**ORG, "reason": "Filed in error"},
    )
    record = await office.send(
        "GET",
        "/training-lesson-record",
        assigned_editor,
        200,
        params={**ORG, "user_id": str(office.learner.id)},
    )
    assert record["lessons"][0]["entries"][0]["withdrawn_at"] is not None


@pytest.mark.parametrize("edit", [False, True])
@pytest.mark.parametrize("change", ["lesson ended", "learner moved"])
async def test_path_saves_wait_for_the_course_and_employment(
    office: Office, db_async: AsyncSession, edit: bool, change: str
) -> None:
    lesson_id = (await office.lesson())["id"]
    path = await office.path() if edit else None
    payload = {
        "name": "Assigned lessons",
        "everyone": False,
        "lesson_ids": [lesson_id],
        "member_ids": [str(office.learner.id)],
    }
    if change == "lesson ended":
        await lessons.end(
            session=db_async,
            actor=office.manager,
            model=TrainingLesson,
            row_id=uuid.UUID(lesson_id),
        )
    else:
        await db_async.execute(
            select(User.id).where(User.id == office.learner.id).with_for_update(of=User)
        )
        await db_async.execute(
            update(EmploymentRecord)
            .where(EmploymentRecord.user_id == office.learner.id)
            .values(department_id=office.elsewhere.id)
        )
    async with asyncio.TaskGroup() as tasks:
        save = tasks.create_task(
            office.send(
                "PUT",
                f"/training-paths/{path['id']}",
                office.manager,
                400,
                json={**payload, "updated_at": path["updated_at"]},
            )
            if path
            else office.path(expect=400, **payload)
        )
        try:
            await wait_until_blocked()
            if path and change == "lesson ended":
                await db_async.execute(
                    select(TrainingPath.id)
                    .where(TrainingPath.id == uuid.UUID(path["id"]))
                    .with_for_update(nowait=True)
                )
        finally:
            await db_async.commit()
    assert save.result()["detail"] == (
        "Choose lessons of this department"
        if change == "lesson ended"
        else "Choose people who work in this department"
    )


async def test_path_change_rechecks_the_role_key_after_the_course_lock(
    office: Office, db_async: AsyncSession, assigned_editor: User
) -> None:
    path = await office.path()
    role_id = await db_async.scalar(
        select(UserRoleAssignment.role_id).where(
            UserRoleAssignment.user_id == assigned_editor.id
        )
    )
    permission_id = await db_async.scalar(
        select(Permission.id).where(Permission.key == lessons.COURSE_SET_KEY)
    )
    await lessons.lock_course(db_async, office.department.id)
    await db_async.execute(
        delete(RolePermissionLink).where(
            RolePermissionLink.role_id == role_id,
            RolePermissionLink.permission_id == permission_id,
        )
    )
    async with asyncio.TaskGroup() as tasks:
        tasks.create_task(
            office.send(
                "PUT",
                f"/training-paths/{path['id']}",
                assigned_editor,
                404,
                json={
                    "name": "Revised",
                    "everyone": True,
                    "lesson_ids": [],
                    "member_ids": [],
                    "updated_at": path["updated_at"],
                },
            )
        )
        try:
            await wait_until_blocked()
        finally:
            await db_async.commit()
    assert (
        await db_async.scalar(
            select(TrainingPath.name).where(TrainingPath.id == uuid.UUID(path["id"]))
        )
        == path["name"]
    )


async def test_lesson_ending_rechecks_superuser_after_the_course_lock(
    office: Office, db_async: AsyncSession
) -> None:
    lesson = await office.lesson()
    editor = await make_user(db_async, superuser=True)
    await lessons.lock_course(db_async, office.department.id)
    await db_async.execute(
        update(User).where(User.id == editor.id).values(is_superuser=False)
    )
    url = f"/training-lessons/{lesson['id']}"
    async with asyncio.TaskGroup() as tasks:
        tasks.create_task(office.send("DELETE", url, editor, 404))
        try:
            await wait_until_blocked()
        finally:
            await db_async.commit()
    await office.send("GET", url, office.manager, 200, params=ORG)


@pytest.mark.parametrize("field", ["organisation_id", "department_id"])
async def test_course_query_rejects_nul(office: Office, field: str) -> None:
    response = await office.send(
        "GET",
        "/training-course",
        office.manager,
        422,
        params={**ORG, field: "bad\x00id"},
    )
    assert response["errors"][0]["loc"] == ["query", field]


async def test_level_input_rejects_nul_in_organisation(office: Office) -> None:
    lesson_id = (await office.lesson())["id"]
    await office.level(
        office.manager,
        office.learner,
        lesson_id,
        "seen",
        organisation_id="gaa\x00",
        expect=422,
    )


@pytest.mark.parametrize("too_early", ["0001-01-01", "1899-12-31"])
def test_level_input_accepts_dates_from_1900(too_early: str) -> None:
    payload = {
        **ORG,
        "submission_id": uuid.uuid4(),
        "lesson_id": uuid.uuid4(),
        "user_id": uuid.uuid4(),
        "level": "seen",
    }
    with pytest.raises(ValidationError) as error:
        TrainingLevelInput.model_validate({**payload, "taught_on": too_early})
    assert error.value.errors()[0]["loc"] == ("taught_on",)
    assert TrainingLevelInput.model_validate(
        {**payload, "taught_on": "1900-01-01"}
    ).taught_on == date(1900, 1, 1)


async def test_an_unreadable_department_is_refused(office: Office) -> None:
    await office.path(lesson_ids=[(await office.lesson())["id"]])
    for department_id in (office.department.id, "unknown-department"):
        await office.send(
            "GET",
            "/training-progress",
            office.stranger,
            403,
            params={**ORG, "department_id": department_id},
        )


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
            **(
                {"json": {**body, "updated_at": item["updated_at"]}}
                if method == "PUT"
                else {}
            ),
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
        json={
            "number": 5,
            "title": "Better title",
            "minutes": 10,
            "updated_at": lesson["updated_at"],
        },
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
    assert lessons._free_number(used) == free


@pytest.mark.parametrize(
    "link",
    [
        "http://lessons.example.org/1",
        "javascript:alert(1)",
        "lessons",
        # Reads as the first site and opens the second.
        "https://hr.example.org@other.example/",
        "https://name:word@other.example/1",
        "https://hr.example.org\\@other.example/",
    ],
)
async def test_a_link_is_https_and_shows_where_it_goes(
    office: Office, link: str
) -> None:
    await office.lesson(link_url=link, expect=422)


@pytest.mark.parametrize(
    "link",
    [
        "https://lessons.example.org",
        "https://lessons.example.org:8443/a/b?c=d#e",
        "https://example.org/@channel/video?to=a@example.org",
    ],
)
async def test_an_ordinary_https_link_is_kept(office: Office, link: str) -> None:
    assert (await office.lesson(link_url=link))["link_url"] == link


async def test_a_lesson_text_is_read_in_the_department_and_written_with_the_key(
    office: Office,
) -> None:
    lesson = await office.lesson(recording_url="https://recordings.example.org/1")
    assert (lesson["has_text"], lesson["recording_url"]) == (
        False,
        "https://recordings.example.org/1",
    )
    url = f"/training-lessons/{lesson['id']}"
    text = {
        "body": "  ## Steps\n\n1. Open the made-up page.\n",
        "updated_at": lesson["updated_at"],
    }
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
    written = await office.send(
        "PUT",
        f"{url}/text",
        office.manager,
        200,
        json={"body": "Made-up text", "updated_at": lesson["updated_at"]},
    )
    changed = await office.send(
        "PUT",
        url,
        office.manager,
        200,
        json={"number": 2, "title": "New title", "updated_at": written["updated_at"]},
    )
    assert changed["has_text"] is True
    listed = await office.progress(office.learner)
    assert listed["lessons"][0]["has_text"] is True
    # The long text is only in the lesson itself, never in a list.
    assert "body" not in listed["lessons"][0]

    emptied = await office.send(
        "PUT",
        f"{url}/text",
        office.manager,
        200,
        json={"body": "   ", "updated_at": changed["updated_at"]},
    )
    assert (emptied["body"], emptied["has_text"]) == (None, False)


async def test_an_ended_lesson_cannot_be_read_or_written(office: Office) -> None:
    lesson = await office.lesson()
    url = f"/training-lessons/{lesson['id']}"
    await office.send("DELETE", url, office.manager, 204)
    await office.send("GET", url, office.manager, 404, params=ORG)
    await office.send(
        "PUT",
        f"{url}/text",
        office.manager,
        404,
        json={"body": "Text", "updated_at": lesson["updated_at"]},
    )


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
            "updated_at": path["updated_at"],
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
        fresh = await office.send(
            "PUT",
            f"/training-paths/{path['id']}",
            office.manager,
            200,
            json={
                "updated_at": path["updated_at"],
                "name": "Basics",
                "everyone": False,
                "lesson_ids": lesson_ids,
                "member_ids": [colleague],
            },
        )

        path["updated_at"] = fresh["updated_at"]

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
    await office.progress(
        office.trainer, expect=403, department_id=office.department.id
    )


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


@pytest.mark.parametrize("what", ["lesson", "text", "level"])
async def test_a_change_rechecks_the_key_after_waiting_for_the_row(
    office: Office, db_async: AsyncSession, what: str
) -> None:
    lesson = await office.lesson()
    entry = await office.level(office.manager, office.learner, lesson["id"], "seen")
    editor = await make_user(db_async, superuser=True)
    model, row_id = (
        (TrainingLevelEntry, entry["id"])
        if what == "level"
        else (TrainingLesson, lesson["id"])
    )
    await db_async.execute(
        select(model).where(model.id == uuid.UUID(row_id)).with_for_update()
    )
    await db_async.execute(
        update(User).where(User.id == editor.id).values(is_superuser=False)
    )
    url = f"/training-lessons/{lesson['id']}"
    method, path, data = {
        "lesson": ("PUT", url, {"title": "Taken over"}),
        "text": ("PUT", f"{url}/text", {"body": "Taken over"}),
        "level": (
            "POST",
            f"/training-levels/{entry['id']}/withdraw",
            {**ORG, "reason": "Taken over"},
        ),
    }[what]
    if what != "level":
        data = {**data, "updated_at": lesson["updated_at"]}
    async with asyncio.TaskGroup() as tasks:
        tasks.create_task(office.send(method, path, editor, 404, json=data))
        try:
            await wait_until_blocked()
        finally:
            await db_async.commit()
    shown = await office.send("GET", url, office.manager, 200, params=ORG)
    assert (shown["title"], shown["body"]) == (lesson["title"], None)


async def test_nobody_renames_a_lesson_in_which_they_have_a_level(
    office: Office, db_async: AsyncSession, assigned_editor: User
) -> None:
    lesson = await office.lesson(minutes=5)
    url = f"/training-lessons/{lesson['id']}"
    await make_employee(
        db_async, user=assigned_editor, department_id=office.department.id
    )
    await db_async.commit()
    entry = await office.level(office.manager, assigned_editor, lesson["id"], "alone")

    async def change(by: User, expect: int, **data: Any) -> Any:
        return await office.send("PUT", url, by, expect, json=data)

    version = lesson["updated_at"]
    refusal = await change(
        assigned_editor, 403, title="Something harder", updated_at=version
    )
    assert refusal["detail"] == lessons.OWN_LEVEL_TITLE
    # The rest of the lesson is theirs to change, and the title is a colleague's.
    kept = await change(
        assigned_editor, 200, title=lesson["title"], minutes=9, updated_at=version
    )
    renamed = await change(
        office.manager, 200, title="Clearer", updated_at=kept["updated_at"]
    )
    await office.send(
        "POST",
        f"/training-levels/{entry['id']}/withdraw",
        office.manager,
        200,
        json={**ORG, "reason": "Wrong person"},
    )
    await change(
        assigned_editor, 200, title="Clearer still", updated_at=renamed["updated_at"]
    )


async def test_the_history_of_a_level_keeps_no_reason_and_masks_the_level(
    office: Office, db_async: AsyncSession
) -> None:
    lesson = (await office.lesson())["id"]
    entry = await office.level(office.manager, office.learner, lesson, "seen")
    await office.send(
        "POST",
        f"/training-levels/{entry['id']}/withdraw",
        office.manager,
        200,
        json={**ORG, "reason": "Made-up words about a person"},
    )
    changes = [
        item
        for kept in await db_async.scalars(
            select(AuditEntry).where(
                AuditEntry.entity_type == "training_level_entry",
                AuditEntry.entity_id == entry["id"],
            )
        )
        for item in kept.changes
    ]
    by_field = {item["field"]: item for item in changes}
    assert by_field["withdraw_reason"]["new"] == "[redacted]"
    assert by_field["level"]["sensitive"] is True
    assert "Made-up words" not in str(changes)


@pytest.mark.parametrize(
    "key", ["hr.training.read.department", "hr.training.manage", None]
)
async def test_either_training_key_opens_the_history_of_a_lesson_and_a_path(
    office: Office, db_async: AsyncSession, key: str | None
) -> None:
    lesson = (await office.lesson())["id"]
    path = (await office.path())["id"]
    reader = await make_user(db_async)
    if key:
        role, _ = await make_role_with_permission(db_async, key)
        await assign_role(
            db_async,
            user=reader,
            role=role,
            scope=RoleAssignmentScope.DEPARTMENT,
            department_id=office.department.id,
        )
    for entity_type, entity_id in (
        ("training_lesson", lesson),
        ("training_path", path),
    ):
        check = registry.read_check(entity_type)
        assert check is not None
        assert await check(db_async, reader, entity_id) is bool(key)


async def test_stale_lesson_and_text_edits_keep_the_newer_text(
    office: Office, db_async: AsyncSession
) -> None:
    lesson = await office.lesson()
    lesson_id = uuid.UUID(lesson["id"])
    fixed = utc_now().replace(microsecond=123456)
    await db_async.execute(
        update(TrainingLesson)
        .where(TrainingLesson.id == lesson_id)
        .values(updated_at=fixed)
    )
    await db_async.commit()
    url = f"/training-lessons/{lesson_id}"
    shown = await office.send("GET", url, office.manager, 200, params=ORG)
    version = shown["updated_at"]
    assert version == fixed.isoformat() + "Z"
    assert (await office.progress(office.learner))["lessons"][0][
        "updated_at"
    ] == version
    written = await office.send(
        "PUT",
        f"{url}/text",
        office.manager,
        200,
        json={"body": "Newer text", "updated_at": version},
    )
    for path, data in (
        (url, {"title": "Stale title"}),
        (f"{url}/text", {"body": "Stale text"}),
    ):
        await office.send("PUT", path, office.manager, 422, json=data)
        refusal = await office.send(
            "PUT", path, office.manager, 409, json={**data, "updated_at": version}
        )
        assert refusal["detail"] == "Somebody else changed this. Refresh the page."
    assert await office.send("GET", url, office.manager, 200, params=ORG) == written


async def test_a_stale_path_cannot_change_its_members_or_lessons(
    office: Office,
) -> None:
    lesson = await office.lesson()
    path = await office.path()
    body = {
        "name": path["name"],
        "everyone": False,
        "lesson_ids": [lesson["id"]],
        "member_ids": [str(office.colleague.id)],
    }
    url = f"/training-paths/{path['id']}"
    await office.send("PUT", url, office.manager, 422, json=body)
    changed = await office.send(
        "PUT", url, office.manager, 200, json={**body, "updated_at": path["updated_at"]}
    )
    await office.send(
        "PUT",
        url,
        office.manager,
        409,
        json={
            **body,
            "updated_at": path["updated_at"],
            "lesson_ids": [],
            "member_ids": [],
        },
    )
    course = await office.send(
        "GET", "/training-course", office.manager, 200, params=ORG
    )
    assert course["paths"] == [changed]


async def test_repeated_submission_returns_the_original_even_after_withdrawal(
    office: Office, db_async: AsyncSession
) -> None:
    lesson = (await office.lesson())["id"]
    retry = {
        "submission_id": str(uuid.uuid4()),
        "taught_on": (local_today() - timedelta(days=1)).isoformat(),
    }
    first, second = await asyncio.gather(
        office.level(office.manager, office.learner, lesson, "seen", **retry),
        office.level(office.manager, office.learner, lesson, "seen", **retry),
    )
    assert first == second
    await office.level(office.manager, office.learner, lesson, "alone")
    assert (
        await office.level(office.manager, office.learner, lesson, "seen", **retry)
        == first
    )
    await office.send(
        "POST",
        f"/training-levels/{first['id']}/withdraw",
        office.manager,
        200,
        json={**ORG, "reason": "Made in error"},
    )
    assert (
        await office.level(office.manager, office.learner, lesson, "seen", **retry)
        == first
    )
    await office.level(
        office.manager, office.learner, lesson, "alone", expect=409, **retry
    )
    assert (
        await db_async.scalar(select(func.count()).select_from(TrainingLevelEntry)) == 2
    )


async def test_recording_waits_for_a_transfer_before_locking_employment(
    office: Office, db_async: AsyncSession
) -> None:
    lesson = (await office.lesson())["id"]
    admin = await make_user(db_async, superuser=True)
    await db_async.execute(
        select(User.id).where(User.id == office.learner.id).with_for_update(of=User)
    )
    async with asyncio.TaskGroup() as tasks:
        tasks.create_task(
            office.level(office.manager, office.learner, lesson, "seen", expect=403)
        )
        await wait_until_blocked()
        transferred = await hr_service.update_employment_for_user(
            session=db_async,
            current_user=admin,
            target_user_id=office.learner.id,
            employment_update=EmploymentUpdate(department_id=office.elsewhere.id),
            console_guard=TRUSTED,
        )
        assert transferred.department_id == office.elsewhere.id
        await db_async.commit()


@pytest.mark.parametrize("change", ["lesson ended", "learner moved", "trainer lowered"])
async def test_recording_rechecks_facts_after_the_advisory_lock(
    office: Office, db_async: AsyncSession, change: str
) -> None:
    lesson = (await office.lesson())["id"]
    await office.level(office.manager, office.trainer, lesson, "can_teach")
    by = office.trainer if change == "trainer lowered" else office.manager
    held_for = office.trainer if change == "trainer lowered" else office.learner
    await db_async.execute(
        select(
            func.pg_advisory_xact_lock(
                func.hashtext(f"training-level:{lesson}:{held_for.id}")
            )
        )
    )
    if change == "lesson ended":
        await db_async.execute(
            update(TrainingLesson)
            .where(TrainingLesson.id == uuid.UUID(lesson))
            .values(ended_at=utc_now(), ended_by=office.manager.id)
        )
    elif change == "learner moved":
        await db_async.execute(
            update(EmploymentRecord)
            .where(EmploymentRecord.user_id == office.learner.id)
            .values(department_id=office.elsewhere.id)
        )
    else:
        db_async.add(
            TrainingLevelEntry(
                organisation_id="gaa",
                lesson_id=uuid.UUID(lesson),
                user_id=office.trainer.id,
                recorded_by=office.manager.id,
                trained_by=office.manager.id,
                level="seen",
                taught_on=local_today(),
                submission_id=uuid.uuid4(),
            )
        )
        await db_async.flush()
    async with asyncio.TaskGroup() as tasks:
        tasks.create_task(office.level(by, office.learner, lesson, "seen", expect=403))
        try:
            await wait_until_blocked()
        finally:
            await db_async.commit()
    assert (
        await db_async.scalar(
            select(func.count())
            .select_from(TrainingLevelEntry)
            .where(TrainingLevelEntry.user_id == office.learner.id)
        )
        == 0
    )


async def test_own_progress_queries_only_the_callers_histories(
    office: Office, monkeypatch: pytest.MonkeyPatch
) -> None:
    lesson = (await office.lesson())["id"]
    await office.path(lesson_ids=[lesson])
    await office.level(office.manager, office.colleague, lesson, "alone")
    read_levels, read_checks = levels.current_levels, checks.newest_results
    seen = []

    async def only_my_levels(session, *, user_ids, **kwargs):
        seen.append(set(user_ids))
        return await read_levels(session, user_ids=user_ids, **kwargs)

    async def only_my_checks(session, *, user_ids, **kwargs):
        seen.append(set(user_ids))
        return await read_checks(session, user_ids=user_ids, **kwargs)

    monkeypatch.setattr(levels, "current_levels", only_my_levels)
    monkeypatch.setattr(checks, "newest_results", only_my_checks)
    result = await office.progress(office.manager, own_only=True)
    assert seen == [{office.manager.id}] * 2
    assert set(people(result)) == {str(office.manager.id)}
