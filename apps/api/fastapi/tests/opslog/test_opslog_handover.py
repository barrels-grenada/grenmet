"""Shift handover (#1875): open items carry until closed, one acknowledgement."""

import asyncio
from datetime import timedelta
from pathlib import Path

import httpx
import pytest
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.auth.models import User
from src.opslog import handover, handover_pdf
from src.opslog.models import OpsLog, OpsLogHandover
from src.opslog.schemas import OpsLogHandoverPublic
from src.utils.datetime import utc_now
from tests.factories import drop_name
from tests.opslog.test_opslog_routes import API, World, _entry, _grant, _log, _world
from tests.utils.lock_waits import wait_until_blocked

pytestmark = pytest.mark.asyncio


async def _item(
    client: httpx.AsyncClient,
    world: World,
    log_id: object,
    text: str,
    **body: object,
) -> str:
    """An entry marked as an open item; its id."""
    user = world.owner if body.get("private") else world.writer
    made = await _entry(client, world, log_id, user, text=text, **body)
    assert made.status_code == 201, made.text
    entry_id = str(made.json()["id"])
    marked = await _follow_up(client, world, entry_id, user, True)
    assert marked.status_code == 200, marked.text
    assert marked.json()["follow_up_at"] is not None
    return entry_id


async def _follow_up(
    client: httpx.AsyncClient,
    world: World,
    entry_id: str,
    user: User,
    open_item: bool,
) -> httpx.Response:
    return await client.put(
        f"{API}/entries/{entry_id}/follow-up",
        headers=world.h(user),
        json={"open": open_item},
    )


def _period(started_ago: float, ended_ago: float = 0) -> dict[str, str]:
    now = utc_now()
    return {
        "period_from": f"{(now - timedelta(hours=started_ago)).isoformat()}Z",
        "period_to": f"{(now - timedelta(hours=ended_ago)).isoformat()}Z",
    }


async def _hand_over(
    client: httpx.AsyncClient,
    world: World,
    log_id: object,
    *,
    user: User | None = None,
    started_ago: float = 8,
    ended_ago: float = 0,
    note: str | None = None,
) -> httpx.Response:
    return await client.post(
        f"{API}/logs/{log_id}/handovers",
        headers=world.h(user or world.writer),
        json={**_period(started_ago, ended_ago), "note": note},
    )


async def _read(
    client: httpx.AsyncClient, world: World, handover_id: str, user: User
) -> dict[str, object]:
    response = await client.get(f"{API}/handovers/{handover_id}", headers=world.h(user))
    assert response.status_code == 200, response.text
    body: dict[str, object] = response.json()
    return body


def _ids(items: list[dict[str, object]]) -> list[object]:
    return [i["entry_id"] for i in items]


def _html(body: object) -> str:
    return handover_pdf.render_handover_html(OpsLogHandoverPublic.model_validate(body))


