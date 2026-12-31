"""Aviation met publishes declared ``aviationmet.*`` integration events (#2887)."""

from datetime import timedelta

import httpx
import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src import integration_events, outbox
from src.aviationmet import events, service
from src.aviationmet.models import AviationWarning, Transmission, TransmissionAction
from src.aviationmet.register import DOMAIN
from src.domains import DOMAINS
from src.integration_events import EventCatalogue
from src.utils.datetime import utc_now
from tests.aviationmet.test_warning_routes import API, _draft, _world

NAMES = {
    "aviationmet.aerodrome_warning_issued",
    "aviationmet.aerodrome_warning_cancelled",
    "aviationmet.aerodrome_warning_expired",
    "aviationmet.wind_shear_warning_issued",
    "aviationmet.wind_shear_warning_cancelled",
    "aviationmet.wind_shear_warning_expired",
    "aviationmet.aerodrome_warning_amended",
    "aviationmet.wind_shear_warning_amended",
}


async def _rows(db: AsyncSession, warning_id: str) -> list[outbox.Outbox]:
    found = await db.scalars(
        select(outbox.Outbox).where(outbox.Outbox.topic.like("event:spy:aviationmet.%"))
    )
    return [r for r in found if r.payload["data"]["warning_id"] == warning_id]


def test_the_manifest_declares_the_eight_events_at_version_one() -> None:
    assert {e.name for e in DOMAIN.events} == NAMES
    assert {e.version for e in DOMAIN.events} == {1}


