"""Checks nobody can turn around, the urgent order over pages, and what waits for whom."""

import asyncio
import os
import re
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import MappingProxyType

import httpx
import pytest
from alembic.config import Config
from alembic.migration import MigrationContext
from alembic.operations import Operations
from alembic.script import ScriptDirectory
from sqlalchemy import Connection, event, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.auth.models import User
from src.cases import service, work
from src.cases.models import CaseAction
from src.config import settings
from src.database import async_engine, engine
from src.organisations import grants, role_bundles
from src.organisations.models import (
    Membership,
    MembershipGrant,
    MembershipRole,
    MembershipStatus,
)
from src.organisations.service import add_member
from src.utils import timezones
from src.utils.datetime import utc_now
from src.utils.timezones import local_today
from tests.cases.test_cases_investigation import _fill, _to_investigating
from tests.cases.test_cases_safety import (
    API,
    World,
    _assess,
    _case,
    _grant,
    _status,
    _world,
)
from tests.database_target import require_owned_database
from tests.factories import make_user
from tests.migration_rehearsal import run_with_deadlock_retry

pytestmark = pytest.mark.asyncio


async def _action(
    client: httpx.AsyncClient,
    world: World,
    case_id: object,
    owner: User,
    days: int = 5,
    title: str = "Repair",
) -> str:
    made = await client.post(
        f"{API}/cases/{case_id}/actions",
        headers=world.h(world.officer),
        json={
            "title": title,
            "owner_user_id": str(owner.id),
            "due_date": (local_today() + timedelta(days=days)).isoformat(),
        },
    )
    assert made.status_code == 201, made.text
    return f"{API}/cases/{case_id}/actions/{made.json()['id']}"


async def _mark(
    client: httpx.AsyncClient, world: World, user: User, path: str, status: str
) -> httpx.Response:
    return await client.post(
        f"{path}/status", headers=world.h(user), json={"status": status}
    )


async def _give(
    client: httpx.AsyncClient, world: World, path: str, owner: User
) -> httpx.Response:
    return await client.patch(
        path, headers=world.h(world.officer), json={"owner_user_id": str(owner.id)}
    )