async def test_an_open_item_stays_until_it_is_closed(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    log_id = (await _log(async_client, world))["id"]
    light = await _item(async_client, world, log_id, "Stand 3 light out")
    fence = await _item(async_client, world, log_id, "Fence gap on the north side")
    await async_client.post(
        f"{API}/entries/{light}/comments",
        headers=world.h(world.writer),
        json={"text": "Electrician called"},
    )
    plain = await _entry(async_client, world, log_id, world.writer)

    first = await _hand_over(async_client, world, log_id, note="Quiet night")
    assert first.status_code == 201, first.text
    assert _ids(first.json()["open_items"]) == [light, fence]
    assert first.json()["closed_items"] == []
    assert plain.json()["id"] not in _ids(first.json()["open_items"])
    assert first.json()["open_items"][0]["updates"][0]["text"] == "Electrician called"
    assert first.json()["note"] == "Quiet night"
    assert first.json()["created_by_name"] is not None

    closed = await _follow_up(async_client, world, light, world.writer, False)
    assert closed.json()["follow_up_closed_at"] is not None

    second = (await _hand_over(async_client, world, log_id, started_ago=7)).json()
    assert _ids(second["open_items"]) == [fence]
    assert _ids(second["closed_items"]) == [light]
    assert second["closed_items"][0]["closed_by_name"] is not None

    # The first one still says what it said when it was made.
    again = await _read(async_client, world, first.json()["id"], world.writer)
    assert _ids(again["open_items"]) == [light, fence]

    # A shift that ended before the light was fixed: nothing closed in it, and
    # the fence is still carried.
    third = (
        await _hand_over(async_client, world, log_id, started_ago=6, ended_ago=1)
    ).json()
    assert _ids(third["open_items"]) == [fence]
    assert third["closed_items"] == []

    url = f"{API}/logs/{log_id}/handovers"
    listed = await async_client.get(url, headers=world.h(world.writer))
    assert [h["id"] for h in listed.json()["data"]] == [
        third["id"],
        second["id"],
        first.json()["id"],
    ]
    assert listed.json()["data"][1]["closed_count"] == 1
    assert listed.json()["has_more"] is False

    newest = await async_client.get(f"{url}?limit=2", headers=world.h(world.writer))
    assert newest.json()["has_more"] is True
    older = await async_client.get(
        f"{url}?limit=2&skip=2", headers=world.h(world.writer)
    )
    assert [h["id"] for h in older.json()["data"]] == [first.json()["id"]]


async def test_opened_and_reopened_items_are_counted_until_acknowledged(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    log_id = (await _log(async_client, world))["id"]
    kept = await _item(async_client, world, log_id, "Generator on test")
    mistake = await _item(async_client, world, log_id, "Closed by mistake")
    await _follow_up(async_client, world, mistake, world.writer, False)
    made = (await _hand_over(async_client, world, log_id)).json()
    assert _ids(made["closed_items"]) == [mistake]
    assert made["open_items_since"] == 0

    # Times are whole seconds on the wire and microseconds in the database.
    await _follow_up(async_client, world, mistake, world.writer, True)
    await _item(async_client, world, log_id, "Bird activity near the threshold")
    # An item listed as open, closed and opened again, is still listed.
    await _follow_up(async_client, world, kept, world.writer, False)
    await _follow_up(async_client, world, kept, world.writer, True)

    read = await _read(async_client, world, made["id"], world.owner)
    assert read["open_items_since"] == 2
    assert read["created_by_me"] is False

    await async_client.post(
        f"{API}/handovers/{made['id']}/acknowledge", headers=world.h(world.owner)
    )
    read = await _read(async_client, world, made["id"], world.owner)
    assert read["open_items_since"] == 0


async def test_one_handover_for_a_shift_and_the_maker_may_take_it_back(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    log_id = (await _log(async_client, world))["id"]
    body = _period(8)
    url = f"{API}/logs/{log_id}/handovers"
    headers = world.h(world.writer)
    first = (await async_client.post(url, headers=headers, json=body)).json()
    again = await async_client.post(url, headers=headers, json=body)
    assert again.status_code == 409, again.text

    take_back = f"{API}/handovers/{first['id']}/take-back"
    refused = await async_client.post(take_back, headers=world.h(world.owner))
    assert refused.status_code == 403
    taken = await async_client.post(take_back, headers=headers)
    assert taken.status_code == 200, taken.text
    assert taken.json()["withdrawn_at"] is not None
    late = await async_client.post(
        f"{API}/handovers/{first['id']}/acknowledge", headers=world.h(world.owner)
    )
    assert late.status_code == 409

    remade = await async_client.post(url, headers=headers, json=body)
    assert remade.status_code == 201, remade.text
    remade_url = f"{API}/handovers/{remade.json()['id']}"
    await async_client.post(f"{remade_url}/acknowledge", headers=world.h(world.owner))
    kept = await async_client.post(f"{remade_url}/take-back", headers=headers)
    assert kept.status_code == 409

    audited = await db_async.scalars(
        select(AuditEntry.changes).where(
            AuditEntry.record_type == "opslog_handover",
            AuditEntry.record_id == first["id"],
        )
    )
    assert any("withdrawn_at" in str(changes) for changes in audited)


async def test_a_gap_with_the_shift_before_is_recorded(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    log_id = (await _log(async_client, world))["id"]
    first = (
        await _hand_over(async_client, world, log_id, started_ago=20, ended_ago=12)
    ).json()
    assert first["previous_period_to"] is None
    gap = (
        await _hand_over(async_client, world, log_id, started_ago=10, ended_ago=2)
    ).json()
    assert gap["previous_period_to"] == first["period_to"]
    assert "Gap: the shift before ended" in _html(gap)

    listed = await async_client.get(
        f"{API}/logs/{log_id}/handovers", headers=world.h(world.writer)
    )
    assert listed.json()["next_period_from"] == gap["period_to"]

    overlap = (await _hand_over(async_client, world, log_id, started_ago=4)).json()
    assert "Overlap: the shift before ended" in _html(overlap)


async def test_two_at_once_make_one_handover_and_one_acknowledgement(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    await _grant(db_async, world.org_id, world.plain, "opslog-writer")
    log_id = str((await _log(async_client, world))["id"])
    body = _period(8)
    writer, owner, plain = (
        world.h(world.writer),
        world.h(world.owner),
        world.h(world.plain),
    )

    # Hold the log so both presses are in flight together.
    await db_async.execute(select(OpsLog).where(OpsLog.id == log_id).with_for_update())
    presses = [
        asyncio.create_task(
            async_client.post(
                f"{API}/logs/{log_id}/handovers", headers=writer, json=body
            )
        )
        for _ in range(2)
    ]
    await wait_until_blocked(count=2)
    await db_async.commit()
    made = await asyncio.gather(*presses)
    assert sorted(r.status_code for r in made) == [201, 409]
    handover_id = next(r for r in made if r.status_code == 201).json()["id"]
    url = f"{API}/handovers/{handover_id}/acknowledge"

    own = await async_client.post(url, headers=writer)
    assert own.status_code == 409, own.text

    # Hold the row: without the row lock both would read it as unacknowledged.
    await db_async.execute(
        select(OpsLogHandover).where(OpsLogHandover.id == handover_id).with_for_update()
    )
    takers = [
        asyncio.create_task(async_client.post(url, headers=headers))
        for headers in (owner, plain)
    ]
    await wait_until_blocked(count=2)
    await db_async.commit()
    both = await asyncio.gather(*takers)
    assert sorted(r.status_code for r in both) == [200, 409]
    won = next(r for r in both if r.status_code == 200).json()
    assert won["acknowledged_by_name"] is not None

    later = await _read(async_client, world, handover_id, world.writer)
    assert later["acknowledged_by_name"] == won["acknowledged_by_name"]
    assert later["acknowledged_at"] == won["acknowledged_at"]


async def test_private_items_are_left_out_and_the_maker_and_readers_are_told(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    log_id = (await _log(async_client, world))["id"]
    secret = await _item(
        async_client, world, log_id, "Badge reported missing", private=True
    )

    made = (await _hand_over(async_client, world, log_id, user=world.owner)).json()
    assert _ids(made["open_items"]) == [secret]
    assert made["private_item_count"] == 1
    assert "Tell them in person" in _html(made)

    hidden = await _read(async_client, world, made["id"], world.writer)
    assert hidden["open_items"] == []
    assert hidden["open_count"] == 0
    assert hidden["private_item_count"] == 0

    await async_client.post(
        f"{API}/handovers/{made['id']}/acknowledge", headers=world.h(world.writer)
    )
    seen = await _read(async_client, world, made["id"], world.owner)
    assert seen["acknowledger_missed_private"] == 1
    blind = await _read(async_client, world, made["id"], world.writer)
    assert blind["acknowledger_missed_private"] == 0

    refused = await _follow_up(async_client, world, secret, world.writer, False)
    assert refused.status_code == 404


async def test_a_correction_after_the_handover_is_marked(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    log_id = (await _log(async_client, world))["id"]
    entry = await _item(async_client, world, log_id, "Runway 10 closed")
    made = (await _hand_over(async_client, world, log_id)).json()
    assert made["open_items"][0]["edited_since"] is False

    edited = await async_client.patch(
        f"{API}/entries/{entry}",
        headers=world.h(world.writer),
        json={"text": "Runway 28 closed"},
    )
    assert edited.status_code == 200, edited.text
    read = await _read(async_client, world, made["id"], world.writer)
    assert read["open_items"][0]["text"] == "Runway 10 closed"
    assert read["open_items"][0]["edited_since"] is True
    assert "Edited since this handover was made." in _html(read)


async def test_a_very_long_handover_is_cut_and_says_so(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(handover, "MAX_OPEN_ITEMS", 2)
    monkeypatch.setattr(handover, "MAX_UPDATES", 1)
    world = await _world(db_async)
    log_id = (await _log(async_client, world))["id"]
    first = await _item(async_client, world, log_id, "First")
    second = await _item(async_client, world, log_id, "Second")
    await _item(async_client, world, log_id, "Third")
    for text in ("one", "two"):
        await async_client.post(
            f"{API}/entries/{first}/comments",
            headers=world.h(world.writer),
            json={"text": text},
        )

    made = (await _hand_over(async_client, world, log_id)).json()
    assert _ids(made["open_items"]) == [first, second]
    assert made["open_count"] == 3
    assert made["open_omitted"] == 1
    assert [u["text"] for u in made["open_items"][0]["updates"]] == ["two"]
    assert made["open_items"][0]["updates_omitted"] == 1
    assert "1 more are in the log" in _html(made)


async def test_another_organisation_and_a_member_without_keys_see_nothing(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    other = await _world(db_async)
    log_id = (await _log(async_client, world))["id"]
    other_log = (await _log(async_client, other))["id"]
    theirs = await _item(async_client, other, other_log, "Their open item")
    mine = await _item(async_client, world, log_id, "My open item")
    made = (await _hand_over(async_client, world, log_id)).json()
    assert _ids(made["open_items"]) == [mine]
    assert theirs not in _ids(made["open_items"])

    url = f"{API}/handovers/{made['id']}"
    for response in (
        await async_client.get(url, headers=other.h(other.owner)),
        await async_client.get(f"{url}/pdf", headers=other.h(other.owner)),
        await async_client.post(f"{url}/acknowledge", headers=other.h(other.owner)),
        await async_client.post(f"{url}/take-back", headers=other.h(other.owner)),
        await async_client.get(
            f"{API}/logs/{log_id}/handovers", headers=other.h(other.owner)
        ),
        await _hand_over(async_client, other, log_id, user=other.owner),
        await _follow_up(async_client, other, mine, other.owner, False),
    ):
        assert response.status_code == 404, response.text

    assert (
        await async_client.get(url, headers=world.h(world.plain))
    ).status_code == 403


async def test_a_period_and_a_closing_that_make_no_sense_are_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    log_id = (await _log(async_client, world))["id"]
    entry = (await _entry(async_client, world, log_id, world.writer)).json()

    never_opened = await _follow_up(
        async_client, world, entry["id"], world.writer, False
    )
    assert never_opened.status_code == 409

    for start, end in (
        ("2026-11-25T10:00:00Z", "2026-11-25T09:00:00Z"),
        ("2026-09-01T00:00:00Z", "2026-11-25T09:00:00Z"),
        ("2026-11-25T00:00:00Z", "2999-01-01T00:00:00Z"),
    ):
        response = await async_client.post(
            f"{API}/logs/{log_id}/handovers",
            headers=world.h(world.writer),
            json={"period_from": start, "period_to": end},
        )
        assert response.status_code == 422, response.text


async def test_the_pdf_says_what_the_handover_says(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    log_id = (await _log(async_client, world))["id"]
    await _item(async_client, world, log_id, "Windsock <torn> & frayed")
    made = (await _hand_over(async_client, world, log_id, note="Watch stand 2")).json()

    html = _html(made)
    assert "Windsock &lt;torn&gt; &amp; frayed" in html
    assert "Watch stand 2" in html
    assert "Not acknowledged yet" in html

    response = await async_client.get(
        f"{API}/handovers/{made['id']}/pdf", headers=world.h(world.writer)
    )
    assert response.status_code == 200, response.text
    assert response.headers["content-type"] == "application/pdf"
    assert response.content.startswith(b"%PDF")


async def test_a_person_without_a_name_never_shows_part_of_their_email(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    maker = await drop_name(db_async, world.writer)
    taker = await drop_name(db_async, world.owner)
    log_id = (await _log(async_client, world))["id"]
    kept = await _item(async_client, world, log_id, "Gate 2 lock stiff")
    done = await _item(async_client, world, log_id, "Cone stack restocked")
    await async_client.post(
        f"{API}/entries/{kept}/comments",
        headers=world.h(world.writer),
        json={"text": "Locksmith called"},
    )
    await _follow_up(async_client, world, done, world.writer, False)

    made = await _hand_over(async_client, world, log_id)
    url = f"{API}/handovers/{made.json()['id']}"
    taken = await async_client.post(f"{url}/acknowledge", headers=world.h(world.owner))
    assert taken.status_code == 200, taken.text
    listed = await async_client.get(
        f"{API}/logs/{log_id}/handovers", headers=world.h(world.owner)
    )

    body = taken.json()
    assert body["created_by_name"] is None
    assert body["acknowledged_by_name"] is None
    assert body["open_items"][0]["author_name"] is None
    assert body["open_items"][0]["automatic"] is False
    assert body["open_items"][0]["updates"][0]["author_name"] is None
    assert body["closed_items"][0]["closed_by_name"] is None
    html = _html(body)
    assert "Automatic entry" not in html
    for shown in (made.text, taken.text, listed.text, html):
        assert maker not in shown
        assert taker not in shown


async def test_the_caps_keep_the_oldest_open_and_the_latest_closed(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(handover, "MAX_OPEN_ITEMS", 1)
    monkeypatch.setattr(handover, "MAX_CLOSED_ITEMS", 2)
    world = await _world(db_async)
    log_id = (await _log(async_client, world))["id"]
    oldest = await _item(async_client, world, log_id, "Open one")
    await _item(async_client, world, log_id, "Open two", private=True)
    closed = [
        await _item(async_client, world, log_id, f"Closed {n}") for n in (1, 2, 3)
    ]
    for entry_id in closed:
        await _follow_up(async_client, world, entry_id, world.writer, False)

    made = (await _hand_over(async_client, world, log_id, user=world.owner)).json()
    assert _ids(made["open_items"]) == [oldest]
    assert _ids(made["closed_items"]) == closed[1:]
    assert (made["open_count"], made["open_omitted"]) == (2, 1)
    assert (made["closed_count"], made["closed_omitted"]) == (3, 1)
    assert made["private_item_count"] == 1
    hidden = await _read(async_client, world, made["id"], world.writer)
    assert (hidden["open_count"], hidden["open_omitted"]) == (1, 0)


async def test_a_long_entry_is_cut_in_the_pdf_only(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    log_id = (await _log(async_client, world))["id"]
    text = "a" * handover_pdf.MAX_PRINTED_CHARS + "THE-END"
    entry = await _item(async_client, world, log_id, text)
    await async_client.post(
        f"{API}/entries/{entry}/comments",
        headers=world.h(world.writer),
        json={"text": text},
    )
    made = (await _hand_over(async_client, world, log_id)).json()
    assert made["open_items"][0]["text"] == text
    html = _html(made)
    assert "THE-END" not in html
    assert html.count("cut here; the log has the rest") == 2


async def test_taking_back_while_someone_acknowledges_lets_only_one_through(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    log_id = (await _log(async_client, world))["id"]
    made = (await _hand_over(async_client, world, log_id)).json()
    url = f"{API}/handovers/{made['id']}"
    maker, taker = world.h(world.writer), world.h(world.owner)

    await db_async.execute(
        select(OpsLogHandover).where(OpsLogHandover.id == made["id"]).with_for_update()
    )
    calls = [
        asyncio.create_task(async_client.post(f"{url}/take-back", headers=maker)),
        asyncio.create_task(async_client.post(f"{url}/acknowledge", headers=taker)),
    ]
    await wait_until_blocked(count=2)
    await db_async.commit()
    both = await asyncio.gather(*calls)
    assert sorted(r.status_code for r in both) == [200, 409]
    read = await _read(async_client, world, made["id"], world.writer)
    assert (read["withdrawn_at"] is None) != (read["acknowledged_at"] is None)


async def test_the_ops_app_knows_every_refusal_of_a_new_handover(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    """The app keeps only reasons on its list, so a new wording must go there."""
    listed = (Path(__file__).parents[5] / "apps/web/ops/src/lib/draft.ts").read_text()
    world = await _world(db_async)
    log_id = (await _log(async_client, world))["id"]
    # One body for both: a second _period() can fall in the next minute, a new shift.
    shift = _period(8)

    async def same_shift() -> httpx.Response:
        return await async_client.post(
            f"{API}/logs/{log_id}/handovers",
            headers=world.h(world.writer),
            json=shift,
        )

    assert (await same_shift()).status_code == 201

    async def hand_over(**ago: float) -> httpx.Response:
        return await _hand_over(async_client, world, log_id, **ago)

    refused = [
        await same_shift(),
        await hand_over(started_ago=5, ended_ago=-1),
        await hand_over(started_ago=1, ended_ago=2),
        await hand_over(started_ago=24 * 32),
    ]
    await db_async.execute(
        update(OpsLog).where(OpsLog.id == log_id).values(archived_at=utc_now())
    )
    await db_async.commit()
    refused.append(await hand_over(started_ago=4))

    reasons = [r.json()["detail"] for r in refused]
    assert len(set(reasons)) == 5, reasons
    for reason in reasons:
        assert f'"{reason}"' in listed


async def test_each_item_counts_its_own_updates_left_out(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(handover, "MAX_UPDATES", 1)
    world = await _world(db_async)
    log_id = (await _log(async_client, world))["id"]
    written = {"Three": 3, "Two": 2, "None": 0}
    for text, count in written.items():
        entry = await _item(async_client, world, log_id, text)
        for n in range(count):
            made = await async_client.post(
                f"{API}/entries/{entry}/comments",
                headers=world.h(world.writer),
                json={"text": f"{text} {n}"},
            )
            assert made.status_code == 201, made.text

    items = (await _hand_over(async_client, world, log_id)).json()["open_items"]
    assert {
        item["text"]: (item["updates_omitted"], [u["text"] for u in item["updates"]])
        for item in items
    } == {"Three": (2, ["Three 2"]), "Two": (1, ["Two 1"]), "None": (0, [])}
