"""Amending an issued warning: a new draft that supersedes it (#2884, ADR-0079)."""

from datetime import datetime, timedelta

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from src import outbox
from src.aviationmet import service
from src.aviationmet.models import AviationWarning
from src.aviationmet.register import DOMAIN
from src.utils.datetime import utc_now
from tests.aviationmet.test_warning_routes import (
    API,
    World,
    _body,
    _draft,
    _require_review,
    _world,
)

pytestmark = pytest.mark.asyncio


async def _issued(client: httpx.AsyncClient, world: World, **changes: object) -> str:
    shown = await _draft(client, world, **changes)
    url = f"{API}/warnings/{shown['id']}"
    checked = await client.post(
        f"{url}/check", headers=world.h(world.checker), json={"revision": 1}
    )
    assert checked.status_code == 200, checked.text
    issued = await client.post(f"{url}/issue", headers=world.h(world.forecaster))
    assert issued.status_code == 200, issued.text
    return str(shown["id"])


async def _amend(
    client: httpx.AsyncClient, world: World, warning_id: str
) -> httpx.Response:
    return await client.post(
        f"{API}/warnings/{warning_id}/amend", headers=world.h(world.forecaster)
    )


async def _check_and_issue(
    client: httpx.AsyncClient, world: World, warning_id: str
) -> httpx.Response:
    url = f"{API}/warnings/{warning_id}"
    checked = await client.post(
        f"{url}/check", headers=world.h(world.checker), json={"revision": 1}
    )
    assert checked.status_code == 200, checked.text
    return await client.post(f"{url}/issue", headers=world.h(world.forecaster))


def test_the_manifest_declares_both_amended_events() -> None:
    names = {e.name for e in DOMAIN.events}
    assert "aviationmet.aerodrome_warning_amended" in names
    assert "aviationmet.wind_shear_warning_amended" in names
    assert len(names) == 8