async def test_a_done_action_does_not_change_until_it_is_opened_again(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    path = await _action(
        async_client, world, (await _case(async_client, world))["id"], world.officer
    )
    officer = world.h(world.officer)
    assert (
        await _mark(async_client, world, world.officer, path, "done")
    ).status_code == 200
    for change in (
        {"owner_user_id": str(world.owner.id)},
        {"title": "Something else"},
        {"description": "Less than promised"},
        {"due_date": "2031-01-01"},
    ):
        refused = await async_client.patch(path, headers=officer, json=change)
        assert refused.status_code == 409, change
        assert "open it again first" in refused.json()["detail"]
    note = await async_client.patch(
        path, headers=officer, json={"progress_note": "Photo is in the log"}
    )
    assert note.status_code == 200
    assert (note.json()["title"], note.json()["owner_user_id"]) == (
        "Repair",
        str(world.officer.id),
    )
    assert (
        await _mark(async_client, world, world.manager, path, "verified")
    ).status_code == 200
    late_note = await async_client.patch(
        path, headers=officer, json={"progress_note": "More"}
    )
    assert late_note.status_code == 409
    assert (
        await _mark(async_client, world, world.officer, path, "open")
    ).status_code == 200
    again = await async_client.patch(path, headers=officer, json={"title": "Repaint"})
    assert again.status_code == 200
    assert again.json()["done_by"] is None


async def test_who_did_the_work_never_checks_it_by_any_way_round(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    case_id = (await _case(async_client, world))["id"]

    # The manager marks somebody else's action done: neither of the two may check it.
    path = await _action(async_client, world, case_id, world.officer)
    done = await _mark(async_client, world, world.manager, path, "done")
    assert done.json()["done_by"] == str(world.manager.id)
    assert done.json()["done_by_name"] == "Test User"
    assert done.json()["can_verify"] is False
    assert (
        await _mark(async_client, world, world.manager, path, "verified")
    ).status_code == 403

    # The manager does the work, opens it again, hands it on and lets the new owner
    # mark it done.
    path = await _action(async_client, world, case_id, world.manager)
    await _mark(async_client, world, world.manager, path, "done")
    await _mark(async_client, world, world.manager, path, "open")
    assert (await _give(async_client, world, path, world.officer)).status_code == 200
    await _mark(async_client, world, world.officer, path, "done")
    refused = await _mark(async_client, world, world.manager, path, "verified")
    assert refused.status_code == 403, refused.text

    # The owner when somebody else marked it done counts as well.
    path = await _action(async_client, world, case_id, world.manager)
    await _mark(async_client, world, world.officer, path, "done")
    await _mark(async_client, world, world.officer, path, "open")
    await _give(async_client, world, path, world.officer)
    await _mark(async_client, world, world.officer, path, "done")
    assert (
        await _mark(async_client, world, world.manager, path, "verified")
    ).status_code == 403
    seen = await async_client.get(
        f"{API}/cases/{case_id}", headers=world.h(world.owner)
    )
    assert [a["can_verify"] for a in seen.json()["actions"]] == [True, True, True]
    assert (
        await _mark(async_client, world, world.owner, path, "verified")
    ).status_code == 200


async def test_an_action_with_two_owners(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    case_id = (await _case(async_client, world))["id"]
    # Handed on while still open.
    path = await _action(async_client, world, case_id, world.manager)
    assert (await _give(async_client, world, path, world.officer)).status_code == 200
    done = await _mark(async_client, world, world.officer, path, "done")
    assert done.status_code == 200, done.text
    refused = await _mark(async_client, world, world.manager, path, "verified")
    assert refused.status_code == 403, refused.text
    checked = await _mark(async_client, world, world.owner, path, "verified")
    assert checked.status_code == 200, checked.text


async def _correct(
    client: httpx.AsyncClient,
    world: World,
    actor: User,
    path: str,
    person: User,
    **more: str,
) -> httpx.Response:
    return await client.post(
        f"{path}/owner-corrections",
        headers=world.h(actor),
        json={"user_id": str(person.id), "reason": "Picked the wrong name", **more},
    )


async def test_an_owner_by_mistake_may_verify_after_somebody_without_a_part_says_so(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    await _grant(db_async, world.org_id, world.plain, "safety-officer")
    case_id = (await _case(async_client, world))["id"]
    path = await _action(async_client, world, case_id, world.manager)
    present = await _correct(async_client, world, world.plain, path, world.manager)
    assert present.status_code == 409
    assert "give it to somebody else first" in present.json()["detail"]
    given = await _give(async_client, world, path, world.officer)
    manager = str(world.manager.id)

    async def offered(reader: User) -> list[str]:
        seen = await async_client.get(f"{API}/cases/{case_id}", headers=world.h(reader))
        return [o["user_id"] for o in seen.json()["actions"][0]["correctable_owners"]]

    assert await offered(world.plain) == [manager]
    never = await _correct(async_client, world, world.plain, path, world.owner)
    assert never.status_code == 409
    blank = await _correct(
        async_client, world, world.plain, path, world.manager, reason="  "
    )
    assert blank.status_code == 422
    # Neither the person it frees nor the owner who does the work.
    for part in (world.manager, world.officer):
        assert await offered(part) == []
        refused = await _correct(async_client, world, part, path, world.manager)
        assert refused.status_code == 403, refused.text
        assert "never owned this action" in refused.json()["detail"]

    said = await _correct(async_client, world, world.plain, path, world.manager)
    assert said.status_code == 200, said.text
    body = said.json()
    assert body["correctable_owners"] == []
    assert [
        (c["user_id"], c["corrected_by"], c["reason"], c["name"])
        for c in body["owner_corrections"]
    ] == [(manager, str(world.plain.id), "Picked the wrong name", "Test User")]
    assert body["updated_at"] > given.json()["updated_at"]
    again = await _correct(async_client, world, world.plain, path, world.manager)
    assert again.status_code == 409

    await _mark(async_client, world, world.officer, path, "done")
    checked = await _mark(async_client, world, world.manager, path, "verified")
    assert checked.status_code == 200, checked.text


async def test_in_a_small_team_an_administrator_without_a_part_corrects_an_owner(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    case_id = (await _case(async_client, world))["id"]
    # Officer and manager are the whole team, and both had the action.
    path = await _action(async_client, world, case_id, world.manager)
    await _give(async_client, world, path, world.officer)
    no_key = await _correct(async_client, world, world.plain, path, world.manager)
    assert no_key.status_code == 403
    administrator = await make_user(db_async)
    await add_member(
        db_async,
        organisation_id=world.org_id,
        user_id=administrator.id,
        role=MembershipRole.ADMIN,
    )
    await db_async.commit()
    said = await _correct(async_client, world, administrator, path, world.manager)
    assert said.status_code == 200, said.text
    (kept,) = said.json()["owner_corrections"]
    assert (kept["corrected_by"], kept["reason"]) == (
        str(administrator.id),
        "Picked the wrong name",
    )

    # An administrator who had the action is like anybody else who had it.
    path = await _action(async_client, world, case_id, world.manager)
    await _give(async_client, world, path, administrator)
    await _give(async_client, world, path, world.officer)
    had_it = await _correct(async_client, world, administrator, path, world.manager)
    assert had_it.status_code == 403
    # Being called a mistake oneself does not make one a stranger to the action.
    freed = await _correct(async_client, world, world.owner, path, administrator)
    assert freed.status_code == 200
    still = await _correct(async_client, world, administrator, path, world.manager)
    assert still.status_code == 403


async def test_whoever_marked_it_done_cannot_correct_its_owner(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    case_id = (await _case(async_client, world))["id"]
    # The officer never owns it, only marks it done for the present owner.
    path = await _action(async_client, world, case_id, world.manager)
    await _give(async_client, world, path, world.plain)
    await _mark(async_client, world, world.officer, path, "done")
    await _mark(async_client, world, world.officer, path, "open")
    refused = await _correct(async_client, world, world.officer, path, world.manager)
    assert refused.status_code == 403
    allowed = await _correct(async_client, world, world.owner, path, world.manager)
    assert allowed.status_code == 200, allowed.text


@pytest.mark.parametrize("by", ["owning it", "marking it done"])
async def test_a_correction_ends_when_who_said_it_takes_part(
    async_client: httpx.AsyncClient, db_async: AsyncSession, by: str
) -> None:
    world = await _world(db_async)
    case_id = (await _case(async_client, world))["id"]
    path = await _action(async_client, world, case_id, world.manager)
    await _give(async_client, world, path, world.plain)
    said = await _correct(async_client, world, world.officer, path, world.manager)
    assert said.status_code == 200, said.text
    if by == "owning it":
        await _give(async_client, world, path, world.officer)
    await _mark(async_client, world, world.officer, path, "done")
    refused = await _mark(async_client, world, world.manager, path, "verified")
    assert refused.status_code == 403, refused.text

    # Somebody without a part says it again: that one holds.
    await _mark(async_client, world, world.officer, path, "open")
    again = await _correct(async_client, world, world.owner, path, world.manager)
    assert again.status_code == 200, again.text
    assert len(again.json()["owner_corrections"]) == 2
    await _mark(async_client, world, world.officer, path, "done")
    checked = await _mark(async_client, world, world.manager, path, "verified")
    assert checked.status_code == 200, checked.text


async def test_opening_again_records_who_worked(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    case_id = (await _case(async_client, world))["id"]
    path = await _action(async_client, world, case_id, world.manager)
    await _mark(async_client, world, world.officer, path, "done")
    await db_async.execute(
        update(CaseAction)
        .where(CaseAction.id == path.rsplit("/", 1)[1])
        .values(worker_ids=[])
    )
    await db_async.commit()
    await _mark(async_client, world, world.officer, path, "open")
    await _give(async_client, world, path, world.plain)
    for person in (world.manager, world.officer):
        refused = await _correct(async_client, world, world.owner, path, person)
        assert refused.status_code == 409, refused.text


async def test_who_worked_on_an_action_is_never_called_a_mistake(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    case_id = (await _case(async_client, world))["id"]
    # The manager owns it while the officer marks it done, then it is handed on.
    path = await _action(async_client, world, case_id, world.manager)
    await _mark(async_client, world, world.officer, path, "done")
    done = await _correct(async_client, world, world.owner, path, world.manager)
    assert done.status_code == 409
    assert "open it again first" in done.json()["detail"]
    await _mark(async_client, world, world.officer, path, "open")
    await _give(async_client, world, path, world.officer)
    seen = await async_client.get(
        f"{API}/cases/{case_id}", headers=world.h(world.owner)
    )
    assert seen.json()["actions"][0]["correctable_owners"] == []
    refused = await _correct(async_client, world, world.owner, path, world.manager)
    assert refused.status_code == 409

    # Given back after a correction, the person is an owner like any other.
    path = await _action(async_client, world, case_id, world.manager)
    await _give(async_client, world, path, world.officer)
    said = await _correct(async_client, world, world.owner, path, world.manager)
    assert said.status_code == 200, said.text
    await _give(async_client, world, path, world.manager)
    await _give(async_client, world, path, world.officer)
    await _mark(async_client, world, world.officer, path, "done")
    assert (
        await _mark(async_client, world, world.manager, path, "verified")
    ).status_code == 403


async def test_done_without_a_recorded_person_is_opened_again_first(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    case_id = (await _case(async_client, world))["id"]
    path = await _action(async_client, world, case_id, world.officer)
    await _mark(async_client, world, world.officer, path, "done")
    # As the migration leaves a row that was done before it.
    await db_async.execute(
        update(CaseAction)
        .where(CaseAction.id == path.rsplit("/", 1)[1])
        .values(done_by=None, doer_ids=[])
    )
    await db_async.commit()
    refused = await _mark(async_client, world, world.manager, path, "verified")
    assert refused.status_code == 409
    assert "open it again first" in refused.json()["detail"]
    await _mark(async_client, world, world.officer, path, "open")
    await _mark(async_client, world, world.officer, path, "done")
    assert (
        await _mark(async_client, world, world.manager, path, "verified")
    ).status_code == 200


async def test_two_checks_at_once_with_one_version(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    case_id = (await _case(async_client, world))["id"]
    path = await _action(async_client, world, case_id, world.officer)
    done = (await _mark(async_client, world, world.officer, path, "done")).json()

    async def send(user: User, status: str) -> httpx.Response:
        return await async_client.post(
            f"{path}/status",
            headers=world.h(user),
            json={"status": status, "expected_updated_at": done["updated_at"]},
        )

    answers = await asyncio.gather(
        send(world.manager, "verified"), send(world.officer, "open")
    )
    winner, loser = sorted(answers, key=lambda r: r.status_code)
    assert (winner.status_code, loser.status_code) == (200, 409)
    assert loser.json()["updated_at"] == winner.json()["updated_at"]


async def test_a_square_with_another_level_by_now_is_not_saved(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    case_id = (await _case(async_client, world))["id"]
    path = f"{API}/cases/{case_id}/risk-assessments"
    officer = world.h(world.officer)
    body = {"kind": "initial", "likelihood": 3, "severity": "C"}
    stale = await async_client.post(
        path, headers=officer, json={**body, "expected_band": "acceptable"}
    )
    assert stale.status_code == 409
    assert stale.json()["current_band"] == "tolerable"
    detail = await async_client.get(f"{API}/cases/{case_id}", headers=officer)
    assert detail.json()["risk_assessments"] == []
    for sent in (body, {**body, "expected_band": "tolerable"}):
        assert (
            await async_client.post(path, headers=officer, json=sent)
        ).status_code == 201


async def test_urgent_order_is_one_order_over_all_pages(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    ids: dict[str, object] = {}
    for name, rated in (
        ("acceptable", (1, "E")),
        ("tolerable", (3, "C")),
        ("unrated", None),
        ("intolerable", (5, "A")),
        ("late", (1, "E")),
        ("tolerable-newer", (3, "C")),
        ("closed", None),
    ):
        ids[name] = (await _case(async_client, world))["id"]
        if rated:
            await _assess(async_client, world, ids[name], "residual", *rated)
    await _action(async_client, world, ids["late"], world.officer, days=-1)
    # Not late: due today, and an old one that is done.
    await _action(async_client, world, ids["unrated"], world.officer, days=0)
    old = await _action(async_client, world, ids["unrated"], world.officer, days=-9)
    await _mark(async_client, world, world.officer, old, "done")
    closed = await _status(
        async_client,
        world,
        world.manager,
        ids["closed"],
        status="closed",
        no_risk=True,
        reason="Nothing found",
    )
    assert closed.status_code == 200, closed.text

    statements: list[str] = []

    def count(*args: object) -> None:
        statements.append(str(args[2]))

    async def page(number: int, size: int, **more: str) -> dict[str, object]:
        statements.clear()
        event.listen(async_engine.sync_engine, "before_cursor_execute", count)
        try:
            answer = await async_client.get(
                f"{API}/cases",
                headers=world.h(world.officer),
                params={
                    "page": number,
                    "size": size,
                    "open_only": "true",
                    "order": "urgent",
                    **more,
                },
            )
        finally:
            event.remove(async_engine.sync_engine, "before_cursor_execute", count)
        assert answer.status_code == 200, answer.text
        body: dict[str, object] = answer.json()
        return body

    names = {value: key for key, value in ids.items()}
    seen: list[str] = []
    for number in range(1, 7):
        one = await page(number, 1)
        assert one["count"] == 6
        seen += [names[c["id"]] for c in one["data"]]
    queries = len(statements)
    expected = [
        "late",
        "intolerable",
        "tolerable",
        "tolerable-newer",
        "unrated",
        "acceptable",
    ]
    assert seen == expected
    everything = await page(1, 100)
    assert len(statements) == queries
    assert [names[c["id"]] for c in everything["data"]] == expected
    for risk, wanted in (
        ("tolerable", ["tolerable", "tolerable-newer"]),
        ("none", ["unrated"]),
    ):
        some = await page(1, 100, risk=risk)
        assert some["count"] == len(wanted)
        assert [names[c["id"]] for c in some["data"]] == wanted


async def _work(
    client: httpx.AsyncClient, world: World, user: User
) -> dict[str, object]:
    answer = await client.get(f"{API}/work", headers=world.h(user))
    assert answer.status_code == 200, answer.text
    body: dict[str, object] = answer.json()
    return body


def _counts(body: dict[str, object]) -> dict[str, int]:
    groups: list[dict[str, object]] = body["waiting_groups"]
    return {str(g["kind"]): int(str(g["count"])) for g in groups}


async def test_what_waits_follows_the_keys_and_never_the_own_work(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    world = await _world(db_async)
    base = {"safety.cases.read", "safety.cases.write"}
    monkeypatch.setattr(
        role_bundles,
        "ROLE_BUNDLES",
        MappingProxyType(
            {
                **role_bundles.ROLE_BUNDLES,
                "test-only-accept": frozenset({*base, "safety.risk.accept"}),
                "test-only-approve": frozenset({*base, "safety.investigation.approve"}),
                "test-only-verify": frozenset({*base, "safety.actions.verify"}),
                "test-only-verify-reader": frozenset(
                    {"safety.cases.read", "safety.actions.verify"}
                ),
            }
        ),
    )
    single: dict[str, User] = {}
    for kind in ("accept", "approve", "verify", "verify-reader"):
        user = single[kind] = await make_user(db_async)
        await add_member(
            db_async,
            organisation_id=world.org_id,
            user_id=user.id,
            role=MembershipRole.MEMBER,
        )
        await db_async.commit()
        await _grant(db_async, world.org_id, user, f"test-only-{kind}")

    empty = await _work(async_client, world, world.manager)
    assert empty == {
        "open_cases": 0,
        "late_actions": 0,
        "waiting": 0,
        "waiting_groups": [],
    }

    case_id = str((await _case(async_client, world))["id"])
    await _to_investigating(async_client, world, case_id)
    await _fill(async_client, world, world.officer, case_id)
    submitted = await async_client.post(
        f"{API}/cases/{case_id}/investigation/submit", headers=world.h(world.officer)
    )
    assert submitted.status_code == 200, submitted.text
    assert submitted.json()["can_decide"] is False
    await _assess(async_client, world, case_id, "residual", 3, "C")
    done = await _action(async_client, world, case_id, world.officer, title="Paint")
    await _mark(async_client, world, world.officer, done, "done")
    await _action(async_client, world, case_id, world.officer, days=-2, title="Sweep")

    decisions = {"approve": 1, "accept": 1, "verify": 1}
    for user, expected in (
        (world.officer, {"own_action": 1}),
        (world.manager, decisions),
        (world.owner, decisions),
        (single["accept"], {"accept": 1}),
        (single["approve"], {"approve": 1}),
        (single["verify"], {"verify": 1}),
        # The route that verifies asks for the write key too.
        (single["verify-reader"], {}),
    ):
        body = await _work(async_client, world, user)
        assert _counts(body) == expected
        assert (body["open_cases"], body["late_actions"]) == (1, 1)
        assert body["waiting"] == sum(expected.values())
        detail = (
            await async_client.get(f"{API}/cases/{case_id}", headers=world.h(user))
        ).json()
        assert detail["investigation"]["can_decide"] is ("approve" in expected)
        assert any(a["can_verify"] for a in detail["actions"]) is ("verify" in expected)
    checks = (await _work(async_client, world, single["verify"]))["waiting_groups"]
    assert checks[0]["items"][0]["action_title"] == "Paint"
    assert checks[0]["items"][0]["action_id"] == done.rsplit("/", 1)[1]

    # Sent back: it waits for the person who submitted it, and for nobody to decide.
    sent_back = await async_client.post(
        f"{API}/cases/{case_id}/investigation/return",
        headers=world.h(world.manager),
        json={"reason": "Say more"},
    )
    assert sent_back.status_code == 200
    assert _counts(await _work(async_client, world, world.officer)) == {
        "own_action": 1,
        "returned": 1,
    }
    # An editor may not decide, even when somebody else submits.
    edited = await async_client.patch(
        f"{API}/cases/{case_id}/investigation",
        headers=world.h(world.manager),
        json={"root_cause": "Worn seal"},
    )
    assert edited.status_code == 200
    await async_client.post(
        f"{API}/cases/{case_id}/investigation/submit", headers=world.h(world.officer)
    )
    assert "approve" not in _counts(await _work(async_client, world, world.manager))
    assert _counts(await _work(async_client, world, single["approve"])) == {
        "approve": 1
    }
    # Rated again before measures: the older rating no longer asks for acceptance.
    await _assess(async_client, world, case_id, "initial", 5, "A")
    assert _counts(await _work(async_client, world, single["accept"])) == {}

    # Another organisation sees none of it.
    other = await _world(db_async)
    assert (await _work(async_client, other, other.owner)) == empty


async def test_the_count_is_complete_when_only_some_are_shown(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(work, "SHOWN", 2)
    world = await _world(db_async)
    case_id = (await _case(async_client, world))["id"]
    for days in (3, 1, 2):
        await _action(
            async_client, world, case_id, world.officer, days, title=f"In {days}"
        )
    body = await _work(async_client, world, world.officer)
    assert (body["waiting"], _counts(body)) == (3, {"own_action": 3})
    items = body["waiting_groups"][0]["items"]
    assert [item["action_title"] for item in items] == ["In 1", "In 2"]


async def test_reopened_at_and_a_submitted_investigation_of_a_closed_case(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    case = await _case(async_client, world)
    case_id = str(case["id"])
    assert case["reopened_at"] is None
    await _to_investigating(async_client, world, case_id)
    await _fill(async_client, world, world.officer, case_id)
    await async_client.post(
        f"{API}/cases/{case_id}/investigation/submit", headers=world.h(world.officer)
    )
    closed = await _status(
        async_client,
        world,
        world.manager,
        case_id,
        status="closed",
        no_risk=True,
        reason="Nothing found",
    )
    assert closed.status_code == 200, closed.text
    assert closed.json()["investigation"]["status"] == "submitted"
    assert closed.json()["investigation"]["can_decide"] is False
    alone = await async_client.get(
        f"{API}/cases/{case_id}/investigation", headers=world.h(world.manager)
    )
    assert alone.json()["can_decide"] is False
    assert (await _work(async_client, world, world.manager))["waiting"] == 0
    reopened = await _status(
        async_client,
        world,
        world.manager,
        case_id,
        status="assessing",
        reason="Seen again",
    )
    assert reopened.json()["reopened_at"] is not None


async def test_choices_say_who_can_open_safety_issues(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)

    async def openers() -> set[str]:
        answer = await async_client.get(
            f"{API}/members", headers=world.h(world.officer)
        )
        assert answer.status_code == 200, answer.text
        assert set(answer.json()["data"][0]) == {"user_id", "name", "can_open_issues"}
        return {m["user_id"] for m in answer.json()["data"] if m["can_open_issues"]}

    everyone = {str(u.id) for u in (world.owner, world.officer, world.manager)}
    assert await openers() == everyone
    grant = await db_async.scalar(
        select(MembershipGrant)
        .join(Membership, Membership.id == MembershipGrant.membership_id)
        .where(Membership.user_id == world.manager.id)
    )
    assert grant is not None
    # A grant from a person who left gives no keys, as in effective_keys.
    grant.granted_by = world.plain.id
    await db_async.commit()
    assert await openers() == everyone
    gone = await db_async.scalar(
        select(Membership).where(Membership.user_id == world.plain.id)
    )
    assert gone is not None
    gone.status = MembershipStatus.REMOVED.value
    await db_async.commit()
    assert await openers() == everyone - {str(world.manager.id)}
    grant.granted_by = None
    grant.expires_at = utc_now() - timedelta(minutes=1)
    await db_async.commit()
    assert await openers() == everyone - {str(world.manager.id)}


async def test_a_grant_only_key_is_not_held_by_being_owner(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    world = await _world(db_async)
    monkeypatch.setattr(grants, "GRANT_ONLY", frozenset({"safety.cases.read"}))

    async def owner_can_open() -> bool:
        answer = await async_client.get(
            f"{API}/members", headers=world.h(world.officer)
        )
        assert answer.status_code == 200, answer.text
        found: dict[str, bool] = {
            m["user_id"]: m["can_open_issues"] for m in answer.json()["data"]
        }
        assert found[str(world.officer.id)] is True
        return found[str(world.owner.id)]

    assert await owner_can_open() is False
    await _grant(db_async, world.org_id, world.owner, "safety-officer")
    assert await owner_can_open() is True


async def test_late_follows_the_date_in_grenada(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    world = await _world(db_async)
    officer = world.h(world.officer)
    ids = [str((await _case(async_client, world))["id"]) for _ in range(2)]
    paths = [await _action(async_client, world, i, world.officer) for i in ids]
    for path, due in zip(paths, ("2027-03-01", "2027-02-28"), strict=True):
        changed = await async_client.patch(
            path, headers=officer, json={"due_date": due}
        )
        assert changed.status_code == 200, changed.text

    # 21:00 on 1 March in Grenada, already 2 March in UTC.
    def evening() -> datetime:
        return service.naive_utc(datetime(2027, 3, 2, 1, tzinfo=UTC))

    monkeypatch.setattr(service, "utc_now", evening)
    monkeypatch.setattr(timezones, "utc_now", evening)
    listed = await async_client.get(
        f"{API}/cases", headers=officer, params={"order": "urgent"}
    )
    assert [(c["id"], c["overdue_actions"]) for c in listed.json()["data"]] == [
        (ids[1], 1),
        (ids[0], 0),
    ]
    assert (await _work(async_client, world, world.officer))["late_actions"] == 1
    for case_id, late in zip(ids, (False, True), strict=True):
        detail = (
            await async_client.get(f"{API}/cases/{case_id}", headers=officer)
        ).json()
        assert detail["overdue_actions"] == int(late)
        assert detail["actions"][0]["overdue"] is late


async def test_a_newer_rating_before_measures_keeps_the_case_open(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    for square, accepted, newer in (
        ((1, "E"), False, (3, "C")),
        ((3, "C"), True, (5, "A")),
    ):
        case_id = str((await _case(async_client, world))["id"])
        await _status(async_client, world, world.officer, case_id, status="assessing")
        left = await _assess(async_client, world, case_id, "residual", *square)
        if accepted:
            answer = await async_client.post(
                f"{API}/cases/{case_id}/risk-assessments/{left['id']}/acceptance",
                headers=world.h(world.manager),
                json={"note": "Watched"},
            )
            assert answer.status_code == 200, answer.text
        await _assess(async_client, world, case_id, "initial", *newer)
        refused = await _status(
            async_client, world, world.manager, case_id, status="closed"
        )
        assert refused.status_code == 409, refused.text
        assert refused.json()["detail"] == (
            "The risk was assessed again since: assess the residual risk again "
            "before closing"
        )
        # Acceptable again, whichever kind says so: nothing is left to accept.
        kind = "residual" if accepted else "initial"
        await _assess(async_client, world, case_id, kind, 1, "E")
        closed = await _status(
            async_client, world, world.manager, case_id, status="closed"
        )
        assert closed.status_code == 200, closed.text


async def test_an_acceptable_rating_before_measures_hides_no_acceptance(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    """Closing still needs the acceptance, so it still waits for the manager."""
    world = await _world(db_async)
    case_id = str((await _case(async_client, world))["id"])
    await _status(async_client, world, world.officer, case_id, status="assessing")
    await _assess(async_client, world, case_id, "residual", 3, "C")
    await _assess(async_client, world, case_id, "initial", 1, "E")
    refused = await _status(
        async_client, world, world.manager, case_id, status="closed"
    )
    assert "must be accepted" in refused.json()["detail"]
    assert _counts(await _work(async_client, world, world.manager)) == {"accept": 1}
    # Above acceptable, the residual risk has to be rated again first.
    await _assess(async_client, world, case_id, "initial", 3, "C")
    assert _counts(await _work(async_client, world, world.manager)) == {}


def _who_did_it_statement() -> str:
    """The migration's own words, so that the test cannot drift from them."""
    source = Path("alembic/versions/2027-01-14_cases_action_done_by.py").read_text()
    [statement] = re.findall(r'"(UPDATE cases\.action .*?)"\s+"(.*?)"', source, re.S)
    return "".join(statement)


async def test_the_migration_keeps_the_owner_of_what_was_done(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    """Done before the upgrade, opened again and handed on: the old owner did it."""
    world = await _world(db_async)
    case_id = (await _case(async_client, world))["id"]
    path = await _action(async_client, world, case_id, world.manager)
    await _mark(async_client, world, world.manager, path, "done")
    action_id = path.rsplit("/", 1)[1]
    await db_async.execute(
        update(CaseAction)
        .where(CaseAction.id == action_id)
        .values(done_by=None, doer_ids=[])
    )
    await db_async.execute(text(_who_did_it_statement()))
    await db_async.commit()
    await _mark(async_client, world, world.manager, path, "open")
    await _give(async_client, world, path, world.officer)
    await _mark(async_client, world, world.officer, path, "done")
    assert (
        await _mark(async_client, world, world.manager, path, "verified")
    ).status_code == 403


async def test_text_the_database_cannot_keep_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    refused = await async_client.post(
        f"{API}/cases", headers=world.h(world.officer), json={"title": "Bad\x00text"}
    )
    assert refused.status_code == 422


async def test_the_reason_of_a_correction_is_for_readers_of_sensitive_changes(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    path = await _action(
        async_client, world, (await _case(async_client, world))["id"], world.manager
    )
    await _give(async_client, world, path, world.officer)
    said = await _correct(async_client, world, world.owner, path, world.manager)
    assert said.status_code == 200, said.text
    kept = await db_async.scalars(
        select(AuditEntry.changes).where(
            AuditEntry.record_id == path.rsplit("/", 1)[1],
            AuditEntry.action == "update",
        )
    )
    changes = [c for row in kept for c in row if c["field"] == "owner_corrections"]
    assert [c["sensitive"] for c in changes] == [True]


async def test_going_back_before_the_corrections_refuses_to_lose_the_statement(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    path = await _action(
        async_client, world, (await _case(async_client, world))["id"], world.manager
    )
    await _give(async_client, world, path, world.officer)
    said = await _correct(async_client, world, world.owner, path, world.manager)
    assert said.status_code == 200, said.text
    await db_async.rollback()
    require_owned_database(settings.POSTGRES_DB, os.environ)
    scripts = ScriptDirectory.from_config(Config("alembic.ini"))
    step = scripts.get_revision("casesownercorrect20270115").module
    row = {"id": path.rsplit("/", 1)[1]}

    def downgrade(connection: Connection) -> None:
        with (
            Operations.context(MigrationContext.configure(connection)),
            pytest.raises(
                RuntimeError,
                match=r"^Downgrade refused\. Found owner correction statements 1\.$",
            ),
        ):
            step.downgrade()

    connection, transaction = run_with_deadlock_retry(engine, downgrade)
    try:
        doers, workers, said_of = connection.execute(
            text(
                "SELECT doer_ids, worker_ids, owner_corrections "
                "FROM cases.action WHERE id = :id"
            ),
            row,
        ).one()
    finally:
        transaction.rollback()
        connection.close()
    assert str(world.manager.id) not in doers
    assert workers == []
    assert len(said_of) == 1
    assert said_of[0]["user_id"] == str(world.manager.id)
    assert said_of[0]["reason"] == "Picked the wrong name"
