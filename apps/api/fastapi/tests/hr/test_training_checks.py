"""Check questions of a lesson, and loading a course from a file (#1890)."""

import asyncio
import copy
import uuid
from datetime import timedelta
from typing import Any

import pytest
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import registry
from src.audit.models import AuditEntry
from src.auth.models import User, UserRoleAssignment
from src.hr.training import lessons
from src.hr.training.models import TrainingCheckResult, TrainingLesson
from src.utils.datetime import utc_now
from tests.hr.test_training_lessons import ORG, Office, assigned_editor, cell, office
from tests.utils.lock_waits import wait_until_blocked

__all__ = ["assigned_editor", "office"]

FILE: dict[str, Any] = {
    "lessons": [
        {"number": 1, "title": "Made-up one", "body": "Read this."},
        {"number": 2, "title": "Made-up two", "draft": True},
    ],
    "questions": [
        {
            "id": f"L01-Q{n}",
            "lesson": 1,
            "question": f"Made-up question {n}?",
            "options": ["No", "Yes", "Maybe"],
            "correct_index": 1,
            "why": "It is made up.",
        }
        for n in (1, 2)
    ],
}


async def load(
    office: Office,
    content: dict[str, Any],
    *,
    save: bool | None = None,
    expect: int = 200,
) -> Any:
    if save is None and expect == 200:
        report = await load(office, content, save=False)
        if report["checked"] is None:
            return report
        content = {**content, "checked": report["checked"]}
    return await office.send(
        "POST",
        "/training-course/load",
        office.manager,
        expect,
        json={
            "organisation_id": "gaa",
            "department_id": office.department.id,
            "save": save is not False,
            **content,
        },
    )


async def course(office: Office) -> Any:
    return await office.send(
        "GET",
        "/training-course",
        office.manager,
        200,
        params={"organisation_id": "gaa"},
    )


@pytest.mark.parametrize("from_file", [False, True])
async def test_lesson_writes_recheck_grant_after_course_lock(
    office: Office, db_async: AsyncSession, assigned_editor: User, from_file: bool
) -> None:
    location = {**ORG, "department_id": office.department.id}
    if from_file:
        route = "/training-course/load"
        preview = await office.send(
            "POST", route, assigned_editor, 200, json={**location, **FILE}
        )
        payload = {**location, **FILE, "save": True, "checked": preview["checked"]}
    else:
        route = "/training-lessons"
        payload = {**location, "number": 1, "title": "Made-up lesson"}

    await lessons.lock_course(db_async, office.department.id)
    await db_async.execute(
        update(UserRoleAssignment)
        .where(UserRoleAssignment.user_id == assigned_editor.id)
        .values(effective_to=utc_now())
    )
    async with asyncio.TaskGroup() as tasks:
        tasks.create_task(
            office.send("POST", route, assigned_editor, 403, json=payload)
        )
        try:
            await wait_until_blocked()
        finally:
            await db_async.commit()
    assert (await course(office))["lessons"] == []


async def answer(
    office: Office, lesson: Any, *options: int, expect: int = 200, by: Any = None
) -> Any:
    url = f"/training-lessons/{lesson['id']}"
    read = await office.send("GET", url, office.learner, 200, params=ORG)
    return await office.send(
        "POST",
        f"{url}/answers",
        by or office.learner,
        expect,
        json={
            "organisation_id": "gaa",
            "questions_version": read["questions_version"],
            "answers": [
                {"question_id": f"L01-Q{n}", "option": option}
                for n, option in enumerate(options, 1)
            ],
        },
    )


async def test_a_file_is_reported_first_and_then_saved(office: Office) -> None:
    report = await load(office, FILE, save=False)
    assert len(report.pop("checked")) == 64
    assert report == {
        "saved": False,
        "problems": [],
        "added": ["1. Made-up one"],
        "changed": [],
        "unchanged": 0,
        "drafts": ["2. Made-up two"],
        "questions": 2,
    }
    assert (await course(office))["lessons"] == []
    assert (await load(office, FILE))["saved"] is True
    [lesson] = (await course(office))["lessons"]
    assert (lesson["number"], lesson["has_text"], lesson["question_count"]) == (
        1,
        True,
        2,
    )
    again = await load(office, FILE)
    assert (again["added"], again["changed"], again["unchanged"]) == ([], [], 1)