@pytest.mark.asyncio
async def test_issue_cancel_and_expiry_each_publish_one_event(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    shown = await _draft(async_client, world)
    url = f"{API}/warnings/{shown['id']}"
    checked = await async_client.post(
        f"{url}/check", headers=world.h(world.checker), json={"revision": 1}
    )
    assert checked.status_code == 200, checked.text
    issued = await async_client.post(f"{url}/issue", headers=world.h(world.forecaster))
    assert issued.status_code == 200, issued.text
    rows = await _rows(db_async, str(shown["id"]))
    assert [r.topic for r in rows] == ["event:spy:aviationmet.aerodrome_warning_issued"]
    row = rows[0]
    assert row.organisation_id == world.org_id
    assert row.payload["name"] == "aviationmet.aerodrome_warning_issued"
    assert row.payload["publisher"] == "aviationmet"
    data = row.payload["data"]
    assert data["aerodrome"] == "TGPY"
    assert data["sequence"] == 1
    assert data["text"].startswith("TGPY AD WRNG 1 VALID ")

    # A second issue advances the shared sequence before the first is cancelled.
    other = await _draft(async_client, world)
    other_url = f"{API}/warnings/{other['id']}"
    checked = await async_client.post(
        f"{other_url}/check", headers=world.h(world.checker), json={"revision": 1}
    )
    assert checked.status_code == 200, checked.text
    issued = await async_client.post(
        f"{other_url}/issue", headers=world.h(world.forecaster)
    )
    assert issued.status_code == 200, issued.text

    cancelled = await async_client.post(
        f"{url}/cancel", headers=world.h(world.forecaster), json={"reason": "Cleared"}
    )
    assert cancelled.status_code == 200, cancelled.text
    found = {r.topic: r for r in await _rows(db_async, str(shown["id"]))}
    assert sorted(found) == [
        "event:spy:aviationmet.aerodrome_warning_cancelled",
        "event:spy:aviationmet.aerodrome_warning_issued",
    ]
    cancel = found["event:spy:aviationmet.aerodrome_warning_cancelled"].payload["data"]
    stored = await db_async.get(AviationWarning, shown["id"])
    assert stored is not None
    assert cancel["sequence"] == stored.cancel_sequence == 3
    assert cancel["cancels_sequence"] == stored.sequence == 1
    assert cancel["text"] == cancelled.json()["cancel_text"]
    assert cancel["text"].startswith("TGPY AD WRNG 3 VALID ")
    assert "CNL AD WRNG 1 " in cancel["text"]


@pytest.mark.asyncio
async def test_only_the_real_consumers_get_a_row(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    live = EventCatalogue.from_domains(DOMAINS)
    monkeypatch.setattr(integration_events, "catalogue", lambda: live)
    world = await _world(db_async)
    shown = await _draft(async_client, world)
    url = f"{API}/warnings/{shown['id']}"
    checked = await async_client.post(
        f"{url}/check", headers=world.h(world.checker), json={"revision": 1}
    )
    assert checked.status_code == 200, checked.text
    issued = await async_client.post(f"{url}/issue", headers=world.h(world.forecaster))
    assert issued.status_code == 200, issued.text
    assert [
        r.consumer for r in live.routes_for("aviationmet.aerodrome_warning_issued")
    ] == ["opslog", "opspicture", "notifications"]
    assert {
        route.event
        for route in live.routes
        if route.consumer == "notifications" and route.event in NAMES
    } == {name for name in NAMES if not name.endswith("_expired")}
    every = await db_async.scalars(
        select(outbox.Outbox).where(outbox.Outbox.topic.like("event:%aviationmet.%"))
    )
    mine = [r for r in every if r.payload["data"]["warning_id"] == shown["id"]]
    assert sorted(r.topic for r in mine) == [
        "event:notifications:aviationmet.aerodrome_warning_issued",
        "event:opslog:aviationmet.aerodrome_warning_issued",
        "event:opspicture:aviationmet.aerodrome_warning_issued",
    ]
    logged = await db_async.scalar(
        select(func.count())
        .select_from(Transmission)
        .where(Transmission.warning_id == shown["id"])
    )
    assert logged == 1


@pytest.mark.asyncio
async def test_expiry_publishes_once_per_warning_even_when_run_twice(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    shown = await _draft(async_client, world)
    url = f"{API}/warnings/{shown['id']}"
    await async_client.post(
        f"{url}/check", headers=world.h(world.checker), json={"revision": 1}
    )
    await async_client.post(f"{url}/issue", headers=world.h(world.forecaster))
    later = utc_now() + timedelta(hours=6)
    assert await service.expire_overdue(db_async, now=later) >= 1
    assert await service.expire_overdue(db_async, now=later) == 0
    await db_async.commit()
    stored = await db_async.get(AviationWarning, shown["id"])
    assert stored is not None
    expired = [
        r
        for r in await _rows(db_async, str(shown["id"]))
        if r.topic.endswith("_expired")
    ]
    assert len(expired) == 1
    assert expired[0].organisation_id == world.org_id


@pytest.mark.asyncio
async def test_publishing_the_same_occurrence_again_adds_nothing(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    shown = await _draft(async_client, world)
    url = f"{API}/warnings/{shown['id']}"
    await async_client.post(
        f"{url}/check", headers=world.h(world.checker), json={"revision": 1}
    )
    await async_client.post(f"{url}/issue", headers=world.h(world.forecaster))
    stored = await db_async.get(AviationWarning, shown["id"])
    assert stored is not None
    assert integration_events.catalogue().routes_for(
        "aviationmet.aerodrome_warning_issued"
    )
    await events.publish_warning(db_async, stored, TransmissionAction.ISSUE)
    assert len(await _rows(db_async, str(shown["id"]))) == 1


def test_event_names_cover_every_kind_and_step() -> None:
    from src.aviationmet.models import TransmissionAction, WarningKind
    from src.aviationmet.register import EVENT_NAMES

    steps = {
        TransmissionAction.ISSUE.value,
        TransmissionAction.CANCEL.value,
        "expire",
        "amend",
    }
    assert set(EVENT_NAMES) == {(k.value, s) for k in WarningKind for s in steps}
    assert set(EVENT_NAMES.values()) == NAMES
