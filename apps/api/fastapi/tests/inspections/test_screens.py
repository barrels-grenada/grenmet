"""What the inspection screens read: rights, names, places and what waits for a check."""

import asyncio
import uuid
from datetime import time, timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import func, insert, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.auth.account_deletion import AccountDeletion
from src.auth.models import User
from src.auth.shown_names import name_of
from src.database import async_session_factory
from src.inspections import execution, schemas, service
from src.inspections.account_deletion import on_account_deleted
from src.inspections.models import Finding, Plan, PlanPeriod, Template
from src.organisations.models import Membership, MembershipStatus
from src.storage import service as storage
from src.utils.datetime import utc_now
from tests.factories import make_user
from tests.inspections.support import grant, switch_work_orders
from tests.inspections.test_inspections import (
    DRAFT,
    Org,
    _asked,
    _hear,
    _local,
    _request_id,
)
from tests.organisations.support import headers_for
from tests.storage.test_uploads import FakeStore
from tests.utils.lock_waits import wait_until_blocked

pytestmark = pytest.mark.asyncio


@pytest.fixture
async def org(async_client: httpx.AsyncClient, db_async: AsyncSession) -> Org:
    made = await Org(async_client, db_async).make()
    for number, user in enumerate((made.owner, made.inspector)):
        user.first_name, user.last_name = "Test", f"Person{number}"
    await db_async.commit()
    return made


async def test_me_lists_the_keys_held(org: Org) -> None:
    mine = await org.call("GET", "/me", by=org.inspector)
    assert mine["user_id"] == str(org.inspector.id)
    assert "inspections.inspections.finish" in mine["can"]
    assert "inspections.findings.accept" not in mine["can"]
    assert all(key.startswith("inspections.") for key in mine["can"])
    await org.call("GET", "/me", by=org.plain, status=403)


async def test_names_stand_beside_the_account_ids(org: Org) -> None:
    owner, inspector = name_of(org.owner), name_of(org.inspector)
    assert None not in (owner, inspector)
    assert owner != inspector
    template = await org.template()
    await org.call(
        "POST",
        "/plans",
        {
            "template_id": template,
            "name": "Night round",
            "location": "Runway 10",
            "assignee_user_id": str(org.inspector.id),
            "frequency": "daily",
            "times": ["23:59"],
        },
    )
    inspection = await org.start(template, location="Apron")
    today = await org.call("GET", "/today", by=org.viewer)
    (planned,) = today["occurrences"]
    assert (
        schemas.Occurrence.model_validate(planned).due_at
        - schemas.Occurrence.model_validate(planned).earliest_start_at
    ) == timedelta(hours=12)
    assert (planned["assignee_name"], planned["template_name"]) == (
        inspector,
        "Airfield",
    )
    (ad_hoc,) = today["ad_hoc"]
    assert (ad_hoc["template_name"], ad_hoc["location"], ad_hoc["started_by_name"]) == (
        "Airfield",
        "Apron",
        inspector,
    )
    day = _local(0, time(12)).date()
    listed = await org.call("GET", f"/occurrences?date_from={day}&date_to={day}")
    assert listed["occurrences"][0]["assignee_name"] == inspector

    photos = [await org.photo()]
    sent = await org.answer(inspection, "surface", result="fail", photo_ids=photos)
    assert sent["answered_by_name"] == inspector
    await org.answer(inspection, "depth", number=1)
    done = await org.finish(inspection)
    assert (done["started_by_name"], done["finished_by_name"]) == (inspector, inspector)
    assert {a["answered_by_name"] for a in done["answers"]} == {inspector}
    (finding,) = done["findings"]
    assert (finding["raised_by_name"], finding["closed_by_name"]) == (inspector, None)
    (row,) = (await org.call("GET", "/inspections"))["data"]
    assert row["started_by_name"] == inspector
    added = await org.call(
        "POST",
        f"/inspections/{inspection}/corrections",
        {"client_key": "c", "text": "It was taxiway B"},
    )
    assert added["created_by_name"] == owner
    solved = await org.call(
        "POST", f"/findings/{finding['id']}/solve", {"note": "Swept"}
    )
    assert solved["closed_by_name"] == owner