async def test_what_a_file_leaves_out_stays(office: Office) -> None:
    kept = await office.lesson(
        1, minutes=5, recording_url="https://recordings.example.org/1"
    )
    other = await office.lesson(7)
    await load(office, {**FILE, "new_titles": True})
    lessons = {item["id"]: item for item in (await course(office))["lessons"]}
    assert set(lessons) == {kept["id"], other["id"]}
    assert lessons[kept["id"]]["title"] == "Made-up one"
    assert lessons[kept["id"]]["minutes"] == 5
    assert lessons[kept["id"]]["recording_url"] == kept["recording_url"]
    # A file without questions or text does not take them away.
    report = await load(
        office, {"lessons": [{"number": 1, "title": "Made-up one"}], "questions": []}
    )
    assert report["unchanged"] == 1


@pytest.mark.parametrize(
    ("change", "problem"),
    [
        ({"lesson": 9}, "lesson 9, which is not in the file"),
        ({"correct_index": 3}, "has no option 3"),
        ({"id": "L01-Q2"}, "Question L01-Q2 is in the file twice"),
        ({"options": ["Yes", "Yes"]}, "the same option twice"),
    ],
)
async def test_a_file_with_a_problem_saves_nothing(
    office: Office, change: dict[str, Any], problem: str
) -> None:
    content = copy.deepcopy(FILE)
    content["questions"][0].update(change)
    report = await load(office, content)
    assert report["saved"] is False
    assert report["checked"] is None
    assert problem in " ".join(report["problems"])
    assert (await course(office))["lessons"] == []


async def test_only_the_key_holder_loads_a_file(office: Office) -> None:
    payload = {"organisation_id": "gaa", "save": True, **FILE}
    for user, department in (
        (office.trainer, office.department),
        (office.manager, office.elsewhere),
    ):
        await office.send(
            "POST",
            "/training-course/load",
            user,
            403,
            json={**payload, "department_id": department.id},
        )


async def test_answers_are_shown_only_after_answering(office: Office) -> None:
    await load(office, FILE)
    [lesson] = (await course(office))["lessons"]
    url = f"/training-lessons/{lesson['id']}"
    read = await office.send("GET", url, office.learner, 200, params=ORG)
    assert read["questions"][0] == {
        "id": "L01-Q1",
        "question": "Made-up question 1?",
        "options": ["No", "Yes", "Maybe"],
    }
    assert (read["my_check"], read["can_answer"]) == (None, True)
    checked = await answer(office, lesson, 1, 0)
    assert (checked["result"]["correct"], checked["result"]["total"]) == (1, 2)
    assert checked["answers"][1] == {
        "question_id": "L01-Q2",
        "right": False,
        "correct_index": 1,
        "why": "It is made up.",
    }
    await answer(office, lesson, 1, 1)
    mine = (await office.send("GET", url, office.learner, 200, params=ORG))["my_check"]
    assert (mine["correct"], mine["total"], mine["tries"]) == (2, 2, 2)


async def test_a_result_reaches_the_trainer_but_gives_no_level(office: Office) -> None:
    await load(office, FILE)
    [lesson] = (await course(office))["lessons"]
    await office.path(lesson_ids=[lesson["id"]])
    await answer(office, lesson, 1, 1)
    # A colleague who does not teach the lesson sees nobody's result.
    others = await office.progress(office.trainer)
    assert [person["user_id"] for person in others["data"]] == [str(office.trainer.id)]
    await office.level(office.manager, office.trainer, lesson["id"], "can_teach")
    seen = cell(await office.progress(office.trainer), office.learner, lesson["id"])
    assert (seen["check"]["correct"], seen["level"]) == (2, None)


