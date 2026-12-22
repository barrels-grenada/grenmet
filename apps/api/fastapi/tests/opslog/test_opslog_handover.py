"""Shift handover (#1875): open items carry until closed, one acknowledgement."""

import asyncio
from datetime import timedelta

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.opslog import handover_pdf
from src.opslog.schemas import OpsLogHandoverPublic
from src.utils.datetime import utc_now
from tests.opslog.test_opslog_routes import API, World, _entry, _grant, _log, _world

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


async def _hand_over(
    client: httpx.AsyncClient,
    world: World,
    log_id: object,
    *,
    user: User | None = None,
    ended_ago: float = 0,
    note: str | None = None,
) -> httpx.Response:
    now = utc_now()
    return await client.post(
        f"{API}/logs/{log_id}/handovers",
        headers=world.h(user or world.writer),
        json={
            "period_from": f"{(now - timedelta(hours=8)).isoformat()}Z",
            "period_to": f"{(now - timedelta(hours=ended_ago)).isoformat()}Z",
            "note": note,
        },
    )


def _ids(items: list[dict[str, object]]) -> list[object]:
    return [i["entry_id"] for i in items]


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

    closed = await _follow_up(async_client, world, light, world.writer, False)
    assert closed.json()["follow_up_closed_at"] is not None

    second = (await _hand_over(async_client, world, log_id)).json()
    assert _ids(second["open_items"]) == [fence]
    assert _ids(second["closed_items"]) == [light]
    assert second["closed_items"][0]["closed_by_name"] is not None

    # The first one still says what it said when it was made.
    again = await async_client.get(
        f"{API}/handovers/{first.json()['id']}", headers=world.h(world.writer)
    )
    assert _ids(again.json()["open_items"]) == [light, fence]

    # A shift that ended before the light was fixed: nothing closed in it, and
    # the fence is still carried.
    third = (await _hand_over(async_client, world, log_id, ended_ago=1)).json()
    assert _ids(third["open_items"]) == [fence]
    assert third["closed_items"] == []

    listed = await async_client.get(
        f"{API}/logs/{log_id}/handovers", headers=world.h(world.writer)
    )
    assert [h["id"] for h in listed.json()["data"]] == [
        third["id"],
        second["id"],
        first.json()["id"],
    ]
    assert listed.json()["data"][1]["closed_count"] == 1


async def test_items_opened_after_the_handover_are_counted_until_acknowledged(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    log_id = (await _log(async_client, world))["id"]
    made = (await _hand_over(async_client, world, log_id)).json()
    await _item(async_client, world, log_id, "Bird activity near the threshold")
    url = f"{API}/handovers/{made['id']}"

    read = (await async_client.get(url, headers=world.h(world.owner))).json()
    assert read["open_items"] == []
    assert read["open_items_since"] == 1
    assert read["created_by_me"] is False

    await async_client.post(f"{url}/acknowledge", headers=world.h(world.owner))
    read = (await async_client.get(url, headers=world.h(world.owner))).json()
    assert read["open_items_since"] == 0


async def test_acknowledgement_is_by_someone_else_and_only_once(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    await _grant(db_async, world.org_id, world.plain, "opslog-writer")
    log_id = (await _log(async_client, world))["id"]
    await _item(async_client, world, log_id, "Generator on test")
    made = (await _hand_over(async_client, world, log_id)).json()
    url = f"{API}/handovers/{made['id']}/acknowledge"

    own = await async_client.post(url, headers=world.h(world.writer))
    assert own.status_code == 409, own.text

    both = await asyncio.gather(
        async_client.post(url, headers=world.h(world.owner)),
        async_client.post(url, headers=world.h(world.plain)),
    )
    assert sorted(r.status_code for r in both) == [200, 409]
    won = next(r for r in both if r.status_code == 200).json()
    assert won["acknowledged_by_name"] is not None
    assert won["acknowledged_at"] is not None

    later = await async_client.get(
        f"{API}/handovers/{made['id']}", headers=world.h(world.writer)
    )
    assert later.json()["acknowledged_by_name"] == won["acknowledged_by_name"]
    assert later.json()["acknowledged_at"] == won["acknowledged_at"]
    assert later.json()["open_items"] == made["open_items"]


async def test_private_items_are_left_out_for_readers_without_the_key(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    log_id = (await _log(async_client, world))["id"]
    secret = await _item(
        async_client, world, log_id, "Badge reported missing", private=True
    )

    made = (await _hand_over(async_client, world, log_id)).json()
    assert made["open_items"] == []
    assert made["open_count"] == 0

    seen = await async_client.get(
        f"{API}/handovers/{made['id']}", headers=world.h(world.owner)
    )
    assert _ids(seen.json()["open_items"]) == [secret]
    refused = await _follow_up(async_client, world, secret, world.writer, False)
    assert refused.status_code == 404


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

    html = handover_pdf.render_handover_html(OpsLogHandoverPublic.model_validate(made))
    assert "Windsock &lt;torn&gt; &amp; frayed" in html
    assert "Watch stand 2" in html
    assert "Not acknowledged yet" in html

    response = await async_client.get(
        f"{API}/handovers/{made['id']}/pdf", headers=world.h(world.writer)
    )
    assert response.status_code == 200, response.text
    assert response.headers["content-type"] == "application/pdf"
    assert response.content.startswith(b"%PDF")