async def test_amend_copies_the_issued_warning_into_a_new_draft(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    old_id = await _issued(async_client, world, remarks="Heavy cell")
    made = await _amend(async_client, world, old_id)
    assert made.status_code == 201, made.text
    draft = made.json()
    assert draft["id"] != old_id
    assert draft["status"] == "draft"
    assert draft["supersedes_id"] == old_id
    assert draft["remarks"] == "Heavy cell"
    assert draft["aerodrome"] == "TGPY"
    assert draft["sequence"] is None
    assert draft["drafted_by"] == str(world.forecaster.id)
    old = await async_client.get(
        f"{API}/warnings/{old_id}", headers=world.h(world.forecaster)
    )
    assert old.json()["status"] == "issued"
    assert old.json()["supersedes_id"] is None


async def test_issuing_the_amendment_supersedes_the_old_warning_and_fires_amended(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    old_id = await _issued(async_client, world)
    new_id = (await _amend(async_client, world, old_id)).json()["id"]
    edited = await async_client.put(
        f"{API}/warnings/{new_id}",
        headers=world.h(world.forecaster),
        json=_body(remarks="Now severe", valid_from=utc_now().isoformat() + "Z"),
    )
    assert edited.status_code == 200, edited.text
    url = f"{API}/warnings/{new_id}"
    checked = await async_client.post(
        f"{url}/check",
        headers=world.h(world.checker),
        json={"revision": edited.json()["revision"]},
    )
    assert checked.status_code == 200, checked.text
    issued = await async_client.post(f"{url}/issue", headers=world.h(world.forecaster))
    assert issued.status_code == 200, issued.text
    assert issued.json()["status"] == "issued"
    assert issued.json()["sequence"] == 2
    assert [t["action"] for t in issued.json()["transmissions"]] == ["issue"]

    old = await async_client.get(
        f"{API}/warnings/{old_id}", headers=world.h(world.forecaster)
    )
    assert old.json()["status"] == "superseded"

    found = (
        await db_async.scalars(
            select(outbox.Outbox).where(
                outbox.Outbox.topic.like("event:spy:aviationmet.%")
            )
        )
    ).all()
    rows = [r for r in found if r.payload["data"]["warning_id"] == new_id]
    assert [r.topic for r in rows] == [
        "event:spy:aviationmet.aerodrome_warning_amended"
    ]
    data = rows[0].payload["data"]
    assert data["supersedes_id"] == old_id
    assert data["sequence"] == 2
    assert data["text"] == issued.json()["text"]
    old_rows = [r for r in found if r.payload["data"]["warning_id"] == old_id]
    assert [r.topic for r in old_rows] == [
        "event:spy:aviationmet.aerodrome_warning_issued"
    ]


async def test_a_wind_shear_amendment_fires_the_wind_shear_event(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    old_id = await _issued(
        async_client, world, kind="wind_shear", phenomenon="wind_shear"
    )
    new_id = (await _amend(async_client, world, old_id)).json()["id"]
    assert (await _check_and_issue(async_client, world, new_id)).status_code == 200
    found = await db_async.scalars(
        select(outbox.Outbox).where(outbox.Outbox.topic.like("event:spy:aviationmet.%"))
    )
    assert [r.topic for r in found if r.payload["data"]["warning_id"] == new_id] == [
        "event:spy:aviationmet.wind_shear_warning_amended"
    ]


async def test_the_two_person_rule_still_holds_for_an_amendment(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    await _require_review(db_async, world)
    old_id = await _issued(async_client, world)
    new_id = (await _amend(async_client, world, old_id)).json()["id"]
    own = await async_client.post(
        f"{API}/warnings/{new_id}/check",
        headers=world.h(world.forecaster),
        json={"revision": 1},
    )
    assert own.status_code == 403, own.text
    unchecked = await async_client.post(
        f"{API}/warnings/{new_id}/issue", headers=world.h(world.forecaster)
    )
    assert unchecked.status_code == 409, unchecked.text


async def test_only_one_open_amendment_per_issued_warning(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    old_id = await _issued(async_client, world)
    assert (await _amend(async_client, world, old_id)).status_code == 201
    second = await async_client.post(
        f"{API}/warnings/{old_id}/amend", headers=world.h(world.other_forecaster)
    )
    assert second.status_code == 409, second.text


async def test_the_database_refuses_two_open_amendments(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    old_id = await _issued(async_client, world)
    first = (await _amend(async_client, world, old_id)).json()["id"]
    stored = await db_async.get(AviationWarning, first)
    assert stored is not None
    twin = AviationWarning(
        organisation_id=stored.organisation_id,
        kind=stored.kind,
        aerodrome=stored.aerodrome,
        phenomenon=stored.phenomenon,
        valid_from=stored.valid_from,
        valid_to=stored.valid_to,
        status="draft",
        drafted_by=world.forecaster.id,
        supersedes_id=old_id,
    )
    db_async.add(twin)
    with pytest.raises(IntegrityError):
        await db_async.flush()
    await db_async.rollback()


async def test_a_new_amendment_is_allowed_once_the_first_is_issued(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    old_id = await _issued(async_client, world)
    first = (await _amend(async_client, world, old_id)).json()["id"]
    assert (await _check_and_issue(async_client, world, first)).status_code == 200
    # The first original is superseded and cannot be amended again; the
    # amendment is the live warning and can.
    assert (await _amend(async_client, world, old_id)).status_code == 409
    again = await _amend(async_client, world, first)
    assert again.status_code == 201, again.text
    assert again.json()["supersedes_id"] == first


@pytest.mark.parametrize("step", ["draft", "checked", "cancelled", "expired"])
async def test_only_an_issued_warning_can_be_amended(
    async_client: httpx.AsyncClient, db_async: AsyncSession, step: str
) -> None:
    world = await _world(db_async)
    if step == "draft":
        warning_id = str((await _draft(async_client, world))["id"])
    elif step == "checked":
        warning_id = str((await _draft(async_client, world))["id"])
        await async_client.post(
            f"{API}/warnings/{warning_id}/check",
            headers=world.h(world.checker),
            json={"revision": 1},
        )
    else:
        warning_id = await _issued(async_client, world)
        if step == "cancelled":
            await async_client.post(
                f"{API}/warnings/{warning_id}/cancel", headers=world.h(world.forecaster)
            )
        else:
            await service.expire_overdue(db_async, now=utc_now() + timedelta(days=2))
            await db_async.commit()
    refused = await _amend(async_client, world, warning_id)
    assert refused.status_code == 409, refused.text


async def test_an_ended_warning_cannot_be_amended(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    old_id = await _issued(async_client, world)
    stored = await db_async.get(AviationWarning, old_id)
    assert stored is not None
    stored.valid_to = utc_now().replace(microsecond=0)
    stored.valid_from = stored.valid_to.replace(hour=0, minute=0, second=0)
    await db_async.commit()
    refused = await _amend(async_client, world, old_id)
    assert refused.status_code == 409, refused.text


async def test_the_amendment_cannot_issue_once_the_original_was_cancelled(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    old_id = await _issued(async_client, world)
    new_id = (await _amend(async_client, world, old_id)).json()["id"]
    cancelled = await async_client.post(
        f"{API}/warnings/{old_id}/cancel", headers=world.h(world.forecaster)
    )
    assert cancelled.status_code == 200, cancelled.text
    refused = await _check_and_issue(async_client, world, new_id)
    assert refused.status_code == 409, refused.text
    new = await async_client.get(
        f"{API}/warnings/{new_id}", headers=world.h(world.forecaster)
    )
    assert new.json()["status"] == "checked"
    assert new.json()["sequence"] is None


async def test_amend_has_its_own_key(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    old_id = await _issued(async_client, world)
    # The checker holds read and check only.
    refused = await async_client.post(
        f"{API}/warnings/{old_id}/amend", headers=world.h(world.checker)
    )
    assert refused.status_code == 403, refused.text
    plain = await async_client.post(
        f"{API}/warnings/{old_id}/amend", headers=world.h(world.plain)
    )
    assert plain.status_code == 403, plain.text


async def test_another_organisation_cannot_amend(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    other = await _world(db_async)
    old_id = await _issued(async_client, world)
    refused = await async_client.post(
        f"{API}/warnings/{old_id}/amend", headers=other.h(other.forecaster)
    )
    assert refused.status_code in {403, 404}, refused.text


async def test_a_discarded_amendment_frees_the_warning_for_a_new_one(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    old_id = await _issued(async_client, world)
    first = (await _amend(async_client, world, old_id)).json()["id"]
    assert (await _amend(async_client, world, old_id)).status_code == 409
    # Only the drafter discards; a second forecaster cannot.
    other = await async_client.post(
        f"{API}/warnings/{first}/discard", headers=world.h(world.other_forecaster)
    )
    assert other.status_code == 403, other.text
    gone = await async_client.post(
        f"{API}/warnings/{first}/discard", headers=world.h(world.forecaster)
    )
    assert gone.status_code == 200, gone.text
    assert gone.json()["status"] == "discarded"
    again = await _amend(async_client, world, old_id)
    assert again.status_code == 201, again.text
    assert again.json()["id"] != first


async def test_only_a_draft_is_discarded_and_it_needs_the_write_key(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    issued_id = await _issued(async_client, world)
    refused = await async_client.post(
        f"{API}/warnings/{issued_id}/discard", headers=world.h(world.forecaster)
    )
    assert refused.status_code == 409, refused.text
    draft = str((await _draft(async_client, world))["id"])
    no_key = await async_client.post(
        f"{API}/warnings/{draft}/discard", headers=world.h(world.checker)
    )
    assert no_key.status_code == 403, no_key.text
    assert (
        await async_client.post(
            f"{API}/warnings/{draft}/discard", headers=world.h(world.forecaster)
        )
    ).status_code == 200
    twice = await async_client.post(
        f"{API}/warnings/{draft}/discard", headers=world.h(world.forecaster)
    )
    assert twice.status_code == 409, twice.text
    edit = await async_client.put(
        f"{API}/warnings/{draft}", headers=world.h(world.forecaster), json=_body()
    )
    assert edit.status_code == 409, edit.text


async def test_an_amendment_of_a_long_running_warning_starts_now_not_in_the_past(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    """#3888: the copy must not keep a valid_from hours in the past, or the first
    edit would be refused by the 10-minute past tolerance."""
    world = await _world(db_async)
    old_id = await _issued(async_client, world)
    stored = await db_async.get(AviationWarning, old_id)
    assert stored is not None
    stored.valid_from = utc_now() - timedelta(hours=3)
    stored.valid_to = utc_now() + timedelta(hours=1)
    original_to = stored.valid_to
    await db_async.commit()

    made = await _amend(async_client, world, old_id)
    assert made.status_code == 201, made.text
    draft = made.json()
    # Reset to now (not the original's past start); the end is kept.
    start = datetime.fromisoformat(draft["valid_from"]).replace(tzinfo=None)
    assert abs(start - utc_now()) < timedelta(minutes=1)
    end = datetime.fromisoformat(draft["valid_to"]).replace(tzinfo=None)
    assert end == original_to.replace(microsecond=0)

    # Editing the draft with its own window is accepted.
    edited = await async_client.put(
        f"{API}/warnings/{draft['id']}",
        headers=world.h(world.forecaster),
        json=_body(
            remarks="Updated",
            valid_from=draft["valid_from"],
            valid_to=draft["valid_to"],
        ),
    )
    assert edited.status_code == 200, edited.text


async def test_an_amendment_of_a_future_start_warning_keeps_its_start(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    old_id = await _issued(async_client, world)
    stored = await db_async.get(AviationWarning, old_id)
    assert stored is not None
    stored.valid_from = utc_now() + timedelta(hours=2)
    stored.valid_to = utc_now() + timedelta(hours=6)
    expected = stored.valid_from
    await db_async.commit()

    draft = (await _amend(async_client, world, old_id)).json()
    start = datetime.fromisoformat(draft["valid_from"]).replace(tzinfo=None)
    assert start == expected.replace(microsecond=0)