async def test_the_history_keeps_each_answered_round_for_the_person_and_readers(
    office: Office, db_async: AsyncSession
) -> None:
    await load(office, FILE)
    [lesson] = (await course(office))["lessons"]
    await answer(office, lesson, 1, 1)
    await answer(office, lesson, 0, 1)
    rounds = list(
        await db_async.scalars(
            select(TrainingCheckResult).order_by(TrainingCheckResult.taken_at)
        )
    )
    entries = {
        entry.entity_id: entry
        for entry in await db_async.scalars(
            select(AuditEntry).where(AuditEntry.entity_type == "training_check_result")
        )
    }
    assert set(entries) == {str(item.id) for item in rounds}
    check = registry.read_check("training_check_result")
    assert check is not None
    for item, correct in zip(rounds, (2, 1), strict=True):
        entry = entries[str(item.id)]
        assert (entry.action, entry.actor_user_id) == ("create", office.learner.id)
        fields = {change["field"]: change for change in entry.changes}
        assert fields["correct"]["new"] == correct
        assert fields["correct"]["sensitive"] is True
        assert "questions_version" not in fields
        for reader, may in (
            (office.learner, True),
            (office.manager, True),
            (office.colleague, False),
        ):
            assert await check(db_async, reader, str(item.id)) is may


async def test_a_result_says_when_the_questions_changed_since(office: Office) -> None:
    await load(office, FILE)
    [lesson] = (await course(office))["lessons"]
    url = f"/training-lessons/{lesson['id']}"

    async def changed() -> bool:
        read = await office.send("GET", url, office.learner, 200, params=ORG)
        return bool(read["my_check"]["questions_changed"])

    first = await answer(office, lesson, 1, 1)
    assert first["result"]["questions_changed"] is False
    # Another reason is not another question.
    content = copy.deepcopy(FILE)
    content["questions"][0]["why"] = "It is still made up."
    await load(office, content)
    assert await changed() is False
    # Neither is another order.
    content["questions"].reverse()
    await load(office, content)
    assert await changed() is False
    content["questions"].reverse()
    # The page looks the same, but the result was marked against another answer.
    content["questions"][0]["correct_index"] = 2
    await load(office, content)
    assert await changed() is True
    again = await answer(office, lesson, 2, 1)
    assert (again["result"]["correct"], again["result"]["questions_changed"]) == (
        2,
        False,
    )


async def test_an_old_file_never_reaches_another_lesson(office: Office) -> None:
    await load(office, FILE)
    [lesson] = (await course(office))["lessons"]
    await office.level(office.manager, office.learner, lesson["id"], "alone")
    await office.send(
        "DELETE", f"/training-lessons/{lesson['id']}", office.manager, 204
    )
    await office.lesson(5, title="Another lesson")
    report = await load(office, FILE)
    assert report["saved"] is False
    assert report["problems"] == [
        "Lesson 1 was ended here. Take it out of the file, or give a new lesson a "
        "new number."
    ]
    content = copy.deepcopy(FILE)
    content["lessons"][0]["draft"] = True
    assert (await load(office, content))["saved"] is True
    [left] = (await course(office))["lessons"]
    assert (left["number"], left["title"]) == (5, "Another lesson")


async def test_a_file_takes_another_title_only_when_told_to(office: Office) -> None:
    # Added by hand under the number that the file has for something else.
    kept = await office.lesson(1, title="Another lesson")
    report = await load(office, FILE, save=False)
    assert (report["saved"], report["checked"], len(report["problems"])) == (
        False,
        None,
        1,
    )
    assert 'called "Another lesson" here and "Made-up one"' in report["problems"][0]
    await load(office, FILE, save=True, expect=409)
    [lesson] = (await course(office))["lessons"]
    assert (lesson["title"], lesson["has_text"]) == ("Another lesson", False)
    assert (await load(office, {**FILE, "new_titles": True}))["saved"] is True
    [lesson] = (await course(office))["lessons"]
    assert (lesson["id"], lesson["title"]) == (kept["id"], "Made-up one")


async def test_a_file_does_not_rename_a_lesson_in_which_its_loader_has_a_level(
    office: Office, assigned_editor: User
) -> None:
    kept = await office.lesson(1, title="Another lesson")
    await office.level(assigned_editor, office.manager, kept["id"], "alone")
    report = await load(office, {**FILE, "new_titles": True}, save=False)
    assert (report["checked"], report["problems"]) == (
        None,
        [f"Lesson 1: {lessons.OWN_LEVEL_TITLE}."],
    )
    same = copy.deepcopy(FILE)
    same["lessons"][0]["title"] = "Another lesson"
    assert (await load(office, same))["saved"] is True


