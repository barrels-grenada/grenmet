"""Met Office shift handover: who reads it, what is carried over, two signatures."""

import asyncio
import uuid
from datetime import timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import select, text, update
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.aviationmet import service_handover
from src.aviationmet.models import (
    ShiftHandover,
    ShiftHandoverAcceptance,
    ShiftHandoverCorrection,
)
from src.config import settings
from src.feature_flags import service as flags
from src.organisations import service
from src.organisations.models import MembershipRole
from src.utils.datetime import utc_now
from tests.aviationmet.test_warning_routes import API, World, _grant, _world
from tests.factories import make_user
from tests.organisations.support import headers_for, make_org

pytestmark = pytest.mark.asyncio

HANDOVERS = f"{API}/handovers"
FAULT = {"kind": "fault", "text": "Anemometer reads zero", "told": "technician"}
#: Somebody read a text without removals.
READ = {"seen_removals": 0}


def _body(previous: str | None = None, hours: int = 8, **changes: Any) -> Any:
    """The handover of the shift that began ``hours`` ago."""
    start = utc_now() - timedelta(hours=hours)
    return {
        "previous_id": previous,
        "shift_code": "M",
        "shift_title": "Morning shift",
        "period_from": f"{start.isoformat()}Z",
        "period_to": f"{(start + timedelta(hours=8)).isoformat()}Z",
        "lines": [
            {
                "heading": "aviation",
                "text": "TAF from 18Z: issued",
                "source": "TAF desk",
                "as_of": f"{start.isoformat()}Z",
            }
        ],
        "notes": [{"heading": "weather", "text": "Haze thickening from the east"}],
        **changes,
    }


async def _staffed(db: AsyncSession) -> tuple[World, User, User]:
    """The Met world: an observer with only the shift role, and a forecaster who has it too."""
    world = await _world(db)
    await _grant(db, world.org_id, world.forecaster, "aviationmet-shift")
    await _grant(db, world.org_id, world.plain, "aviationmet-shift")
    return world, world.plain, world.forecaster


async def _write(
    client: httpx.AsyncClient, world: World, user: User, body: Any
) -> dict[str, Any]:
    made = await client.post(HANDOVERS, headers=world.h(user), json=body)
    assert made.status_code == 201, made.text
    found: dict[str, Any] = made.json()
    return found


async def _refused(
    client: httpx.AsyncClient, world: World, user: User, body: Any, status: int
) -> str:
    answer = await client.post(HANDOVERS, headers=world.h(user), json=body)
    assert answer.status_code == status, answer.text
    return answer.text