async def test_a_planned_round_takes_the_version_of_its_own_time(
    org: Org, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A phone whose clock says days earlier does not bring an older checklist."""
    due = _local(4, time(8))
    clock = [due - timedelta(days=4)]
    for module in (service, execution):
        monkeypatch.setattr(module, "utc_now", lambda: clock[0])
    template = await org.template()
    plan = await org.call(
        "POST",
        "/plans",
        {
            "template_id": template,
            "name": "Morning",
            "frequency": "daily",
            "times": ["08:00"],
        },
    )
    clock[0] = due - timedelta(hours=20)
    await org.call("PUT", f"/templates/{template}/draft", DRAFT)
    await org.publish(template)
    clock[0] = due - timedelta(hours=1)
    round_of_today = {
        "plan_id": plan["id"],
        "due_at": due.isoformat() + "Z",
        "client_started_at": (due - timedelta(days=3)).isoformat() + "Z",
    }
    refused = await org.start(template, status=409, **round_of_today)
    assert (refused["code"], refused["version"]) == ("version_changed", 2)
    # The same phone, once it shows the new checklist.
    await org.start(template, **{**round_of_today, "template_version": 2})


async def test_a_clock_far_ahead_does_not_win_over_later_answers(org: Org) -> None:
    inspection = await org.start(await org.template())

    async def current() -> tuple[list[str], list[str]]:
        found = await org.call("GET", f"/inspections/{inspection}")
        return (
            [a["client_key"] for a in found["answers"]],
            [a["client_key"] for a in found["replaced_answers"]],
        )

    ahead = utc_now() + timedelta(hours=3)
    await org.answer(inspection, "depth", key="ahead", at=ahead, number=9)
    assert await current() == (["ahead"], [])
    await org.answer(inspection, "depth", key="right", number=1)
    assert await current() == (["right"], ["ahead"])
    # An older answer of a phone with the right time still stays behind.
    old = utc_now() - timedelta(minutes=30)
    await org.answer(inspection, "depth", key="old", at=old, number=2)
    assert await current() == (["right"], ["old", "ahead"])
    # The phone's own time stays readable as it was sent.
    found = await org.call("GET", f"/inspections/{inspection}")
    sent = {a["client_key"]: a["client_time"] for a in found["replaced_answers"]}
    assert sent["ahead"].startswith(ahead.isoformat(timespec="seconds"))


async def test_findings_that_wait_for_a_check(org: Org) -> None:
    async def waiting() -> list[dict[str, Any]]:
        found = await org.call("GET", "/findings?awaiting_check=true")
        assert found["count"] == len(found["data"])
        return list(found["data"])

    finding, _ = await _asked(org)
    await _hear(org, finding, "open", 1)
    assert await waiting() == []
    await _hear(org, finding, "done", 2, repaired_by=org.inspector.id)
    (row,) = await waiting()
    assert (row["id"], row["awaiting_check"]) == (finding, True)
    assert row["work_order_repaired_by_name"] == name_of(org.inspector)


async def test_finding_actions_include_the_two_recovery_paths(org: Org) -> None:
    finding, path = await _asked(org)
    unheard = await org.call("GET", path)
    assert (unheard["can_solve"], unheard["can_mark_not_solved"]) == (False, True)
    await _hear(org, finding, "open", 1)
    working = await org.call("GET", path)
    assert (working["can_solve"], working["can_mark_not_solved"]) == (False, False)
    await switch_work_orders(org, enabled=False)
    (working,) = (await org.call("GET", "/findings"))["data"]
    assert (working["can_solve"], working["can_mark_not_solved"]) == (True, False)
    (read_only,) = (await org.call("GET", "/findings", by=org.viewer))["data"]
    assert not read_only["can_solve"]
    row = await org.db.get_one(Finding, finding, populate_existing=True)
    row.work_order_assigned_to = org.owner.id
    await org.db.commit()
    assert not (await org.call("GET", path))["can_solve"]
    await _hear(org, finding, "done", 2, repaired_by=org.owner.id)
    done = await org.call("GET", path)
    assert (done["can_solve"], done["can_mark_not_solved"]) == (False, True)


async def test_solving_does_not_wait_while_work_orders_is_off(org: Org) -> None:
    note = {"note": "Swept and checked"}
    # One is asked for, one was asked for and opened again without an answer.
    (_, asked), (_, unheard) = await _asked(org), await _asked(org)
    await org.call("POST", f"{unheard}/not-solved", note)
    # One repaired by the owner, sent back to work since.
    mended, repaired = await _asked(org)
    await _hear(org, mended, "done", 1, repaired_by=org.owner.id)
    await _hear(org, mended, "in_progress", 2)
    for path in (asked, unheard, repaired):
        await org.call("POST", f"{path}/solve", note, status=409)
    await switch_work_orders(org, enabled=False)
    for path in (asked, unheard):
        solved = await org.call("POST", f"{path}/solve", note)
        assert solved["status"] == "solved"
        assert solved["repairer_unknown"]
    # Who repaired it still cannot check it.
    await org.call("POST", f"{repaired}/solve", note, status=403)


async def test_who_repaired_is_learned_only_from_the_request_it_was_closed_on(
    org: Org,
) -> None:
    note = {"note": "Swept and checked"}
    (again, asked_again), (once, unheard) = await _asked(org), await _asked(org)
    earlier, only = await _request_id(org, again), await _request_id(org, once)
    for path in (asked_again, unheard):
        await org.call("POST", f"{path}/not-solved", note)
    await org.call("POST", f"{asked_again}/work-order")
    await switch_work_orders(org, enabled=False)
    for path in (asked_again, unheard):
        assert (await org.call("POST", f"{path}/solve", note))["repairer_unknown"]

    async def told(finding: str, path: str, request: str) -> tuple[bool, str | None]:
        await _hear(
            org, finding, "done", 2, request_id=request, repaired_by=org.inspector.id
        )
        found = await org.call("GET", path)
        return found["repairer_unknown"], found["work_order_repaired_by_name"]

    known = (False, name_of(org.inspector))
    assert await told(again, asked_again, earlier) == (True, None)
    assert await told(again, asked_again, await _request_id(org, again)) == known
    assert await told(once, unheard, only) == known


async def test_the_place_is_for_readers_of_sensitive_changes(org: Org) -> None:
    place = {"location": "Desk 4", "latitude": 12.004, "longitude": -61.786}
    inspection = await org.start(
        await org.template(), subject={"kind": "person_work"}, **place
    )
    await org.answer(inspection, "surface", result="fail", raise_now=True)
    entries = await org.db.scalars(
        select(AuditEntry).where(
            AuditEntry.organisation_id == org.id,
            AuditEntry.record_type.in_(["inspection", "inspection_finding"]),
        )
    )
    marks = {
        (entry.record_type, change["field"]): change["sensitive"]
        for entry in entries
        for change in entry.changes
        if change["field"] in place
    }
    assert {field for _, field in marks} == set(place)
    assert all(marks.values())


async def test_places_to_suggest(org: Org) -> None:
    template = await org.template()
    plan = {
        "template_id": template,
        "name": "Round",
        "location": "Runway 10",
        "frequency": "daily",
        "times": ["06:00"],
    }
    await org.call("POST", "/plans", plan)
    for place in ("Apron", "Taxiway B", "taxiway b", "Taxiway B", "runway 10"):
        await org.start(template, location=place)
    await org.start(template, location="Desk 4", subject={"kind": "person_work"})
    await org.start(template)
    places = (await org.call("GET", "/places", by=org.viewer))["data"]
    assert places == ["Runway 10", "Taxiway B", "Apron"]
    await org.call("GET", "/places", by=org.plain, status=403)


async def test_a_photo_follows_the_rule_of_its_inspection(
    org: Org, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(storage, "storage_service", FakeStore())

    async def opens(photo: str, *readers: User) -> list[bool]:
        found = [
            await org.client.get(
                f"/api/v1/storage/files/{photo}", headers=headers_for(user, org.id)
            )
            for user in readers
        ]
        assert {row.status_code for row in found} <= {200, 404}
        return [row.status_code == 200 for row in found]

    template = await org.template()
    person = {"kind": "person_work", "reference": "S-104", "name": "J. Example"}
    place = await org.start(template)
    work = await org.start(template, subject=person)
    of_place, of_work = await org.photo(), await org.photo()
    everybody = (org.owner, org.inspector, org.viewer)
    # Not sent with anything yet: the supervisor's key and whoever uploaded it.
    assert await opens(of_place, *everybody) == [True, True, False]
    for inspection, photo in ((place, of_place), (work, of_work)):
        await org.answer(inspection, "surface", result="fail", photo_ids=[photo])
        await org.answer(inspection, "depth", number=1)
    assert await opens(of_place, *everybody) == [True, True, True]
    # The supervisor's key, the inspector who started it, and nobody else.
    assert await opens(of_work, *everybody) == [True, True, False]
    # Its finding, made at the finish, says the same.
    await org.finish(work)
    assert await opens(of_work, *everybody) == [True, True, False]
    # Whoever raises a finding about it reads their own.
    await grant(org.db, org.id, org.plain, "inspections-inspector")
    raiser, org.inspector = org.plain, org.plain
    own = await org.photo()
    await org.call(
        "POST",
        "/findings",
        {
            "client_key": "own",
            "inspection_id": work,
            "title": "Left open",
            "severity": "low",
            "photo_ids": [own],
        },
        by=raiser,
    )
    assert await opens(own, org.owner, raiser, org.viewer) == [True, True, False]


async def test_a_draft_is_not_saved_over_somebody_elses(org: Org) -> None:
    template = await org.template()
    path = f"/templates/{template}"

    def seen(content: dict[str, Any]) -> dict[str, int]:
        return {"version": content["version"], "revision": content["revision"]}

    async def save(name: str, based_on: Any, status: int = 200) -> dict[str, Any]:
        body = {**DRAFT, "name": name, "based_on": based_on}
        found = await org.call("PUT", f"{path}/draft", body, status=status)
        return dict(found)

    published = seen((await org.call("GET", path))["published"])
    # Two people open the published checklist, which has no draft.
    first = seen((await save("One", published))["draft"])
    assert first["version"] == published["version"] + 1
    refused = await save("Two", published, status=409)
    assert (refused["code"], seen(refused)) == ("draft_changed", first)
    # The same save again, after its answer was lost, changes nothing.
    assert seen((await save("One", published))["draft"]) == first
    second = seen((await save("Two", first))["draft"])
    assert second["revision"] == first["revision"] + 1
    refused = await save("Three", first, status=409)
    assert (await org.call("GET", path))["name"] == "Two"
    # Published in between, so the draft that was opened is gone.
    await org.call("POST", f"{path}/publish", second)
    refused = await save("Three", first, status=409)
    assert seen(refused) == second
    assert (await org.call("GET", path))["draft"] is None
    # Without the field a save replaces what is there, as before.
    await org.call("PUT", f"{path}/draft", DRAFT)
    await org.call("PUT", f"{path}/draft", DRAFT)


async def test_overlapping_plan_edits_check_what_was_seen_under_lock(org: Org) -> None:
    made = await org.call(
        "POST",
        "/plans",
        {
            "name": "Dawn",
            "template_id": await org.template(),
            "frequency": "daily",
            "times": ["06:00"],
        },
    )
    path = f"/plans/{made['id']}"
    seen = {"state_key": made.get("state_key", "old")}
    async with async_session_factory() as other:
        await service.update_plan(
            other, org.id, made["id"], schemas.PlanUpdate(times=["07:00"], **seen)
        )
        second = asyncio.create_task(
            org.call(
                "PATCH",
                path,
                seen
                | {
                    "times": ["06:00"],
                    "assignee_user_id": str(org.inspector.id),
                },
                status=409,
            )
        )
        try:
            await wait_until_blocked()
        finally:
            await other.commit()
            await asyncio.wait_for(second, 20)
    (plan,) = (await org.call("GET", "/plans"))["data"]
    assert (plan["times"], plan["assignee_user_id"]) == (["07:00"], None)


@pytest.mark.parametrize(
    "path", ["/plans", "/templates", "/templates/starters/daily-airfield"]
)
async def test_overlapping_creation_with_one_key_makes_one_record(
    org: Org, path: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    body: dict[str, Any] | None = None
    if path == "/plans":
        body = {
            "name": "Dawn",
            "template_id": await org.template(),
            "frequency": "daily",
            "times": ["06:00"],
        }
        operation, listing = "create_plan", path
    else:
        if path == "/templates":
            body = {"name": "Another round", **DRAFT}
        operation, listing = "create_template", "/templates"

    create = getattr(service, operation)
    created, proceed = asyncio.Event(), asyncio.Event()

    async def hold_first(*args: Any, **kwargs: Any) -> Any:
        result = await create(*args, **kwargs)
        if not created.is_set():
            created.set()
            await proceed.wait()
        return result

    monkeypatch.setattr(service, operation, hold_first)
    headers = headers_for(org.owner, org.id) | {"Idempotency-Key": str(uuid.uuid4())}

    async def send() -> httpx.Response:
        return await org.client.post(
            f"/api/v1/inspections/org{path}", headers=headers, json=body
        )

    first = asyncio.create_task(send())
    second = None
    try:
        await asyncio.wait_for(created.wait(), 20)
        second = asyncio.create_task(send())
        await wait_until_blocked()
    finally:
        proceed.set()
        one = await asyncio.wait_for(first, 20)
        two = await asyncio.wait_for(second, 20) if second is not None else None
    assert two is not None
    assert one.status_code == two.status_code == 201
    assert one.json()["id"] == two.json()["id"]
    if body is not None:
        different = await org.client.post(
            f"/api/v1/inspections/org{path}",
            headers=headers,
            json=body | {"name": "Different name"},
        )
        assert different.status_code == 409
    assert (await org.call("GET", listing))["count"] == 1
    if path == "/plans":
        count = await org.db.scalar(
            select(func.count())
            .select_from(PlanPeriod)
            .where(PlanPeriod.organisation_id == org.id)
        )
        assert count == 1


async def test_retry_of_an_unnamed_plan_survives_a_checklist_rename(org: Org) -> None:
    template_id = await org.template()
    template = await org.db.get_one(Template, template_id)
    headers = headers_for(org.owner, org.id) | {"Idempotency-Key": str(uuid.uuid4())}
    path = "/api/v1/inspections/org/plans"
    body = {
        "template_id": template_id,
        "location": "Runway",
        "frequency": "daily",
        "times": ["06:00"],
    }
    first = await org.client.post(path, headers=headers, json=body)
    assert first.status_code == 201, first.text
    assert first.json()["name"] == f"{template.name}, Runway"
    template.name = "Revised round"
    await org.db.commit()
    replay = await org.client.post(path, headers=headers, json=body)
    assert replay.status_code == 201, replay.text
    assert replay.json()["id"] == first.json()["id"]


async def test_overlapping_creations_cannot_exceed_the_plan_limit(org: Org) -> None:
    body = {
        "template_id": await org.template(),
        "frequency": "daily",
        "times": ["06:00"],
    }
    await org.db.execute(
        insert(Plan),
        [
            body
            | {
                "organisation_id": org.id,
                "name": f"Plan {i}",
                "weekdays": [],
                "grace_minutes": 60,
                "close_minutes": 240,
            }
            for i in range(199)
        ],
    )
    await org.db.commit()
    async with async_session_factory() as other:
        await service.create_plan(
            other, org.id, schemas.PlanCreate.model_validate(body | {"name": "First"})
        )
        second = asyncio.create_task(
            org.call("POST", "/plans", body | {"name": "Second"}, status=409)
        )
        try:
            await wait_until_blocked()
        finally:
            await other.commit()
            refused = await asyncio.wait_for(second, 20)
    assert "At most 200 plans" in refused["detail"]
    assert (await org.call("GET", "/plans"))["count"] == 200


async def test_who_may_be_named_on_a_plan(org: Org) -> None:
    supervisor = org.plain
    supervisor.first_name, supervisor.last_name = "Another", "Name"
    await org.db.commit()
    await grant(org.db, org.id, supervisor, "inspections-supervisor")
    listed = (await org.call("GET", "/plans/assignees", by=supervisor))["data"]
    # By name; whoever only reads inspections is not in it.
    assert listed == [
        {"user_id": str(user.id), "name": name_of(user), "role": role}
        for user, role in (
            (supervisor, "supervisor"),
            (org.owner, "supervisor"),
            (org.inspector, "inspector"),
        )
    ]
    for reader in (org.inspector, org.viewer):
        await org.call("GET", "/plans/assignees", by=reader, status=403)


async def test_a_plan_can_be_changed_after_its_named_person_has_left(org: Org) -> None:
    gone, never = org.inspector, await make_user(org.db)
    plan = await org.call(
        "POST",
        "/plans",
        {
            "template_id": await org.template(),
            "name": "Night round",
            "assignee_user_id": str(gone.id),
            "frequency": "daily",
            "times": ["23:59"],
        },
        status=201,
    )
    path = f"/plans/{plan['id']}"
    await org.db.execute(
        update(Membership)
        .where(Membership.organisation_id == org.id, Membership.user_id == gone.id)
        .values(status=MembershipStatus.REMOVED.value)
    )
    await org.db.commit()
    # The page may send the name back unchanged with the pause.
    paused = await org.call(
        "PATCH", path, {"active": False, "assignee_user_id": str(gone.id)}
    )
    assert (paused["active"], paused["assignee_user_id"]) == (False, str(gone.id))
    await org.call("PATCH", path, {"assignee_user_id": str(never.id)}, status=422)
    await org.call("PATCH", path, {"assignee_user_id": None})
    await org.call("PATCH", path, {"assignee_user_id": str(gone.id)}, status=422)


async def test_whoever_raised_a_finding_of_a_persons_work_sees_only_their_own_photos(
    org: Org, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(storage, "storage_service", FakeStore())
    starter, colleague = org.inspector, org.plain
    await grant(org.db, org.id, colleague, "inspections-inspector")
    work = await org.start(
        await org.template(), subject={"kind": "person_work", "name": "J. Example"}
    )
    org.inspector = colleague
    own = await org.photo()
    failing: dict[str, Any] = {"result": "fail", "raise_now": True}
    await org.answer(work, "surface", photo_ids=[own], **failing)
    org.inspector = starter
    other = await org.photo()
    await org.answer(work, "surface", photo_ids=[other], **failing)

    for reader, photos in ((colleague, {own}), (starter, {own, other})):
        (listed,) = (await org.call("GET", "/findings", by=reader))["data"]
        (inside,) = (await org.call("GET", f"/inspections/{work}", by=reader))[
            "findings"
        ]
        read = await org.call("GET", f"/findings/{listed['id']}", by=reader)
        for finding in (listed, inside, read):
            assert set(finding["photo_ids"]) == photos
        for photo in (own, other):
            answer = await org.client.get(
                f"/api/v1/storage/files/{photo}", headers=headers_for(reader, org.id)
            )
            assert (answer.status_code == 200) == (photo in photos)


async def test_open_findings_by_place(org: Org) -> None:
    async def raised(title: str, **more: Any) -> str:
        body = {
            "client_key": uuid.uuid4().hex,
            "title": title,
            "description": "Seen",
            "severity": "low",
            **more,
        }
        return str((await org.call("POST", "/findings", body))["id"])

    async def listed(query: str) -> set[str]:
        found = await org.call("GET", f"/findings?{query}")
        assert found["count"] == len(found["data"])
        assert found["by_place"] == places
        return {row["title"] for row in found["data"]}

    places = [
        {"location": "Apron", "count": 2},
        {"location": "Gate 4", "count": 1},
        {"location": None, "count": 2},
    ]
    await raised("Light", location="Apron")
    await raised("Paint", location="Apron", severity="high")
    await raised("Door", location="Gate 4")
    await raised("Radio")
    await raised("Phone", location=" ")
    done = await raised("Cone", location="Apron")
    await org.call("POST", f"/findings/{done}/solve", {"note": "Moved"})
    # The most first; of two with as many, the one without a place comes last.
    places.sort(key=lambda row: (-(row["count"] or 0), row["location"] or "~"))
    assert await listed("open_only=true&location=Apron") == {"Light", "Paint"}
    assert await listed("location=Apron") == {"Light", "Paint", "Cone"}
    assert await listed("location=Apron&severity=high") == {"Paint"}
    assert await listed("location=apron") == set()
    assert await listed("no_location=true") == {"Radio", "Phone"}
    assert await listed("no_location=true&location=Apron") == set()
    await org.call("GET", "/findings?location=%00", status=422)

    # Somebody else's finding of a person's work is not counted for the viewer.
    template = await org.template()
    inspection = await org.start(
        template, location="Desk 4", subject={"kind": "person_work"}
    )
    await org.answer(
        inspection, "surface", result="fail", photo_ids=[await org.photo()]
    )
    await org.answer(inspection, "depth", number=1)
    await org.finish(inspection)
    seen = await org.call("GET", "/findings", by=org.viewer)
    assert seen["by_place"] == places
    all_places = (await org.call("GET", "/findings"))["by_place"]
    assert {"location": "Desk 4", "count": 1} in all_places


async def test_a_deleted_account_has_no_order_on_a_finding(org: Org) -> None:
    finding, path = await _asked(org)
    row = await org.db.get(Finding, finding)
    assert row is not None
    row.work_order_assigned_to = org.inspector.id
    await org.db.commit()
    assert (await org.call("GET", path))["work_order_taken"] is True
    await on_account_deleted(
        org.db,
        AccountDeletion(org.inspector.id, utc_now(), (org.id,)),
    )
    await org.db.commit()
    await org.db.refresh(row)
    assert (await org.call("GET", path))["work_order_taken"] is False


async def test_a_planned_round_is_not_about_a_persons_work(org: Org) -> None:
    template = await org.template()
    asked = {
        "due_at": "2027-01-10T12:00:00Z",
        "plan_id": "pln_1",
        "subject": {"kind": "person_work", "name": "J. Example"},
    }
    refused = await org.start(template, status=422, **asked)
    assert "not about a person's work" in str(refused)
    # Another subject gets as far as the plan, which is not there.
    await org.start(template, status=404, **{**asked, "subject": {"kind": "place"}})