async def test_a_problem_later_in_the_file_saves_nothing_before_it(
    office: Office,
) -> None:
    await office.lesson(2, title="Another lesson")
    content = copy.deepcopy(FILE)
    content["lessons"][1]["draft"] = False
    assert (await load(office, content))["saved"] is False
    [lesson] = (await course(office))["lessons"]
    assert (lesson["number"], lesson["title"]) == (2, "Another lesson")


async def test_a_lesson_opens_only_in_its_own_organisation(office: Office) -> None:
    await load(office, FILE)
    [lesson] = (await course(office))["lessons"]
    url = f"/training-lessons/{lesson['id']}"
    other = {"organisation_id": "other"}
    await office.send("GET", url, office.learner, 404, params=other)
    await office.send(
        "POST",
        f"{url}/answers",
        office.learner,
        404,
        json={
            **other,
            "questions_version": "any",
            "answers": [{"question_id": "L01-Q1", "option": 1}],
        },
    )
    await office.level(
        office.manager, office.learner, lesson["id"], "seen", expect=403, **other
    )
    entry = await office.level(office.manager, office.learner, lesson["id"], "seen")
    await office.send(
        "POST",
        f"/training-levels/{entry['id']}/withdraw",
        office.manager,
        404,
        json={**other, "reason": "Wrong organisation"},
    )


@pytest.mark.parametrize("options", [(1,), (1, 5), (1, 1, 1)])
async def test_every_question_is_answered_once(
    office: Office, options: tuple[int, ...]
) -> None:
    await load(office, FILE)
    [lesson] = (await course(office))["lessons"]
    await answer(office, lesson, *options, expect=409)


async def test_another_department_answers_nothing(office: Office) -> None:
    await load(office, FILE)
    [lesson] = (await course(office))["lessons"]
    await answer(office, lesson, 1, 1, expect=404, by=office.stranger)


async def test_reordered_options_are_not_graded_against_the_old_page(
    office: Office,
) -> None:
    await load(office, FILE)
    [lesson] = (await course(office))["lessons"]
    url = f"/training-lessons/{lesson['id']}"
    old = await office.send("GET", url, office.learner, 200, params=ORG)
    content = copy.deepcopy(FILE)
    content["questions"][0].update(options=["Yes", "No", "Maybe"], correct_index=0)
    await load(office, content)
    await office.send(
        "POST",
        f"{url}/answers",
        office.learner,
        409,
        json={
            "organisation_id": "gaa",
            "questions_version": old["questions_version"],
            "answers": [{"question_id": f"L01-Q{n}", "option": 1} for n in (1, 2)],
        },
    )


async def test_only_a_changed_answer_leaves_a_trace_and_no_hint(
    office: Office, db_async: AsyncSession
) -> None:
    await load(office, FILE)
    [lesson] = (await course(office))["lessons"]
    url = f"/training-lessons/{lesson['id']}"
    old = await office.send("GET", url, office.learner, 200, params=ORG)
    content = copy.deepcopy(FILE)
    content["questions"][1]["correct_index"] = 2
    await load(office, content)
    # A version that followed the answers would let somebody try out which is right.
    new = await office.send("GET", url, office.learner, 200, params=ORG)
    assert new["questions_version"] == old["questions_version"]
    changes = [
        item["new"]
        for entry in await db_async.scalars(
            select(AuditEntry)
            .where(AuditEntry.entity_id == lesson["id"])
            .order_by(AuditEntry.created_at)
        )
        for item in entry.changes
        if item["field"] == "changed_question_ids"
    ]
    assert changes == [["L01-Q1", "L01-Q2"], ["L01-Q2"]]


async def test_the_change_history_does_not_give_the_answers_away(
    office: Office, db_async: AsyncSession
) -> None:
    await load(office, FILE)
    [lesson] = (await course(office))["lessons"]
    entries = list(
        await db_async.scalars(
            select(AuditEntry).where(
                AuditEntry.entity_type == "training_lesson",
                AuditEntry.entity_id == lesson["id"],
            )
        )
    )
    assert entries
    # Neither the answers nor the reasons, whoever may read the history.
    kept = str([entry.changes for entry in entries])
    for part in ("It is made up.", "correct_index", "Maybe", "Made-up question"):
        assert part not in kept