async def test_two_people_sign_a_handover(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world, observer, forecaster = await _staffed(db_async)
    made = await _write(async_client, world, observer, _body(new_items=[FAULT]))
    assert made["created_by_me"] is True
    assert made["accepted_at"] is None
    assert made["lines"][0]["source"] == "TAF desk"
    assert made["notes"][0]["text"] == "Haze thickening from the east"
    [fault] = made["items"]
    assert (fault["state"], fault["told"]) == ("open", "technician")

    url = f"{HANDOVERS}/{made['id']}/accept"
    own = await async_client.post(url, headers=world.h(observer), json=READ)
    assert own.status_code == 409, own.text
    accepted = await async_client.post(
        url,
        headers=world.h(forecaster),
        json={**READ, "remark": "Talked through the fault"},
    )
    assert accepted.status_code == 200, accepted.text
    assert accepted.json()["accepted_at"] is not None
    # First and last name.
    assert accepted.json()["created_by_name"] == "Test User"
    assert accepted.json()["accepted_by_name"] == "Test User"
    assert accepted.json()["remark"] == "Talked through the fault"
    await _grant(db_async, world.org_id, world.owner, "aviationmet-shift")
    again = await async_client.post(url, headers=world.h(world.owner), json=READ)
    assert again.status_code == 409, again.text


async def test_only_met_office_roles_read_it(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world, observer, _ = await _staffed(db_async)
    made = await _write(async_client, world, observer, _body())
    # The Met Office shares its organisation with the airport's log readers.
    await _grant(db_async, world.org_id, world.other_forecaster, "opslog-supervisor")
    for user in (world.checker, world.other_forecaster):
        shut = await async_client.get(HANDOVERS, headers=world.h(user))
        assert shut.status_code == 403, shut.text
        await _refused(async_client, world, user, _body(made["id"], 1), 403)
    page = await async_client.get(HANDOVERS, headers=world.h(observer))
    assert page.status_code == 200, page.text
    assert page.json()["can_write"] is True
    assert page.json()["can_accept"] is True
    assert [row["id"] for row in page.json()["data"]] == [made["id"]]

    odd = await async_client.get(f"{HANDOVERS}/%00", headers=world.h(observer))
    assert odd.status_code == 422, odd.text

    outsider = await make_user(db_async)
    org = await make_org(
        db_async,
        f"Other {uuid.uuid4().hex[:6]}",
        members=((outsider, MembershipRole.OWNER),),
        apps=("aviationmet",),
    )
    elsewhere = headers_for(outsider, org.id)
    other = await async_client.get(HANDOVERS, headers=elsewhere)
    assert other.json()["data"] == []
    hidden = await async_client.get(f"{HANDOVERS}/{made['id']}", headers=elsewhere)
    assert hidden.status_code == 404, hidden.text
    # The shift role opens the handover and nothing else of the TAF and warning desks.
    for path in ("warnings", "tafs", "briefings"):
        shut = await async_client.get(f"{API}/{path}", headers=world.h(observer))
        assert shut.status_code == 403, shut.text


@pytest.mark.parametrize("role", [MembershipRole.OWNER, MembershipRole.ADMIN])
async def test_an_administrator_signs_only_with_the_shift_role(
    async_client: httpx.AsyncClient, db_async: AsyncSession, role: MembershipRole
) -> None:
    world, observer, _ = await _staffed(db_async)
    chief = await make_user(db_async)
    await service.add_member(
        db_async,
        organisation_id=world.org_id,
        user_id=chief.id,
        role=role,
        skip_email_check=True,
    )
    await db_async.commit()
    made = await _write(async_client, world, observer, _body())
    accept = f"{HANDOVERS}/{made['id']}/accept"

    async def allowed() -> dict[str, bool]:
        page = await async_client.get(HANDOVERS, headers=world.h(chief))
        assert page.status_code == 200, page.text
        return {key: page.json()[key] for key in ("can_write", "can_accept")}

    assert await allowed() == {"can_write": False, "can_accept": False}
    refused = await async_client.post(accept, headers=world.h(chief), json=READ)
    assert refused.status_code == 403, refused.text
    await _refused(async_client, world, chief, _body(made["id"], 1), 403)

    await _grant(db_async, world.org_id, chief, "aviationmet-shift")
    assert await allowed() == {"can_write": True, "can_accept": True}
    signed = await async_client.post(accept, headers=world.h(chief), json=READ)
    assert signed.status_code == 200, signed.text


async def test_an_open_fault_is_answered_for_until_it_is_closed(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world, observer, forecaster = await _staffed(db_async)
    first = await _write(
        async_client, world, observer, _body(None, 24, new_items=[FAULT])
    )
    key = first["items"][0]["key"]
    forgot = await _refused(
        async_client, world, forecaster, _body(first["id"], 16), 422
    )
    assert "still open" in forgot

    second = await _write(
        async_client,
        world,
        forecaster,
        _body(
            first["id"],
            16,
            carried=[{"key": key, "state": "open", "update": "Part ordered"}],
        ),
    )
    [carried] = second["items"]
    assert carried["text"] == FAULT["text"]
    assert carried["opened_at"] == first["items"][0]["opened_at"]
    assert carried["update"] == "Part ordered"

    third = await _write(
        async_client,
        world,
        observer,
        _body(second["id"], 8, carried=[{"key": key, "state": "closed"}]),
    )
    assert third["items"][0]["state"] == "closed"
    assert third["items"][0]["update"] == "Part ordered"
    fourth = await _write(async_client, world, forecaster, _body(third["id"], 0))
    assert fourth["items"] == []


async def test_a_handover_follows_the_newest_one(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world, observer, forecaster = await _staffed(db_async)
    body = _body()
    first = await _write(async_client, world, observer, body)
    # Pressed twice, or written by a second person who had not seen the first.
    await _refused(async_client, world, forecaster, body, 409)
    same_shift = {**body, "previous_id": first["id"]}
    text_ = await _refused(async_client, world, forecaster, same_shift, 409)
    assert "already has a handover" in text_
    # Nor when the roster moved its start meanwhile; the same shift a day later may.
    moved = _body(first["id"], 7)
    text_ = await _refused(async_client, world, forecaster, moved, 409)
    assert "already has a handover" in text_
    await _write(async_client, world, forecaster, {**moved, "shift_code": "E"})


async def test_a_correction_is_a_new_entry_and_is_accepted_again(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world, observer, forecaster = await _staffed(db_async)
    body = _body(new_items=[FAULT])
    first = await _write(async_client, world, observer, body)
    url = f"{HANDOVERS}/{first['id']}"
    await async_client.post(f"{url}/accept", headers=world.h(forecaster), json=READ)
    key = first["items"][0]["key"]
    correction = {
        **body,
        "previous_id": first["id"],
        "correction": True,
        "new_items": [],
        "carried": [{"key": key, "state": "closed", "update": "It was the cable"}],
        "notes": [{"heading": "weather", "text": "Haze, not smoke"}],
    }
    await _refused(async_client, world, forecaster, correction, 403)
    second = await _write(async_client, world, observer, correction)
    assert second["corrects_id"] == first["id"]
    assert second["accepted_at"] is None

    old = (await async_client.get(url, headers=world.h(forecaster))).json()
    assert old["corrected_by_id"] == second["id"]
    assert old["accepted_at"] is not None
    assert old["notes"] == first["notes"]
    # A correction of a correction still answers for the item closed by mistake.
    third = await _write(
        async_client,
        world,
        observer,
        {
            **correction,
            "previous_id": second["id"],
            "carried": [{"key": key, "state": "open"}],
        },
    )
    assert third["items"][0]["state"] == "open"
    late = await async_client.post(
        f"{HANDOVERS}/{second['id']}/accept", headers=world.h(forecaster), json=READ
    )
    assert late.status_code == 409, late.text


@pytest.mark.parametrize(
    "changes",
    [
        {"period_to": "2020-01-01T00:00:00Z"},
        {"period_from": "2020-01-01T00:00:00Z"},
        {"period_to": f"{(utc_now() + timedelta(days=2)).isoformat()}Z"},
        {"correction": True},
        {"notes": [{"heading": "weather", "text": "a"}] * 2},
        {"notes": [{"heading": "weather", "text": "   "}]},
        {"notes": [{"heading": "weather", "text": "a\x00b"}]},
        {"carried": [{"key": "avi_unknown", "state": "closed"}]},
    ],
)
async def test_a_bad_handover_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession, changes: dict[str, Any]
) -> None:
    world, observer, _ = await _staffed(db_async)
    answer = await async_client.post(
        HANDOVERS, headers=world.h(observer), json=_body(**changes)
    )
    assert answer.status_code in {400, 422}, answer.text


async def test_the_database_keeps_the_facts_and_removes_only_old_names(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world, observer, forecaster = await _staffed(db_async)
    made = await _write(async_client, world, observer, _body())
    # Read before the rollbacks below expire the account.
    reader = world.h(forecaster)
    await async_client.post(
        f"{HANDOVERS}/{made['id']}/accept", headers=reader, json=READ
    )
    added = await async_client.post(
        f"{HANDOVERS}/{made['id']}/corrections", headers=reader, json=CORRECTION
    )
    assert added.status_code == 201, added.text
    for statement, message in (
        (
            "UPDATE aviationmet.shift_handover_correction SET text = 'changed'",
            "cannot be changed",
        ),
        (
            "UPDATE aviationmet.shift_handover_correction SET created_by = NULL",
            "names_until",
        ),
        ("DELETE FROM aviationmet.shift_handover_correction", "never deleted"),
        ("UPDATE aviationmet.shift_handover SET notes = '[]'", "cannot be changed"),
        ("UPDATE aviationmet.shift_handover SET created_by = NULL", "names_until"),
        ("DELETE FROM aviationmet.shift_handover_acceptance", "never deleted"),
        ("DELETE FROM aviationmet.shift_handover", "never deleted"),
    ):
        with pytest.raises(DBAPIError, match=message):
            await db_async.execute(text(statement))
        await db_async.rollback()
    assert await service_handover.remove_old_names(db_async) == 0

    tables = (
        ("shift_handover", ShiftHandover),
        ("shift_handover_acceptance", ShiftHandoverAcceptance),
        ("shift_handover_correction", ShiftHandoverCorrection),
    )
    for table, model in tables:
        alter = f"ALTER TABLE aviationmet.{table}"
        await db_async.execute(text(f"{alter} DISABLE TRIGGER {table}_kept"))
        await db_async.execute(
            update(model).values(names_until=utc_now() - timedelta(days=1))
        )
        await db_async.execute(text(f"{alter} ENABLE TRIGGER {table}_kept"))
    await db_async.commit()
    assert await service_handover.remove_old_names(db_async) == 3
    await db_async.commit()
    assert await db_async.scalar(select(ShiftHandover.created_by)) is None
    assert await db_async.scalar(select(ShiftHandoverAcceptance.accepted_by)) is None
    shown = await async_client.get(f"{HANDOVERS}/{made['id']}", headers=reader)
    assert shown.json()["created_by_name"] is None
    assert shown.json()["corrections"][0]["created_by_name"] is None
    assert shown.json()["corrections"][0]["text"] == "Mast checked"
    assert shown.json()["accepted_at"] is not None
    assert shown.json()["notes"] == made["notes"]


async def test_an_administrator_takes_a_person_out_of_every_copy(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world, observer, forecaster = await _staffed(db_async)
    fault = {
        "kind": "fault",
        "text": "Jo Example saw the mast lean",
        "told": "jo EXAMPLE",
    }
    note = [
        {"heading": "contacts", "text": "Call Jo\nExample's office, not Joan Examples"}
    ]
    body = _body(None, 16, new_items=[fault], notes=note)
    wrong = await _write(async_client, world, observer, body)
    key = wrong["items"][0]["key"]
    await async_client.post(
        f"{HANDOVERS}/{wrong['id']}/accept",
        headers=world.h(forecaster),
        json={**READ, "remark": "Jo Example agreed"},
    )
    carried = [{"key": key, "state": "open"}]
    first = await _write(
        async_client,
        world,
        observer,
        {
            **body,
            "previous_id": wrong["id"],
            "correction": True,
            "new_items": [],
            "carried": carried,
        },
    )
    # Its own note is not a copy, so it stays.
    second = await _write(
        async_client,
        world,
        forecaster,
        _body(
            first["id"],
            8,
            carried=carried,
            notes=[{"heading": "weather", "text": "Jo Example is on call"}],
        ),
    )

    url = f"{HANDOVERS}/{first['id']}/removals"
    asked = {"words": " Jo  Example ", "reason": "requested"}
    for user in (observer, forecaster):
        shut = await async_client.post(url, headers=world.h(user), json=asked)
        assert shut.status_code == 403, shut.text
    owner = world.h(world.owner)
    done = await async_client.post(url, headers=owner, json=asked)
    assert done.status_code == 200, done.text

    # The note of the next shift is named, not changed.
    [elsewhere] = done.json()["also_in"]
    assert (elsewhere["id"], elsewhere["position"]) == (second["id"], 0)

    page = await async_client.get(HANDOVERS, headers=owner)
    assert page.json()["can_remove"] is True
    shown = {row["id"]: row for row in page.json()["data"]}
    for id_ in (wrong["id"], first["id"], second["id"]):
        [item] = shown[id_]["items"]
        assert item["text"] == "[…] saw the mast lean"
        assert item["told"] == "[…]"
        [removal] = shown[id_]["removals"]
        assert removal["reason"] == "requested"
        assert removal["removed_by_name"] == "Test User"
    for id_ in (wrong["id"], first["id"]):
        [cleaned] = shown[id_]["notes"]
        assert cleaned["text"] == "Call […]'s office, not Joan Examples"
        assert shown[id_]["lines"] == wrong["lines"]
    assert shown[wrong["id"]]["remark"] == "[…] agreed"
    assert shown[wrong["id"]]["created_by_name"] == "Test User"
    assert shown[second["id"]]["notes"][0]["text"] == "Jo Example is on call"

    assert [shown[i]["removals"][0]["places"] for i in (wrong["id"], second["id"])] == [
        4,
        2,
    ]

    again = await async_client.post(url, headers=owner, json=asked)
    assert again.status_code == 422, again.text
    # The information separators count as space for Python.
    for words in (
        "Jo",
        "\x1c\x1c\x1c",
        "a\x1c\x1c",
        "...",
        "e\u0301e\u0301",
        "saw […]",
    ):
        short = await async_client.post(
            url, headers=owner, json={**asked, "words": words}
        )
        assert short.status_code == 422, short.text


async def test_an_incoming_signature_must_match_the_removals_seen(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world, observer, forecaster = await _staffed(db_async)
    made = await _write(async_client, world, observer, _body())
    url = f"{HANDOVERS}/{made['id']}"
    removed = await async_client.post(
        f"{url}/removals",
        headers=world.h(world.owner),
        json={"words": "thickening", "reason": "mistake"},
    )
    assert removed.status_code == 200, removed.text
    unsaid = await async_client.post(
        f"{url}/accept", headers=world.h(forecaster), json={}
    )
    assert unsaid.status_code == 422, unsaid.text
    for count, status in ((len(made["removals"]), 409), (1, 200)):
        answer = await async_client.post(
            f"{url}/accept", headers=world.h(forecaster), json={"seen_removals": count}
        )
        assert answer.status_code == status, answer.text


async def test_removed_words_do_not_come_back_with_an_open_correction(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world, observer, _ = await _staffed(db_async)
    note = {"heading": "other", "text": "Ask Zoe\u0301 O\u2019Test-Person"}
    body = _body(notes=[note], shift_title="Zo\u00e9 O'Test-Person's shift")
    made = await _write(async_client, world, observer, body)
    done = await async_client.post(
        f"{HANDOVERS}/{made['id']}/removals",
        headers=world.h(world.owner),
        json={"words": "Zo\u00e9 O'Test\u2011Person", "reason": "requested"},
    )
    assert done.status_code == 200, done.text
    clean = done.json()["handover"]
    assert done.json()["also_in"] == []
    assert clean["notes"][0]["text"] == "Ask […]"
    assert clean["shift_title"] == "[…]'s shift"

    correction = {**body, "previous_id": made["id"], "correction": True}
    told = await _refused(async_client, world, observer, correction, 409)
    assert "removed" in told
    seen = {**correction, "previous_removals": 1, "notes": clean["notes"]}
    await _write(async_client, world, observer, seen)


async def test_the_database_wants_a_removal_on_record_first(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world, observer, _ = await _staffed(db_async)
    made = await _write(async_client, world, observer, _body())
    owner = world.h(world.owner)
    done = await async_client.post(
        f"{HANDOVERS}/{made['id']}/removals",
        headers=owner,
        json={"words": "thickening", "reason": "mistake"},
    )
    assert done.status_code == 200, done.text
    # The removal of an earlier transaction opens nothing.
    for statement, message in (
        ("UPDATE aviationmet.shift_handover SET notes = '[]'", "cannot be changed"),
        (
            "UPDATE aviationmet.shift_handover_removal SET reason = 'requested'",
            "cannot be changed",
        ),
        ("DELETE FROM aviationmet.shift_handover_removal", "never deleted"),
    ):
        with pytest.raises(DBAPIError, match=message):
            await db_async.execute(text(statement))
        await db_async.rollback()


async def test_it_is_off_in_production_until_switched_on(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    world, writer, other = await _staffed(db_async)
    made = await _write(async_client, world, writer, _body())
    one = f"{HANDOVERS}/{made['id']}"
    calls: list[tuple[str, str, Any]] = [
        ("GET", HANDOVERS, None),
        ("POST", HANDOVERS, _body(made["id"])),
        ("GET", one, None),
        ("POST", f"{one}/accept", READ),
        ("POST", f"{one}/corrections", CORRECTION),
    ]
    monkeypatch.setattr(settings, "ENVIRONMENT", "production")
    flags.clear_cache()
    try:
        for method, path, body in calls:
            answer = await async_client.request(
                method, path, headers=world.h(other), json=body
            )
            assert answer.status_code == 404, (method, path, answer.text)
            # Who may not use it anyway learns nothing about the switch.
            hidden = await async_client.request(
                method, path, headers=world.h(world.checker), json=body
            )
            assert hidden.status_code == 403, (method, path, hidden.text)
        # A person's details can still be taken out of what was written before.
        removed = await async_client.post(
            f"{one}/removals",
            headers=world.h(world.owner),
            json={"words": "Haze thickening", "reason": "mistake"},
        )
        assert removed.status_code == 200, removed.text
    finally:
        flags.clear_cache()


CORRECTION = {**READ, "seen_corrections": 0, "text": "  Mast checked  "}


async def _signed(client: httpx.AsyncClient, world: World, body: Any) -> str:
    row = await _write(client, world, world.plain, body)
    url = f"{HANDOVERS}/{row['id']}"
    answer = await client.post(
        f"{url}/accept", headers=world.h(world.forecaster), json=READ
    )
    assert answer.status_code == 200, answer.text
    return url


async def test_add_corrections_without_changing_the_signed_original(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world, writer, incoming = await _staffed(db_async)
    url = await _signed(async_client, world, _body())
    headers = world.h(writer)
    before = (await async_client.get(url, headers=headers)).json()
    assert before["corrections"] == []
    signed_bytes = text(
        "SELECT record_send(h), record_send(a) FROM aviationmet.shift_handover h "
        "JOIN aviationmet.shift_handover_acceptance a ON a.handover_id = h.id "
        "WHERE h.id = :id"
    )
    original = (await db_async.execute(signed_bytes, {"id": before["id"]})).one()
    await _grant(db_async, world.org_id, world.checker, "aviationmet-shift")
    for n, person in enumerate((writer, incoming, world.checker)):
        answer = await async_client.post(
            f"{url}/corrections",
            headers=world.h(person),
            json={**CORRECTION, "text": f"  Check {n}  ", "seen_corrections": n},
        )
        assert answer.status_code == 201, answer.text
    after = (await async_client.get(url, headers=headers)).json()
    corrections = after["corrections"]
    assert [c["text"] for c in corrections] == ["Check 0", "Check 1", "Check 2"]
    assert all(c["created_by_name"] == "Test User" for c in corrections)
    assert corrections == sorted(corrections, key=lambda c: c["created_at"])
    assert (await async_client.get(HANDOVERS, headers=headers)).json()["data"] == [
        after
    ]
    assert {**after, "corrections": []} == before
    assert (
        await db_async.execute(signed_bytes, {"id": before["id"]})
    ).one() == original


async def test_only_shift_staff_correct_an_accepted_current_version(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world, writer, incoming = await _staffed(db_async)
    body = _body()
    row = await _write(async_client, world, writer, body)
    url = f"{HANDOVERS}/{row['id']}"
    path = f"{url}/corrections"
    headers = world.h(writer)
    assert (
        await async_client.post(path, headers=headers, json=CORRECTION)
    ).status_code == 409
    await async_client.post(f"{url}/accept", headers=world.h(incoming), json=READ)
    other, outsider, _ = await _staffed(db_async)
    for who, status in (
        ({}, 401),
        (world.h(world.owner), 403),
        (world.h(world.other_forecaster), 403),
        (other.h(outsider), 404),
    ):
        answer = await async_client.post(path, headers=who, json=CORRECTION)
        assert answer.status_code == status, answer.text
    for value in ("   ", "x" * 2001):
        answer = await async_client.post(
            path, headers=headers, json={**CORRECTION, "text": value}
        )
        assert answer.status_code == 422, answer.text
    await _write(
        async_client,
        world,
        writer,
        {**body, "previous_id": row["id"], "correction": True},
    )
    answer = await async_client.post(path, headers=headers, json=CORRECTION)
    assert answer.status_code == 409
    assert "new" in answer.text


async def test_a_handover_with_additions_cannot_be_replaced(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world, writer, _ = await _staffed(db_async)
    body = _body()
    url = await _signed(async_client, world, body)
    headers = world.h(writer)
    added = await async_client.post(
        f"{url}/corrections", headers=headers, json=CORRECTION
    )
    assert added.status_code == 201, added.text
    replacement = await async_client.post(
        HANDOVERS,
        headers=headers,
        json={**body, "previous_id": added.json()["id"], "correction": True},
    )
    assert replacement.status_code == 409, replacement.text
    assert "already has corrections" in replacement.json()["detail"]


async def test_simultaneous_corrections_and_retry_add_one(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world, writer, _ = await _staffed(db_async)
    url = await _signed(async_client, world, _body())
    headers = world.h(writer)

    async def add() -> int:
        return (
            await async_client.post(
                f"{url}/corrections", headers=headers, json=CORRECTION
            )
        ).status_code

    assert sorted(await asyncio.gather(add(), add())) == [201, 409]
    assert await add() == 409
    assert (
        len((await async_client.get(url, headers=headers)).json()["corrections"]) == 1
    )


async def test_removal_covers_corrections_on_every_version_and_lists_other_shifts(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world, writer, _ = await _staffed(db_async)
    body = _body(hours=24)
    first = await _signed(async_client, world, body)
    headers = world.h(writer)

    async def add(url: str) -> None:
        answer = await async_client.post(
            f"{url}/corrections",
            headers=headers,
            json={**CORRECTION, "text": "Ask Jo Example and tell Jo Example"},
        )
        assert answer.status_code == 201, answer.text

    second = await _signed(
        async_client,
        world,
        {**body, "previous_id": first.split("/")[-1], "correction": True},
    )
    now = utc_now()
    db_async.add(
        ShiftHandoverCorrection(
            handover_id=first.split("/")[-1],
            text="Ask Jo Example and tell Jo Example",
            created_by=writer.id,
            created_at=now,
            names_until=now + service_handover.KEEP_NAMES,
        )
    )
    await db_async.commit()
    await add(second)
    third = await _signed(async_client, world, _body(second.split("/")[-1]))
    await add(third)
    answer = await async_client.post(
        f"{second}/removals",
        headers=world.h(world.owner),
        json={"words": "Jo Example", "reason": "requested"},
    )
    assert answer.status_code == 200, answer.text
    [place] = answer.json()["also_in"]
    assert third.endswith(place["id"])
    assert place["position"] == 0
    for url in (first, second):
        read = (await async_client.get(url, headers=headers)).json()
        assert read["corrections"][0]["text"] == "Ask […] and tell […]"
        assert read["removals"][0]["places"] == 2
    stale = await async_client.post(
        f"{second}/corrections",
        headers=headers,
        json={**CORRECTION, "seen_corrections": 1},
    )
    assert stale.status_code == 409, stale.text


async def test_correction_limit(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world, writer, _ = await _staffed(db_async)
    url = await _signed(async_client, world, _body())
    db_async.add_all(
        ShiftHandoverCorrection(
            handover_id=url.split("/")[-1],
            text="Checked",
            created_by=writer.id,
            names_until=utc_now() + service_handover.KEEP_NAMES,
        )
        for _ in range(49)
    )
    await db_async.commit()
    for count, status in ((49, 201), (50, 409)):
        answer = await async_client.post(
            f"{url}/corrections",
            headers=world.h(writer),
            json={**CORRECTION, "seen_corrections": count},
        )
        assert answer.status_code == status, answer.text