async def test_a_character_that_cannot_be_stored_is_refused(office: Office) -> None:
    content = copy.deepcopy(FILE)
    content["lessons"][0]["body"] = "Made\u0000up"
    await load(office, content, expect=422)
    content = copy.deepcopy(FILE)
    content["questions"][0]["options"][0] = "No\u0000"
    await load(office, content, expect=422)
    await load(office, {**FILE, "organisation_id": "gaa\x00"}, expect=422)


async def test_check_answers_reject_nul_in_organisation(office: Office) -> None:
    await load(office, FILE)
    [lesson] = (await course(office))["lessons"]
    url = f"/training-lessons/{lesson['id']}"
    read = await office.send("GET", url, office.learner, 200, params=ORG)
    await office.send(
        "POST",
        f"{url}/answers",
        office.learner,
        422,
        json={
            "organisation_id": "gaa\x00",
            "questions_version": read["questions_version"],
            "answers": [{"question_id": "L01-Q1", "option": 1}],
        },
    )


async def test_saving_requires_the_same_check_and_department_state(
    office: Office,
) -> None:
    unlisted = await office.lesson(9)
    preview = await load(office, FILE, save=False)
    ready = {**FILE, "checked": preview["checked"]}
    changed = copy.deepcopy(ready)
    changed["questions"][0]["why"] = "Edited after the check."
    for payload in (FILE, {**ready, "new_titles": True}, changed):
        refused = await load(office, payload, save=True, expect=409)
        assert refused["detail"] == "Check the file again before loading it."
    await office.send(
        "DELETE", f"/training-lessons/{unlisted['id']}", office.manager, 204
    )
    # Even a lesson outside the file affects its check.
    await load(office, ready, save=True, expect=409)
    assert (await course(office))["lessons"] == []
    preview = await load(office, FILE, save=False)
    assert (await load(office, {**FILE, "checked": preview["checked"]}, save=True))[
        "saved"
    ]


async def test_draft_questions_are_ignored_but_duplicate_lesson_numbers_are_not(
    office: Office,
) -> None:
    content = copy.deepcopy(FILE)
    content["questions"].extend(
        {
            **FILE["questions"][0],
            "lesson": 2,
            "options": ["Yes", "Yes"],
            "correct_index": 5,
        }
        for _ in range(21)
    )
    report = await load(office, content, save=False)
    assert (report["problems"], report["questions"]) == ([], 2)
    assert report["checked"]
    content["lessons"].append(content["lessons"][1])
    report = await load(office, content, save=False)
    assert report["problems"] == ["Lesson 2 is in the file twice."]
    assert report["checked"] is None


async def test_answer_returns_the_attempt_it_saved_and_counts_other_tries(
    office: Office, db_async: AsyncSession
) -> None:
    await load(office, FILE)
    [lesson] = (await course(office))["lessons"]
    db_async.add(
        TrainingCheckResult(
            organisation_id="gaa",
            lesson_id=uuid.UUID(lesson["id"]),
            user_id=office.learner.id,
            correct=0,
            total=2,
            questions_version="0" * 64,
            taken_at=utc_now() + timedelta(days=1),
        )
    )
    await db_async.commit()
    result = await answer(office, lesson, 1, 1)
    assert (
        result["result"]["correct"],
        result["result"]["tries"],
        result["result"]["questions_changed"],
    ) == (2, 2, False)


async def test_answer_waits_for_an_edit_to_the_lesson_questions(
    office: Office, db_async: AsyncSession
) -> None:
    await load(office, FILE)
    [lesson] = (await course(office))["lessons"]
    content = copy.deepcopy(FILE)
    content["questions"][0]["options"].reverse()
    await db_async.execute(
        update(TrainingLesson)
        .where(TrainingLesson.id == uuid.UUID(lesson["id"]))
        .values(questions=content["questions"])
    )
    async with asyncio.TaskGroup() as tasks:
        tasks.create_task(answer(office, lesson, 1, 1, expect=409))
        try:
            await wait_until_blocked()
        finally:
            await db_async.commit()
    detail = await office.send(
        "GET", f"/training-lessons/{lesson['id']}", office.learner, 200, params=ORG
    )
    assert detail["my_check"] is None
